use ateam_backend_core::{
    conversation_messaging::messaging::task::TaskStatus,
    foundation::identity::{AgentId, UserId, WorkspaceId},
    foundation::persistence::PersistenceFailure,
};
use sqlx::SqliteConnection;

use super::messaging::{
    SELECT_AGENT_PARTICIPATES, SELECT_USER_PARTICIPATES, authorities::TaskWriteAuthorityReader,
};

/// Keep a short topic description in the DM while preserving space for the
/// sender's message. The task-detail command supplies the complete document.
const MAX_TASK_CONTEXT_DESCRIPTION_CHARS: usize = 2_000;

pub(crate) struct AssignedTask {
    pub number: i64,
    pub title: String,
    pub status: TaskStatus,
    pub description: String,
    pub description_truncated: bool,
}

/// Read a task assigned to this Agent and visible to both endpoints of the request.
/// The caller supplies its own transaction for both initial send and delivery.
pub(crate) async fn read_assigned_task(
    conn: &mut SqliteConnection,
    task: &str,
    viewer: &UserId,
    agent: &AgentId,
    pair_id: &str,
) -> Result<Option<AssignedTask>, PersistenceFailure> {
    let target: Option<(String, Option<String>, i64, String, String, String)> = sqlx::query_as(
        "SELECT t.conversation_id,t.workspace_id,t.task_number,t.title,t.status,t.content FROM tasks t
         JOIN conversations c ON c.id=t.conversation_id
         LEFT JOIN workspaces w ON w.id=t.workspace_id AND c.workspace_id=t.workspace_id
         WHERE t.id=? AND t.assignee_agent_id=? AND (
           (c.placement_kind='workspace' AND w.id IS NOT NULL AND w.owner_agent_id IS NULL)
           OR (c.placement_kind='direct_pair' AND c.id=? AND t.workspace_id IS NULL
               AND c.closed_at IS NULL AND c.archived_at IS NULL))",
    )
    .bind(task)
    .bind(agent.as_str())
    .bind(pair_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(PersistenceFailure::from_source)?;
    let Some((channel, workspace, number, title, status, mut description)) = target else {
        return Ok(None);
    };
    let user_can_read: Option<i64> = sqlx::query_scalar(SELECT_USER_PARTICIPATES)
        .bind(&channel)
        .bind(viewer.as_str())
        .bind(viewer.as_str())
        .bind(viewer.as_str())
        .bind(viewer.as_str())
        .fetch_optional(&mut *conn)
        .await
        .map_err(PersistenceFailure::from_source)?;
    let agent_can_read: Option<i64> = sqlx::query_scalar(SELECT_AGENT_PARTICIPATES)
        .bind(&channel)
        .bind(agent.as_str())
        .bind(agent.as_str())
        .bind(agent.as_str())
        .fetch_optional(&mut *conn)
        .await
        .map_err(PersistenceFailure::from_source)?;
    // Direct tasks have no workspace. Both validated endpoints must still be
    // participants of the task's own pair, on both send and delivery.
    if user_can_read.is_none() || agent_can_read.is_none() {
        return Ok(None);
    }
    if let Some(workspace) = workspace {
        let workspace = WorkspaceId::parse(workspace).map_err(PersistenceFailure::from_source)?;
        if !TaskWriteAuthorityReader::new(conn)
            .may_read_tasks(&workspace, agent)
            .await?
        {
            return Ok(None);
        }
    }
    let status = TaskStatus::parse(&status).map_err(PersistenceFailure::from_source)?;
    let overflow = description
        .char_indices()
        .nth(MAX_TASK_CONTEXT_DESCRIPTION_CHARS);
    if let Some((boundary, _)) = overflow {
        description.truncate(boundary);
    }
    Ok(Some(AssignedTask {
        number,
        title,
        status,
        description,
        description_truncated: overflow.is_some(),
    }))
}
