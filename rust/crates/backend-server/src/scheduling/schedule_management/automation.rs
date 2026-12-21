//! User-managed schedules and review rules. Reuse the schedule owner's gate.
//! The write store rechecks creator, room, membership and capability in the transaction.
use super::gate_agent_edit;
use crate::{
    conversation_messaging::messaging::task::event_dto,
    foundation::scope_event_transport::ScopeEventHub,
};
use ateam_backend_core::{
    conversation_messaging::messaging::schedule::{
        ScheduleCreateCommittedEffect,
        automation::{AutomationCommand, AutomationStore},
    },
    foundation::identity::UserId,
    identity_access::agent_detail_read::AgentDetailReadModel,
};
use axum::{
    Json, Router,
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::json;
use std::sync::Arc;
struct Ports<D, W, E> {
    read: D,
    store: W,
    timer: E,
    hub: ScopeEventHub,
}
pub fn router<D, W, E>(read: D, store: W, timer: E, hub: ScopeEventHub) -> Router
where
    D: AgentDetailReadModel + Send + Sync + 'static,
    W: AutomationStore + Send + Sync + 'static,
    E: ScheduleCreateCommittedEffect + Send + Sync + 'static,
{
    Router::new()
        .route("/api/agents/{id}/automations", post(manage::<D, W, E>))
        .with_state(Arc::new(Ports {
            read,
            store,
            timer,
            hub,
        }))
}
async fn manage<
    D: AgentDetailReadModel + Sync,
    W: AutomationStore + Sync,
    E: ScheduleCreateCommittedEffect + Sync,
>(
    State(ports): State<Arc<Ports<D, W, E>>>,
    Path(id): Path<String>,
    actor: Option<Extension<UserId>>,
    body: Result<Json<AutomationCommand>, axum::extract::rejection::JsonRejection>,
) -> Response {
    let (owner, user) = match gate_agent_edit(&ports.read, actor, id, "agent-automation").await {
        Ok(scope) => scope,
        Err(e) => return e.into_response(),
    };
    let Ok(Json(command)) = body else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match ports.store.manage(&user, &owner, command).await {
        Ok(Some(result)) => {
            if let Some(receipt) = &result.receipt
                && !event_dto(receipt).is_ok_and(|message| {
                    ports
                        .hub
                        .publish_system_message(&receipt.conversation_id, message)
                        .is_ok()
                })
            {
                tracing::warn!("delivery receipt committed but live notification failed");
            }
            if result.changed && ports.timer.rearm_near_timer().await.is_err() {
                tracing::warn!("rule committed, awaiting periodic schedule refresh")
            }
            Json(result).into_response()
        }
        Ok(None) => (
            StatusCode::CONFLICT,
            Json(json!({"error":"automation_not_available"})),
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
