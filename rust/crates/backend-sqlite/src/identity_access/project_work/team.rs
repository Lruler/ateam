use silverhand_backend_core::{
    foundation::identity::{UserId, WorkspaceId},
    identity_access::project_work::{
        ProjectAgent, ProjectAgentStatus, ProjectHostState, ProjectRun, ProjectRuntimeSnapshot,
        ProjectWorkSource, ProjectWorkTask,
    },
};
use sqlx::{Row, SqliteConnection};
use std::collections::HashMap;

struct Member {
    agent: ProjectAgent,
    host: String,
    /// Durable lifecycle and connected hydration permit trusting runtime runs.
    ready: bool,
}

pub(super) async fn current_team(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    snapshot: ProjectRuntimeSnapshot,
) -> Result<(Vec<ProjectAgent>, Vec<(ProjectRun, i64)>), sqlx::Error> {
    let rows = sqlx::query(
        "SELECT a.id, a.host_id, coalesce(nullif(a.display_name,''),a.name) AS agent_name,
                a.materialization_status, a.deletion_started_at, a.runtime_transition_started_at,
                h.id AS current_host, h.revoked_at,
                EXISTS(SELECT 1 FROM agent_runtime_slots s WHERE s.agent_id=a.id
                    AND s.observed_status='starting') AS starting
         FROM workspace_members m JOIN agents a ON a.id=m.agent_id
         LEFT JOIN hosts h ON h.id=a.host_id WHERE m.workspace_id=?",
    )
    .bind(project.as_str())
    .fetch_all(&mut *conn)
    .await?;
    let mut members = HashMap::new();
    for row in rows {
        let agent_id = row.get::<String, _>("id");
        let host = row.get::<String, _>("host_id");
        let unavailable = row.get::<&str, _>("materialization_status") != "active"
            || row.get::<Option<i64>, _>("deletion_started_at").is_some()
            || row.get::<Option<&str>, _>("current_host").is_none()
            || row.get::<Option<i64>, _>("revoked_at").is_some();
        let transitioning = row
            .get::<Option<i64>, _>("runtime_transition_started_at")
            .is_some();
        let host_state = snapshot.hosts.as_ref().map(|hosts| hosts.get(&host));
        let ready = !unavailable
            && !transitioning
            && matches!(host_state, Some(Some(ProjectHostState::Ready)));
        let status = if unavailable || matches!(host_state, Some(None)) {
            ProjectAgentStatus::Unavailable
        } else if ready && !row.get::<bool, _>("starting") {
            ProjectAgentStatus::Idle
        } else {
            ProjectAgentStatus::Unknown
        };
        members.insert(
            agent_id.clone(),
            Member {
                agent: ProjectAgent {
                    agent_id,
                    agent_name: row.get("agent_name"),
                    status,
                },
                host,
                ready,
            },
        );
    }

    let mut runs = Vec::new();
    if !snapshot.runs.is_empty() && !members.is_empty() {
        let seats = sqlx::query(
            "SELECT s.agent_id, s.conversation_id, s.generation, s.claimed_by_daemon_instance_id
             FROM workspace_members m JOIN agents a ON a.id=m.agent_id
             JOIN agent_runtime_slots s ON s.agent_id=a.id
             WHERE m.workspace_id=? AND s.observed_status IN ('active','starting')
               AND s.claimed_by_daemon_instance_id IS NOT NULL
               AND ((a.session_scope='agent' AND s.conversation_id IS NULL)
                 OR (a.session_scope='conversation' AND s.conversation_id IS NOT NULL))",
        )
        .bind(project.as_str())
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|row| {
            (
                (
                    row.get::<String, _>("agent_id"),
                    row.get::<Option<String>, _>("conversation_id"),
                ),
                (
                    row.get::<i64, _>("generation"),
                    row.get::<String, _>("claimed_by_daemon_instance_id"),
                ),
            )
        })
        .collect::<HashMap<_, _>>();
        let visible = sqlx::query(scoped!(
            "SELECT p.channel_id, p.channel_title, p.agent_id FROM participants p
             JOIN workspace_members m ON m.workspace_id=?2 AND m.agent_id=p.agent_id
             WHERE p.joined"
        ))
        .bind(viewer.as_str())
        .bind(project.as_str())
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|row| {
            (
                (
                    row.get::<String, _>("agent_id"),
                    row.get::<String, _>("channel_id"),
                ),
                row.get::<String, _>("channel_title"),
            )
        })
        .collect::<HashMap<_, _>>();
        for candidate in snapshot.runs {
            let principal = candidate.admission.principal();
            let agent_id = principal.agent().as_str();
            let Some(member) = members.get_mut(agent_id) else {
                continue;
            };
            if !member.ready || candidate.admission.host_id() != member.host {
                continue;
            }
            let origin = principal.source().map(|channel| channel.as_str());
            if origin.is_some_and(|channel| channel != candidate.conversation) {
                continue;
            }
            let Some((generation, daemon)) =
                seats.get(&(agent_id.to_owned(), origin.map(str::to_owned)))
            else {
                continue;
            };
            if *generation != principal.custody().generation().as_i64()
                || daemon != principal.custody().daemon_instance().as_str()
            {
                continue;
            }
            // Prove global busy from the current slot, then reduce any activity
            // outside the viewer's joined project channels to the status alone.
            member.agent.status = ProjectAgentStatus::Running;
            let channel_title = visible.get(&(agent_id.to_owned(), candidate.conversation.clone()));
            let task = match channel_title {
                None => {
                    current_private_task(
                        conn,
                        viewer,
                        project,
                        &candidate.conversation,
                        agent_id,
                        *generation,
                    )
                    .await?
                }
                Some(_) => None,
            };
            if channel_title.is_some() || task.is_some() {
                runs.push((
                    ProjectRun {
                        agent_id: agent_id.to_owned(),
                        channel_id: candidate.conversation,
                        channel_title: channel_title.cloned().unwrap_or_default(),
                        status: candidate.status,
                        tool: None,
                        subject: None,
                        started_at: candidate.started_at,
                        source_kind: task.as_ref().map(|_| ProjectWorkSource::DirectPair),
                        task,
                    },
                    *generation,
                ));
            }
        }
    }
    runs.sort_by(|(a, _), (b, _)| {
        b.started_at
            .cmp(&a.started_at)
            .then_with(|| a.channel_id.cmp(&b.channel_id))
            .then_with(|| a.agent_id.cmp(&b.agent_id))
    });
    let mut agents = members
        .into_values()
        .map(|member| member.agent)
        .collect::<Vec<_>>();
    agents.sort_by(|a, b| {
        a.agent_name
            .cmp(&b.agent_name)
            .then_with(|| a.agent_id.cmp(&b.agent_id))
    });
    Ok((agents, runs))
}

async fn current_private_task(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    conversation: &str,
    agent: &str,
    generation: i64,
) -> Result<Option<ProjectWorkTask>, sqlx::Error> {
    let row = sqlx::query(scoped!(
        "SELECT t.id,t.task_number,t.title
         FROM visible_dm_pairs p JOIN conversation_events receipt ON receipt.id=(
           SELECT e.id FROM conversation_events e WHERE e.conversation_id=p.channel_id
             AND e.agent_id=p.agent_id AND e.runtime_generation=?5
             AND e.kind IN ('message_received','turn_end')
           ORDER BY e.id DESC LIMIT 1
         )
         JOIN task_message_requests r ON r.message_id=receipt.task_message_id AND r.agent_id=p.agent_id
         JOIN messages m ON m.id=r.message_id AND m.conversation_id=p.channel_id AND m.from_user_id=?1
         JOIN project_tasks t ON t.id=r.task_id
         WHERE p.channel_id=?3 AND p.agent_id=?4 AND receipt.kind='message_received'"
    ))
    .bind(viewer.as_str())
    .bind(project.as_str())
    .bind(conversation)
    .bind(agent)
    .bind(generation)
    .fetch_optional(conn)
    .await?;
    Ok(row.map(|r| ProjectWorkTask {
        id: r.get("id"),
        number: r.get("task_number"),
        title: r.get("title"),
    }))
}
