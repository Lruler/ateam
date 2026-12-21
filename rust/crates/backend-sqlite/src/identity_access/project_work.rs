use super::project::SqliteProjects;
use futures_util::TryStreamExt;
use serde_json::Value;
use ateam_backend_core::{
    conversation_messaging::messaging::collaboration::conversation_agent_activity::ACTIVITY_RETENTION_MS,
    conversation_messaging::messaging::task::TaskId,
    foundation::{
        identity::{UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
    identity_access::{project::ProjectError, project_work::*},
};
use sqlx::{Row, SqliteConnection};
use std::collections::{HashMap, HashSet, VecDeque};

mod commit;
use commit::{CommitSubject, commit_subject};

const CHANGE_LIMIT: usize = 20;
macro_rules! scoped {
    ($sql:literal) => {
        concat!(
            include_str!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/src/identity_access/project_work_scope.sql"
            )),
            $sql
        )
    };
}

mod manual;
mod source_message;
mod task_command;
mod task_events;
mod team;
mod turn;

mod delivery_history;

impl ProjectWorkStore for SqliteProjects {
    async fn accept_lead_delivery(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        request: deliveries::AcceptLeadDelivery,
        now: i64,
    ) -> Result<(), ProjectError> {
        delivery_history::accept(self, viewer, project, request, now).await
    }

    async fn deliveries(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        query: deliveries::DeliveryQuery,
        now: i64,
    ) -> Result<deliveries::ProjectDeliveries, ProjectError> {
        delivery_history::read(self, viewer, project, query, now).await
    }

    async fn work(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        snapshot: ProjectRuntimeSnapshot,
        now: i64,
    ) -> Result<ProjectWork, ProjectError> {
        let mut tx = self.pool.begin().await.map_err(failure)?;
        let admitted:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM workspace_users u JOIN workspaces w ON w.id=u.workspace_id WHERE u.user_id=? AND w.id=? AND w.owner_agent_id IS NULL)")
            .bind(viewer.as_str()).bind(project.as_str()).fetch_one(&mut *tx).await.map_err(failure)?;
        if !admitted {
            return Err(ProjectError::NotFound);
        }
        let (agents, mut turns) = team::current_team(&mut tx, viewer, project, snapshot)
            .await
            .map_err(failure)?;
        // The task board admits joined channels only, even when a public channel is discoverable.
        let rows = sqlx::query(scoped!(
            ", open_tasks AS (
              SELECT t.id,t.task_number,t.title,t.status,t.assignee_agent_id,c.id AS channel_id,c.title AS channel_title,
                COUNT(*) OVER (PARTITION BY t.assignee_agent_id) AS open_count,
                ROW_NUMBER() OVER (PARTITION BY t.assignee_agent_id,t.status ORDER BY t.task_number DESC) AS stage_rank
              FROM tasks t JOIN channels c ON c.id=t.conversation_id AND c.joined
              JOIN workspace_members m ON m.workspace_id=?2 AND m.agent_id=t.assignee_agent_id
              WHERE t.workspace_id=?2 AND t.status IN ('in_progress','in_review','todo')
            ) SELECT * FROM open_tasks WHERE status='in_progress' OR stage_rank<=3
              ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END, task_number DESC"
        ))
        .bind(viewer.as_str())
        .bind(project.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(failure)?;
        let assignments = rows
            .iter()
            .map(|r| ProjectAssignment {
                status: r.get("status"),
                open_count: r.get("open_count"),
                id: r.get("id"),
                number: r.get("task_number"),
                title: r.get("title"),
                agent_id: r.get("assignee_agent_id"),
                channel_id: r.get("channel_id"),
                channel_title: r.get("channel_title"),
            })
            .collect();
        let since = now.saturating_sub(ACTIVITY_RETENTION_MS);
        let (mut task_events, has_more_tasks) =
            task_events::recent_tasks(&mut tx, viewer, project, since)
                .await
                .map_err(failure)?;
        let recent = recent_work(
            &mut tx,
            viewer,
            project,
            since,
            &mut turns,
            &mut task_events,
            None,
        )
        .await
        .map_err(failure)?;
        tx.commit().await.map_err(failure)?;
        Ok(ProjectWork {
            runs: turns.into_iter().map(|(run, _)| run).collect(),
            agents,
            assignments,
            task_events,
            changes: recent.changes,
            commits: recent.commits,
            has_more_changes: recent.has_more || has_more_tasks,
        })
    }

    async fn dm_evidence(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        task: &TaskId,
        now: i64,
    ) -> Result<ProjectDmEvidence, ProjectError> {
        manual::read(self, viewer, project, task, now).await
    }

    async fn link_dm_evidence(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        task: &TaskId,
        evidence: LinkProjectDmEvidence,
        now: i64,
    ) -> Result<(), ProjectError> {
        manual::link(self, viewer, project, task, evidence, now).await
    }
}

async fn read_dm_evidence(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    task: &TaskId,
    now: i64,
) -> Result<ProjectDmEvidence, ProjectError> {
    let Some(pair) = manual::task_pair(conn, viewer, project, task).await? else {
        return Ok(ProjectDmEvidence::default());
    };
    let work = recent_work(
        conn,
        viewer,
        project,
        now.saturating_sub(ACTIVITY_RETENTION_MS),
        &mut [],
        &mut [],
        Some((&pair, task.as_str())),
    )
    .await
    .map_err(failure)?;
    Ok(ProjectDmEvidence {
        changes: work.changes,
        commits: work.commits,
    })
}

fn failure(e: sqlx::Error) -> ProjectError {
    ProjectError::Storage(PersistenceFailure::from_source(e))
}

struct ToolCall {
    event: i64,
    operation: i64,
    turn_start: Option<i64>,
    at: i64,
    name: String,
    subject: Option<String>,
    files: Vec<ChangedFile>,
    commit: Option<CommitSubject>,
    task: Option<task_command::TaskCommand>,
}

#[derive(sqlx::FromRow)]
struct EvidenceAssociation {
    evidence_id: String,
    task_id: String,
    task_number: i64,
    task_title: String,
    fingerprint: String,
}

impl EvidenceAssociation {
    fn task(&self) -> ProjectWorkTask {
        ProjectWorkTask {
            id: self.task_id.clone(),
            number: self.task_number,
            title: self.task_title.clone(),
        }
    }
}
#[derive(Default)]
struct ToolStream {
    turn_start: Option<i64>,
    pending: HashMap<String, VecDeque<ToolCall>>,
    // Older file_change events can share a call ID. Current Codex sends one
    // call ID per file, with the native patch item's ID as their common prefix.
    batch: Option<(String, i64)>,
    codex_patches: HashMap<String, i64>,
    ambiguous: HashSet<String>,
}

fn codex_patch_item(call_id: &str) -> Option<(&str, usize)> {
    let (item, ordinal) = call_id.rsplit_once(":file:")?;
    (!item.is_empty()).then_some((item, ordinal.parse().ok()?))
}

struct RecentWork {
    changes: Vec<ProjectChange>,
    commits: Vec<ProjectCommit>,
    has_more: bool,
}

async fn manual_associations(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    manual_scope: Option<(&str, &str)>,
) -> Result<HashMap<String, EvidenceAssociation>, sqlx::Error> {
    let associations = sqlx::query_as::<_, EvidenceAssociation>(scoped!(
        "SELECT l.evidence_id,l.task_id,t.task_number,t.title AS task_title,l.fingerprint
         FROM task_dm_evidence_links l JOIN tasks t ON t.id=l.task_id
         JOIN visible_dm_pairs p ON p.channel_id=l.conversation_id
         WHERE (?3 IS NULL AND l.task_id IN (SELECT id FROM project_tasks)) OR l.conversation_id=?3"
    ))
    .bind(viewer.as_str())
    .bind(project.as_str())
    .bind(manual_scope.map(|(pair, _)| pair))
    .fetch_all(conn)
    .await?;
    Ok(associations
        .into_iter()
        .map(|link| (link.evidence_id.clone(), link))
        .collect())
}

fn include_evidence(
    direct: bool,
    auto: bool,
    linked: Option<&EvidenceAssociation>,
    verified: Option<&EvidenceAssociation>,
    manual_scope: Option<(&str, &str)>,
) -> bool {
    match manual_scope {
        None => !direct || auto || verified.is_some(),
        Some((_, task)) => linked.is_none_or(|link| link.task_id == task),
    }
}

async fn recent_work(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    since: i64,
    turns: &mut [(ProjectRun, i64)],
    task_events: &mut [ProjectTaskEvent],
    manual_scope: Option<(&str, &str)>,
) -> Result<RecentWork, sqlx::Error> {
    const EVENTS: &str = scoped!("
        , work_sources AS (
            SELECT channel_id,channel_title,joined,agent_id,0 AS is_direct
            FROM participants WHERE ?4 IS NULL
            UNION ALL
            SELECT channel_id,channel_title,1,agent_id,1 FROM visible_dm_pairs
            WHERE channel_id=?4 OR (?4 IS NULL AND channel_id IN (SELECT channel_id FROM linked_dm_pairs))
        )
        SELECT e.id,e.kind,e.runtime_generation,e.created_at,p.channel_id,p.channel_title,p.agent_id,a.runtime,
        p.is_direct,e.task_message_id,t.id AS task_id,t.task_number,t.title AS task_title,
        coalesce(nullif(a.display_name,''),a.name) AS agent_name,
        CASE WHEN json_type(e.payload,'$.tool_call_id')='text' THEN json_extract(e.payload,'$.tool_call_id') END AS call_id,
        CASE WHEN json_type(e.payload,'$.name')='text' THEN json_extract(e.payload,'$.name') END AS tool,
        CASE WHEN json_type(e.payload,'$.outcome')='text' THEN json_extract(e.payload,'$.outcome') END AS outcome,
        CASE WHEN e.kind='tool_call' AND json_type(e.payload,'$.input') IN ('object','text') AND lower(json_extract(e.payload,'$.name')) IN
          ('edit','multiedit','write','edit_file','write_file','notebookedit','file_change','apply_patch')
          THEN json_extract(e.payload,'$.input') END AS file_input,
        CASE WHEN p.joined AND e.kind='tool_call' AND lower(json_extract(e.payload,'$.name')) IN ('bash','shell')
          AND json_type(e.payload,'$.input.command')='text' THEN json_extract(e.payload,'$.input.command') END AS command,
        substr(coalesce(json_extract(e.payload,'$.input.file_path'),json_extract(e.payload,'$.input.path'),
                        json_extract(e.payload,'$.input.description')),1,240) AS subject
        FROM work_sources p JOIN agents a ON a.id=p.agent_id
        JOIN conversation_events e ON e.conversation_id=p.channel_id AND e.agent_id=p.agent_id
        LEFT JOIN task_message_requests r ON p.is_direct AND r.message_id=e.task_message_id AND r.agent_id=e.agent_id
        LEFT JOIN messages src ON src.id=r.message_id AND src.conversation_id=p.channel_id AND src.from_user_id=?1
        LEFT JOIN project_tasks t ON t.id=r.task_id AND src.id IS NOT NULL
        WHERE e.created_at>=?3 AND e.kind IN ('session_init','turn_end','tool_call','tool_output')
        ORDER BY e.id");
    let associations = manual_associations(conn, viewer, project, manual_scope).await?;
    let mut changes: Vec<(ProjectChange, Option<turn::Candidate>)> = Vec::new();
    let mut commits: Vec<(ProjectCommit, Option<turn::Candidate>)> = Vec::new();
    let task_context = task_command::TaskContext::new(conn, project, task_events).await?;
    let mut task_turns = HashMap::new();
    let mut streams = HashMap::<(String, String, Option<i64>, Option<String>), ToolStream>::new();
    {
        let mut rows = sqlx::query(EVENTS)
            .bind(viewer.as_str())
            .bind(project.as_str())
            .bind(since)
            .bind(manual_scope.map(|(pair, _)| pair))
            .fetch(&mut *conn);
        while let Some(row) = rows.try_next().await? {
            let scope = (
                row.get::<String, _>("channel_id"),
                row.get::<String, _>("agent_id"),
                row.get::<Option<i64>, _>("runtime_generation"),
                row.get::<Option<String>, _>("task_message_id"),
            );
            let direct = row.get::<bool, _>("is_direct");
            let kind: &str = row.get("kind");
            if matches!(kind, "session_init" | "turn_end") {
                // A session start or the preceding turn's end is a durable
                // boundary for both active and already completed edits.
                let turn_start = scope.2.map(|_| row.get("id"));
                streams.retain(|(channel, agent, generation, request), _| {
                    channel != &scope.0
                        || agent != &scope.1
                        || generation != &scope.2
                        || (scope.3.is_some() && request != &scope.3)
                });
                streams.insert(
                    (scope.0, scope.1, scope.2, None),
                    ToolStream {
                        turn_start,
                        ..ToolStream::default()
                    },
                );
                continue;
            }
            let Some(id) = row
                .get::<Option<&str>, _>("call_id")
                .filter(|id| !id.is_empty())
            else {
                continue;
            };
            let stream = streams.entry(scope.clone()).or_default();
            if stream.ambiguous.contains(id) {
                continue;
            }
            let tool = row.get::<Option<&str>, _>("tool").unwrap_or("");
            if kind == "tool_call" {
                let files = row
                    .get::<Option<&str>, _>("file_input")
                    .map(|raw| {
                        let value = serde_json::from_str::<Value>(raw)
                            .unwrap_or_else(|_| Value::String(raw.to_owned()));
                        files_changed(&tool.to_lowercase(), &value)
                    })
                    .unwrap_or_default();
                let batch = stream.batch.as_ref().and_then(|(key, operation)| {
                    (tool == "file_change" && key == id).then_some(*operation)
                });
                let queue = stream.pending.entry(id.to_owned()).or_default();
                if !queue.is_empty() && batch.is_none() {
                    // Overlapping reused IDs are ambiguous. Discard both until a new turn.
                    queue.clear();
                    stream.ambiguous.insert(id.to_owned());
                    stream.batch = None;
                    continue;
                }
                let event = row.get("id");
                let turn_start = stream.turn_start;
                let operation = if tool == "file_change"
                    && row.get::<&str, _>("runtime") == "codex"
                    && let Some((item, ordinal)) = codex_patch_item(id)
                {
                    let anchor = stream.codex_patches.entry(item.to_owned()).or_insert(event);
                    // The first file starts a new operation even if the provider reuses its ID.
                    if ordinal == 0 {
                        *anchor = event;
                    }
                    *anchor
                } else {
                    batch.unwrap_or(event)
                };
                let command = row.get::<Option<&str>, _>("command");
                queue.push_back(ToolCall {
                    event,
                    operation,
                    turn_start,
                    at: row.get("created_at"),
                    name: tool.to_owned(),
                    subject: row.get("subject"),
                    files,
                    commit: command.and_then(commit_subject),
                    task: command
                        .filter(|_| task_context.has_actor(&scope.0, &scope.1))
                        .and_then(task_command::parse),
                });
                stream.batch = (tool == "file_change").then(|| (id.to_owned(), operation));
                continue;
            }
            stream.batch = None;
            let Some(queue) = stream.pending.get_mut(id) else {
                continue;
            };
            let Some(call) = queue.pop_front() else {
                continue;
            };
            if queue.is_empty() {
                stream.pending.remove(id);
            }
            let outcome = row.get::<Option<&str>, _>("outcome");
            if !tool.is_empty() && !tool.eq_ignore_ascii_case(&call.name) {
                continue;
            }
            if outcome != Some("success") {
                continue;
            }
            let at = row.get("created_at");
            let candidate = call.turn_start.map(|start| turn::Candidate {
                start,
                output: row.get("id"),
            });
            if let (Some(candidate), Some(command)) = (candidate, call.task) {
                task_context.observe(
                    command,
                    &scope.0,
                    &scope.1,
                    call.at,
                    at,
                    candidate,
                    &mut task_turns,
                );
            }
            let auto = row
                .get::<Option<String>, _>("task_id")
                .map(|id| ProjectWorkTask {
                    id,
                    number: row.get("task_number"),
                    title: row.get("task_title"),
                });
            let origin = auto.as_ref().and(scope.3.as_ref());
            if direct
                && (manual_scope.is_some() && scope.3.is_some()
                    || manual_scope.is_none() && scope.3.is_some() && auto.is_none())
            {
                continue;
            }
            if let Some(commit) = call.commit {
                let mut value = ProjectCommit {
                    id: format!("commit-{}", call.event),
                    agent_id: scope.1.clone(),
                    agent_name: row.get("agent_name"),
                    channel_id: scope.0.clone(),
                    channel_title: row.get("channel_title"),
                    at,
                    title: commit.title,
                    repository: commit.repository,
                    turn_id: origin.map(|id| format!("task-message-{id}")),
                    source_message: origin.map(|id| ProjectSourceMessage {
                        message_id: id.clone(),
                        thread_root_id: None,
                    }),
                    source_kind: direct.then_some(ProjectWorkSource::DirectPair),
                    task: auto.clone(),
                };
                let linked = associations.get(&value.id);
                let verified =
                    linked.filter(|link| link.fingerprint == manual::fingerprint_commit(&value));
                if !include_evidence(direct, auto.is_some(), linked, verified, manual_scope) {
                    continue;
                }
                if let Some(link) = verified {
                    value.task = Some(link.task());
                }
                let index = commits.partition_point(|(old, _)| old.at > at);
                if index <= CHANGE_LIMIT {
                    commits.insert(index, (value, candidate));
                    commits.truncate(CHANGE_LIMIT + 1);
                }
            }
            for (i, file) in call.files.into_iter().enumerate() {
                if is_agent_profile(&file.path, &scope.1) {
                    continue;
                }
                if matches!(file.kind, ProjectChangeKind::Edit)
                    && !file.truncated
                    && file.patch.is_none()
                    && matches!((&file.before, &file.after), (Some(before), Some(after)) if before == after)
                {
                    continue;
                }
                let mut change = ProjectChange {
                    started_at: call.at,
                    id: format!("event-{}-{i}", call.event),
                    operation_id: Some(format!("operation-{}", call.operation)),
                    turn_id: origin.map(|id| format!("task-message-{id}")),
                    attachment_id: None,
                    attachment_revision: None,
                    source_message: origin.map(|id| ProjectSourceMessage {
                        message_id: id.clone(),
                        thread_root_id: None,
                    }),
                    source_kind: direct.then_some(ProjectWorkSource::DirectPair),
                    task: auto.clone(),
                    agent_id: scope.1.clone(),
                    agent_name: row.get("agent_name"),
                    channel_id: scope.0.clone(),
                    channel_title: row.get("channel_title"),
                    at: row.get("created_at"),
                    kind: file.kind,
                    path: file.path,
                    patch: file.patch,
                    truncated: file.truncated,
                    before: file.before,
                    after: file.after,
                };
                let linked = associations.get(&change.id);
                let verified =
                    linked.filter(|link| link.fingerprint == manual::fingerprint_change(&change));
                if !include_evidence(direct, auto.is_some(), linked, verified, manual_scope) {
                    continue;
                }
                if let Some(link) = verified {
                    change.task = Some(link.task());
                }
                let index = changes.partition_point(|(old, _)| old.at > change.at);
                // Keep one extra row to tell the UI when the window is incomplete.
                if index <= CHANGE_LIMIT {
                    changes.insert(index, (change, candidate));
                    changes.truncate(CHANGE_LIMIT + 1);
                }
            }
        }
    }
    for (run, generation) in turns {
        if run.status != ProjectRunStatus::ToolRunning {
            continue;
        }
        // A private live run has a verified task label. Its provider may
        // have already moved on before the active tool is persisted.
        if run.source_kind.is_some() {
            continue;
        }
        if let Some(stream) = streams.get(&(
            run.channel_id.clone(),
            run.agent_id.clone(),
            Some(*generation),
            None,
        )) {
            let mut calls = stream
                .pending
                .values()
                .flatten()
                .filter(|call| call.at >= run.started_at);
            if let Some(call) = calls.next()
                && stream.ambiguous.is_empty()
                && calls.next().is_none()
            {
                run.tool = Some(call.name.clone());
                run.subject = call.subject.clone();
            }
        }
    }
    // An unattached upload can be private to channel members. Never widen the
    // attachment permission by displaying its filename to a public previewer.
    let uploads=sqlx::query(scoped!("SELECT f.id AS id,f.filename,f.created_at AS created_at,c.id AS channel_id,c.title,a.id AS agent_id,coalesce(nullif(a.display_name,''),a.name) AS agent_name,0 AS is_direct,f.content_revision
        FROM channels c JOIN attachments f ON f.channel_id=c.id JOIN agents a ON a.id=f.created_by_id
        WHERE ?4 IS NULL AND c.joined AND f.created_by_kind='agent' AND f.created_at>=?3
        UNION ALL
        SELECT f.id,f.filename,f.created_at,p.channel_id,p.channel_title,a.id,coalesce(nullif(a.display_name,''),a.name),1,f.content_revision
        FROM visible_dm_pairs p JOIN attachments f ON f.channel_id=p.channel_id AND f.created_by_id=p.agent_id JOIN agents a ON a.id=p.agent_id
        LEFT JOIN task_dm_evidence_links l ON l.attachment_id=f.id
        WHERE f.created_by_kind='agent' AND f.created_at>=?3 AND
          ((?4 IS NOT NULL AND p.channel_id=?4 AND (l.task_id IS NULL OR l.task_id=?5))
           OR (?4 IS NULL AND l.task_id IN (SELECT id FROM project_tasks)))
        ORDER BY created_at DESC,id DESC LIMIT ?6"))
        .bind(viewer.as_str()).bind(project.as_str()).bind(since)
        .bind(manual_scope.map(|(pair, _)| pair)).bind(manual_scope.map(|(_, task)| task))
        .bind((CHANGE_LIMIT + 1) as i64).fetch_all(&mut *conn).await?;
    for r in uploads {
        let attachment_id: String = r.get("id");
        let direct = r.get::<bool, _>("is_direct");
        let mut change = ProjectChange {
            started_at: r.get("created_at"),
            id: format!("attachment-{attachment_id}"),
            operation_id: None,
            turn_id: None,
            attachment_id: Some(attachment_id),
            attachment_revision: Some(r.get("content_revision")),
            source_message: None,
            source_kind: direct.then_some(ProjectWorkSource::DirectPair),
            task: None,
            agent_id: r.get("agent_id"),
            agent_name: r.get("agent_name"),
            channel_id: r.get("channel_id"),
            channel_title: r.get("title"),
            at: r.get("created_at"),
            kind: ProjectChangeKind::Upload,
            path: r.get("filename"),
            patch: None,
            truncated: false,
            before: None,
            after: None,
        };
        let linked = associations.get(&change.id);
        let verified =
            linked.filter(|link| link.fingerprint == manual::fingerprint_change(&change));
        if include_evidence(direct, false, linked, verified, manual_scope) {
            change.task = verified.map(EvidenceAssociation::task);
            changes.push((change, None));
        }
    }
    changes.sort_by(|(a, _), (b, _)| b.at.cmp(&a.at));
    let has_more = changes.len() > CHANGE_LIMIT || commits.len() > CHANGE_LIMIT;
    changes.truncate(CHANGE_LIMIT);
    commits.truncate(CHANGE_LIMIT);
    let candidates = changes
        .iter()
        .filter_map(|(_, candidate)| *candidate)
        .chain(commits.iter().filter_map(|(_, candidate)| *candidate))
        .chain(task_turns.values().filter_map(|candidate| *candidate))
        .collect();
    let validated = turn::validate(conn, candidates).await?;
    let turn_id = |candidate: Option<turn::Candidate>| {
        candidate
            .filter(|candidate| validated.contains(&candidate.output))
            .map(|candidate| format!("turn-{}", candidate.start))
    };
    let mut changes: Vec<_> = changes
        .into_iter()
        .map(|(mut change, candidate)| {
            if change.turn_id.is_none() {
                change.turn_id = turn_id(candidate);
            }
            change
        })
        .collect();
    let mut commits: Vec<_> = commits
        .into_iter()
        .map(|(mut commit, candidate)| {
            if commit.turn_id.is_none() {
                commit.turn_id = turn_id(candidate);
            }
            commit
        })
        .collect();
    for (task, candidate) in task_turns {
        task_events[task].turn_id = turn_id(candidate);
    }
    source_message::attach(conn, viewer, project, &mut changes, &mut commits).await?;
    Ok(RecentWork {
        changes,
        commits,
        has_more,
    })
}

struct ChangedFile {
    patch: Option<String>,
    truncated: bool,
    kind: ProjectChangeKind,
    path: String,
    before: Option<String>,
    after: Option<String>,
}

fn is_agent_profile(path: &str, agent: &str) -> bool {
    let mut parts = path.rsplit(['/', '\\']);
    parts.next() == Some("system_prompt.md")
        && parts.next() == Some(agent)
        && parts.next() == Some("agents")
}

fn changed(kind: ProjectChangeKind, path: Option<&str>) -> Option<ChangedFile> {
    let path = path?.trim();
    if path.is_empty() {
        return None;
    }
    Some(ChangedFile {
        patch: None,
        truncated: false,
        kind,
        path: path.to_owned(),
        before: None,
        after: None,
    })
}
// Never trim indentation or manufacture missing context. The client labels
// tool excerpts separately from a patch provided by Git or the runtime.
fn excerpt(v: Option<&Value>, truncated: &mut bool) -> Option<String> {
    let text = v?.as_str()?;
    let mut chars = text.chars();
    let sample: String = chars.by_ref().take(8192).collect();
    *truncated |= chars.next().is_some();
    Some(sample)
}
fn append_patch_line(target: &mut String, line: &str, partial: &mut bool) {
    let left = 8192usize.saturating_sub(target.len());
    if left == 0 {
        *partial = true;
        return;
    }
    if line.len() < left {
        target.push_str(line);
        target.push('\n');
    } else {
        target.push_str(&line[..line.floor_char_boundary(left)]);
        *partial = true;
    }
}
fn files_changed(name: &str, input: &Value) -> Vec<ChangedFile> {
    use ProjectChangeKind as Kind;
    if name == "file_change" {
        let entries = input
            .get("changes")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(std::slice::from_ref(input));
        return entries
            .iter()
            .filter_map(|v| {
                let descriptor = v.get("kind").or_else(|| v.get("type"))?;
                let tag = descriptor
                    .as_str()
                    .or_else(|| descriptor.get("type")?.as_str())?;
                let mut file = changed(
                    match tag {
                        "add" | "create" => Kind::Add,
                        "delete" | "remove" => Kind::Delete,
                        "update" | "modify" | "edit" => Kind::Edit,
                        _ => return None,
                    },
                    v.get("path").and_then(Value::as_str),
                )?;
                if let Some(to) = descriptor
                    .get("move_path")
                    .or_else(|| descriptor.get("movePath"))
                    .and_then(Value::as_str)
                {
                    file.kind = Kind::Move;
                    file.after = Some(to.to_owned());
                }
                file.truncated = v.get("diff_truncated").and_then(Value::as_bool) == Some(true);
                file.patch = excerpt(
                    v.get("diff").or_else(|| v.get("patch")),
                    &mut file.truncated,
                );
                Some(file)
            })
            .collect();
    }
    if name == "apply_patch" {
        let text = input
            .as_str()
            .or_else(|| input.get("patch").and_then(Value::as_str))
            .or_else(|| input.get("patchText").and_then(Value::as_str))
            .unwrap_or("");
        let mut files: Vec<ChangedFile> = Vec::new();
        for line in text.lines() {
            if let Some((kind, path)) = [
                ("*** Add File: ", Kind::Add),
                ("*** Delete File: ", Kind::Delete),
                ("*** Update File: ", Kind::Edit),
            ]
            .into_iter()
            .find_map(|(prefix, kind)| line.strip_prefix(prefix).map(|p| (kind, p)))
            {
                if let Some(file) = changed(kind, Some(path)) {
                    files.push(file);
                }
                continue;
            }
            let Some(file) = files.last_mut() else {
                continue;
            };
            if let Some(to) = line.strip_prefix("*** Move to: ") {
                file.kind = Kind::Move;
                file.after = Some(to.to_owned());
                continue;
            }
            if line.starts_with("@@") {
                if file.before.is_some() || matches!(file.kind, Kind::Move) {
                    let next = changed(Kind::Edit, Some(&file.path)).unwrap();
                    files.push(next);
                }
                continue;
            }
            let Some((prefix, content)) = line.split_at_checked(1) else {
                continue;
            };
            if !matches!(prefix, " " | "+" | "-") || matches!(file.kind, Kind::Move | Kind::Delete)
            {
                continue;
            }
            // These are operation-relative fragments. Original line numbers are not present.
            let old = file.before.get_or_insert_with(String::new);
            let new = file.after.get_or_insert_with(String::new);
            if prefix != "+" {
                append_patch_line(old, content, &mut file.truncated);
            }
            if prefix != "-" {
                append_patch_line(new, content, &mut file.truncated);
            }
        }
        return files;
    }
    let path = ["file_path", "path", "notebook_path", "filePath"]
        .into_iter()
        .find_map(|k| input.get(k).and_then(Value::as_str));
    let kind = if matches!(name, "write" | "write_file") {
        Kind::Write
    } else {
        Kind::Edit
    };
    let entries = input
        .get("edits")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(std::slice::from_ref(input));
    entries
        .iter()
        .enumerate()
        .filter_map(|(i, edit)| {
            let mut file = changed(
                if i == 0 && matches!(kind, Kind::Write) {
                    Kind::Write
                } else {
                    Kind::Edit
                },
                path,
            )?;
            file.before = excerpt(
                edit.get("old_string").or_else(|| edit.get("oldText")),
                &mut file.truncated,
            );
            file.after = excerpt(
                edit.get("new_string")
                    .or_else(|| edit.get("newText"))
                    .or_else(|| edit.get("content")),
                &mut file.truncated,
            );
            Some(file)
        })
        .collect()
}

#[cfg(test)]
mod tests;
