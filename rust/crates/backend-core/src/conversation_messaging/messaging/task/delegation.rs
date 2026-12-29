//! Group message delegation through an explicit human action or an authorized Lead request.
use super::{SourceMessageId, TaskId, TaskMutationWitness, TaskNumber, TaskStatus, TaskTitle};
use crate::foundation::{
    identity::{AgentId, ConversationId, UserId},
    persistence::PersistenceFailure,
};
use std::future::Future;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Delegation {
    pub agent: AgentId,
    pub title: TaskTitle,
    pub details: String,
    /// Absent only for plans from older clients, keyed by original agent.
    pub step_id: Option<String>,
    pub independent_review: bool,
    pub depends_on: Vec<String>,
}
impl Delegation {
    pub fn key(&self) -> &str {
        self.step_id.as_deref().unwrap_or(self.agent.as_str())
    }
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LeadResolution {
    Assignments(Vec<Delegation>),
    Clarification,
}
/// Reject unknown members, duplicate edges and cycles (including self-loops).
/// The full plan has at most twelve vertices and may be in any order.
pub fn valid_plan(items: &[Delegation]) -> bool {
    if !(1..=12).contains(&items.len()) {
        return false;
    }
    let explicit = items[0].step_id.is_some();
    let mut ready = std::collections::HashSet::new();
    if items.iter().any(|item| {
        let mut seen = std::collections::HashSet::new();
        item.step_id.is_some() != explicit
            || item.step_id.as_ref().is_some_and(|id| {
                !(1..=64).contains(&id.len())
                    || !id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
            })
            || (item.independent_review
                && (item.depends_on.is_empty()
                    || items.iter().any(|other| {
                        other.agent == item.agent
                            && item.depends_on.iter().any(|id| id == other.key())
                    })))
            || item.depends_on.iter().any(|id| !seen.insert(id))
    }) {
        return false;
    }
    loop {
        let count = ready.len();
        for item in items {
            if item.depends_on.iter().all(|id| ready.contains(id.as_str())) {
                ready.insert(item.key());
            }
        }
        if count == ready.len() {
            return count == items.len();
        }
    }
}

pub struct TaskHandoff {
    pub task_id: String,
    pub report_message_id: Option<String>,
    pub released_at: Option<i64>,
}

pub enum DelegationDelivery {
    Queued,
    Consumed,
    Failed,
}
pub struct DelegatedTask {
    pub step_id: Option<String>,
    pub independent_review: bool,
    pub agent: AgentId,
    pub id: TaskId,
    pub number: TaskNumber,
    pub title: TaskTitle,
    pub status: TaskStatus,
    pub delivery: DelegationDelivery,
    pub assignee_agent: Option<String>,
    pub assignee_user: Option<String>,
    pub report_message_id: Option<String>,
    pub created: Option<TaskMutationWitness>,
    pub inputs: Vec<TaskHandoff>,
    pub dispatcher: Option<String>,
    pub assigner: Option<String>,
    pub assigner_id: Option<String>,
    pub requester: Option<String>,
    pub owner_name: Option<String>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LeadDelegationStatus {
    Planning,
    ProposalReady,
    AwaitingAlignment,
    Dispatched,
    Failed,
}
impl LeadDelegationStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Planning => "planning",
            Self::ProposalReady => "proposal_ready",
            Self::AwaitingAlignment => "awaiting_alignment",
            Self::Dispatched => "dispatched",
            Self::Failed => "failed",
        }
    }
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeadDelegationState {
    pub status: LeadDelegationStatus,
    pub message_id: Option<String>,
    pub error: Option<String>,
}
pub struct DelegationList {
    pub assignments: Vec<DelegatedTask>,
    pub lead: Option<LeadDelegationState>,
    pub requeued: Option<(AgentId, String)>,
}
#[derive(Debug)]
pub enum DelegationFailure {
    NotMember,
    ReadOnly,
    MissingSource,
    MissingAgent,
    CannotClaim,
    Conflict,
    LeadPlanUnavailable,
    LeadUnavailable,
}
impl DelegationFailure {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotMember => "not_conversation_member",
            Self::ReadOnly => "conversation_readonly",
            Self::MissingSource => "source_message_not_found",
            Self::MissingAgent => "assignee_not_conversation_member",
            Self::CannotClaim => "assignee_cannot_claim",
            Self::Conflict => "delegation_conflict",
            Self::LeadPlanUnavailable => "lead_plan_unavailable",
            Self::LeadUnavailable => "lead_unavailable",
        }
    }
}
pub struct ManualWorkflow {
    pub root: Option<super::TaskCommittedEventMessage>,
    pub assignments: Vec<DelegatedTask>,
}

pub trait MessageDelegationStore: Clone + Send + Sync + 'static {
    fn start_workflow(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        key: &str,
        content: &str,
        items: &[Delegation],
    ) -> impl Future<Output = Result<Result<ManualWorkflow, DelegationFailure>, PersistenceFailure>> + Send;
    fn list(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
    ) -> impl Future<Output = Result<Result<DelegationList, DelegationFailure>, PersistenceFailure>> + Send;
    fn delegate(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
        items: &[Delegation],
    ) -> impl Future<
        Output = Result<Result<Vec<DelegatedTask>, DelegationFailure>, PersistenceFailure>,
    > + Send;
    fn retry_lead(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
    ) -> impl Future<Output = Result<Result<DelegationList, DelegationFailure>, PersistenceFailure>> + Send;
    fn retry_delivery(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
        task: &TaskId,
    ) -> impl Future<Output = Result<Result<DelegationList, DelegationFailure>, PersistenceFailure>> + Send;
}
