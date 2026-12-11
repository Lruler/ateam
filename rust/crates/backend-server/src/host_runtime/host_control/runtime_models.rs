//! CLI model discovery on the owning computer, bound to its connection custody.
//! The server never launches a local CLI to answer for a remote computer.

use super::wire_number::js_safe_integer;
use crate::application_orchestration::daemon_delivery::{
    HostDataPlaneCustody, HostDataPlaneFailure, HostDataPlaneRequest, OwningHostDataPlane, command,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Duration};

pub struct RuntimeModelsRequest {
    custody: HostDataPlaneCustody,
    runtime: ModelRuntime,
    force: bool,
}

impl RuntimeModelsRequest {
    pub fn new(custody: HostDataPlaneCustody, runtime: ModelRuntime, force: bool) -> Self {
        Self {
            custody,
            runtime,
            force,
        }
    }
}

pub enum RuntimeModelsOutcome {
    Detected(RuntimeModels),
    AttachPending,
    Timeout,
    Unavailable,
    TransportContractViolation,
}

pub struct RuntimeModels {
    custody: HostDataPlaneCustody,
    response: RuntimeModelsResponse,
}

impl RuntimeModels {
    pub fn response_for(&self, custody: &HostDataPlaneCustody) -> Option<&RuntimeModelsResponse> {
        (self.custody == *custody).then_some(&self.response)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelRuntime {
    Claude,
    Trae,
    Codex,
    Pi,
    Grok,
    Opencode,
    Antigravity,
}

#[derive(Deserialize, Serialize)]
struct ModelReasoning {
    supported_efforts: Vec<String>,
}

#[derive(Deserialize, Serialize)]
pub struct RuntimeModelsResponse {
    runtime: ModelRuntime,
    models: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_names: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reasoning_by_model: Option<BTreeMap<String, ModelReasoning>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_model: Option<String>,
    detected_at: i64,
}

impl RuntimeModelsResponse {
    fn decode(value: Value, expected: ModelRuntime) -> Option<Self> {
        let response: Self = serde_json::from_value(value).ok()?;
        if response.runtime != expected
            || response.detected_at < 0
            || !js_safe_integer(response.detected_at)
            || response.default_model.as_ref().is_some_and(|id| !response.models.contains(id))
            || response.model_names.as_ref().is_some_and(|rows| rows.len() > 512 || rows.iter().any(|(id, name)|
                !response.models.contains(id) || name.trim().is_empty() || name.encode_utf16().count() > 256))
            || response.reasoning_by_model.as_ref().is_some_and(|rows| rows.len() > 512 || rows.iter().any(|(id, config)|
                !response.models.contains(id) || config.supported_efforts.len() > 32 || config.supported_efforts.iter().any(|v|
                    !silverhand_backend_core::identity_access::agents::runtime_capability::valid_antigravity_effort(v))))
            || response.models.len() > 512
            || response.models.iter().any(|name| {
                name.trim().is_empty() || name.trim() != name || name.encode_utf16().count() > 256
            })
        {
            return None;
        }
        Some(response)
    }
}

pub async fn probe(
    dispatch: &OwningHostDataPlane,
    request: RuntimeModelsRequest,
) -> RuntimeModelsOutcome {
    let answer = match dispatch
        .dispatch(HostDataPlaneRequest {
            custody: request.custody.clone(),
            command: command::runtime_models(
                json!({ "runtime": request.runtime, "force": request.force }),
            ),
            // Host resolution plus a bounded 15-second CLI query, with transport headroom.
            timeout: Duration::from_secs(30),
        })
        .await
    {
        Ok(answer) => answer,
        Err(failure) => {
            return match failure {
                HostDataPlaneFailure::NoCurrentDaemon
                | HostDataPlaneFailure::ConnectionGenerationMismatch
                | HostDataPlaneFailure::DaemonInstanceMismatch
                | HostDataPlaneFailure::NotDispatched => RuntimeModelsOutcome::AttachPending,
                HostDataPlaneFailure::TimedOut => RuntimeModelsOutcome::Timeout,
                HostDataPlaneFailure::Refused(_)
                | HostDataPlaneFailure::Ambiguous
                | HostDataPlaneFailure::ProtocolCorruption
                | HostDataPlaneFailure::RegistryUnavailable => RuntimeModelsOutcome::Unavailable,
            };
        }
    };
    let Ok(value) = answer.into_result_for(&request.custody) else {
        return RuntimeModelsOutcome::TransportContractViolation;
    };
    let Some(response) = RuntimeModelsResponse::decode(value, request.runtime) else {
        return RuntimeModelsOutcome::Unavailable;
    };
    RuntimeModelsOutcome::Detected(RuntimeModels {
        custody: request.custody,
        response,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_models_decode_names_and_allow_empty_lists() {
        for runtime in [
            ModelRuntime::Trae,
            ModelRuntime::Claude,
            ModelRuntime::Codex,
            ModelRuntime::Pi,
            ModelRuntime::Grok,
            ModelRuntime::Opencode,
            ModelRuntime::Antigravity,
        ] {
            for models in [json!([]), json!(["claude-gpt-6-1-sol", "custom-model"])] {
                let value = json!({ "runtime": runtime, "models": models, "detected_at": 42 });
                let response = RuntimeModelsResponse::decode(value.clone(), runtime).unwrap();
                assert_eq!(serde_json::to_value(response).unwrap(), value);
            }
        }
    }

    #[test]
    fn runtime_models_reject_invalid_payloads() {
        for value in [
            json!({ "runtime": "codex", "models": [], "detected_at": 42 }),
            json!({ "runtime": "claude", "models": [], "detected_at": 42 }),
            json!({ "runtime": "trae", "models": [""], "detected_at": 42 }),
            json!({ "runtime": "trae", "models": [" Seed "], "detected_at": 42 }),
            json!({ "runtime": "trae", "models": [5], "detected_at": 42 }),
            json!({ "runtime": "trae", "models": [], "detected_at": -1 }),
            json!({ "runtime": "trae", "models": [], "detected_at": 0.5 }),
            json!({ "runtime": "trae", "models": [], "detected_at": 9_007_199_254_740_992_i64 }),
            json!({ "runtime": "trae", "models": vec!["model"; 513], "detected_at": 42 }),
            json!({ "runtime": "trae", "models": ["x".repeat(257)], "detected_at": 42 }),
        ] {
            assert!(RuntimeModelsResponse::decode(value, ModelRuntime::Trae).is_none());
        }
    }
}
