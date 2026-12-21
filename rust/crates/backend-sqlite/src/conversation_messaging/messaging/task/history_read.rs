//! Human task history: the task's lifecycle system messages behind the by-id gate.

use ateam_backend_core::conversation_messaging::messaging::MessageId;
use ateam_backend_core::conversation_messaging::messaging::task::{
    TaskHistoryEvent, TaskHistoryRead, TaskId, TaskReadActor, TaskReadAddress, TaskReadRequest,
    authorize_task_point_on,
};
use ateam_backend_core::foundation::identity::UserId;
use ateam_backend_core::foundation::persistence::PersistenceFailure;
use sqlx::Row as _;

use super::super::FROM_KIND_SYSTEM;
use super::point_detail::{SnapshotAuthority, fetch_point_on};
use super::{SqliteTaskStore, corrupt, driver};

// Task events are only ever appended to the task's own conversation.
pub(in crate::conversation_messaging::messaging) const SELECT_TASK_EVENTS: &str = "SELECT e.id, e.created_at, e.metadata FROM messages e \
     WHERE e.conversation_id = ?1 AND e.from_kind = ?2 \
     AND json_valid(e.metadata) \
     AND (json_extract(e.metadata, '$.task_id') = ?3 OR (\
       json_extract(e.metadata, '$.task_id') IS NULL AND (\
         json_extract(e.metadata, '$.task_message_id') = ?3 OR (\
           json_extract(e.metadata, '$.task_message_id') IS NULL AND EXISTS (\
             SELECT 1 FROM tasks t JOIN messages anchor ON anchor.id = t.id \
               AND anchor.conversation_id = t.conversation_id AND anchor.created_at = t.created_at \
             WHERE t.id = ?3 AND json_extract(e.metadata, '$.task_number') = t.task_number \
               AND e.seq > anchor.seq))))) \
     AND json_extract(e.metadata, '$.subtype') IN \
         ('task_create','task_claim','task_assign','task_unclaim','task_status','task_edit') \
     ORDER BY e.seq DESC";

/// Refreshing the review must never authorize a replacement artifact.
/// Older reports predate version capture and can only attest revision one.
pub(crate) async fn report_available(
    conn: &mut sqlx::SqliteConnection,
    task_id: &str,
) -> Result<bool, PersistenceFailure> {
    sqlx::query_scalar(
        "SELECT NOT EXISTS (
          SELECT 1 FROM message_task_delegations d
          JOIN messages m ON m.id=d.report_message_id
          JOIN json_each(CASE WHEN json_valid(m.metadata) THEN coalesce(
              json_extract(m.metadata,'$.delivery_attachments'),json_extract(m.metadata,'$.attachments')) END) j
          LEFT JOIN attachments a ON a.channel_id=m.conversation_id
             AND a.id=CASE WHEN j.type='object' THEN json_extract(j.value,'$.id') END
             AND (a.source_conversation_id IS NULL OR a.source_conversation_id=m.conversation_id)
          WHERE d.task_id=? AND (a.id IS NULL OR a.content_revision<>coalesce(json_extract(j.value,'$.revision'),1))
        )",
    )
    .bind(task_id)
    .fetch_one(conn)
    .await
    .map_err(driver)
}

/// Only the person who linked a private record can see it, and only while
/// they still have access to this task and its current assignee's live pair.
pub(crate) async fn review_snapshot(
    conn: &mut sqlx::SqliteConnection,
    viewer: &UserId,
    task: &TaskId,
    head: &str,
) -> Result<(String, Vec<serde_json::Value>), PersistenceFailure> {
    use sha2::{Digest, Sha256};
    let rows=sqlx::query("SELECT r.evidence_id,r.fingerprint,r.kind,r.title,r.recorded_at FROM task_delivery_records r
        JOIN tasks t ON t.id=r.task_id
        JOIN conversations c ON c.id=r.conversation_id AND c.placement_kind='direct_pair' AND c.closed_at IS NULL
        JOIN agents a ON a.id=t.assignee_agent_id AND a.deletion_started_at IS NULL
        JOIN workspace_members wm ON wm.workspace_id=t.workspace_id AND wm.agent_id=a.id
        WHERE r.task_id=?1 AND r.user_id=?2 AND
           ((c.endpoint_a_kind='human' AND c.endpoint_a_id=?2 AND c.endpoint_b_kind='agent' AND c.endpoint_b_id=a.id)
         OR (c.endpoint_b_kind='human' AND c.endpoint_b_id=?2 AND c.endpoint_a_kind='agent' AND c.endpoint_a_id=a.id))
        ORDER BY r.recorded_at DESC,r.evidence_id").bind(task.as_str()).bind(viewer.as_str()).fetch_all(&mut *conn).await.map_err(driver)?;
    let mut hash = Sha256::new();
    hash.update(head.as_bytes());
    let mut records = vec![];
    for row in rows {
        let fingerprint: &str = row.get("fingerprint");
        hash.update(
            serde_json::json!([row.get::<&str, _>("evidence_id"), fingerprint]).to_string(),
        );
        records.push(serde_json::json!({"kind":row.get::<&str,_>("kind"),"title":row.get::<&str,_>("title"),"at":row.get::<i64,_>("recorded_at"),"fingerprint":fingerprint}));
    }
    let last: Option<i64>=sqlx::query_scalar("SELECT MAX(e.id) FROM task_message_requests req
       JOIN messages m ON m.id=req.message_id AND m.from_user_id=?2
       JOIN conversation_events e ON e.task_message_id=m.id AND e.conversation_id=m.conversation_id AND e.agent_id=req.agent_id
       WHERE req.task_id=?1 AND e.kind IN ('tool_call','tool_output','turn_end')")
       .bind(task.as_str()).bind(viewer.as_str()).fetch_one(&mut *conn).await.map_err(driver)?;
    if let Some(id) = last {
        hash.update(id.to_be_bytes());
    }
    let report:Option<String>=sqlx::query_scalar("SELECT d.report_message_id FROM message_task_delegations d JOIN messages m ON m.id=d.report_message_id WHERE d.task_id=?")
        .bind(task.as_str()).fetch_optional(&mut *conn).await.map_err(driver)?;
    if let Some(id) = report.as_deref() {
        hash.update(id.as_bytes());
        // An attachment replacement between reading and deciding must
        // invalidate both the task review and the commission evidence.
        let versions: Vec<String> = sqlx::query_scalar(
            "SELECT json_array(a.id,a.content_revision) FROM messages m
             JOIN json_each(CASE WHEN json_valid(m.metadata) THEN m.metadata END,'$.attachments') j
             JOIN attachments a ON a.id=CASE WHEN j.type='object' THEN json_extract(j.value,'$.id') END
                 AND a.channel_id=m.conversation_id
             WHERE m.id=? ORDER BY j.key",
        )
        .bind(id)
        .fetch_all(&mut *conn)
        .await
        .map_err(driver)?;
        for version in versions {
            hash.update(version.as_bytes());
        }
    }
    let key = if records.is_empty() && last.is_none() && report.is_none() {
        head.to_owned()
    } else {
        format!(
            "snapshot.{}",
            base64::Engine::encode(
                &base64::engine::general_purpose::URL_SAFE_NO_PAD,
                hash.finalize()
            )
        )
    };
    Ok((key, records))
}

impl TaskHistoryRead for SqliteTaskStore {
    async fn read_authorized_history(
        &self,
        viewer: UserId,
        task: TaskId,
    ) -> Result<Option<Vec<TaskHistoryEvent>>, PersistenceFailure> {
        let mut connection = self.pool.begin().await.map_err(driver)?;
        let result = async {
            let request = TaskReadRequest {
                address: TaskReadAddress::ById(task.clone()),
                actor: TaskReadActor::User(viewer.clone()),
            };
            let Some(candidate) = fetch_point_on(&mut connection, &request.address).await? else {
                return Ok(None);
            };
            let conversation = candidate.task().conversation_id().clone();
            let mut authority = SnapshotAuthority {
                connection: &mut connection,
            };
            if authorize_task_point_on(&request, candidate, &mut authority)
                .await?
                .is_none()
            {
                return Ok(None);
            }
            let rows = sqlx::query(SELECT_TASK_EVENTS)
                .bind(conversation.as_str())
                .bind(FROM_KIND_SYSTEM)
                .bind(task.as_str())
                .fetch_all(&mut *connection)
                .await
                .map_err(driver)?;
            let mut entries = rows
                .iter()
                .map(|row| {
                    let id: String = row.try_get("id").map_err(driver)?;
                    let metadata: String = row.try_get("metadata").map_err(driver)?;
                    Ok(TaskHistoryEvent {
                        id: MessageId::parse(id).map_err(|_| corrupt("messages.id"))?,
                        created_at: row.try_get("created_at").map_err(driver)?,
                        metadata: serde_json::from_str(&metadata)
                            .map_err(|_| corrupt("messages.metadata"))?,
                    })
                })
                .collect::<Result<Vec<_>, PersistenceFailure>>()?;
            if let Some(head) = entries.first_mut() {
                let (key, records) =
                    review_snapshot(&mut connection, &viewer, &task, head.id.as_str()).await?;
                if let Some(notice)=sqlx::query("SELECT n.id,n.body,n.agent_id FROM review_notices n
                   JOIN tasks t ON t.id=n.task_id AND t.assignee_agent_id=n.agent_id AND t.status='in_progress'
                   WHERE n.user_id=? AND n.task_id=? AND n.event_id=?")
                   .bind(viewer.as_str()).bind(task.as_str()).bind(head.id.as_str()).fetch_optional(&mut *connection).await.map_err(driver)?{
                    head.metadata["pending_notice"]=serde_json::json!({"id":notice.get::<&str,_>("id"),"agent":notice.get::<&str,_>("agent_id"),"body":notice.get::<&str,_>("body"),"user":viewer.as_str()});
                }
                if let Some(report)=sqlx::query("SELECT m.id,m.content FROM message_task_delegations d JOIN tasks t ON t.id=d.task_id
                    JOIN messages m ON m.id=d.report_message_id AND m.conversation_id=t.conversation_id AND m.from_agent_id=t.assignee_agent_id
                    WHERE d.task_id=?").bind(task.as_str()).fetch_optional(&mut *connection).await.map_err(driver)?{
                    head.metadata["submission_report"]=serde_json::json!({"id":report.get::<&str,_>("id"),"body":report.get::<&str,_>("content")});
                    if !report_available(&mut connection, task.as_str()).await? {
                        head.metadata["submission_report"]["available"] = false.into();
                    }
                }
                if key != head.id.as_str() {
                    head.metadata["review_version"] = key.into();
                }
                if !records.is_empty() {
                    head.metadata["delivery_records"] = records.into();
                }
            }
            Ok(Some(entries))
        }
        .await;
        let close = connection.rollback().await.map_err(driver);
        match (result, close) {
            (Err(error), _) => Err(error),
            (Ok(_), Err(error)) => Err(error),
            (Ok(value), Ok(_)) => Ok(value),
        }
    }
}

#[cfg(test)]
mod review_tests {
    use super::*;
    use sqlx::{Connection, Executor};
    #[tokio::test]
    async fn private_evidence_versions_follow_the_viewer_pair_and_survive_event_expiry() {
        let mut conn = sqlx::SqliteConnection::connect("sqlite::memory:")
            .await
            .unwrap();
        conn.execute(sqlx::raw_sql("CREATE TABLE conversations(id,placement_kind,closed_at,endpoint_a_kind,endpoint_a_id,endpoint_b_kind,endpoint_b_id);
   CREATE TABLE agents(id,deletion_started_at);
   CREATE TABLE workspace_members(workspace_id,agent_id);
   CREATE TABLE tasks(id,workspace_id,assignee_agent_id);
   CREATE TABLE task_message_requests(message_id,task_id,agent_id);
   CREATE TABLE messages(id,from_user_id,conversation_id);
   CREATE TABLE conversation_events(id INTEGER,task_message_id,conversation_id,agent_id,kind);
   CREATE TABLE message_task_delegations(task_id TEXT,report_message_id TEXT);
   CREATE TABLE task_delivery_records(task_id,user_id,conversation_id,evidence_id,fingerprint,kind,title,recorded_at INTEGER);
   INSERT INTO agents VALUES('a',NULL);
   INSERT INTO workspace_members VALUES('w','a');
   INSERT INTO tasks VALUES('t','w','a');
   INSERT INTO conversations VALUES('pair','direct_pair',NULL,'human','viewer','agent','a');
   INSERT INTO task_delivery_records VALUES('t','viewer','pair','f','digest','file','price.ts',1);")).await.unwrap();
        let task = TaskId::parse("t").unwrap();
        let viewer = UserId::parse("viewer").unwrap();
        let (first, items) = review_snapshot(&mut conn, &viewer, &task, "event")
            .await
            .unwrap();
        assert_ne!(first, "event");
        assert_eq!(items[0]["title"], "price.ts");
        let other = UserId::parse("other").unwrap();
        assert_eq!(
            review_snapshot(&mut conn, &other, &task, "event")
                .await
                .unwrap(),
            ("event".to_owned(), vec![])
        );
        conn.execute("UPDATE task_delivery_records SET fingerprint='different'")
            .await
            .unwrap();
        assert_ne!(
            review_snapshot(&mut conn, &viewer, &task, "event")
                .await
                .unwrap()
                .0,
            first
        );
        conn.execute("DELETE FROM workspace_members").await.unwrap();
        assert!(
            review_snapshot(&mut conn, &viewer, &task, "event")
                .await
                .unwrap()
                .1
                .is_empty()
        );
    }
}
