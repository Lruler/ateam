//! A bounded, room-specific index. Only receipts and end markers in this
//! conversation select turns. Never key off a nearby message timestamp.
use super::{admit_in_snapshot, ConversationAgentActivityStoreError as Error};
use ateam_backend_core::{
    conversation_messaging::messaging::{
        MessageId, collaboration::conversation_agent_activity::{ActivityEventId, ChatTurn},
    },
    foundation::identity::{AgentId, ConversationId, UserId},
    host_runtime::runtime_event::TurnTokenUsage,
};
pub(super) use ateam_backend_core::conversation_messaging::messaging::collaboration::conversation_agent_activity::ChatTurnPage;
use sqlx::Row;
use std::collections::{BTreeMap, HashMap};

const PAGE: usize = 48;

pub(super) async fn read(
    db: &crate::foundation::database::SqliteDatabase,
    viewer: &UserId,
    conversation: &ConversationId,
    before: Option<ActivityEventId>,
    reply: Option<&MessageId>,
) -> Result<ChatTurnPage, Error> {
    let mut tx = db.begin_with("BEGIN DEFERRED").await?;
    let room = conversation.as_str();
    // Select only public coordinates plus private message references. Restrict
    // reverse lookup to actual replies by this agent in the requested room.
    let rows = sqlx::query(
        "WITH page AS MATERIALIZED (
           SELECT e.id,e.agent_id,e.kind,e.runtime_generation,
                  coalesce(nullif(a.display_name,''),a.name) AS name,
                  a.session_scope='agent' AS shared,
                  CASE WHEN e.kind='message_received' AND json_valid(e.payload)
                    THEN json_extract(e.payload,'$._context_replies') END AS replies
             FROM conversation_events e JOIN agents a ON a.id=e.agent_id
             WHERE e.conversation_id=?1 AND e.id<?2
               AND e.kind IN ('message_received','turn_end')
               AND (?3 IS NULL OR (e.kind='message_received' AND EXISTS(
                 SELECT 1 FROM json_each(CASE WHEN json_valid(e.payload) THEN e.payload END,'$._context_replies') j
                 JOIN messages m ON m.id=j.value AND m.conversation_id=?1 AND m.from_agent_id=e.agent_id
                 WHERE j.value=?3)))
             ORDER BY e.id DESC LIMIT ?4)
         SELECT p.*,t.runtime_generation IS p.runtime_generation AS same_generation,t.id AS anchor,t.created_at,t.kind='turn_end' AS complete,
             CASE WHEN t.kind='turn_end' AND json_valid(t.payload)
               THEN json_extract(t.payload,'$.usage') END AS usage
         FROM page p JOIN conversation_events t ON t.id=CASE WHEN p.kind='turn_end' THEN p.id ELSE
           coalesce((SELECT x.id FROM conversation_events x
             WHERE x.agent_id=p.agent_id AND x.id>p.id AND (p.shared OR x.conversation_id=?1)
               AND (x.kind='turn_end' OR x.runtime_generation IS NOT p.runtime_generation)
             ORDER BY x.id LIMIT 1),
           (SELECT x.id FROM conversation_events x
             WHERE x.agent_id=p.agent_id AND x.id>=p.id AND (p.shared OR x.conversation_id=?1)
               AND x.kind IN ('tool_call','tool_output','message_received','compaction_finished','parsed_event_dropped')
             ORDER BY x.id DESC LIMIT 1))
           END
         ORDER BY p.id DESC",
    )
    .bind(room)
    .bind(before.map_or(i64::MAX, ActivityEventId::get))
    .bind(reply.map(MessageId::as_str))
    .bind((PAGE + 1) as i64)
    .fetch_all(&mut *tx)
    .await?;

    let mut visibility = HashMap::new();
    let mut turns = BTreeMap::<i64, ChatTurn>::new();
    for row in rows.iter().take(PAGE) {
        let key: &str = row.try_get("agent_id")?;
        let shared: bool = row.try_get("shared")?;
        if !visibility.contains_key(key) {
            let agent = AgentId::parse(key).map_err(|_| Error::Identity)?;
            let visible = admit_in_snapshot(&mut tx, viewer, conversation, &agent)
                .await?
                .is_ok()
                && (!shared
                    || crate::identity_access::agent_view_acl::may_read_agent_stream(
                        &mut tx, viewer, &agent,
                    )
                    .await?);
            visibility.insert(key.to_owned(), visible);
        }
        if !visibility[key] || !row.try_get::<bool, _>("same_generation")? {
            continue;
        }
        let anchor = row.try_get("anchor")?;
        let turn = turns.entry(anchor).or_insert_with(|| ChatTurn {
            anchor,
            shared,
            agent_id: key.to_owned(),
            name: row.get("name"),
            at: row.get("created_at"),
            complete: row.get("complete"),
            usage: row
                .try_get::<&str, _>("usage")
                .ok()
                .and_then(|s| serde_json::from_str::<TurnTokenUsage>(s).ok())
                .filter(TurnTokenUsage::is_valid),
            receipts: vec![],
            replies: vec![],
        });
        if row.try_get::<&str, _>("kind")? == "message_received" {
            turn.receipts.push(row.try_get("id")?);
        }
        if let Ok(raw) = row.try_get::<&str, _>("replies")
            && let Ok(ids) = serde_json::from_str::<Vec<String>>(raw)
        {
            turn.replies.extend(ids);
        }
    }
    // Page by scanned receipts, including interrupted or hidden rows at the boundary.
    let next = if rows.len() > PAGE && visibility.values().any(|v| *v) {
        Some(rows[PAGE - 1].try_get("id")?)
    } else {
        None
    };
    tx.commit().await?;
    Ok(ChatTurnPage {
        conversation_id: room.to_owned(),
        turns: turns.into_values().rev().collect(),
        next_before_id: next,
    })
}
