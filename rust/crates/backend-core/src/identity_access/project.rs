//! A project's delivery brief belongs to its regular workspace. It has no separate identity.
use super::workspace_creation::WorkspaceProvisionClock;
use crate::foundation::identity::{UserId, WorkspaceId};
use crate::foundation::persistence::PersistenceFailure;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, future::Future};
use thiserror::Error;
use url::Url;

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProjectStage {
    #[default]
    Planned,
    Analysis,
    Development,
    Integration,
    Verification,
    Delivered,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProjectLinkKind {
    Meego,
    Pipeline,
    Document,
    Code,
    Other,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ProjectLink {
    pub kind: ProjectLinkKind,
    pub title: String,
    pub url: String,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ProjectRepository {
    pub id: String,
    pub name: String,
    pub url: Option<String>,
    pub root_commit: Option<String>,
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ProjectBrief {
    pub goal: String,
    pub acceptance: String,
    /// A legacy client may still send its historical stage. New projects have no prescribed workflow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage: Option<ProjectStage>,
    pub links: Vec<ProjectLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repositories: Option<Vec<ProjectRepository>>,
}

impl ProjectBrief {
    pub fn validated(self) -> Result<Self, &'static str> {
        self.validated_with_previous(None)
    }

    // Existing workspace descriptions have no length limit. Preserve an untouched
    // historical goal during stage/link changes; enforce the limit on edited text.
    pub fn validated_with_previous(
        mut self,
        previous: Option<&Self>,
    ) -> Result<Self, &'static str> {
        let same_goal = previous.is_some_and(|before| before.goal == self.goal);
        if !same_goal {
            self.goal = self.goal.trim().to_owned();
            if self.goal.encode_utf16().count() > 4000 {
                return Err("project_text_too_long");
            }
        }
        self.acceptance = self.acceptance.trim().to_owned();
        if self.acceptance.encode_utf16().count() > 8000 {
            return Err("project_text_too_long");
        }
        if let Some(repositories) = self.repositories.as_ref() {
            let mut ids = HashSet::new();
            if repositories.len() > 16 {
                return Err("too_many_project_repositories");
            }
            for repo in repositories {
                if repo.id.len() != 36
                    || !repo.id.bytes().enumerate().all(|(i, b)| {
                        if matches!(i, 8 | 13 | 18 | 23) {
                            b == b'-'
                        } else {
                            b.is_ascii_hexdigit()
                        }
                    })
                    || !ids.insert(&repo.id)
                    || repo.name.trim().is_empty()
                    || repo.name.encode_utf16().count() > 160
                    || repo.name.chars().any(char::is_control)
                {
                    return Err("invalid_project_repository");
                }
                if let Some(url) = &repo.url {
                    let value = Url::parse(url).map_err(|_| "invalid_project_repository")?;
                    if url.len() > 2048
                        || !matches!(value.scheme(), "http" | "https")
                        || !value.has_host()
                        || !value.username().is_empty()
                        || value.password().is_some()
                        || value.query().is_some()
                        || value.fragment().is_some()
                    {
                        return Err("invalid_project_repository");
                    }
                }
                if repo.root_commit.as_ref().is_some_and(|id| {
                    !matches!(id.len(), 40 | 64)
                        || !id
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                }) {
                    return Err("invalid_project_repository");
                }
            }
        }
        if self.links.len() > 24 {
            return Err("too_many_project_links");
        }
        let mut seen = HashSet::new();
        for link in &mut self.links {
            link.title = link.title.trim().to_owned();
            let raw = link.url.trim();
            if link.title.encode_utf16().count() > 120
                || raw.encode_utf16().count() > 2048
                || raw.chars().any(|ch| ch.is_control() || ch.is_whitespace())
            {
                return Err("invalid_project_link");
            }
            let url = Url::parse(raw).map_err(|_| "invalid_project_link")?;
            if !matches!(url.scheme(), "http" | "https")
                || !url.has_host()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("invalid_project_link");
            }
            link.url = url.to_string();
            if link.url.encode_utf16().count() > 2048 {
                return Err("invalid_project_link");
            }
            if !seen.insert(link.url.clone()) {
                return Err("duplicate_project_link");
            }
        }
        Ok(self)
    }
}

#[derive(Serialize)]
pub struct ProjectStageChange {
    pub revision: i64,
    pub stage: ProjectStage,
    pub changed_at: i64,
    pub changed_by: Option<String>,
}

#[derive(Serialize)]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub goal: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<ProjectStage>,
    pub updated_at: i64,
    pub archived_at: Option<i64>,
}

#[derive(Serialize)]
pub struct ProjectOverview {
    pub name: String,
    pub created_at: i64,
    pub archived_at: Option<i64>,
    pub brief: ProjectBrief,
    pub revision: i64,
    pub can_edit: bool,
    pub history: Vec<ProjectStageChange>,
}

#[derive(Debug, Error)]
pub enum ProjectError {
    #[error("invalid project: {0}")]
    Invalid(&'static str),
    #[error("project not found")]
    NotFound,
    #[error("project edit forbidden")]
    Forbidden,
    #[error("project archived")]
    Archived,
    #[error("project revision conflict")]
    Conflict,
    #[error(transparent)]
    Storage(#[from] PersistenceFailure),
}

pub trait ProjectStore: Clone + Send + Sync + 'static {
    fn list_projects(
        &self,
        viewer: &UserId,
    ) -> impl Future<Output = Result<Vec<ProjectSummary>, ProjectError>> + Send;
    fn read_project(
        &self,
        viewer: &UserId,
        workspace: &WorkspaceId,
    ) -> impl Future<Output = Result<ProjectOverview, ProjectError>> + Send;
    fn update_project<C: WorkspaceProvisionClock>(
        &self,
        viewer: &UserId,
        workspace: &WorkspaceId,
        revision: i64,
        expected_goal: Option<&str>,
        brief: ProjectBrief,
        clock: &C,
    ) -> impl Future<Output = Result<ProjectOverview, ProjectError>> + Send;
}
