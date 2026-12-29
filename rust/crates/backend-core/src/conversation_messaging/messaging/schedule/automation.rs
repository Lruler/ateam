//! Human-managed, bounded schedule and delivery rules. The authenticated owner
//! and the acting user are always supplied by the server, never by the payload.
use crate::foundation::identity::{AgentId, UserId};
use crate::foundation::persistence::PersistenceFailure;
use serde::{Deserialize, Serialize};
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct WorkflowStep {
    pub step_id: String,
    pub agent_id: String,
    pub title: String,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub independent_review: bool,
}

#[derive(Serialize, Debug)]
pub struct AutomationFiring {
    pub message: String,
    pub planned_at: i64,
    pub at: i64,
    pub total: i64,
    pub done: i64,
    pub delivered: i64,
    pub pending: i64,
    pub failed: i64,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum AutomationCommand {
    List,
    Commission {
        preview: bool,
        key: String,
        conversation: String,
        title: String,
        instruction: String,
        cadence: i64,
        quota: i64,
        source: Option<String>,
        task_number: Option<i64>,
        reviewer: String,
    },
    Resolve {
        id: String,
        revision: i64,
        evidence: Option<String>,
        choice: BotChoice,
        note: Option<String>,
        worker: Option<String>,
    },
    Create {
        #[serde(default)]
        steps: Vec<WorkflowStep>,
        cron: Option<String>,
        timezone: Option<String>,
        preview: bool,
        key: String,
        conversation: String,
        title: String,
        instruction: String,
        cadence: i64,
        quota: i64,
        source: Option<String>,
        task_number: Option<i64>,
    },
    Pause {
        id: String,
        paused: bool,
    },
}
#[derive(Deserialize, Debug, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BotChoice {
    Accept,
    Return,
    Continue,
    Reassign,
    Stop,
}

#[derive(Serialize, Debug)]
pub struct BotAttempt {
    pub task: String,
    pub number: i64,
    pub version: i64,
    pub agent: String,
    pub stage: String,
    pub state: String,
    pub report: Option<String>,
    pub message: Option<String>,
    pub at: i64,
}
#[derive(Serialize, Debug)]
pub struct BotRun {
    pub id: String,
    pub rule: String,
    pub revision: i64,
    pub evidence: Option<String>,
    pub phase: String,
    pub stage: String,
    pub worker: String,
    pub at: i64,
    pub attempts: Vec<BotAttempt>,
}
#[derive(Serialize, Debug)]
pub struct DeliveryRule {
    pub steps: Vec<WorkflowStep>,
    pub cron: Option<String>,
    pub timezone: Option<String>,
    pub history: Vec<AutomationFiring>,
    pub id: String,
    pub title: String,
    pub conversation: String,
    pub channel: String,
    pub workspace: String,
    pub reviewer: Option<String>,
    pub instruction: String,
    pub once_only: bool,
    pub source: Option<String>,
    pub task_number: Option<i64>,
    pub cadence: i64,
    pub quota: i64,
    pub paused: bool,
    pub consumed: i64,
    pub outcome: Option<String>,
    pub next_at: Option<i64>,
    pub failures: i64,
    pub problem: Option<String>,
    pub last_at: Option<i64>,
    pub schedule_id: Option<String>,
}
#[derive(Serialize, Debug, Default)]
pub struct AutomationResult {
    /// Publish the committed thread receipt to human subscribers without
    /// scheduling another agent turn or adding an owner-only API field.
    #[serde(skip)]
    pub receipt: Option<super::super::task::TaskCommittedEventMessage>,
    pub attention: Vec<BotSignal>,
    pub rules: Vec<DeliveryRule>,
    pub runs: Vec<BotRun>,
    pub next: Option<i64>,
    pub changed: bool,
}
pub trait AutomationStore {
    fn manage(
        &self,
        user: &UserId,
        owner: &AgentId,
        command: AutomationCommand,
    ) -> impl Future<Output = Result<Option<AutomationResult>, PersistenceFailure>> + Send;
}

#[derive(Serialize, Debug)]
pub struct BotSignal {
    pub kind: String,
    pub object: String,
    pub workspace: Option<String>,
    pub thread: Option<String>,
    pub at: i64,
    pub room: String,
}
