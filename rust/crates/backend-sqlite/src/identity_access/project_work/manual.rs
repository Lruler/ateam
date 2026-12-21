use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use ateam_backend_core::conversation_messaging::messaging::task::TaskId;

use super::*;

pub(super) async fn read(
    store: &SqliteProjects,
    viewer: &UserId,
    project: &WorkspaceId,
    task: &TaskId,
    now: i64,
) -> Result<ProjectDmEvidence, ProjectError> {
    let mut tx = store.pool.begin().await.map_err(failure)?;
    let mut result = read_dm_evidence(&mut tx, viewer, project, task, now).await?;
    for change in &mut result.changes {
        change.id = selection_id(&change.id, &fingerprint_change(change));
    }
    for commit in &mut result.commits {
        commit.id = selection_id(&commit.id, &fingerprint_commit(commit));
    }
    tx.commit().await.map_err(failure)?;
    Ok(result)
}

pub(super) async fn link(
    store: &SqliteProjects,
    viewer: &UserId,
    project: &WorkspaceId,
    task: &TaskId,
    request: LinkProjectDmEvidence,
    now: i64,
) -> Result<(), ProjectError> {
    const MAX_SELECTION: usize = 40;
    let size = request.change_ids.len() + request.commit_ids.len();
    if size == 0 || size > MAX_SELECTION {
        return Err(ProjectError::Invalid("invalid_dm_evidence_selection"));
    }
    let mut tx = store
        .pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(failure)?;
    let evidence = read_dm_evidence(&mut tx, viewer, project, task, now).await?;
    let changes: HashMap<_, _> = evidence
        .changes
        .iter()
        .map(|row| (selection_id(&row.id, &fingerprint_change(row)), row))
        .collect();
    let commits: HashMap<_, _> = evidence
        .commits
        .iter()
        .map(|row| (selection_id(&row.id, &fingerprint_commit(row)), row))
        .collect();
    for id in request.change_ids {
        let row = changes.get(id.as_str()).ok_or(ProjectError::NotFound)?;
        persist(
            &mut tx,
            task,
            EvidenceLink {
                viewer,kind:"file",title:&row.path,at:row.at,
                id: &row.id,
                conversation: &row.channel_id,
                call: change_call_id(&row.id),
                attachment: row.attachment_id.as_deref(),
                fingerprint: fingerprint_change(row),
            },
        )
        .await?;
    }
    for id in request.commit_ids {
        let row = commits.get(id.as_str()).ok_or(ProjectError::NotFound)?;
        persist(
            &mut tx,
            task,
            EvidenceLink {
                viewer,kind:"commit",title:&row.title,at:row.at,
                id: &row.id,
                conversation: &row.channel_id,
                call: commit_call_id(&row.id),
                attachment: None,
                fingerprint: fingerprint_commit(row),
            },
        )
        .await?;
    }
    tx.commit().await.map_err(failure)?;
    Ok(())
}

pub(super) async fn task_pair(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    project: &WorkspaceId,
    task: &TaskId,
) -> Result<Option<String>, ProjectError> {
    let agent: Option<Option<String>> = sqlx::query_scalar(scoped!(
        "SELECT t.assignee_agent_id FROM tasks t
         JOIN channels c ON c.id=t.conversation_id AND c.joined
         JOIN workspace_users u ON u.workspace_id=t.workspace_id AND u.user_id=?1
         JOIN workspaces w ON w.id=t.workspace_id AND w.owner_agent_id IS NULL
         WHERE t.id=?3 AND t.workspace_id=?2"
    ))
    .bind(viewer.as_str())
    .bind(project.as_str())
    .bind(task.as_str())
    .fetch_optional(&mut *conn)
    .await
    .map_err(failure)?;
    let Some(agent) = agent.ok_or(ProjectError::NotFound)? else {
        return Ok(None);
    };
    sqlx::query_scalar(
        "SELECT id FROM conversations WHERE placement_kind='direct_pair' AND
           ((endpoint_a_kind='human' AND endpoint_a_id=?1 AND endpoint_b_kind='agent' AND endpoint_b_id=?2)
         OR (endpoint_b_kind='human' AND endpoint_b_id=?1 AND endpoint_a_kind='agent' AND endpoint_a_id=?2))",
    )
    .bind(viewer.as_str())
    .bind(agent)
    .fetch_optional(conn)
    .await
    .map_err(failure)
}

struct EvidenceLink<'a> {
    viewer:&'a UserId,kind:&'static str,title:&'a str,at:i64,
    id: &'a str,
    conversation: &'a str,
    call: Option<i64>,
    attachment: Option<&'a str>,
    fingerprint: String,
}

async fn persist(
    conn: &mut SqliteConnection,
    task: &TaskId,
    link: EvidenceLink<'_>,
) -> Result<(), ProjectError> {
    let written = sqlx::query(
        "INSERT INTO task_dm_evidence_links
         (evidence_id,task_id,conversation_id,call_event_id,attachment_id,fingerprint)
         VALUES (?,?,?,?,?,?)
         ON CONFLICT(evidence_id) DO UPDATE SET fingerprint=excluded.fingerprint
         WHERE task_dm_evidence_links.task_id=excluded.task_id",
    )
    .bind(link.id)
    .bind(task.as_str())
    .bind(link.conversation)
    .bind(link.call)
    .bind(link.attachment)
    .bind(&link.fingerprint)
    .execute(&mut *conn)
    .await
    .map_err(failure)?;
    if written.rows_affected() == 0 {
        return Err(ProjectError::Conflict);
    }
    // Keep only an explicitly selected label and its digest. No message,
    // attachment bytes, patch or tool output outlives normal activity retention.
    sqlx::query("INSERT INTO task_delivery_records
      (task_id,user_id,conversation_id,evidence_id,fingerprint,kind,title,recorded_at)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(task_id,user_id,evidence_id) DO UPDATE SET fingerprint=excluded.fingerprint,
      title=excluded.title,recorded_at=excluded.recorded_at")
      .bind(task.as_str()).bind(link.viewer.as_str()).bind(link.conversation).bind(link.id)
      .bind(link.fingerprint).bind(link.kind).bind(link.title).bind(link.at)
      .execute(conn).await.map_err(failure)?;
    Ok(())
}

fn selection_id(id: &str, fingerprint: &str) -> String {
    format!("{id}.{fingerprint}")
}

fn change_call_id(id: &str) -> Option<i64> {
    let (call, _) = id.strip_prefix("event-")?.split_once('-')?;
    call.parse().ok()
}

fn commit_call_id(id: &str) -> Option<i64> {
    id.strip_prefix("commit-")?.parse().ok()
}

pub(super) fn fingerprint_change(row: &ProjectChange) -> String {
    fingerprint(&(
        row.channel_id.as_str(),
        row.agent_id.as_str(),
        row.id.as_str(),
        row.attachment_revision,
        &row.kind,
        row.path.as_str(),
        &row.patch,
        row.truncated,
        &row.before,
        &row.after,
    ))
}

pub(super) fn fingerprint_commit(row: &ProjectCommit) -> String {
    fingerprint(&(
        row.channel_id.as_str(),
        row.agent_id.as_str(),
        row.id.as_str(),
        row.title.as_str(),
        &row.repository,
    ))
}

fn fingerprint(value: &impl serde::Serialize) -> String {
    let bytes = serde_json::to_vec(value).expect("project evidence contains serializable values");
    URL_SAFE_NO_PAD.encode(Sha256::digest(bytes))
}
