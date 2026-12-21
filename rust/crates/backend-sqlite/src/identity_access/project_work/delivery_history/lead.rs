//! Lead acceptance belongs to the originating user message. An individual
//! task review never acts as the decision for the whole delivery.
use super::*;
use crate::conversation_messaging::messaging::task::{
    event_append::append_task_event, history_read::report_available,
};
use ateam_backend_core::{
    conversation_messaging::messaging::task::TaskEventMessage, foundation::identity::ConversationId,
};

pub(super) struct Snapshot {
    pub index: usize,
    owner: Option<String>,
    writable: bool,
    pub reports: HashMap<String, String>,
    pub heads: HashMap<String, String>,
    accepted: Option<String>,
}

impl Snapshot {
    pub fn new(index: usize, row: &SqliteRow) -> Self {
        Self {
            index,
            owner: row.get("source_user_id"),
            writable: row.get("writable"),
            reports: HashMap::new(),
            heads: HashMap::new(),
            accepted: None,
        }
    }

    pub fn receipt(
        &mut self,
        item: &mut ProjectDelivery,
        row: &SqliteRow,
        meta: &Value,
        reports: &mut Vec<Value>,
    ) {
        if item.channel_id != row.get::<&str, _>("conversation_id")
            || meta["decision"] != "accepted"
            || self.owner.is_none()
            || meta["user_id"].as_str() != self.owner.as_deref()
        {
            return;
        }
        self.accepted = meta["evidence"].as_str().map(str::to_owned);
        // Earlier accepted reports remain part of history after a resubmission.
        for (task, report) in meta["task_reports"].as_object().into_iter().flatten() {
            if item.tasks.iter().any(|t| &t.id == task) && report.is_string() {
                reports.push(json!([task, report]));
            }
        }
        group_receipt(item, row, meta);
    }

    pub async fn review(
        &self,
        conn: &mut SqliteConnection,
        viewer: &UserId,
        item: &ProjectDelivery,
    ) -> Result<DeliveryLead, ProjectError> {
        let mut status = DeliveryLead {
            accepted: false,
            evidence: None,
            report_message_ids: Vec::new(),
        };
        if item.tasks.iter().any(|t| t.status != "done")
            || item.source_message_id != item.thread_root_id
            || item.thread_root_id.is_none()
        {
            return Ok(status);
        }
        let mut hash = Sha256::new();
        hash.update(
            json!([
                item.id,
                item.channel_id,
                self.owner,
                item.lead_agent_id,
                item.source_text
            ])
            .to_string(),
        );
        // Immutable board order gives the same digest on point reads and on
        // any page. The latest lifecycle message changes even on done -> open -> done.
        for task in &item.tasks {
            hash.update(
                json!([
                    task.id,
                    task.title,
                    task.agent_id,
                    task.status,
                    self.heads.get(&task.id)
                ])
                .to_string(),
            );
            if let Some(id) = self.reports.get(&task.id) {
                let Some(report) = item
                    .reports
                    .iter()
                    .find(|r| r.task_id == task.id && &r.message_id == id)
                else {
                    return Ok(status);
                };
                if report.agent_id != task.agent_id || !report_available(conn, &task.id).await? {
                    return Ok(status);
                }
                hash.update(json!([id, report.fingerprint, report.attachments]).to_string());
                status.report_message_ids.push(id.clone());
            }
        }
        let evidence = base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            hash.finalize(),
        );
        status.accepted = self.accepted.as_ref() == Some(&evidence);
        if !status.accepted && self.writable && self.owner.as_deref() == Some(viewer.as_str()) {
            status.evidence = Some(evidence);
        }
        Ok(status)
    }
}

pub(crate) async fn accept(
    store: &SqliteProjects,
    viewer: &UserId,
    project: &WorkspaceId,
    request: AcceptLeadDelivery,
    now: i64,
) -> Result<(), ProjectError> {
    if !request.id.starts_with("lead:") {
        return Err(ProjectError::Invalid("invalid_lead_delivery"));
    }
    let mut tx = store
        .pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(failure)?;
    let query = DeliveryQuery {
        id: Some(request.id),
        ..Default::default()
    };
    let mut page = load(&mut tx, viewer, project, query, now).await?;
    let item = page.items.pop().ok_or(ProjectError::NotFound)?;
    let lead = item.lead.ok_or(ProjectError::NotFound)?;
    if lead.evidence.as_ref() != Some(&request.evidence) {
        return Err(ProjectError::Conflict);
    }
    let room = ConversationId::parse(item.channel_id).map_err(|_| ProjectError::NotFound)?;
    let root = item.source_message_id.ok_or(ProjectError::NotFound)?;
    let task_reports: HashMap<_, _> = item
        .reports
        .iter()
        .filter(|r| lead.report_message_ids.contains(&r.message_id))
        .map(|r| (&r.task_id, &r.message_id))
        .collect();
    let event = TaskEventMessage {
        content: "发起人已通过本次 Lead 整体验收。".to_owned(),
        metadata: json!({
            "subtype": "delivery_receipt", "commission_event": true,
            "delivery_id": item.id, "decision": "accepted", "user_id": viewer.as_str(),
            "evidence": request.evidence, "report_message_ids": lead.report_message_ids,
            "task_reports": task_reports,
        })
        .to_string(),
    };
    append_task_event(&mut tx, &room, Some(&root), &event, now).await?;
    tx.commit().await.map_err(failure)?;
    Ok(())
}
