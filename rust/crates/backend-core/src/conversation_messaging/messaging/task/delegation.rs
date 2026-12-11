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
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LeadResolution {
    Assignments(Vec<Delegation>),
    Clarification,
}
pub enum DelegationDelivery {
    Queued,
    Consumed,
    Failed,
}
pub struct DelegatedTask {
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
pub trait MessageDelegationStore: Clone + Send + Sync + 'static {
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
