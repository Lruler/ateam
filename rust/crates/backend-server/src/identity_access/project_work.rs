use crate::foundation::http_error::json_error;
use ateam_backend_core::{
    conversation_messaging::messaging::task::TaskId,
    foundation::identity::{UserId, WorkspaceId},
    identity_access::{
        project_work::{
            LinkProjectDmEvidence, ProjectRuntimeSnapshot, ProjectWorkStore,
            deliveries::{AcceptLeadDelivery, DeliveryQuery},
        },
        workspace_creation::WorkspaceProvisionClock,
    },
};
use axum::{
    Json, Router,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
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
        .route("/api/projects/{id}/deliveries", get(deliveries::<S, R, C>))
        .route(
            "/api/projects/{id}/deliveries/accept",
            post(accept_lead_delivery::<S, R, C>),
        )
        .route("/api/projects/{id}/team-activity", get(read::<S, R, C>))
        .route(
            "/api/projects/{id}/team-activity/task/{task}/dm-evidence",
            get(dm_evidence::<S, R, C>).post(link_dm_evidence::<S, R, C>),
        )
        .with_state((store, runs, clock))
}

async fn accept_lead_delivery<
    S: ProjectWorkStore,
    R: ProjectRunSource,
    C: WorkspaceProvisionClock + Clone + 'static,
>(
    State((store, _, clock)): State<(S, R, C)>,
    Extension(viewer): Extension<UserId>,
    Path(id): Path<String>,
    Json(request): Json<AcceptLeadDelivery>,
) -> Response {
    let Ok(project) = WorkspaceId::parse(id) else {
        return json_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    match store
        .accept_lead_delivery(&viewer, &project, request, clock.now_ms())
        .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => super::project::error(error),
    }
}

async fn deliveries<
    S: ProjectWorkStore,
    R: ProjectRunSource,
    C: WorkspaceProvisionClock + Clone + 'static,
>(
    State((store, _, clock)): State<(S, R, C)>,
    Extension(viewer): Extension<UserId>,
    Path(id): Path<String>,
    Query(query): Query<DeliveryQuery>,
) -> Response {
    let Ok(project) = WorkspaceId::parse(id) else {
        return json_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    match store
        .deliveries(&viewer, &project, query, clock.now_ms())
        .await
    {
        Ok(page) => (
            [(axum::http::header::CACHE_CONTROL, "private, no-store")],
            Json(page),
        )
            .into_response(),
        Err(error) => super::project::error(error),
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use ateam_backend_sqlite::identity_access::project::SqliteProjects;
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use serde_json::json;
    use sqlx::{Executor, sqlite::SqlitePoolOptions};
    use tower::ServiceExt;

    #[derive(Clone)]
    struct Offline;
    impl ProjectRunSource for Offline {
        type Error = std::convert::Infallible;
        fn project_runtime_snapshot(&self) -> Result<ProjectRuntimeSnapshot, Self::Error> {
            panic!("delivery history must be available offline");
        }
    }
    impl WorkspaceProvisionClock for Offline {
        fn now_ms(&self) -> i64 {
            21 * 86_400_000
        }
    }

    async fn fixture() -> (sqlx::SqlitePool, Router) {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        pool.execute(sqlx::raw_sql(include_str!(
            "../../../../../rust/test-fixtures/migration-baseline/schema-current.sql"
        )))
        .await
        .unwrap();
        pool.execute(sqlx::raw_sql(
            "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('u','u','User',1,1);
             INSERT INTO workspaces(id,name,name_key,owner_user_id,created_at,updated_at) VALUES('p','P','p','u',1,1);
             INSERT INTO workspace_users VALUES('p','u',1,'owner');
             INSERT INTO conversations(id,workspace_id,placement_kind,roster_policy,title,title_key,status,created_at,updated_at)
               VALUES('c','p','workspace','open','C','c','idle',1,1);
             INSERT INTO conversation_users VALUES('c','u',1);
             INSERT INTO tasks(id,workspace_id,task_number,conversation_id,title,status,creator_kind,created_at,board_key)
               VALUES ('old','p',1,'c','Older','done','system',1,'ws:p'),
                      ('new','p',2,'c','Newer','todo','system',2,'ws:p');"
        )).await.unwrap();
        let app = router(SqliteProjects::from_pool(pool.clone()), Offline, Offline)
            .layer(Extension(UserId::parse("u").unwrap()));
        (pool, app)
    }

    #[tokio::test]
    async fn delivery_route_pages_and_rechecks_membership_without_live_runtime() {
        let (pool, app) = fixture().await;
        let request = |q: &str| {
            app.clone().oneshot(
                Request::builder()
                    .uri(format!("/api/projects/p/deliveries?{q}"))
                    .body(Body::empty())
                    .unwrap(),
            )
        };
        for (q, id, next, total) in [
            ("limit=1", "task:new", json!("2"), 2),
            ("limit=1&cursor=2", "task:old", json!(null), 2),
            ("id=task%3Aold", "task:old", json!(null), 1),
            ("task_id=new", "task:new", json!(null), 1),
        ] {
            let response = request(q).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()["cache-control"], "private, no-store");
            let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
            let data: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(data["total"], total);
            assert_eq!(data["next_cursor"], next);
            assert_eq!(data["items"][0]["id"], id);
        }
        for q in ["limit=0", "limit=101", "cursor=-1", "task_id=new&run_id=r"] {
            assert_eq!(
                request(q).await.unwrap().status(),
                StatusCode::UNPROCESSABLE_ENTITY
            );
        }
        pool.execute("DELETE FROM workspace_users").await.unwrap();
        assert_eq!(
            request("task_id=new").await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn lead_accept_route_uses_current_evidence_once_and_requires_membership() {
        let (pool, app) = fixture().await;
        pool.execute(sqlx::raw_sql(r#"
           INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,metadata,seq,created_at)
               VALUES ('src','c','user','u','Plan','{"lead_agent_id":"a"}',1,12);
           INSERT INTO messages(id,conversation_id,thread_root_id,from_kind,content,metadata,seq,created_at)
               VALUES ('dispatch','c','src','system','Assigned','{"subtype":"task_create","task_id":"old"}',2,13);
           UPDATE conversations SET latest_message_seq=2 WHERE id='c';
           UPDATE tasks SET thread_root_id='src' WHERE id='old';
           INSERT INTO message_task_delegations(task_id,event_message_id,source_message_id,initial_agent_id,initial_title,report_message_id) VALUES ('old','dispatch','src','a','Older',null);
        "#)).await.unwrap();
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/projects/p/deliveries?id=lead%3Asrc")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
        let data: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let item = &data["items"][0];
        assert_eq!(item["lead"]["accepted"], false);
        let accept = |evidence: &str| {
            app.clone().oneshot(
                Request::post("/api/projects/p/deliveries/accept")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"id":item["id"],"evidence":evidence}).to_string(),
                    ))
                    .unwrap(),
            )
        };
        let token = item["lead"]["evidence"].as_str().unwrap();
        assert_eq!(
            accept("stale").await.unwrap().status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            accept(token).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(accept(token).await.unwrap().status(), StatusCode::CONFLICT);
        pool.execute("DELETE FROM conversation_users")
            .await
            .unwrap();
        assert_eq!(accept(token).await.unwrap().status(), StatusCode::NOT_FOUND);
    }
}
