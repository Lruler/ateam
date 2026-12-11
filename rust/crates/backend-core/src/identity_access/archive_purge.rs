//! Manual, irreversible removal of one archived item. A confirmation is tied
//! to the archive timestamp, so restoring an item invalidates an old dialog.
use super::workspace_deletion::WorkspaceTeardownPlan;
use crate::foundation::{identity::UserId, persistence::PersistenceFailure};
use serde::{Deserialize, Serialize};
use std::future::Future;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ArchiveKind {
    Workspace,
    Channel,
}

impl ArchiveKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Workspace => "workspace",
            Self::Channel => "channel",
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ArchivePurgePreview {
    pub kind: ArchiveKind,
    pub id: String,
    pub archived_at: i64,
    pub version: String,
    pub channel_count: i64,
    pub attachment_count: i64,
    pub attachment_bytes: i64,
}

pub trait ArchivePurgeStore: Send + Sync + 'static {
    fn previews(
        &self,
        viewer: &UserId,
    ) -> impl Future<Output = Result<Vec<ArchivePurgePreview>, PersistenceFailure>> + Send;

    /// None covers absent, inaccessible and no-longer-archived targets without
    /// disclosing the existence of private channels.
    fn purge(
        &self,
        viewer: &UserId,
        kind: ArchiveKind,
        id: &str,
        archived_at: i64,
        version: &str,
    ) -> impl Future<Output = Result<Option<WorkspaceTeardownPlan>, PersistenceFailure>> + Send;
}
