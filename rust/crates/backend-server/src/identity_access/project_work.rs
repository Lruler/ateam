use crate::foundation::http_error::json_error;
use axum::{
    Json, Router,
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use silverhand_backend_core::{
    conversation_messaging::messaging::task::TaskId,
    foundation::identity::{UserId, WorkspaceId},
    identity_access::{
        project_work::{LinkProjectDmEvidence, ProjectRuntimeSnapshot, ProjectWorkStore},
        workspace_creation::WorkspaceProvisionClock,
    },
};

pub trait ProjectRunSource: Clone + Send + Sync + 'static {
    type Error: std::error::Error + Send + Sync + 'static;
    fn project_runtime_snapshot(&self) -> Result<ProjectRuntimeSnapshot, Self::Error>;
}

pub fn router<
    S: ProjectWorkStore,
    R: ProjectRunSource,
    C: WorkspaceProvisionClock + Clone + 'static,
>(
    store: S,
    runs: R,
    clock: C,
) -> Router {
    Router::new()
        .route("/api/projects/{id}/team-activity", get(read::<S, R, C>))
        .route(
            "/api/projects/{id}/team-activity/task/{task}/dm-evidence",
            get(dm_evidence::<S, R, C>).post(link_dm_evidence::<S, R, C>),
        )
        .with_state((store, runs, clock))
}

async fn dm_evidence<
    S: ProjectWorkStore,
    R: ProjectRunSource,
    C: WorkspaceProvisionClock + Clone + 'static,
>(
    State((store, _, clock)): State<(S, R, C)>,
    Extension(viewer): Extension<UserId>,
    Path((id, task)): Path<(String, String)>,
) -> Response {
    let (Ok(project), Ok(task)) = (WorkspaceId::parse(id), TaskId::parse(task)) else {
        return json_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    match store
        .dm_evidence(&viewer, &project, &task, clock.now_ms())
        .await
    {
        Ok(evidence) => Json(evidence).into_response(),
        Err(error) => super::project::error(error),
    }
}

async fn link_dm_evidence<
    S: ProjectWorkStore,
    R: ProjectRunSource,
    C: WorkspaceProvisionClock + Clone + 'static,
>(
    State((store, _, clock)): State<(S, R, C)>,
    Extension(viewer): Extension<UserId>,
    Path((id, task)): Path<(String, String)>,
    Json(evidence): Json<LinkProjectDmEvidence>,
) -> Response {
    let (Ok(project), Ok(task)) = (WorkspaceId::parse(id), TaskId::parse(task)) else {
        return json_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    match store
        .link_dm_evidence(&viewer, &project, &task, evidence, clock.now_ms())
        .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => super::project::error(error),
    }
}

async fn read<
    S: ProjectWorkStore,
    R: ProjectRunSource,
    C: WorkspaceProvisionClock + Clone + 'static,
>(
    State((store, runs, clock)): State<(S, R, C)>,
    Extension(viewer): Extension<UserId>,
    Path(id): Path<String>,
) -> Response {
    let Ok(id) = WorkspaceId::parse(id) else {
        return json_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    let snapshot = match runs.project_runtime_snapshot() {
        Ok(snapshot) => snapshot,
        Err(error) => {
            tracing::warn!(%error, "project runtime snapshot unavailable");
            ProjectRuntimeSnapshot::default()
        }
    };
    match store.work(&viewer, &id, snapshot, clock.now_ms()).await {
        Ok(work) => Json(work).into_response(),
        Err(error) => super::project::error(error),
    }
}
