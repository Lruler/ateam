//! Dependencies are local to a single dispatch. While waiting, read the current
//! approved outputs. At release, pin their message ids in the same transaction
//! as the inbox turn so later reviews cannot rewrite the input to a past run.
use super::{corrupt, delegation::lead, driver, history_read::report_available};
use ateam_backend_core::foundation::identity::{AgentId, ConversationId, WorkspaceId};
use ateam_backend_core::{
    conversation_messaging::messaging::task::{
        CreatedEventMessageId, HandoffRefusal, TaskCommittedEventMessage, TaskStatus,
        delegation::TaskHandoff,
    },
    foundation::persistence::PersistenceFailure,
};
use sqlx::{Row, Sqlite, Transaction};

pub(super) async fn inputs(
    tx: &mut Transaction<'_, Sqlite>,
    task: &str,
) -> Result<Vec<TaskHandoff>, PersistenceFailure> {
    let rows = sqlx::query(
        "SELECT h.prerequisite_id,h.released_at,
             CASE WHEN h.released_at IS NOT NULL THEN h.report_message_id
                  WHEN t.status='done' AND m.from_agent_id=t.assignee_agent_id
                   AND m.conversation_id=t.conversation_id AND m.thread_root_id=t.thread_root_id
                  THEN m.id END AS output
         FROM task_handoffs h
         JOIN tasks t ON t.id=h.prerequisite_id
         JOIN message_task_delegations d ON d.task_id=t.id
         LEFT JOIN messages m ON m.id=d.report_message_id
         WHERE h.task_id=? ORDER BY t.task_number",
    )
    .bind(task)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let mut input = TaskHandoff {
            task_id: row.get("prerequisite_id"),
            report_message_id: row.get("output"),
            released_at: row.get("released_at"),
        };
        if input.released_at.is_none()
            && input.report_message_id.is_some()
            && !report_available(tx, &input.task_id).await?
        {
            input.report_message_id = None;
        }
        result.push(input);
    }
    Ok(result)
}

pub(super) async fn waiting(
    tx: &mut Transaction<'_, Sqlite>,
    task: &str,
) -> Result<bool, PersistenceFailure> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM task_handoffs WHERE task_id=? AND released_at IS NULL)",
    )
    .bind(task)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)
}

/// Only a producer for a pending handoff requires a formal, current report.
/// Ordinary tasks and old plans retain their original completion rules.
pub(super) async fn check_transition(
    tx: &mut Transaction<'_, Sqlite>,
    task: &str,
    target: TaskStatus,
) -> Result<Option<HandoffRefusal>, PersistenceFailure> {
    if matches!(target, TaskStatus::Closed | TaskStatus::Todo) {
        return Ok(None);
    }
    if waiting(tx, task).await? {
        return Ok(Some(HandoffRefusal::Waiting));
    }
    if target != TaskStatus::Done {
        return Ok(None);
    }
    let producer: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM task_handoffs WHERE prerequisite_id=? AND released_at IS NULL)"
    ).bind(task).fetch_one(&mut **tx).await.map_err(driver)?;
    if producer {
        let reported: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM tasks t JOIN message_task_delegations d ON d.task_id=t.id
              JOIN messages m ON m.id=d.report_message_id AND m.conversation_id=t.conversation_id
                AND m.thread_root_id=t.thread_root_id AND m.from_agent_id=t.assignee_agent_id
             WHERE t.id=?)",
        )
        .bind(task)
        .fetch_one(&mut **tx)
        .await
        .map_err(driver)?;
        if !reported || !report_available(tx, task).await? {
            return Ok(Some(HandoffRefusal::ReportRequired));
        }
    }
    Ok(None)
}

/// Pin the inputs and queue each ready assignment under the writer lock.
/// After commit, wake its owner with the assignment id, never the status id.
pub(super) async fn release_ready(
    tx: &mut Transaction<'_, Sqlite>,
    changed: &str,
    event: &mut TaskCommittedEventMessage,
    now: i64,
) -> Result<(), PersistenceFailure> {
    let pending = sqlx::query(
        "SELECT DISTINCT t.id,t.conversation_id,t.workspace_id,t.assignee_agent_id,d.event_message_id
         FROM task_handoffs h JOIN tasks t ON t.id=h.task_id
         JOIN message_task_delegations d ON d.task_id=t.id
         JOIN conversations c ON c.id=t.conversation_id AND c.archived_at IS NULL AND c.closed_at IS NULL
         WHERE (h.prerequisite_id=?1 OR h.task_id=?1) AND h.released_at IS NULL AND t.status='todo'"
    ).bind(changed).fetch_all(&mut **tx).await.map_err(driver)?;
    for row in pending {
        let task: &str = row.get("id");
        let results = inputs(tx, task).await?;
        if results.is_empty() || results.iter().any(|i| i.report_message_id.is_none()) {
            continue;
        }
        for input in results {
            sqlx::query(
                "UPDATE task_handoffs SET report_message_id=?,released_at=?
                  WHERE task_id=? AND prerequisite_id=? AND released_at IS NULL",
            )
            .bind(input.report_message_id)
            .bind(now)
            .bind(task)
            .bind(input.task_id)
            .execute(&mut **tx)
            .await
            .map_err(driver)?;
        }
        // A human or unassigned task becomes actionable without waking its old agent.
        let Some(recipient) = row.get::<Option<&str>, _>("assignee_agent_id") else {
            continue;
        };
        let agent = AgentId::parse(recipient).map_err(|_| corrupt("handoff.agent"))?;
        let channel = ConversationId::parse(row.get::<String, _>("conversation_id"))
            .map_err(|_| corrupt("handoff.channel"))?;
        let workspace = WorkspaceId::parse(row.get::<String, _>("workspace_id"))
            .map_err(|_| corrupt("handoff.workspace"))?;
        let eligible = lead::is_available(tx, &channel, &agent).await?
            && super::super::authorities::TaskWriteAuthorityReader::new(tx)
                .may_write_tasks(&workspace, &agent)
                .await?;
        sqlx::query("UPDATE message_task_delegations SET dispatch_agent_id=? WHERE task_id=?")
            .bind(recipient)
            .bind(task)
            .execute(&mut **tx)
            .await
            .map_err(driver)?;
        // Following the source thread can create a context-only receipt for
        // this same message. Promote it once, without resetting a leased turn.
        let queued = sqlx::query("INSERT INTO conversation_inboxes(conversation_id,agent_id,message_id,delivery_kind,created_at,failed_at,failed_reason)
                     VALUES(?,?,?,'turn',?,?,?) ON CONFLICT(conversation_id,agent_id,message_id)
                     DO UPDATE SET delivery_kind='turn',created_at=excluded.created_at,
                          failed_at=excluded.failed_at,failed_reason=excluded.failed_reason,delivered_at=NULL
                     WHERE conversation_inboxes.in_flight_owner IS NULL AND conversation_inboxes.delivery_kind IS NOT 'turn'")
            .bind(channel.as_str()).bind(recipient)
            .bind(row.get::<&str,_>("event_message_id")).bind(now)
            .bind((!eligible).then_some(now))
            .bind((!eligible).then_some("handoff_recipient_unavailable"))
            .execute(&mut **tx).await.map_err(driver)?;
        if eligible && queued.rows_affected() == 1 {
            let id = CreatedEventMessageId::parse(row.get::<String, _>("event_message_id"))
                .map_err(|_| corrupt("handoff.event_message_id"))?;
            event.assignment_wakes.get_or_insert_default().push((agent, id));
        }
    }
    Ok(())
}

/// Apply the same separation on both sides of a review edge after reassignment.
pub(super) async fn review_conflict(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    task: &str,
    agent: Option<&str>,
    user: Option<&str>,
) -> Result<bool, ateam_backend_core::foundation::persistence::PersistenceFailure> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM task_handoffs h
       JOIN message_task_delegations d ON d.task_id=h.task_id AND d.independent_review=1
       JOIN tasks t ON t.id=CASE WHEN h.task_id=? THEN h.prerequisite_id ELSE h.task_id END
       WHERE (h.task_id=? OR h.prerequisite_id=?) AND (t.assignee_agent_id=? OR t.assignee_user_id=?))")
        .bind(task).bind(task).bind(task).bind(agent).bind(user).fetch_one(&mut **tx).await.map_err(super::driver)
}
