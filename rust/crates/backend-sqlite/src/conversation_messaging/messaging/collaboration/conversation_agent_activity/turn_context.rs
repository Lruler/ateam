//! Inspect one retained window of activity without sending a prompt or reading
//! the native transcript. Receipt ids are private until the source passes ACL.
use super::{admit_in_snapshot, ConversationAgentActivityStoreError as Error};
pub(super) use ateam_backend_core::conversation_messaging::messaging::collaboration::conversation_agent_activity::TurnContext;
use ateam_backend_core::{
    conversation_messaging::messaging::collaboration::conversation_agent_activity::{
        ActivityEventId, TurnCall, TurnHandoff, TurnInput, TurnTool,
    },
    foundation::identity::{AgentId, ConversationId, UserId},
};
use sqlx::{Row, Sqlite, Transaction};
use std::collections::{BTreeMap, HashMap};

const MAX_EVENTS: usize = 2000;
const MAX_INPUTS: usize = 40;

pub(super) async fn read(
    db: &crate::foundation::database::SqliteDatabase,
    viewer: &UserId,
    agent: &AgentId,
    conversation: Option<&ConversationId>,
    anchor: ActivityEventId,
) -> Result<Option<TurnContext>, Error> {
    let mut tx = db.begin_with("BEGIN DEFERRED").await?;
    let scope = if let Some(room) = conversation {
        if admit_in_snapshot(&mut tx, viewer, room, agent)
            .await?
            .is_err()
        {
            return Ok(None);
        }
        "conversation"
    } else {
        if !crate::identity_access::agent_view_acl::may_read_agent_stream(&mut tx, viewer, agent)
            .await?
        {
            return Ok(None);
        }
        "agent"
    };
    let room = conversation.map(ConversationId::as_str);
    let Some((kind, generation, last_at)) = sqlx::query_as::<_, (String, Option<i64>, i64)>(
        "SELECT e.kind,e.runtime_generation,e.created_at FROM conversation_events e
         JOIN agents a ON a.id=e.agent_id AND a.session_scope=?
         WHERE e.id=? AND e.agent_id=? AND (? IS NULL OR e.conversation_id=?)",
    )
    .bind(scope)
    .bind(anchor.get())
    .bind(agent.as_str())
    .bind(room)
    .bind(room)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(None);
    };
    // Session init can be emitted once per input, even AFTER receipt. The
    // previous terminal event, or a generation change, delimits the interval.
    let boundary: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM conversation_events WHERE agent_id=? AND id<?
           AND (? IS NULL OR conversation_id=?)
           AND (kind='turn_end' OR runtime_generation IS NOT ?) ORDER BY id DESC LIMIT 1",
    )
    .bind(agent.as_str())
    .bind(anchor.get())
    .bind(room)
    .bind(room)
    .bind(generation)
    .fetch_optional(&mut *tx)
    .await?;
    let mut rows = sqlx::query(
        "SELECT id,conversation_id,kind,created_at,
          CASE WHEN kind='message_received' AND json_valid(payload) THEN payload END AS receipt,
          CASE WHEN kind='tool_call' AND json_valid(payload) THEN substr(json_extract(payload,'$.name'),1,96) END AS tool,
          CASE WHEN kind IN ('tool_call','tool_output') AND json_valid(payload)
              THEN json_extract(payload,'$.tool_call_id') END AS call_id,
          CASE WHEN kind='tool_output' AND json_valid(payload) THEN json_extract(payload,'$.outcome') END AS outcome
         FROM conversation_events WHERE agent_id=? AND id>? AND id<=?
            AND (? IS NULL OR conversation_id=?) ORDER BY id DESC LIMIT ?",
    )
    .bind(agent.as_str())
    .bind(boundary.unwrap_or(0))
    .bind(anchor.get())
    .bind(room)
    .bind(room)
    .bind((MAX_EVENTS + 1) as i64)
    .fetch_all(&mut *tx)
    .await?;
    let partial = rows.len() > MAX_EVENTS;
    rows.truncate(MAX_EVENTS);
    rows.reverse();
    // A repeated id is evidence of reuse, never proof of what tokens the
    // provider retained. Do not ship the session identifier itself.
    let session: Option<bool> = sqlx::query_scalar(
        "WITH latest AS (
           SELECT json_extract(payload,'$.text') AS sid, id FROM conversation_events
           WHERE agent_id=?1 AND kind='session_init' AND id<=?2 AND runtime_generation IS ?3
             AND (?4 IS NULL OR conversation_id=?4) AND json_valid(payload) ORDER BY id DESC LIMIT 1)
         SELECT latest.id<=?5 OR EXISTS (
           SELECT 1 FROM conversation_events e WHERE e.agent_id=?1 AND e.kind='session_init'
             AND e.id<=?5 AND (?4 IS NULL OR e.conversation_id=?4) AND json_valid(e.payload)
             AND json_extract(e.payload,'$.text')=latest.sid)
         FROM latest WHERE typeof(latest.sid)='text' AND length(latest.sid)>0",
    )
    .bind(agent.as_str())
    .bind(anchor.get())
    .bind(generation)
    .bind(room)
    .bind(boundary.unwrap_or(0))
    .fetch_optional(&mut *tx)
    .await?;
    let mut result = TurnContext {
        agent_id: agent.as_str().to_owned(),
        anchor: anchor.get(),
        scope,
        session: match session {
            Some(true) => "continued",
            Some(false) => "observed",
            None => "unknown",
        },
        complete: kind == "turn_end",
        last_at,
        first_at: rows.first().map(|r| r.get("created_at")).unwrap_or(last_at),
        partial,
        received: 0,
        inputs: Vec::new(),
        tools: Vec::new(),
        calls: Vec::new(),
        compactions: 0,
    };
    let mut visibility = HashMap::new();
    let mut open_calls = HashMap::new();
    let mut tools = BTreeMap::<String, u32>::new();
    for event in rows {
        let kind: &str = event.get("kind");
        if !matches!(
            kind,
            "message_received"
                | "tool_call"
                | "tool_output"
                | "compaction_finished"
                | "parsed_event_dropped"
        ) {
            continue;
        }
        let source: &str = event.get("conversation_id");
        // Visibility of an agent is not authority to read its other chats.
        if !visibility.contains_key(source) {
            let id = ConversationId::parse(source).map_err(|_| Error::Identity)?;
            let allowed = conversation.is_some()
                || admit_in_snapshot(&mut tx, viewer, &id, agent)
                    .await?
                    .is_ok();
            visibility.insert(source.to_owned(), allowed);
        }
        if !visibility[source] {
            result.partial = true;
            continue;
        }
        match kind {
            "tool_call" => {
                let name = event
                    .get::<Option<String>, _>("tool")
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Tool".to_owned());
                let at = event.get("created_at");
                if let Ok(id) = event.try_get::<&str, _>("call_id")
                    && !id.is_empty()
                {
                    open_calls
                        .entry((source.to_owned(), id.to_owned()))
                        .and_modify(|entry| *entry = None)
                        .or_insert(Some(result.calls.len()));
                }
                result.calls.push(TurnCall {
                    name: name.clone(),
                    at,
                    outcome: None,
                    elapsed_ms: None,
                });
                *tools.entry(name).or_default() += 1;
            }
            "tool_output" => {
                let Ok(id) = event.try_get::<&str, _>("call_id") else {
                    continue;
                };
                let Some(Some(index)) = open_calls.remove(&(source.to_owned(), id.to_owned()))
                else {
                    continue;
                };
                let call = &mut result.calls[index];
                call.outcome = match event.try_get::<&str, _>("outcome").ok() {
                    Some("success") => Some("success"),
                    Some("failed") => Some("failed"),
                    Some("cancelled") => Some("cancelled"),
                    _ => Some("completed"),
                };
                call.elapsed_ms = event
                    .get::<i64, _>("created_at")
                    .checked_sub(call.at)
                    .filter(|v| *v >= 0);
            }
            "compaction_finished" => result.compactions += 1,
            "parsed_event_dropped" => result.partial = true,
            _ => {
                let Some(payload) = event
                    .get::<Option<&str>, _>("receipt")
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                else {
                    result.partial = true;
                    continue;
                };
                let Some(count) = payload["count"].as_u64().filter(|c| *c > 0) else {
                    result.partial = true;
                    continue;
                };
                result.received = result.received.saturating_add(count);
                if count > (MAX_INPUTS - result.inputs.len()) as u64 {
                    result.partial = true;
                    continue;
                }
                let ids = payload.get("_context_inboxes");
                let inputs =
                    read_receipt(&mut tx, agent, source, event.get("created_at"), ids, count)
                        .await?;
                if inputs.len() as u64 != count {
                    result.partial = true;
                    continue;
                }
                result.inputs.extend(inputs);
            }
        }
    }
    result.tools = tools
        .into_iter()
        .map(|(name, count)| TurnTool { name, count })
        .collect();
    result
        .tools
        .sort_by_key(|tool| std::cmp::Reverse(tool.count));
    tx.commit().await?;
    Ok(Some(result))
}

async fn read_receipt(
    tx: &mut Transaction<'_, Sqlite>,
    agent: &AgentId,
    room: &str,
    at: i64,
    ids: Option<&serde_json::Value>,
    count: u64,
) -> Result<Vec<TurnInput>, Error> {
    // Older builds committed inbox.delivered_at and receipt.created_at from
    // the same timestamp. Reject collisions and partial matches, never use a
    // nearest message or scan arbitrary history for a plausible prompt.
    if let Some(value) = ids {
        let Some(keys) = value.as_array() else {
            return Ok(Vec::new());
        };
        if keys.len() as u64 != count || keys.iter().any(|k| k.as_i64().is_none()) {
            return Ok(Vec::new());
        }
    }
    let ids = ids.map(|value| value.to_string());
    let rows = sqlx::query(
        "SELECT m.id,m.from_kind,i.delivery_kind,c.placement_kind='direct_pair' AS direct,
                nullif(c.title,'') AS channel,coalesce(nullif(m.author_display_name,''),m.author_name) AS sender,
                substr(coalesce(d.initial_title,m.content),1,601) AS excerpt,
                CASE WHEN json_valid(m.metadata) THEN
                  CASE WHEN json_type(m.metadata,'$.delivery_attachments')='array' THEN json_extract(m.metadata,'$.delivery_attachments')
                       WHEN json_type(m.metadata,'$.attachments')='array' THEN json_extract(m.metadata,'$.attachments') END
                END AS attachments,
                d.task_id,t.task_number
         FROM conversation_inboxes i JOIN messages m ON m.id=i.message_id AND m.conversation_id=i.conversation_id
         JOIN conversations c ON c.id=m.conversation_id
         LEFT JOIN message_task_delegations d ON d.event_message_id=m.id AND coalesce(d.dispatch_agent_id,d.initial_agent_id)=i.agent_id
         LEFT JOIN tasks t ON t.id=d.task_id AND t.conversation_id=m.conversation_id
         WHERE i.agent_id=?1 AND i.conversation_id=?2 AND i.delivered_at=?3 AND i.failed_at IS NULL
         AND ((?4 IS NOT NULL AND i.id IN (SELECT value FROM json_each(?4) WHERE type='integer')) OR
              (?4 IS NULL AND 1=(SELECT count(*) FROM conversation_events WHERE kind='message_received'
                 AND agent_id=?1 AND conversation_id=?2 AND created_at=?3)))
         ORDER BY i.id LIMIT ?5",
    )
    .bind(agent.as_str())
    .bind(room)
    .bind(at)
    .bind(ids.as_deref())
    .bind(count as i64 + 1)
    .fetch_all(&mut **tx)
    .await?;
    if rows.len() as u64 != count {
        return Ok(Vec::new());
    }
    let mut inputs = Vec::new();
    for row in rows {
        let text: &str = row.get("excerpt");
        let attachments = row
            .get::<Option<&str>, _>("attachments")
            .and_then(|value| serde_json::from_str::<Vec<serde_json::Value>>(value).ok())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|a| {
                a["filename"]
                    .as_str()
                    .map(|v| v.chars().take(120).collect())
            })
            .take(20)
            .collect();
        let task: Option<&str> = row.get("task_id");
        let mut handoffs = Vec::new();
        if let Some(id) = task {
            let results = sqlx::query_as::<_, (i64, String)>(
                "SELECT p.task_number,substr(r.content,1,241)
                 FROM task_handoffs h JOIN tasks p ON p.id=h.prerequisite_id
                 JOIN messages r ON r.id=h.report_message_id AND r.conversation_id=p.conversation_id
                   AND r.thread_root_id=p.thread_root_id
                 WHERE h.task_id=? AND h.released_at IS NOT NULL AND p.conversation_id=? ORDER BY p.task_number",
            )
            .bind(id)
            .bind(room)
            .fetch_all(&mut **tx)
            .await?;
            handoffs.extend(results.into_iter().map(|(number, excerpt)| TurnHandoff {
                number,
                truncated: excerpt.chars().count() > 240,
                excerpt: excerpt.chars().take(240).collect(),
            }));
        }
        inputs.push(TurnInput {
            message_id: row.get("id"),
            channel: row.get("channel"),
            direct: row.get("direct"),
            sender: row.get("sender"),
            kind: if task.is_some() {
                "assignment"
            } else if row.get::<Option<&str>, _>("delivery_kind") == Some("observe") {
                "observe"
            } else if row.get::<&str, _>("from_kind") == "system" {
                "system"
            } else {
                "message"
            },
            excerpt: text.chars().take(600).collect(),
            truncated: text.chars().count() > 600,
            task_number: row.get("task_number"),
            attachments,
            handoffs,
            historical: ids.is_none(),
        });
    }
    Ok(inputs)
}
