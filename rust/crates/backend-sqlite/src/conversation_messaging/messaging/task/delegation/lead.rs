use super::super::write_gate::{GateVerdict, user_gate};
use super::{append_delegations, corrupt, driver, new_id};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ateam_backend_core::{
    conversation_messaging::messaging::{
        MessageContent, MessageId, SendMessageError, ThreadRootId,
        task::{
            AgentEventNames, SourceMessageId, TaskMutationWitness, TaskSystemActor, TaskTitle,
            delegation::{Delegation, LeadDelegationState, LeadDelegationStatus, LeadResolution},
        },
    },
    foundation::{
        identity::{AgentId, ConversationId, UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
    host_runtime::runtime_credential::RuntimePrincipal,
};
use sqlx::{Row, Sqlite, Transaction};

pub(super) struct LeadOrigin {
    pub workspace: WorkspaceId,
    pub root: String,
    pub user: Option<UserId>,
    pub lead: Option<AgentId>,
    pub read_only: bool,
    state: Option<LeadDelegationState>,
    pub(super) structured: bool,
    planning: Option<PlanningDelivery>,
}

pub(super) fn commissioned(workspace:WorkspaceId,root:String)->LeadOrigin{
    LeadOrigin{workspace,root,user:None,lead:None,read_only:false,state:None,structured:false,planning:None}
}

#[derive(Deserialize, Serialize)]
struct PlanningDelivery {
    id: String,
    inbox_id: i64,
    owner: String,
    generation: i64,
    daemon_instance: String,
    agent_slot: bool,
}

pub(in crate::conversation_messaging) async fn is_available(
    tx: &mut Transaction<'_, Sqlite>,
    channel: &ConversationId,
    agent: &AgentId,
) -> Result<bool, PersistenceFailure> {
    let workspace = sqlx::query_scalar::<_, String>(
        "SELECT c.workspace_id FROM conversations c
         JOIN conversation_agents ca ON ca.conversation_id=c.id
         JOIN workspace_members wm ON wm.workspace_id=c.workspace_id AND wm.agent_id=ca.agent_id
         JOIN agents a ON a.id=ca.agent_id
         WHERE c.id=? AND c.placement_kind='workspace' AND a.id=?
           AND a.deletion_started_at IS NULL AND a.materialization_status='active'",
    )
    .bind(channel.as_str())
    .bind(agent.as_str())
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?;
    let Some(workspace) = workspace else {
        return Ok(false);
    };
    crate::foundation::capability::agent_has_workspace_capability(
        &mut **tx, &workspace, agent.as_str(), "send_messages",
    ).await.map_err(driver)
}

pub(super) async fn read_lead_origin(
    tx: &mut Transaction<'_, Sqlite>,
    channel: &ConversationId,
    source: &SourceMessageId,
) -> Result<Option<LeadOrigin>, PersistenceFailure> {
    let row = sqlx::query(
        "SELECT c.workspace_id,c.closed_at,c.archived_at,
                COALESCE(m.thread_root_id,m.id) AS root,
                m.from_user_id,m.from_kind,m.thread_root_id,m.metadata
           FROM messages m JOIN conversations c ON c.id=m.conversation_id
          WHERE m.id=? AND m.conversation_id=? AND c.placement_kind='workspace'
            AND m.from_kind IN ('user','agent')",
    )
    .bind(source.as_str())
    .bind(channel.as_str())
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?;
    let Some(row) = row else { return Ok(None) };
    let metadata = row
        .get::<Option<String>, _>("metadata")
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok());
    let lead = if row.get::<&str, _>("from_kind") == "user"
        && row.get::<Option<&str>, _>("thread_root_id").is_none()
    {
        metadata
            .as_ref()
            .and_then(|value| value.get("lead_agent_id")?.as_str())
            .and_then(|id| AgentId::parse(id).ok())
    } else {
        None
    };
    let state = metadata
        .as_ref()
        .and_then(|metadata| metadata.get("lead_dispatch"))
        .and_then(|value| {
            let status = match value.get("status")?.as_str()? {
                "planning" => LeadDelegationStatus::Planning,
                "awaiting_alignment" => LeadDelegationStatus::AwaitingAlignment,
                "dispatched" => LeadDelegationStatus::Dispatched,
                "failed" => LeadDelegationStatus::Failed,
                _ => return None,
            };
            Some(LeadDelegationState {
                status,
                message_id: value
                    .get("message_id")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned),
                error: value
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned),
            })
        });
    Ok(Some(LeadOrigin {
        workspace: WorkspaceId::parse(row.get::<String, _>("workspace_id"))
            .map_err(|_| corrupt("delegation.workspace"))?,
        root: row.get("root"),
        user: row
            .get::<Option<String>, _>("from_user_id")
            .map(UserId::parse)
            .transpose()
            .map_err(|_| corrupt("delegation.source_user"))?,
        lead,
        read_only: row.get::<Option<i64>, _>("closed_at").is_some()
            || row.get::<Option<i64>, _>("archived_at").is_some(),
        state,
        structured: metadata.as_ref().and_then(|m| m.get("lead_protocol")).is_some(),
        planning: metadata
            .and_then(|m| m.get("lead_planning").cloned())
            .and_then(|value| serde_json::from_value(value).ok()),
    }))
}

pub(super) async fn read_state(
    tx: &mut Transaction<'_, Sqlite>,
    origin: &LeadOrigin,
    channel: &ConversationId,
    source: &SourceMessageId,
    has_assignments: bool,
) -> Result<Option<LeadDelegationState>, PersistenceFailure> {
    let Some(agent) = &origin.lead else {
        return Ok(None);
    };
    if has_assignments {
        return Ok(Some(LeadDelegationState {
            status: LeadDelegationStatus::Dispatched,
            message_id: origin
                .state
                .as_ref()
                .and_then(|state| state.message_id.clone()),
            error: None,
        }));
    }
    if !is_available(tx, channel, agent).await? {
        return Ok(Some(LeadDelegationState {
            status: LeadDelegationStatus::Failed,
            message_id: None,
            error: Some("lead_unavailable".to_owned()),
        }));
    }
    if let Some(state) = &origin.state
        && state.status == LeadDelegationStatus::AwaitingAlignment
    {
        return Ok(Some(state.clone()));
    }
    if let Some((_, Some(_))) = latest_input(tx, channel, source, agent).await? {
        return Ok(Some(LeadDelegationState {
            status: LeadDelegationStatus::Failed,
            message_id: None,
            error: Some("lead_delivery_failed".to_owned()),
        }));
    }
    if !origin.structured {
        if let Some((id, _)) = find_legacy_plan(tx, origin, channel, source).await? {
            return Ok(Some(LeadDelegationState {
                status: LeadDelegationStatus::ProposalReady,
                message_id: Some(id),
                error: None,
            }));
        }
        if origin.state.as_ref().is_none_or(|state| state.status == LeadDelegationStatus::Planning) {
            return Ok(Some(LeadDelegationState {
                status: LeadDelegationStatus::Failed,
                message_id: None,
                error: Some("legacy_lead_retry_required".to_owned()),
            }));
        }
    }
    if let Some(state) = &origin.state {
        if state.status == LeadDelegationStatus::Planning
            && let Some(planning) = &origin.planning
            && turn_finished(tx, channel, agent, planning).await?
        {
            return Ok(Some(LeadDelegationState {
                status: LeadDelegationStatus::Failed,
                message_id: None,
                error: Some("lead_turn_finished_without_plan".to_owned()),
            }));
        }
        return Ok(Some(state.clone()));
    }
    Ok(Some(LeadDelegationState {
        status: LeadDelegationStatus::Planning,
        message_id: None,
        error: None,
    }))
}

pub(super) async fn requeue(
    tx: &mut Transaction<'_, Sqlite>,
    channel: &ConversationId,
    source: &SourceMessageId,
    agent: &AgentId,
) -> Result<Option<String>, PersistenceFailure> {
    let Some((message, _)) = latest_input(tx, channel, source, agent).await? else {
        return Ok(None);
    };
    let updated = sqlx::query(
        "UPDATE conversation_inboxes SET delivered_at=NULL,failed_at=NULL,failed_reason=NULL
          WHERE conversation_id=? AND message_id=? AND agent_id=? AND delivery_kind='turn'
            AND in_flight_owner IS NULL",
    )
    .bind(channel.as_str())
    .bind(&message)
    .bind(agent.as_str())
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    if updated.rows_affected() == 0 {
        return Ok(None);
    }
    clear_planning(tx, source).await?;
    Ok(Some(message))
}

async fn latest_input(
    tx: &mut Transaction<'_, Sqlite>,
    channel: &ConversationId,
    source: &SourceMessageId,
    agent: &AgentId,
) -> Result<Option<(String, Option<i64>)>, PersistenceFailure> {
    sqlx::query_as(
        "SELECT i.message_id,i.failed_at FROM conversation_inboxes i
          JOIN messages m ON m.id=i.message_id
         WHERE i.conversation_id=? AND i.agent_id=? AND i.delivery_kind='turn'
           AND (i.message_id=? OR (m.thread_root_id=? AND m.from_kind='user' AND
             CASE WHEN json_valid(m.metadata) THEN json_extract(m.metadata,'$.lead_followup_agent_id') END=i.agent_id))
         ORDER BY m.seq DESC LIMIT 1",
    )
    .bind(channel.as_str())
    .bind(agent.as_str())
    .bind(source.as_str())
    .bind(source.as_str())
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)
}

pub(super) async fn find_legacy_plan(
    tx: &mut Transaction<'_, Sqlite>,
    origin: &LeadOrigin,
    channel: &ConversationId,
    source: &SourceMessageId,
) -> Result<Option<(String, Vec<Delegation>)>, PersistenceFailure> {
    if origin.structured {
        return Ok(None);
    }
    let Some(lead) = &origin.lead else {
        return Ok(None);
    };
    let expected = format!("ATEAM-LEAD:{}:{}", source.as_str(), lead.as_str());
    let replies = sqlx::query_as::<_, (String, String)>(
        "SELECT id,content FROM messages
          WHERE conversation_id=? AND thread_root_id=? AND from_kind='agent'
            AND from_agent_id=? AND instr(content,?)>0
          ORDER BY seq DESC LIMIT 24",
    )
    .bind(channel.as_str())
    .bind(source.as_str())
    .bind(lead.as_str())
    .bind(&expected)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;
    for (id, content) in replies {
        if let Ok(items) = parse_legacy_assignments(&content, &expected) {
            return Ok(Some((id, items)));
        }
        let mut blocks = content.split("```").skip(1);
        while let (Some(block), Some(_)) = (blocks.next(), blocks.next()) {
            let candidate = format!("```{block}```");
            if let Ok(items) = parse_legacy_assignments(&candidate, &expected) {
                return Ok(Some((id, items)));
            }
        }
    }
    Ok(None)
}

pub(super) async fn write_state(
    tx: &mut Transaction<'_, Sqlite>,
    source: &SourceMessageId,
    state: &LeadDelegationState,
) -> Result<(), PersistenceFailure> {
    let state_json = serde_json::json!({
        "status": state.status.as_str(), "message_id": state.message_id, "error": state.error,
    });
    sqlx::query(
        "UPDATE messages SET metadata=json_set(metadata,'$.lead_dispatch',json(?)) WHERE id=?",
    )
    .bind(state_json.to_string())
    .bind(source.as_str())
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(())
}

async fn clear_planning(
    tx: &mut Transaction<'_, Sqlite>,
    source: &SourceMessageId,
) -> Result<(), PersistenceFailure> {
    sqlx::query(
        "UPDATE messages SET metadata=json_remove(json_set(metadata,'$.lead_protocol',2),'$.lead_planning')
          WHERE id=?",
    )
    .bind(source.as_str())
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(())
}

pub(in crate::conversation_messaging) async fn continue_alignment(
    tx: &mut Transaction<'_, Sqlite>,
    channel: &ConversationId,
    root: &ThreadRootId,
    question: &MessageId,
    actor: &UserId,
) -> Result<AgentId, SendMessageError> {
    let source = SourceMessageId::parse(root.as_str()).map_err(|_| corrupt("delegation.root"))?;
    let Some(origin) = read_lead_origin(tx, channel, &source).await? else {
        return Err(SendMessageError::LeadConflict);
    };
    if origin.user.as_ref() != Some(actor)
        || !origin.state.as_ref().is_some_and(|state| {
            state.status == LeadDelegationStatus::AwaitingAlignment
                && state.message_id.as_deref() == Some(question.as_str())
        })
    {
        return Err(SendMessageError::LeadConflict);
    }
    let Some(lead) = origin.lead else {
        return Err(SendMessageError::LeadConflict);
    };
    if !is_available(tx, channel, &lead).await? {
        return Err(SendMessageError::LeadUnavailable);
    }
    clear_planning(tx, &source).await?;
    write_state(
        tx,
        &source,
        &LeadDelegationState {
            status: LeadDelegationStatus::Planning,
            message_id: None,
            error: None,
        },
    )
    .await?;
    Ok(lead)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawSubmission {
    #[serde(rename = "ref")]
    reference: String,
    summary: Option<String>,
    clarification: Option<String>,
    assignments: Option<Vec<RawAssignment>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawAssignment {
    agent_id: String,
    title: String,
    #[serde(default)]
    details: String,
    step_id: Option<String>,
    #[serde(default)]
    independent_review: bool,
    #[serde(default)]
    depends_on: Vec<String>,
}

fn parse_legacy_assignments(content: &str, expected_ref: &str) -> Result<Vec<Delegation>, ()> {
    let content = content.trim();
    let body = if let Some((intro, fenced)) = content.split_once("```") {
        if intro.len() > 600 || intro.contains("ATEAM-LEAD:") {
            return Err(());
        }
        let (language, body) = fenced.split_once('\n').ok_or(())?;
        if !language.trim().is_empty() && !language.trim().eq_ignore_ascii_case("json") {
            return Err(());
        }
        body.strip_suffix("```").ok_or(())?.trim()
    } else {
        content
    };
    let raw = serde_json::from_str::<RawSubmission>(body).map_err(|_| ())?;
    if raw.reference != expected_ref {
        return Err(());
    }
    match (raw.clarification, raw.assignments) {
        (None, Some(assignments))
            if (1..=12).contains(&assignments.len()) &&
                raw.summary.as_deref().is_none_or(|summary| {
                    let summary = summary.trim();
                    !summary.is_empty() && summary.len() <= 2000 && !summary.contains("ATEAM-LEAD:")
                }) =>
        {
            let mut items = Vec::with_capacity(assignments.len());
            for assignment in assignments {
                let agent = AgentId::parse(assignment.agent_id).map_err(|_| ())?;
                let title = TaskTitle::parse(assignment.title.trim()).map_err(|_| ())?;
                if assignment.details.len() > 3000 {
                    return Err(());
                }
                items.push(Delegation {
                    agent,
                    title,
                    details: assignment.details.trim().to_owned(),
                    step_id: assignment.step_id,
                    independent_review: assignment.independent_review,
                    depends_on: assignment.depends_on,
                });
            }
            super::valid_plan(&items).then_some(items).ok_or(())
        }
        _ => Err(()),
    }
}

pub(in crate::conversation_messaging) enum LeadReply {
    New {
        tasks: Vec<(AgentId, TaskMutationWitness)>,
        fingerprint: String,
    },
    Replay(String),
}

pub(in crate::conversation_messaging) async fn stamp_planning_delivery(
    tx: &mut Transaction<'_, Sqlite>,
    source: &str,
    runtime: &RuntimePrincipal,
    inbox_id: i64,
    owner: &str,
) -> Result<String, PersistenceFailure> {
    let token = new_id()?;
    let planning = PlanningDelivery {
        id: digest(token.as_bytes()),
        inbox_id,
        owner: owner.to_owned(),
        generation: runtime.custody().generation().as_i64(),
        daemon_instance: runtime.custody().daemon_instance().as_str().to_owned(),
        agent_slot: runtime.source().is_none(),
    };
    let json = serde_json::to_string(&planning).map_err(PersistenceFailure::from_source)?;
    sqlx::query(
        "UPDATE messages SET metadata=json_set(metadata,'$.lead_protocol',2,'$.lead_planning',json(?))
          WHERE id=?",
    )
    .bind(json)
    .bind(source)
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(token)
}

pub(in crate::conversation_messaging) async fn planning_delivery_on_receipt(
    tx: &mut Transaction<'_, Sqlite>,
    inbox_id: i64,
) -> Result<Option<String>, PersistenceFailure> {
    sqlx::query_scalar::<_, String>(
        "SELECT json_extract(root.metadata,'$.lead_planning.id')
           FROM conversation_inboxes i
           JOIN messages m ON i.message_id=m.id
           JOIN messages root ON root.id=COALESCE(m.thread_root_id,m.id)
          WHERE i.id=? AND json_valid(root.metadata)
            AND json_extract(root.metadata,'$.lead_planning.inbox_id')=i.id",
    )
    .bind(inbox_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)
}

async fn turn_finished(
    tx: &mut Transaction<'_, Sqlite>,
    channel: &ConversationId,
    agent: &AgentId,
    plan: &PlanningDelivery,
) -> Result<bool, PersistenceFailure> {
    sqlx::query_scalar(
        "SELECT NOT EXISTS(
           SELECT 1 FROM agent_runtime_slots
           WHERE agent_id=? AND conversation_id IS ? AND generation=?
             AND claimed_by_daemon_instance_id=?
         ) OR EXISTS(
           SELECT 1 FROM conversation_events receipt
           JOIN conversation_events later
             ON later.agent_id=receipt.agent_id
            AND (later.conversation_id=receipt.conversation_id OR ?)
            AND later.runtime_generation=receipt.runtime_generation AND later.id>receipt.id
            AND (later.kind='turn_end' OR (later.kind='message_received'
              AND CASE WHEN json_valid(later.payload)
                    THEN json_extract(later.payload,'$.lead_planning_delivery_id') END IS NOT NULL))
           WHERE receipt.agent_id=? AND receipt.conversation_id=? AND receipt.runtime_generation=?
             AND receipt.kind='message_received'
             AND CASE WHEN json_valid(receipt.payload)
                   THEN json_extract(receipt.payload,'$.lead_planning_delivery_id') END=?
         )",
    )
    .bind(agent.as_str())
    .bind((!plan.agent_slot).then_some(channel.as_str()))
    .bind(plan.generation)
    .bind(&plan.daemon_instance)
    .bind(plan.agent_slot)
    .bind(agent.as_str())
    .bind(channel.as_str())
    .bind(plan.generation)
    .bind(&plan.id)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)
}

fn fingerprint(content: &MessageContent, resolution: &LeadResolution) -> String {
    let assignments = match resolution {
        LeadResolution::Clarification => None,
        LeadResolution::Assignments(items) => Some(items.iter().map(|item| {
            (item.agent.as_str(), item.title.as_str(), item.details.as_str())
        }).collect::<Vec<_>>()),
    };
    let bytes = serde_json::to_vec(&(content.as_str(), assignments)).expect("serializable Lead submission");
    if let LeadResolution::Assignments(items) = resolution
        && items
            .iter()
            .any(|item| item.step_id.is_some() || item.independent_review)
    {
        let keys = items
            .iter()
            .map(|item| (&item.step_id, item.independent_review, &item.depends_on))
            .collect::<Vec<_>>();
        return digest(serde_json::to_vec(&(bytes, keys)).expect("serializable steps"));
    }
    // Preserve the replay key of a 1.0.0 submission that had no edges.
    if let LeadResolution::Assignments(items) = resolution
        && items.iter().any(|item| !item.depends_on.is_empty())
    {
        let edges = items.iter().map(|item| &item.depends_on).collect::<Vec<_>>();
        return digest(serde_json::to_vec(&(bytes, edges)).expect("serializable dependencies"));
    }
    digest(bytes)
}

fn digest(bytes: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(bytes))
}

pub(in crate::conversation_messaging) async fn record_reply(
    tx: &mut Transaction<'_, Sqlite>,
    reply_id: &MessageId,
    planning_delivery_id: &str,
    fingerprint: &str,
) -> Result<(), PersistenceFailure> {
    sqlx::query(
        "UPDATE messages SET metadata=json_set(COALESCE(metadata,'{}'),'$.lead_submission',json(?))
          WHERE id=?",
    )
    .bind(serde_json::json!({"id": digest(planning_delivery_id.as_bytes()), "fingerprint": fingerprint}).to_string())
    .bind(reply_id.as_str())
    .execute(&mut **tx)
    .await
    .map_err(driver)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(in crate::conversation_messaging) async fn submit(
    tx: &mut Transaction<'_, Sqlite>,
    channel: &ConversationId,
    root: &ThreadRootId,
    runtime: &RuntimePrincipal,
    planning_delivery_id: &str,
    resolution: &LeadResolution,
    content: &MessageContent,
    reply_id: &MessageId,
    now: i64,
) -> Result<LeadReply, SendMessageError> {
    let actor = runtime.agent();
    let source = SourceMessageId::parse(root.as_str()).map_err(|_| corrupt("delegation.root"))?;
    let Some(origin) = read_lead_origin(tx, channel, &source).await? else {
        return Err(SendMessageError::LeadConflict);
    };
    if origin.lead.as_ref() != Some(actor) || origin.read_only
        || !is_available(tx, channel, actor).await?
    {
        return Err(SendMessageError::LeadUnavailable);
    }
    let Some(owner) = &origin.user else {
        return Err(SendMessageError::LeadConflict);
    };
    if !matches!(user_gate(tx, channel, owner).await?, GateVerdict::Admit) {
        return Err(SendMessageError::LeadConflict);
    }

    let fingerprint = fingerprint(content, resolution);
    let planning_delivery_id = digest(planning_delivery_id.as_bytes());
    let existing: Option<(String, String)> = sqlx::query_as(
        "SELECT id,json_extract(metadata,'$.lead_submission.fingerprint') FROM messages
         WHERE conversation_id=? AND thread_root_id=? AND from_agent_id=?
           AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.lead_submission.id') END=?",
    )
    .bind(channel.as_str())
    .bind(root.as_str())
    .bind(actor.as_str())
    .bind(&planning_delivery_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(driver)?;
    if let Some((id, previous)) = existing {
        if previous == fingerprint {
            return Ok(LeadReply::Replay(id));
        }
        return Err(SendMessageError::LeadConflict);
    }

    let Some(planning) = &origin.planning else {
        return Err(SendMessageError::LeadConflict);
    };
    if origin.state.as_ref().is_some_and(|state| state.status != LeadDelegationStatus::Planning)
        || planning.id != planning_delivery_id
        || planning.generation != runtime.custody().generation().as_i64()
        || planning.daemon_instance != runtime.custody().daemon_instance().as_str()
        || planning.agent_slot != runtime.source().is_none()
    {
        return Err(SendMessageError::LeadConflict);
    }
    let accepted: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM conversation_inboxes i
         WHERE i.id=? AND i.conversation_id=? AND i.agent_id=?
           AND i.failed_at IS NULL AND (i.in_flight_owner=? OR i.delivered_at IS NOT NULL))",
    )
    .bind(planning.inbox_id)
    .bind(channel.as_str())
    .bind(actor.as_str())
    .bind(&planning.owner)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)?;
    if !accepted || turn_finished(tx, channel, actor, planning).await? {
        return Err(SendMessageError::LeadConflict);
    }

    let (status, tasks) = match resolution {
        LeadResolution::Clarification => (LeadDelegationStatus::AwaitingAlignment, Vec::new()),
        LeadResolution::Assignments(items) => {
            let (name, display): (String, String) = sqlx::query_as(
                "SELECT name,COALESCE(NULLIF(display_name,''),name) FROM agents WHERE id=?",
            )
            .bind(actor.as_str())
            .fetch_one(&mut **tx)
            .await
            .map_err(driver)?;
            let author = TaskSystemActor::Agent {
                id: actor.clone(),
                names: AgentEventNames::new(&name, &display),
            };
            let assignments = append_delegations(tx, &origin, channel, &source, &author, items, now)
                .await?
                .map_err(SendMessageError::LeadAssignment)?;
            let tasks = assignments.into_iter().filter_map(|item| {
                item.created.map(|witness| (item.agent, witness))
            }).collect();
            (LeadDelegationStatus::Dispatched, tasks)
        }
    };
    write_state(tx, &source, &LeadDelegationState {
        status,
        message_id: Some(reply_id.as_str().to_owned()),
        error: None,
    }).await?;

    Ok(LeadReply::New { tasks, fingerprint })
}
