use std::collections::{HashMap, HashSet};

use silverhand_backend_core::{
    foundation::identity::{UserId, WorkspaceId},
    identity_access::project_work::{ProjectChange, ProjectCommit, ProjectSourceMessage},
};
use sqlx::{Row, SqliteConnection};

fn change_event_id(change: &ProjectChange) -> Option<i64> {
    let (event, _) = change.id.strip_prefix("event-")?.split_once('-')?;
    event.parse().ok()
}

fn commit_event_id(commit: &ProjectCommit) -> Option<i64> {
    commit.id.strip_prefix("commit-")?.parse().ok()
}

pub(super) async fn attach(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    changes: &mut [ProjectChange],
    commits: &mut [ProjectCommit],
) -> Result<(), sqlx::Error> {
    let ids: HashSet<_> = changes
        .iter()
        .filter_map(change_event_id)
        .chain(commits.iter().filter_map(commit_event_id))
        .collect();
    if ids.is_empty() {
        return Ok(());
    }

    // Settlement writes the receipt and its inbox rows in one transaction,
    // using the same observed timestamp. Require a singleton receipt and inbox
    // on that exact coordinate. The result is input context, not an Agent reply.
    const SQL: &str = scoped!(
        ", source_participants AS (
            SELECT channel_id,agent_id FROM participants WHERE joined
            UNION ALL SELECT channel_id,agent_id FROM visible_dm_pairs
        ), calls AS (
            SELECT e.id,e.conversation_id,e.agent_id,e.runtime_generation,e.created_at,a.session_scope
            FROM json_each(?3) ids JOIN conversation_events e ON e.id=ids.value
            JOIN source_participants p ON p.channel_id=e.conversation_id AND p.agent_id=e.agent_id
            JOIN agents a ON a.id=e.agent_id
            WHERE e.kind='tool_call' AND e.runtime_generation IS NOT NULL
        ), turns AS (
            SELECT c.*,coalesce((
                SELECT b.id FROM conversation_events b
                WHERE b.conversation_id=c.conversation_id AND b.agent_id=c.agent_id AND b.id<c.id
                  AND (b.kind IN ('turn_end','message_stale') OR b.runtime_generation IS NOT c.runtime_generation)
                ORDER BY b.id DESC LIMIT 1
            ),0) AS boundary
            FROM calls c
        ), receipts AS (
            SELECT c.id AS call_id,min(r.id) AS receipt_id
            FROM turns c JOIN conversation_events r
              ON r.conversation_id=c.conversation_id AND r.agent_id=c.agent_id
             AND r.id>c.boundary AND r.id<c.id AND r.kind='message_received'
            GROUP BY c.id HAVING count(*)=1
        )
        SELECT c.id,m.id AS message_id,m.thread_root_id
        FROM turns c JOIN receipts x ON x.call_id=c.id
        JOIN conversation_events r ON r.id=x.receipt_id
        JOIN conversation_inboxes i ON i.conversation_id=c.conversation_id
          AND i.agent_id=c.agent_id AND i.delivered_at=r.created_at
        JOIN messages m ON m.id=i.message_id AND m.conversation_id=c.conversation_id
        WHERE r.created_at<=c.created_at AND i.failed_at IS NULL AND coalesce(i.delivery_kind,'turn')='turn'
          AND json_extract(CASE WHEN json_valid(r.payload) THEN r.payload END,'$.count')=1
          AND (SELECT count(*) FROM conversation_inboxes i2
               WHERE i2.conversation_id=c.conversation_id AND i2.agent_id=c.agent_id
                 AND i2.delivered_at=r.created_at)=1
          AND NOT EXISTS(
               SELECT 1 FROM conversation_events r2
               WHERE r2.conversation_id=c.conversation_id AND r2.agent_id=c.agent_id
                 AND r2.created_at=r.created_at AND r2.kind='message_received' AND r2.id<>r.id)
          AND NOT EXISTS(
               SELECT 1 FROM conversation_events w
               WHERE w.conversation_id=c.conversation_id AND w.agent_id=c.agent_id
                 AND w.id>c.boundary AND w.id<r.id
                 AND w.kind IN ('thinking','text','tool_call','tool_output'))
          AND NOT EXISTS(
               SELECT 1 FROM conversation_events init
               WHERE init.conversation_id=c.conversation_id AND init.agent_id=c.agent_id
                 AND init.id>r.id AND init.id<c.id AND init.kind='session_init'
                 AND EXISTS(
                     SELECT 1 FROM conversation_events prior
                     WHERE prior.conversation_id=c.conversation_id AND prior.agent_id=c.agent_id
                       AND prior.id>r.id AND prior.id<init.id
                       AND prior.kind IN ('session_init','thinking','text','tool_call','tool_output')))
          AND (c.session_scope<>'agent' OR NOT EXISTS(
               SELECT 1 FROM conversation_events other
               WHERE other.agent_id=c.agent_id AND other.conversation_id<>c.conversation_id
                 AND other.id>r.id AND other.id<c.id
                 AND other.runtime_generation=c.runtime_generation))"
    );
    let ids = serde_json::json!(ids).to_string();
    let rows = sqlx::query(SQL)
        .bind(viewer.as_str())
        .bind(project.as_str())
        .bind(ids)
        .fetch_all(conn)
        .await?;
    let sources: HashMap<i64, ProjectSourceMessage> = rows
        .into_iter()
        .map(|row| {
            (
                row.get("id"),
                ProjectSourceMessage {
                    message_id: row.get("message_id"),
                    thread_root_id: row.get("thread_root_id"),
                },
            )
        })
        .collect();

    for change in changes
        .iter_mut()
        .filter(|change| change.source_message.is_none())
    {
        change.source_message = change_event_id(change)
            .and_then(|id| sources.get(&id))
            .cloned();
    }
    for commit in commits
        .iter_mut()
        .filter(|commit| commit.source_message.is_none())
    {
        commit.source_message = commit_event_id(commit)
            .and_then(|id| sources.get(&id))
            .cloned();
    }
    Ok(())
}
