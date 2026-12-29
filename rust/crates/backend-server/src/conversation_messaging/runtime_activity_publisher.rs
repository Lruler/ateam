//! Runtime activity projection onto the scope-event wire, keyed by runtime scope.

use std::{future::Future, pin::Pin, sync::Arc};

use ateam_backend_core::host_runtime::runtime_event::RuntimeActivityPayload;
use serde_json::{Value, json};

use crate::{
    foundation::{scope_event_transport::ScopeEventHub, scope_event_wire::ProductEvent},
    host_runtime::runtime_event_settlement::{
        ConversationRuntimeProjectionFact, ConversationRuntimeProjectionPort, LiveProjectionFailure,
    },
};
use ateam_backend_core::{
    conversation_messaging::messaging::unread::ConversationHumanAudience,
    foundation::{
        identity::{ConversationId, UserId},
        persistence::PersistenceFailure,
        scope_event::EventScope,
    },
};

/// Object-safe audience lookup so the activity publisher can fan a run-state
/// change out to every human participant's `viewer:self` scope. The sidebar
/// subscribes once to that scope instead of once per conversation.
pub trait ConversationViewerAudience: Send + Sync {
    fn human_participants(
        &self,
        conversation: ConversationId,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<UserId>, PersistenceFailure>> + Send + '_>>;
}

impl<R> ConversationViewerAudience for R
where
    R: ConversationHumanAudience + Send + Sync + 'static,
{
    fn human_participants(
        &self,
        conversation: ConversationId,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<UserId>, PersistenceFailure>> + Send + '_>> {
        // The conversation id is owned by the boxed future so the only borrowed
        // lifetime is `&self`; the underlying RPITIT also captures the argument's
        // lifetime, which cannot outlive this call as a reference.
        Box::pin(
            async move { ConversationHumanAudience::human_participants(self, &conversation).await },
        )
    }
}

#[derive(Clone)]
pub struct HubRuntimeActivityPublisher {
    hub: ScopeEventHub,
    audience: Option<Arc<dyn ConversationViewerAudience>>,
}

impl ScopeEventHub {
    pub fn runtime_activity_publisher(
        &self,
        audience: Option<Arc<dyn ConversationViewerAudience>>,
    ) -> HubRuntimeActivityPublisher {
        HubRuntimeActivityPublisher {
            hub: self.clone(),
            audience,
        }
    }
}

impl ConversationRuntimeProjectionPort for HubRuntimeActivityPublisher {
    fn publish(
        &self,
        fact: ConversationRuntimeProjectionFact,
    ) -> Result<(), LiveProjectionFailure> {
        let agent_scope = match &fact {
            ConversationRuntimeProjectionFact::AgentEvent { scope, .. }
            | ConversationRuntimeProjectionFact::Activity { scope, .. }
            | ConversationRuntimeProjectionFact::RefinedToolCall { scope, .. } => match scope {
                ateam_backend_core::host_runtime::runtime_credential::RuntimeScope::AgentSlot {
                    agent,
                } => Some(EventScope::Agent(agent.clone())),
                _ => None,
            },
            _ => None,
        };
        let (conversation, event) = match fact {
            ConversationRuntimeProjectionFact::AgentActivity {
                conversation,
                state,
            } => {
                let payload =
                    serde_json::to_value(&state).map_err(LiveProjectionFailure::from_source)?;
                let sidebar_payload = serde_json::to_value(state.sidebar_projection())
                    .map_err(LiveProjectionFailure::from_source)?;
                self.mirror_to_viewers(&conversation, &sidebar_payload);
                (conversation, ProductEvent::AgentActivity(payload))
            }
            ConversationRuntimeProjectionFact::AgentInitTimeout {
                conversation,
                agent,
                reason,
                elapsed_ms,
                timeout_ms,
                retrying,
                retry_attempt,
                max_retries,
                cooldown_until,
            } => (
                conversation,
                ProductEvent::AgentInitTimeout(json!({
                    "agent_id": agent.as_str(),
                    "reason": reason.as_str(),
                    "elapsed_ms": elapsed_ms,
                    "timeout_ms": timeout_ms,
                    "retrying": retrying,
                    "retry_attempt": retry_attempt,
                    "max_retries": max_retries,
                    "cooldown_until": cooldown_until,
                })),
            ),
            ConversationRuntimeProjectionFact::CompactionStale {
                conversation,
                agent,
                elapsed_ms,
            } => (
                conversation,
                ProductEvent::CompactionStale(json!({
                    "agent_id": agent.as_str(),
                    "elapsed_ms": elapsed_ms,
                })),
            ),
            ConversationRuntimeProjectionFact::AgentEvent {
                scope: _,
                conversation,
                agent,
                event,
            } => (
                conversation,
                ProductEvent::AgentEvent(json!({
                    "agent_id": agent.as_str(),
                    "event": event,
                })),
            ),
            ConversationRuntimeProjectionFact::Activity { id, fact, .. } => {
                let conversation = fact.conversation().clone();
                let payload = activity_payload_value(fact.payload())?;
                (
                    conversation,
                    ProductEvent::ConversationActivity(json!({
                        "id": id,
                        "conversation_id": fact.conversation().as_str(),
                        "agent_id": fact.agent().as_str(),
                        "kind": fact.kind().as_str(),
                        "payload": payload,
                        "created_at": fact.created_at().as_unix_millis(),
                    })),
                )
            }
            ConversationRuntimeProjectionFact::RefinedToolCall {
                scope: _,
                conversation,
                agent,
                activity,
            } => {
                let payload = serde_json::from_str::<Value>(activity.payload_json())
                    .map_err(LiveProjectionFailure::from_source)?;
                (
                    conversation.clone(),
                    ProductEvent::ConversationActivity(json!({
                        "id": activity.id(),
                        "conversation_id": conversation.as_str(),
                        "agent_id": agent.as_str(),
                        "kind": "tool_call",
                        "payload": payload,
                        "created_at": activity.created_at().as_unix_millis(),
                    })),
                )
            }
        };
        let event = match (agent_scope.is_some(), event) {
            (true, ProductEvent::ConversationActivity(mut payload)) => {
                if let Some(object) = payload.as_object_mut() {
                    object.remove("conversation_id");
                }
                ProductEvent::AgentStreamActivity(payload)
            }
            (_, event) => event,
        };
        self.hub
            .publish(
                agent_scope.unwrap_or(EventScope::ConversationSide(conversation)),
                event,
            )
            .map_err(LiveProjectionFailure::from_source)
    }
}

impl HubRuntimeActivityPublisher {
    /// Best-effort mirror of a run-state change onto every human participant's
    /// `viewer:self` scope, for the sidebar's running indicator. The
    /// conversation-side publish above stays the ordered, authoritative stream;
    /// this one is spawned because participant lookup is async and the
    /// projection port is synchronous. A lookup failure only costs the sidebar
    /// one frame until its next snapshot.
    fn mirror_to_viewers(&self, conversation: &ConversationId, state: &serde_json::Value) {
        let Some(audience) = &self.audience else {
            return;
        };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let hub = self.hub.clone();
        let audience = Arc::clone(audience);
        let conversation = conversation.clone();
        let payload = state.clone();
        runtime.spawn(async move {
            let viewers = match audience.human_participants(conversation).await {
                Ok(viewers) => viewers,
                Err(cause) => {
                    tracing::warn!(
                        error = crate::foundation::safe_log_field::safe_display(&cause),
                        "agent-activity viewer audience lookup failed"
                    );
                    return;
                }
            };
            for viewer in viewers {
                if let Err(cause) = hub.publish(
                    EventScope::Viewer(viewer),
                    ProductEvent::AgentActivity(payload.clone()),
                ) {
                    tracing::warn!(
                        error = crate::foundation::safe_log_field::safe_display(&cause),
                        "agent-activity viewer mirror publish failed"
                    );
                }
            }
        });
    }
}

fn activity_payload_value(
    payload: &RuntimeActivityPayload,
) -> Result<Value, LiveProjectionFailure> {
    Ok(match payload {
        RuntimeActivityPayload::None => Value::Null,
        RuntimeActivityPayload::TurnUsage(usage) => json!({ "usage": usage }),
        RuntimeActivityPayload::Text { text } => json!({ "text": text }),
        RuntimeActivityPayload::ToolCall {
            name,
            input_json,
            tool_json,
            tool_call_id,
        } => {
            let mut value = json!({
                "name": name,
                "input": serde_json::from_str::<Value>(input_json)
                    .map_err(LiveProjectionFailure::from_source)?,
                "tool_call_id": tool_call_id,
            });
            if let Some(tool_json) = tool_json {
                value["tool"] = serde_json::from_str::<Value>(tool_json)
                    .map_err(LiveProjectionFailure::from_source)?;
            }
            value
        }
        RuntimeActivityPayload::ToolOutput {
            name,
            tool_call_id,
            outcome,
        } => json!({
            "name": name, "tool_call_id": tool_call_id, "outcome": outcome,
        }),
        RuntimeActivityPayload::ApiResponse { status, message } => {
            json!({ "status": status, "message": message })
        }
        RuntimeActivityPayload::Error {
            message,
            code,
            fatal,
        } => json!({ "message": message, "code": code, "fatal": fatal }),
        RuntimeActivityPayload::ParsedEventDropped {
            parsed_kind,
            encoded_bytes,
            reason,
        } => json!({
            "parsed_kind": parsed_kind, "encoded_bytes": encoded_bytes, "reason": reason,
        }),
        RuntimeActivityPayload::MessageReceived { count } => json!({ "count": count }),
    })
}
