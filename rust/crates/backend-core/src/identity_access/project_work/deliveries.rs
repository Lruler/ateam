//! Project history is independent of the short-lived activity feed. All
//! identifiers are scoped by an authorized project and channel before grouping.
use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeliveryQuery {
    pub limit: Option<u32>,
    pub cursor: Option<i64>,
    pub task_id: Option<String>,
    pub run_id: Option<String>,
    pub id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ProjectDeliveries {
    pub items: Vec<ProjectDelivery>,
    pub total: i64,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ProjectDelivery {
    pub id: String,
    pub kind: &'static str,
    pub title: String,
    pub number: i64,
    pub channel_id: String,
    pub channel_title: String,
    pub thread_root_id: Option<String>,
    pub source_message_id: Option<String>,
    pub delegation_source_id: Option<String>,
    pub source_text: Option<String>,
    pub lead_agent_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub tasks: Vec<DeliveryTask>,
    pub events: Vec<DeliveryEvent>,
    pub reports: Vec<DeliveryReport>,
    pub receipts: Vec<DeliveryReceipt>,
    pub bot: Option<DeliveryBot>,
    pub lead: Option<DeliveryLead>,
}

#[derive(Debug, Serialize)]
pub struct DeliveryLead {
    pub accepted: bool,
    /// Only the requesting user gets a token, and only for a writable, completed delivery.
    pub evidence: Option<String>,
    pub report_message_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptLeadDelivery {
    pub id: String,
    pub evidence: String,
}

#[derive(Debug, Serialize)]
pub struct DeliveryTask {
    pub id: String,
    pub number: i64,
    pub title: String,
    pub status: String,
    pub agent_id: Option<String>,
    pub agent_name: Option<String>,
    pub created_at: i64,
    pub stage: Option<String>,
    pub version: Option<i64>,
    pub review_of: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DeliveryBot {
    pub id: String,
    pub rule: String,
    pub owner: String,
    pub worker: String,
    pub reviewer: String,
    pub revision: i64,
    pub phase: String,
    pub stage: String,
    pub paused: bool,
    pub can_resolve: bool,
    pub evidence: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DeliveryEvent {
    pub id: String,
    pub thread_root_id: Option<String>,
    pub task_id: Option<String>,
    pub agent_id: Option<String>,
    pub agent_name: Option<String>,
    pub at: i64,
    pub kind: String,
    pub status: Option<String>,
    pub message_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DeliveryReport {
    pub version: usize,
    pub task_id: String,
    pub agent_id: Option<String>,
    pub agent_name: Option<String>,
    pub stage: Option<String>,
    pub message_id: String,
    pub at: i64,
    pub text: String,
    pub fingerprint: String,
    pub attachments: Vec<DeliveryAttachment>,
}

#[derive(Debug, Serialize)]
pub struct DeliveryAttachment {
    pub id: String,
    pub filename: String,
    pub content_type: String,
    pub size: i64,
    pub available: bool,
    pub revision: i64,
}

#[derive(Debug, Serialize)]
pub struct DeliveryReceipt {
    pub kind: String,
    pub task_id: Option<String>,
    pub revision: Option<i64>,
    pub message_id: Option<String>,
    pub report_message_ids: Vec<String>,
    pub user_id: Option<String>,
    pub at: i64,
}
