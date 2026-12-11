use super::workspace_deletion::WorkspaceDeletionAftermath;
use crate::foundation::scope_event_transport::ScopeEventHub;
use axum::{
    Json, Router,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{delete, get},
};
use serde::Deserialize;
use silverhand_backend_core::{
    foundation::{identity::UserId, persistence::PersistenceFailure},
    identity_access::archive_purge::{ArchiveKind, ArchivePurgeStore},
};
use std::{future::Future, sync::Arc};

pub trait ArchiveDiskCleanup: Clone + Send + Sync + 'static {
    /// False means a committed removal still has physical cleanup to retry.
    fn reclaim(&self) -> impl Future<Output = bool> + Send;
}

struct PurgeState<W, A, C> {
    store: W,
    aftermath: A,
    cleanup: C,
    hub: ScopeEventHub,
}

pub fn router<W: ArchivePurgeStore, A: WorkspaceDeletionAftermath, C: ArchiveDiskCleanup>(
    store: W,
    aftermath: A,
    cleanup: C,
    hub: ScopeEventHub,
) -> Router {
    Router::new()
        .route("/api/archived/purge-targets", get(previews::<W, A, C>))
        .route("/api/archived/{kind}/{id}", delete(purge::<W, A, C>))
        .with_state(Arc::new(PurgeState {
            store,
            aftermath,
            cleanup,
            hub,
        }))
}

async fn previews<W: ArchivePurgeStore, A: WorkspaceDeletionAftermath, C: ArchiveDiskCleanup>(
    State(state): State<Arc<PurgeState<W, A, C>>>,
    Extension(viewer): Extension<UserId>,
) -> Response {
    match state.store.previews(&viewer).await {
        Ok(items) => Json(items).into_response(),
        Err(error) => storage_error(error),
    }
}

#[derive(Deserialize)]
struct Confirmation {
    archived_at: i64,
    version: String,
}

async fn purge<W: ArchivePurgeStore, A: WorkspaceDeletionAftermath, C: ArchiveDiskCleanup>(
    State(state): State<Arc<PurgeState<W, A, C>>>,
    Extension(viewer): Extension<UserId>,
    Path((kind, id)): Path<(ArchiveKind, String)>,
    Query(confirmation): Query<Confirmation>,
) -> Response {
    let plan = match state.store.purge(&viewer,kind,&id,confirmation.archived_at,&confirmation.version).await {
        Ok(Some(plan)) => plan,
        Ok(None) => return (StatusCode::CONFLICT, Json(serde_json::json!({"code":"archive_target_changed","error":"Archived item is no longer available for clearing"}))).into_response(),
        Err(error) => return storage_error(error),
    };
    state.aftermath.terminalize_and_sweep(&plan).await;
    match kind {
        ArchiveKind::Workspace => state.aftermath.announce_removed(&plan).await,
        ArchiveKind::Channel => {
            for conversation in &plan.conversation_ids {
                if let Err(error) = state
                    .hub
                    .publish_workspace_channels_changed(&plan.workspace, conversation)
                {
                    tracing::warn!(%error,"archive purge channel notification failed");
                }
            }
        }
    }
    Json(serde_json::json!({"disk_cleanup_pending": !state.cleanup.reclaim().await}))
        .into_response()
}

fn storage_error(error: PersistenceFailure) -> Response {
    tracing::error!(
        error_chain = crate::foundation::safe_log_field::safe_display(
            &crate::foundation::error::describe(&error)
        ),
        "archive purge operation failed"
    );
    StatusCode::INTERNAL_SERVER_ERROR.into_response()
}
