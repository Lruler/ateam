//! `GET /api/hosts/{id}/runtime-models?runtime=claude|trae`.

use super::internal_error;
use crate::{
    application_orchestration::daemon_delivery::OwningHostDataPlane,
    host_runtime::host_control::runtime_models::{
        self, ModelRuntime, RuntimeModelsOutcome, RuntimeModelsRequest,
    },
};
use axum::{
    Json, Router,
    extract::{Extension, Path, Query, State},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Deserialize;
use silverhand_backend_core::{
    foundation::identity::{HostId, UserId},
    host_runtime::read::{ComputerReadModel, find_owned_computer},
};

#[derive(Clone)]
struct ModelsState<R> {
    computers: R,
    data_plane: OwningHostDataPlane,
}

pub fn router<R: ComputerReadModel>(computers: R, data_plane: OwningHostDataPlane) -> Router {
    Router::new()
        .route("/api/hosts/{id}/runtime-models", get(models::<R>))
        .with_state(ModelsState {
            computers,
            data_plane,
        })
}

#[derive(Deserialize)]
struct ModelsQuery {
    runtime: String,
    force: Option<String>,
}

async fn models<R: ComputerReadModel>(
    Path(raw_host): Path<String>,
    Query(query): Query<ModelsQuery>,
    principal: Option<Extension<UserId>>,
    State(state): State<ModelsState<R>>,
) -> Response {
    let Some(Extension(requester)) = principal else {
        return internal_error();
    };
    let Ok(host) = HostId::parse(raw_host) else {
        return coded("host_not_found", 404);
    };
    let record = match state.computers.read_computer(host.clone()).await {
        Ok(record) => record,
        Err(_) => return internal_error(),
    };
    let Some(owned) = find_owned_computer(&requester, record) else {
        return coded("host_not_found", 404);
    };
    if owned.record().revoked_at.is_some() {
        return coded("host_revoked", 409);
    }
    if owned.record().finalized_at.is_none() {
        return coded("host_not_active", 409);
    }
    let runtime = match query.runtime.as_str() {
        "claude" => ModelRuntime::Claude,
        "trae" => ModelRuntime::Trae,
        "codex" => ModelRuntime::Codex,
        "pi" => ModelRuntime::Pi,
        "grok" => ModelRuntime::Grok,
        "opencode" => ModelRuntime::Opencode,
        "antigravity" => ModelRuntime::Antigravity,
        _ => return coded("runtime_models_unsupported", 400),
    };
    let custody = match state.data_plane.resolve(&host) {
        Ok(Some(custody)) => custody,
        Ok(None) => return coded("computer_offline", 503),
        Err(_) => return coded("runtime_models_unavailable", 502),
    };
    let coordinate = custody.clone();
    let force = matches!(query.force.as_deref(), Some("1" | "true"));
    match runtime_models::probe(
        &state.data_plane,
        RuntimeModelsRequest::new(custody, runtime, force),
    )
    .await
    {
        RuntimeModelsOutcome::Detected(models) => {
            let Some(response) = models.response_for(&coordinate) else {
                return internal_error();
            };
            Json(response).into_response()
        }
        RuntimeModelsOutcome::AttachPending => coded("computer_offline", 503),
        RuntimeModelsOutcome::Timeout => coded("daemon_timeout", 504),
        RuntimeModelsOutcome::Unavailable => coded("runtime_models_unavailable", 502),
        RuntimeModelsOutcome::TransportContractViolation => internal_error(),
    }
}

fn coded(code: &'static str, status: u16) -> Response {
    (
        axum::http::StatusCode::from_u16(status).unwrap(),
        Json(serde_json::json!({ "error": code, "error_code": code })),
    )
        .into_response()
}
