//! The workspace filesystem data-plane port and its transport-neutral facts.
//!
//! Two reads back the two-column agent workspace pane: a flat tree of every
//! visible node under a workspace root, and one file by virtual path. Both are
//! answered by an owning-host daemon over correlated RPC; this port is the typed
//! seam between the route and that transport.
//!
//! The caller-supplied `path` is deliberately OPAQUE here: it is a `&str` that
//! this crate never parses, splits, or normalizes. The daemon's virtual-path
//! resolver is the single security boundary for traversal, symlink escape, and
//! dotfile rejection, and duplicating any of that grammar in Rust would only add
//! a second place for the rule to drift. A shape-rejected path comes back as the
//! [`WorkspaceFsFaultCode::ForbiddenPath`] arm, authored by the daemon, not this
//! layer.
//!
//! Byte counts use [`JsSafeInteger`]. Modification times preserve the daemon's
//! finite binary64 milliseconds, including sub-millisecond fractions from Node
//! `stat.mtimeMs`; treating those as integers rejects ordinary filesystem data.

use std::future::Future;

use serde::{Deserialize, Serialize};

use crate::foundation::identity::{AgentId, HostId, WorkspaceId};
use crate::foundation::wire_number::JsSafeInteger;

/// Filesystem modification time in milliseconds, preserving fractional precision.
/// Non-finite values cannot cross JSON and are rejected at construction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WorkspaceMtime(f64);

impl WorkspaceMtime {
    pub fn new(value: f64) -> Option<Self> {
        value.is_finite().then_some(Self(value))
    }

    pub fn get(self) -> f64 {
        self.0
    }
}

// Construction excludes NaN, so equality is reflexive.
impl Eq for WorkspaceMtime {}

/// Whether a tree node is a file or a directory. The wire spells these
/// `"file"` / `"directory"`; the codec owns that spelling.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkspaceNodeKind {
    File,
    Directory,
}

/// One entry in the flat workspace tree — a virtual path, its kind, and its
/// stat pair. The path is whatever the daemon reported; this crate does not
/// interpret it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceTreeNode {
    pub path: String,
    pub kind: WorkspaceNodeKind,
    pub size: JsSafeInteger,
    pub mtime: WorkspaceMtime,
}

/// The flat listing returned by the tree read: every visible node under the
/// resolved root, in the order the daemon walked them.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceTree {
    pub nodes: Vec<WorkspaceTreeNode>,
}

/// One file read by virtual path, with its stat pair and either text content
/// or the owning host's non-text preview.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceFileRead {
    pub path: String,
    pub content: String,
    pub size: JsSafeInteger,
    pub mtime: WorkspaceMtime,
    pub truncated: bool,
    pub preview: Option<WorkspaceFilePreview>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WorkspaceFilePreview {
    Image {
        mime_type: String,
        data_base64: String,
    },
    Unavailable {
        reason: WorkspaceFilePreviewUnavailable,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceFilePreviewUnavailable {
    Size,
    Format,
}

/// The closed set of faults a workspace filesystem read may report. Every arm is
/// reachable for the tree and file reads; a daemon answer outside it — an
/// unknown wire code, a corrupt frame, a refusal in a vocabulary these commands
/// do not speak — converges to [`Self::DaemonInternalError`] at the adapter, so
/// no caller ever meets a fault it has no arm for and nothing panics on an
/// unrecognized code.
///
/// The HTTP status and the stable wire token each arm maps to live in the route
/// that authors the product envelope, not here: this enum is the semantic fault,
/// transport- and protocol-neutral, in the same spirit as the rest of the
/// domain.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkspaceFsFaultCode {
    /// No daemon is currently attached for the agent's host, or the attachment
    /// changed under the check→dispatch window. The operator can re-attach and
    /// retry.
    HostAttachPending,
    /// A daemon was attached but the round trip did not answer within budget.
    DaemonTimeout,
    /// The daemon answered unusably: a corrupt frame, a refusal in the wrong
    /// vocabulary, an unrecognized wire code, or a shape the codec rejects. The
    /// catch-all for everything the closed set does not name.
    DaemonInternalError,
    /// A hard host-local filesystem failure under the resolved root. Retriable
    /// once the operator clears the condition.
    FsUnavailable,
    /// The daemon has no attached computer to resolve an agents root under, so it
    /// cannot form a bundle coordinate. Retriable for the attach case.
    RegistryUnavailable,
    /// The caller-supplied virtual path was shape-rejected or its resolution
    /// would escape the workspace root. A request-level reject, never retried.
    ForbiddenPath,
    /// The path resolved to nothing, or resolved to a directory when a file was
    /// asked for.
    NotFound,
    FileConflict,
    HostUpdateRequired,
    CapabilityResourcesUnavailable,
    AgentDeleting,
}

/// A workspace filesystem fault: its closed [`WorkspaceFsFaultCode`] plus a
/// stable, product-authored message. The daemon's own error string never crosses
/// this port — it is discarded at refusal decode — so a message here can only be
/// one this codebase wrote, and cannot leak an upstream detail.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceFsFault {
    pub code: WorkspaceFsFaultCode,
    pub message: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityPackageId {
    Frontend,
    Backend,
    Qa,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityPackageStatus {
    Available,
    Installed,
    UpdateAvailable,
    Conflict,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityMcpState {
    None,
    Available,
    Installed,
    UpdateAvailable,
    Unavailable,
    Conflict,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CapabilityPackage {
    pub id: CapabilityPackageId,
    pub skills: Vec<String>,
    pub mcp: Vec<String>,
    pub status: CapabilityPackageStatus,
    pub conflicts: Vec<String>,
    pub mcp_state: CapabilityMcpState,
}

/// Only the identity of each selectable tool crosses the host boundary.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AbilityCatalog {
    pub runtime: String,
    pub items: Vec<AgentAbility>,
    pub incomplete: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentAbility {
    pub kind: String,
    pub source: String,
    pub name: String,
}

/// The typed seam a workspace-pane route dispatches through. Implementors pair a
/// host coordinate (resolved from the agent's row before the call) and an
/// optional workspace scope with one daemon command; the caller never assembles
/// command JSON or names a wire kind.
///
/// `workspace` is `None` for the agent's default home view and `Some` for the
/// narrower per-workspace/L2 view — exactly the scope the route resolved.
pub trait WorkspaceDataPlane {
    fn ability_catalog(
        &self,
        agent: &AgentId,
        host: &HostId,
        runtime: crate::identity_access::agents::runtime::RuntimeKind,
        workspace: Option<&WorkspaceId>,
    ) -> impl Future<Output = Result<AbilityCatalog, WorkspaceFsFault>> + Send;

    /// Inspect a host's bundled packages, or apply one to the agent's profile.
    fn capability_packages(
        &self,
        agent: &AgentId,
        host: &HostId,
        apply: Option<CapabilityPackageId>,
    ) -> impl Future<Output = Result<Vec<CapabilityPackage>, WorkspaceFsFault>> + Send;

    /// Replace a prompt or a Skill on the owning host if it still matches the editor's copy.
    fn write_profile_file(
        &self,
        agent: &AgentId,
        host: &HostId,
        path: &str,
        previous: Option<&str>,
        content: Option<&str>,
    ) -> impl Future<Output = Result<(), WorkspaceFsFault>> + Send;

    /// The flat tree under the resolved root.
    fn read_tree(
        &self,
        agent: &AgentId,
        host: &HostId,
        workspace: Option<&WorkspaceId>,
        skills_only: bool,
    ) -> impl Future<Output = Result<WorkspaceTree, WorkspaceFsFault>> + Send;

    /// One file by opaque virtual path under the resolved root.
    fn read_file(
        &self,
        agent: &AgentId,
        host: &HostId,
        workspace: Option<&WorkspaceId>,
        path: &str,
    ) -> impl Future<Output = Result<WorkspaceFileRead, WorkspaceFsFault>> + Send;
}

#[cfg(test)]
mod mtime_tests {
    use super::WorkspaceMtime;

    #[test]
    fn finite_milliseconds_preserve_fraction_and_reject_non_finite_values() {
        for value in [0.0, -0.25, 1700000000123.456, f64::MAX] {
            assert_eq!(WorkspaceMtime::new(value).unwrap().get(), value);
        }
        for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(WorkspaceMtime::new(value).is_none());
        }
    }
}
