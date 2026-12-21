//! A read-only projection of current work and confirmed results in project channels.
use super::project::ProjectError;
use crate::{
    conversation_messaging::messaging::task::TaskId,
    foundation::identity::{UserId, WorkspaceId},
    host_runtime::runtime_event::RuntimeEventAdmission,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, future::Future};

pub struct ProjectRunCandidate {
    pub admission: RuntimeEventAdmission,
    pub conversation: String,
    pub status: ProjectRunStatus,
    pub started_at: i64,
}

#[derive(Clone, Copy)]
pub enum ProjectHostState {
    Ready,
    Unknown,
}

#[derive(Default)]
pub struct ProjectRuntimeSnapshot {
    /// Attached hosts only. A missing snapshot means the transport could not
    /// be read, while an absent host in a complete snapshot is detached.
    pub hosts: Option<HashMap<String, ProjectHostState>>,
    pub runs: Vec<ProjectRunCandidate>,
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProjectRunStatus {
    Starting,
    Thinking,
    ToolRunning,
    Waiting,
}

#[derive(Serialize)]
pub struct ProjectRun {
    pub agent_id: String,
    pub channel_id: String,
    pub channel_title: String,
    pub status: ProjectRunStatus,
    pub tool: Option<String>,
    pub subject: Option<String>,
    pub started_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<ProjectWorkSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<ProjectWorkTask>,
}

#[derive(Serialize)]
pub struct ProjectAssignment {
    pub status: String,
    pub open_count: i64,
    pub id: String,
    pub number: i64,
    pub title: String,
    pub agent_id: String,
    pub channel_id: String,
    pub channel_title: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectAgentStatus {
    Running,
    Idle,
    Unavailable,
    Unknown,
}

#[derive(Serialize)]
pub struct ProjectAgent {
    pub agent_id: String,
    pub agent_name: String,
    pub status: ProjectAgentStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectTaskEventKind {
    TaskCreated,
    TaskClaimed,
    TaskAssigned,
    TaskHandoff,
    TaskStarted,
    TaskInReview,
    TaskCompleted,
    TaskClosed,
    TaskReopened,
}

#[derive(Serialize)]
pub struct ProjectTaskHandoff {
    pub from_agent_id: String,
    pub from_agent_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_event_id: Option<String>,
}

#[derive(Serialize)]
pub struct ProjectTaskEvent {
    pub id: String,
    /// Null for a mainline message. Older servers omit this coordinate.
    pub thread_root_id: Option<String>,
    pub task_id: String,
    pub number: i64,
    pub title: String,
    pub agent_id: String,
    pub agent_name: String,
    pub channel_id: String,
    pub channel_title: String,
    pub at: i64,
    pub kind: ProjectTaskEventKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handoff: Option<ProjectTaskHandoff>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectChangeKind {
    Edit,
    Write,
    Add,
    Delete,
    Upload,
    Move,
}

/// The persisted input message delivered for the recorded operation's turn.
#[derive(Clone, Serialize)]
pub struct ProjectSourceMessage {
    pub message_id: String,
    pub thread_root_id: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct ProjectWorkTask {
    pub id: String,
    pub number: i64,
    pub title: String,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkSource {
    DirectPair,
}

#[derive(Serialize)]
pub struct ProjectChange {
    pub started_at: i64,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment_id: Option<String>,
    #[serde(skip)]
    pub attachment_revision: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_message: Option<ProjectSourceMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<ProjectWorkSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<ProjectWorkTask>,
    pub agent_id: String,
    pub agent_name: String,
    pub channel_id: String,
    pub channel_title: String,
    pub at: i64,
    pub kind: ProjectChangeKind,
    pub path: String,
    pub patch: Option<String>,
    pub truncated: bool,
    pub before: Option<String>,
    pub after: Option<String>,
}

#[derive(Serialize)]
pub struct ProjectCommit {
    pub id: String,
    pub agent_id: String,
    pub agent_name: String,
    pub channel_id: String,
    pub channel_title: String,
    pub at: i64,
    pub title: String,
    pub repository: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_message: Option<ProjectSourceMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<ProjectWorkSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<ProjectWorkTask>,
}

#[derive(Default, Serialize)]
pub struct ProjectWork {
    pub runs: Vec<ProjectRun>,
    pub agents: Vec<ProjectAgent>,
    pub assignments: Vec<ProjectAssignment>,
    pub task_events: Vec<ProjectTaskEvent>,
    pub changes: Vec<ProjectChange>,
    pub commits: Vec<ProjectCommit>,
    pub has_more_changes: bool,
}

#[derive(Default, Serialize)]
pub struct ProjectDmEvidence {
    pub changes: Vec<ProjectChange>,
    pub commits: Vec<ProjectCommit>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkProjectDmEvidence {
    pub change_ids: Vec<String>,
    pub commit_ids: Vec<String>,
}

pub mod deliveries;

pub trait ProjectWorkStore: Clone + Send + Sync + 'static {
    fn accept_lead_delivery(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        request: deliveries::AcceptLeadDelivery,
        now: i64,
    ) -> impl Future<Output = Result<(), ProjectError>> + Send;

    fn deliveries(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        query: deliveries::DeliveryQuery,
        now: i64,
    ) -> impl Future<Output = Result<deliveries::ProjectDeliveries, ProjectError>> + Send;

    fn work(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        snapshot: ProjectRuntimeSnapshot,
        now: i64,
    ) -> impl Future<Output = Result<ProjectWork, ProjectError>> + Send;

    fn dm_evidence(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        task: &TaskId,
        now: i64,
    ) -> impl Future<Output = Result<ProjectDmEvidence, ProjectError>> + Send;

    fn link_dm_evidence(
        &self,
        viewer: &UserId,
        project: &WorkspaceId,
        task: &TaskId,
        evidence: LinkProjectDmEvidence,
        now: i64,
    ) -> impl Future<Output = Result<(), ProjectError>> + Send;
}
