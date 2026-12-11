use std::collections::HashSet;

use serde::Serialize;
use sqlx::SqliteConnection;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize)]
pub(super) struct Candidate {
    pub start: i64,
    pub output: i64,
}

/// Recheck the retained changes against the full persisted stream. A boundary
/// can fall outside the time window or inside a different conversation of a
/// shared Agent runtime. Both coordinates come from this read transaction.
pub(super) async fn validate(
    conn: &mut SqliteConnection,
    candidates: HashSet<Candidate>,
) -> Result<HashSet<i64>, sqlx::Error> {
    if candidates.is_empty() {
        return Ok(HashSet::new());
    }
    let outputs = sqlx::query_scalar(
        "SELECT e.id FROM json_each(?) candidate
         JOIN conversation_events e ON e.id=json_extract(candidate.value,'$.output')
         JOIN agents a ON a.id=e.agent_id
         WHERE json_extract(candidate.value,'$.start')=(
           SELECT b.id FROM conversation_events b
           WHERE b.agent_id=e.agent_id AND b.id>=json_extract(candidate.value,'$.start') AND b.id<e.id AND (
             (b.conversation_id=e.conversation_id AND
              (b.kind IN ('turn_end','session_init') OR b.runtime_generation IS NOT e.runtime_generation))
             OR (a.session_scope='agent' AND b.conversation_id<>e.conversation_id AND b.runtime_generation=e.runtime_generation)
           ) ORDER BY b.id DESC LIMIT 1
         )",
    )
    .bind(serde_json::json!(candidates).to_string())
    .fetch_all(conn)
    .await?;
    Ok(outputs.into_iter().collect())
}
