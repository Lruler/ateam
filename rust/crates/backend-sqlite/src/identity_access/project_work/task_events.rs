use futures_util::TryStreamExt;
use serde_json::Value;
use silverhand_backend_core::{
    foundation::identity::{UserId, WorkspaceId},
    identity_access::project_work::{ProjectTaskEvent, ProjectTaskEventKind, ProjectTaskHandoff},
};
use sqlx::{Row, SqliteConnection};

const TASK_HISTORY_LIMIT: usize = 60;

pub(super) async fn recent_tasks(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    since: i64,
) -> Result<(Vec<ProjectTaskEvent>, bool), sqlx::Error> {
    // The task writers atomically append a structured system message to the
    // owning channel. Read the event's snapshot so reassignment and renames do
    // not rewrite who owned the task or its title at the time.
    const SQL: &str = scoped!(
        ", task_events AS (
           SELECT m.id, m.conversation_id AS channel_id, c.title AS channel_title, m.seq,
                  m.thread_root_id, m.created_at, CASE WHEN json_valid(m.metadata) THEN m.metadata END AS event
           FROM channels c JOIN messages m ON m.conversation_id=c.id
           WHERE c.joined AND m.from_kind='system' AND m.cc_source_message_id IS NULL
             AND m.created_at>=?3
         )
         SELECT e.*, previous.id AS prior_id, previous.metadata AS prior_event,
                prior_agent.id IS NOT NULL AS prior_agent_exists
         FROM task_events e JOIN tasks t
           ON t.id=json_extract(e.event,'$.task_id') AND t.conversation_id=e.channel_id
         LEFT JOIN messages previous ON previous.id=CASE
           WHEN ((json_extract(e.event,'$.subtype')='task_claim'
                 AND json_extract(e.event,'$.actor.kind')='user') OR json_extract(e.event,'$.subtype')='task_assign')
             OR (json_extract(e.event,'$.subtype')='task_status'
                 AND json_extract(e.event,'$.task_status') IN ('todo','in_progress'))
           THEN (
             SELECT m.id FROM messages m
             WHERE m.conversation_id=e.channel_id AND m.seq<e.seq
               AND m.from_kind='system' AND m.cc_source_message_id IS NULL
               AND json_extract(CASE WHEN json_valid(m.metadata) THEN m.metadata END,'$.task_id')=t.id
               AND json_extract(CASE WHEN json_valid(m.metadata) THEN m.metadata END,'$.subtype')
                   IN ('task_create','task_claim','task_assign','task_unclaim','task_status','task_edit')
             ORDER BY m.seq DESC LIMIT 1
           ) END
         LEFT JOIN agents prior_agent ON prior_agent.id=json_extract(previous.metadata,'$.task_assignee.id')
         WHERE t.workspace_id=?2 AND json_extract(e.event,'$.subtype')
           IN ('task_create','task_claim','task_assign','task_status')
           AND (json_extract(e.event,'$.actor.kind')='agent'
                OR json_extract(e.event,'$.task_assignee.type')='agent')
         ORDER BY e.created_at DESC,e.seq DESC,e.id DESC"
    );
    let mut rows = sqlx::query(SQL)
        .bind(viewer.as_str())
        .bind(project.as_str())
        .bind(since)
        .fetch(conn);
    let mut events = Vec::new();
    while let Some(row) = rows.try_next().await? {
        let Ok(event) = serde_json::from_str::<Value>(row.get("event")) else {
            continue;
        };
        let prior: Option<Value> = row
            .get::<Option<&str>, _>("prior_event")
            .and_then(|raw| serde_json::from_str(raw).ok());
        let prior_status = prior
            .as_ref()
            .and_then(|event| event["task_status"].as_str());
        let Some((mut kind, agent, actor_kind)) = task_snapshot(&event, prior_status) else {
            continue;
        };
        let (Some(task_id), Some(number), Some(title), Some(agent_id)) = (
            event["task_id"].as_str(),
            event["task_number"].as_i64(),
            event["task_title"].as_str(),
            event[agent]["id"].as_str(),
        ) else {
            continue;
        };
        if task_id.is_empty() || title.is_empty() || agent_id.is_empty() || number <= 0 {
            continue;
        }
        let mut handoff = None;
        if matches!(
            kind,
            ProjectTaskEventKind::TaskClaimed | ProjectTaskEventKind::TaskAssigned
        ) && (actor_kind == Some("user") || event["subtype"] == "task_assign")
        {
            // Fresh dispatch records its pre-write owner even if a deletion
            // silently cleared a previous assignee via foreign-key cascade.
            // For older events, a deleted Agent makes that distinction unknown.
            let before = event.get("task_previous_agent").or_else(|| {
                row.get::<bool, _>("prior_agent_exists")
                    .then(|| prior.as_ref()?.get("task_assignee"))
                    .flatten()
            });
            if let Some(previous) = before.filter(|value| value["type"] == "agent")
                && let Some(previous_id) = previous["id"].as_str().filter(|id| !id.is_empty())
            {
                if previous_id != agent_id {
                    let from_event_id = prior
                        .as_ref()
                        .filter(|prior| prior["task_assignee"]["id"].as_str() == Some(previous_id))
                        .and_then(|prior| {
                            task_snapshot(prior, None).map(|(_, source, _)| &prior[source])
                        })
                        .filter(|source| source["id"].as_str() == Some(previous_id))
                        .and_then(|_| row.get("prior_id"));
                    kind = ProjectTaskEventKind::TaskHandoff;
                    handoff = Some(ProjectTaskHandoff {
                        from_agent_id: previous_id.to_owned(),
                        from_agent_name: agent_name(previous, previous_id).to_owned(),
                        from_event_id,
                    });
                } else if prior_status == event["task_status"].as_str() {
                    continue;
                } else if prior_status == Some("todo")
                    && event["task_status"].as_str() == Some("in_progress")
                {
                    kind = ProjectTaskEventKind::TaskStarted;
                }
            }
        }
        if events.len() == TASK_HISTORY_LIMIT {
            return Ok((events, true));
        }
        events.push(ProjectTaskEvent {
            id: row.get("id"),
            thread_root_id: row.get("thread_root_id"),
            task_id: task_id.to_owned(),
            number,
            title: title.to_owned(),
            agent_id: agent_id.to_owned(),
            agent_name: agent_name(&event[agent], agent_id).to_owned(),
            channel_id: row.get("channel_id"),
            channel_title: row.get("channel_title"),
            at: row.get("created_at"),
            kind,
            turn_id: None,
            handoff,
            actor_kind,
            actor_name: actor_kind.and_then(|_| event["actor"]["name"].as_str().map(str::to_owned)),
        });
    }
    Ok((events, false))
}

fn agent_name<'a>(record: &'a Value, fallback: &'a str) -> &'a str {
    record["name"]
        .as_str()
        .filter(|name| !name.is_empty())
        .unwrap_or(fallback)
}

/// Classify from persisted structured evidence only. A human can close a task
/// without completing it, and only a known terminal predecessor proves reopen.
fn task_snapshot(
    event: &Value,
    prior: Option<&str>,
) -> Option<(ProjectTaskEventKind, &'static str, Option<&'static str>)> {
    use ProjectTaskEventKind::*;
    let subtype = event["subtype"].as_str()?;
    let status = event["task_status"].as_str()?;
    let kind = match (subtype, status) {
        ("task_create", _) => TaskCreated,
        ("task_claim", _) => TaskClaimed,
        ("task_assign", _) => TaskAssigned,
        ("task_status", "done") => TaskCompleted,
        ("task_status", "closed") => TaskClosed,
        ("task_status", "in_review") => TaskInReview,
        ("task_status", "todo" | "in_progress") if matches!(prior, Some("done" | "closed")) => {
            TaskReopened
        }
        ("task_status", "in_progress") => TaskStarted,
        _ => return None,
    };
    let actor_kind = match event["actor"]["kind"].as_str() {
        Some("agent") => Some("agent"),
        Some("user") => Some("user"),
        _ => None,
    };
    let assigned_agent = event["task_assignee"]["type"].as_str() == Some("agent");
    if subtype == "task_assign" && !assigned_agent {
        return None;
    }
    let agent = if kind == TaskCreated && actor_kind == Some("agent") {
        "actor"
    } else if assigned_agent {
        "task_assignee"
    } else if actor_kind == Some("agent") {
        "actor"
    } else {
        return None;
    };
    Some((kind, agent, actor_kind))
}

#[cfg(test)]
mod assignment_snapshot_tests {
    #[test]
    fn assigning_a_human_does_not_claim_work_for_the_agent_actor() {
        let event = serde_json::json!({"subtype":"task_assign","task_status":"todo","actor":{"kind":"agent","id":"a"},"task_assignee":{"type":"user","id":"u"}});
        assert!(super::task_snapshot(&event, None).is_none());
    }
}
