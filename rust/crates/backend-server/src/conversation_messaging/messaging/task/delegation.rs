//! An authenticated human may delegate work only from an accessible group message.
use super::aftermath::{TaskAftermathTrigger, TaskMutationAftermath, run_aftermath};
use crate::foundation::http_error::plain_500;
use crate::foundation::wire_admission::{ValidatedJson, ValidatedJsonRejection};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
};
use serde::Deserialize;
use serde_json::json;
use ateam_backend_core::{
    conversation_messaging::messaging::MessageId,
    conversation_messaging::messaging::task::{SourceMessageId, TaskId, TaskTitle, delegation::*},
    foundation::identity::{AgentId, ConversationId, UserId},
};

#[derive(Deserialize, garde::Validate)]
#[serde(deny_unknown_fields)]
struct Body {
    #[garde(skip)]
    assignments: Vec<Item>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    agent_id: String,
    title: String,
    step_id: Option<String>,
    #[serde(default)]
    independent_review: bool,
    #[serde(default)]
    depends_on: Vec<String>,
}

#[derive(Deserialize, garde::Validate)]
#[serde(deny_unknown_fields)]
struct WorkflowBody {
    #[garde(skip)]
    key: String,
    #[garde(skip)]
    content: String,
    #[garde(skip)]
    assignments: Vec<Item>,
}

#[derive(Deserialize)]
struct RetryQuery {
    task_id: Option<String>,
}

pub fn message_delegation_router<W: MessageDelegationStore, A: TaskMutationAftermath>(
    write: W,
    aftermath: A,
) -> Router {
    Router::new()
        .route("/api/channels/{id}/workflows", post(start_workflow::<W, A>))
        .route(
            "/api/channels/{id}/messages/{mid}/delegations",
            post(delegate::<W, A>).get(list::<W, A>),
        )
        .route(
            "/api/channels/{id}/messages/{mid}/delegations/retry",
            post(retry_lead::<W, A>),
        )
        .with_state(std::sync::Arc::new((write, aftermath)))
}
fn refuse(status: StatusCode, code: &str) -> Response {
    (status, Json(json!({"success":false,"code":code}))).into_response()
}

async fn list<W: MessageDelegationStore, A: TaskMutationAftermath>(
    State(state): State<std::sync::Arc<(W, A)>>,
    Path((cid, mid)): Path<(String, String)>,
    Extension(actor): Extension<UserId>,
) -> Response {
    let (Ok(channel), Ok(source)) = (ConversationId::parse(cid), SourceMessageId::parse(mid))
    else {
        return refuse(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
    };
    finish(
        &state.1,
        &actor,
        state.0.list(&actor, &channel, &source).await,
    )
    .await
}
async fn retry_lead<W: MessageDelegationStore, A: TaskMutationAftermath>(
    State(state): State<std::sync::Arc<(W, A)>>,
    Path((cid, mid)): Path<(String, String)>,
    Extension(actor): Extension<UserId>,
    Query(query): Query<RetryQuery>,
) -> Response {
    let (Ok(channel), Ok(source)) = (ConversationId::parse(cid), SourceMessageId::parse(mid))
    else {
        return refuse(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
    };
    let result = match query.task_id {
        Some(task) => {
            let Ok(task) = TaskId::parse(task) else {
                return refuse(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
            };
            state.0.retry_delivery(&actor, &channel, &source, &task).await
        }
        None => state.0.retry_lead(&actor, &channel, &source).await,
    };
    if let Ok(Ok(list)) = &result
        && let Some((agent, queued_message)) = &list.requeued
        && let Ok(message) = MessageId::parse(queued_message)
    {
        state.1.wake_lead(&channel, agent, &message).await;
    }
    finish(&state.1, &actor, result).await
}
fn parse_items(assignments: Vec<Item>, details: &str) -> Option<Vec<Delegation>> {
    if !(1..=12).contains(&assignments.len()) {
        return None;
    }
    let mut items = Vec::with_capacity(assignments.len());
    for item in assignments {
        let (Ok(agent), Ok(title)) = (AgentId::parse(item.agent_id), TaskTitle::parse(&item.title))
        else {
            return None;
        };
        items.push(Delegation {
            agent,
            title,
            details: details.to_owned(),
            step_id: item.step_id,
            independent_review: item.independent_review,
            depends_on: item.depends_on,
        });
    }
    if !valid_plan(&items) {
        return None;
    }
    Some(items)
}

async fn start_workflow<W: MessageDelegationStore, A: TaskMutationAftermath>(
    State(state): State<std::sync::Arc<(W, A)>>,
    Path(cid): Path<String>,
    Extension(actor): Extension<UserId>,
    body: Result<ValidatedJson<WorkflowBody>, ValidatedJsonRejection>,
) -> Response {
    let invalid = || refuse(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
    let (Ok(channel), Ok(ValidatedJson(body))) = (ConversationId::parse(cid), body) else {
        return invalid();
    };
    let content = body.content.trim();
    if content.is_empty()
        || content.len() > 12000
        || !(12..=100).contains(&body.key.len())
        || body.assignments.iter().any(|a| a.step_id.is_none())
    {
        return invalid();
    }
    let Some(items) = parse_items(body.assignments, content) else {
        return invalid();
    };
    let result = state
        .0
        .start_workflow(&actor, &channel, &body.key, content, &items)
        .await
        .map(|res| {
            res.map(|run| {
                if let Some(root) = run.root
                    && let Ok(message) = super::aftermath::event_dto(&root)
                {
                    state.1.publish_workflow(&channel, message);
                }
                DelegationList {
                    assignments: run.assignments,
                    lead: None,
                    requeued: None,
                }
            })
        });
    finish(&state.1, &actor, result).await
}

async fn delegate<W: MessageDelegationStore, A: TaskMutationAftermath>(
    State(state): State<std::sync::Arc<(W, A)>>,
    Path((cid, mid)): Path<(String, String)>,
    Extension(actor): Extension<UserId>,
    body: Result<ValidatedJson<Body>, ValidatedJsonRejection>,
) -> Response {
    let invalid = || refuse(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
    let Ok(ValidatedJson(body)) = body else {
        return invalid();
    };
    let (Ok(channel), Ok(source)) = (ConversationId::parse(cid), SourceMessageId::parse(mid))
    else {
        return invalid();
    };
    let Some(items) = parse_items(body.assignments, "") else {
        return invalid();
    };
    finish(
        &state.1,
        &actor,
        state
            .0
            .delegate(&actor, &channel, &source, &items)
            .await
            .map(|result| {
                result.map(|assignments| DelegationList {
                    assignments,
                    lead: None,
                    requeued: None,
                })
            }),
    )
    .await
}
async fn finish<A: TaskMutationAftermath>(
    aftermath: &A,
    actor: &UserId,
    records: Result<
        Result<DelegationList, DelegationFailure>,
        ateam_backend_core::foundation::persistence::PersistenceFailure,
    >,
) -> Response {
    let records = match records {
        Err(_) => return plain_500(),
        Ok(Err(e)) => {
            let status = match e {
                DelegationFailure::NotMember => StatusCode::FORBIDDEN,
                DelegationFailure::MissingSource => StatusCode::NOT_FOUND,
                _ => StatusCode::CONFLICT,
            };
            return refuse(status, e.code());
        }
        Ok(Ok(records)) => records,
    };
    let mut assignments = Vec::with_capacity(records.assignments.len());
    for record in records.assignments {
        let created = record.created.is_some();
        if let Some(witness) = record.created {
            let trigger = TaskAftermathTrigger::for_human(witness, actor.clone())
                .wake_only(record.agent.clone());
            run_aftermath(aftermath, &trigger).await;
        }
        let inputs: Vec<_> = record.inputs.iter().map(|input| json!({
            "task_id":input.task_id, "report_message_id":input.report_message_id, "released_at":input.released_at
        })).collect();
        assignments.push(json!({
            "step_id":record.step_id,"independent_review":record.independent_review,"agent_id":record.agent.as_str(),"task_id":record.id.as_str(),"task_number":record.number.get(),
            "assignee_agent_id":record.assignee_agent,"assignee_user_id":record.assignee_user,
            "report_message_id":record.report_message_id,"title":record.title.as_str(),
            "status":record.status.as_str(),"created":created,"inputs":inputs,
            "dispatch_agent_id":record.dispatcher,"assigner_name":record.assigner,
            "assigner_id":record.assigner_id,"requester_name":record.requester,"owner_name":record.owner_name,
            "delivery":match record.delivery {
                DelegationDelivery::Consumed=>"consumed",
                DelegationDelivery::Queued=>"queued", DelegationDelivery::Failed=>"failed"
            }
        }));
    }
    let mut body =
        json!({"assignments":assignments,"supports_handoffs":true,"supports_steps":true});
    if let Some(lead) = records.lead {
        let mut state = json!({"status":lead.status.as_str()});
        if let Some(message_id) = lead.message_id {
            state["message_id"] = json!(message_id);
        }
        if let Some(error) = lead.error {
            state["error"] = json!(error);
        }
        body["lead"] = state;
    }
    Json(body).into_response()
}
