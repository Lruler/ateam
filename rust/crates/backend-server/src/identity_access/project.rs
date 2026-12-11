use crate::foundation::http_error::{json_error, logged_500};
use axum::{
    Json, Router,
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Deserialize;
use silverhand_backend_core::{
    foundation::identity::{UserId, WorkspaceId},
    identity_access::{
        project::{ProjectBrief, ProjectError, ProjectStore},
        workspace_creation::WorkspaceProvisionClock,
    },
};

pub fn router<S: ProjectStore, C: WorkspaceProvisionClock + Clone + 'static>(
    store: S,
    clock: C,
) -> Router {
    Router::new()
        .route("/api/projects", get(list::<S, C>))
        .route("/api/projects/{id}", get(read::<S, C>).put(update::<S, C>))
        .with_state((store, clock))
}

async fn list<S: ProjectStore, C: WorkspaceProvisionClock + Clone + 'static>(
    State((store, _)): State<(S, C)>,
    Extension(viewer): Extension<UserId>,
) -> Response {
    match store.list_projects(&viewer).await {
        Ok(projects) => Json(projects).into_response(),
        Err(e) => error(e),
    }
}

pub(super) fn error(e: ProjectError) -> Response {
    match e {
        ProjectError::Invalid(reason) => json_error(StatusCode::UNPROCESSABLE_ENTITY, reason),
        ProjectError::NotFound => json_error(StatusCode::NOT_FOUND, "project_not_found"),
        ProjectError::Forbidden => json_error(StatusCode::FORBIDDEN, "project_edit_forbidden"),
        ProjectError::Archived => json_error(StatusCode::CONFLICT, "project_archived"),
        ProjectError::Conflict => json_error(StatusCode::CONFLICT, "project_changed"),
        ProjectError::Storage(cause) => logged_500(cause, "project brief persistence failed"),
    }
}

async fn read<S: ProjectStore, C: WorkspaceProvisionClock + Clone + 'static>(
    State((store, _)): State<(S, C)>,
    Extension(viewer): Extension<UserId>,
    Path(id): Path<String>,
) -> Response {
    let Ok(id) = WorkspaceId::parse(id) else {
        return error(ProjectError::NotFound);
    };
    match store.read_project(&viewer, &id).await {
        Ok(project) => Json(project).into_response(),
        Err(e) => error(e),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    expected_revision: i64,
    expected_goal: Option<String>,
    brief: ProjectBrief,
}

async fn update<S: ProjectStore, C: WorkspaceProvisionClock + Clone + 'static>(
    State((store, clock)): State<(S, C)>,
    Extension(viewer): Extension<UserId>,
    Path(id): Path<String>,
    Json(body): Json<Update>,
) -> Response {
    let Ok(id) = WorkspaceId::parse(id) else {
        return error(ProjectError::NotFound);
    };
    match store
        .update_project(
            &viewer,
            &id,
            body.expected_revision,
            body.expected_goal.as_deref(),
            body.brief,
            &clock,
        )
        .await
    {
        Ok(project) => Json(project).into_response(),
        Err(e) => error(e),
    }
}
