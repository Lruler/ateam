use super::{SqliteTaskCreateWrite, corrupt, driver};
use super::{
    create_write::{ALLOCATE_TASK_NUMBER, BACKFILL_CREATED_EVENT, INSERT_TASK, new_id},
    event_append::append_task_event,
    write_gate::{GateVerdict, user_gate},
};
use ateam_backend_core::conversation_messaging::messaging::task::{delegation::*, *};
use ateam_backend_core::conversation_messaging::messaging::collaboration::conversation_message_window::MessageWindowRefusal;
use ateam_backend_core::foundation::{
    identity::{AgentId, ConversationId, UserId},
    persistence::PersistenceFailure,
};
use sqlx::{Row, Sqlite, Transaction};

use super::super::collaboration::conversation_message_window::admit_in_snapshot;

pub(in crate::conversation_messaging) mod lead;
use lead::{LeadOrigin, read_lead_origin};

const RECORDS:&str = "SELECT d.initial_agent_id,t.id,t.task_number,t.status,t.title,t.assignee_agent_id,t.assignee_user_id,d.initial_title,d.report_message_id,i.id AS inbox_id,i.delivered_at,i.failed_at
 FROM message_task_delegations d JOIN tasks t ON t.id=d.task_id
 LEFT JOIN conversation_inboxes i ON i.conversation_id=t.conversation_id AND i.agent_id=d.initial_agent_id AND i.message_id=d.event_message_id
 WHERE d.source_message_id=? ORDER BY t.task_number";
fn existing_task(row: &sqlx::sqlite::SqliteRow) -> Result<DelegatedTask, PersistenceFailure> {
    Ok(DelegatedTask {
        agent: AgentId::parse(row.get::<String, _>("initial_agent_id"))
            .map_err(|_| corrupt("delegation.agent"))?,
        id: TaskId::parse(row.get::<String, _>("id")).map_err(|_| corrupt("tasks.id"))?,
        number: TaskNumber::new(row.get("task_number"))
            .map_err(|_| corrupt("tasks.task_number"))?,
        title: TaskTitle::parse(row.get("title")).map_err(|_| corrupt("tasks.title"))?,
        status: TaskStatus::parse(row.get("status")).map_err(|_| corrupt("tasks.status"))?,
        delivery: if row.get::<Option<i64>, _>("delivered_at").is_some() {
            DelegationDelivery::Consumed
        } else if row.get::<Option<i64>, _>("failed_at").is_some()
            || row.get::<Option<i64>, _>("inbox_id").is_none()
        {
            DelegationDelivery::Failed
        } else {
            DelegationDelivery::Queued
        },
        assignee_agent: row.get("assignee_agent_id"),
        assignee_user: row.get("assignee_user_id"),
        report_message_id: row.get("report_message_id"),
        created: None,
    })
}
impl MessageDelegationStore for SqliteTaskCreateWrite {
    async fn list(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
    ) -> Result<Result<DelegationList, DelegationFailure>, PersistenceFailure> {
        let mut tx = self.pool.begin().await.map_err(driver)?;
        match admit_in_snapshot(&mut tx, actor, channel).await.map_err(PersistenceFailure::from)? {
            Ok(_) => {}
            Err(MessageWindowRefusal::Forbidden) => return Ok(Err(DelegationFailure::NotMember)),
            Err(_) => return Ok(Err(DelegationFailure::MissingSource)),
        }
        let Some(origin) = read_lead_origin(&mut tx, channel, source).await? else {
            return Ok(Err(DelegationFailure::MissingSource));
        };
        let assignments = existing_delegations(&mut tx, source).await?;
        let lead =
            lead::read_state(&mut tx, &origin, channel, source, !assignments.is_empty()).await?;
        tx.commit().await.map_err(driver)?;
        Ok(Ok(DelegationList {
            assignments,
            lead,
            requeued: None,
        }))
    }

    async fn delegate(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
        items: &[Delegation],
    ) -> Result<Result<Vec<DelegatedTask>, DelegationFailure>, PersistenceFailure> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let origin = match writable_origin(&mut tx, actor, channel, source).await? {
            Ok(origin) => origin,
            Err(error) => return Ok(Err(error)),
        };
        if origin.lead.is_some() {
            if origin.user.as_ref() != Some(actor) {
                return Ok(Err(DelegationFailure::NotMember));
            }
            let has_assignments = !existing_delegations(&mut tx, source).await?.is_empty();
            let state =
                lead::read_state(&mut tx, &origin, channel, source, has_assignments).await?;
            if state.map(|state| state.status) != Some(LeadDelegationStatus::Failed) {
                return Ok(Err(DelegationFailure::Conflict));
            }
        }
        let author = TaskSystemActor::User {
            id: actor.clone(),
            name: "user".into(),
        };
        let result = append_delegations(
            &mut tx,
            &origin,
            channel,
            source,
            &author,
            items,
            self.clock.now(),
        )
        .await?;
        if result.is_ok() {
            tx.commit().await.map_err(driver)?;
        }
        Ok(result)
    }

    async fn retry_lead(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
    ) -> Result<Result<DelegationList, DelegationFailure>, PersistenceFailure> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(driver)?;
        let origin = match writable_origin(&mut tx, actor, channel, source).await? {
            Ok(origin) => origin,
            Err(error) => return Ok(Err(error)),
        };
        let Some(agent) = &origin.lead else {
            return Ok(Err(DelegationFailure::LeadPlanUnavailable));
        };
        if origin.user.as_ref() != Some(actor) {
            return Ok(Err(DelegationFailure::NotMember));
        }
        let assignments = existing_delegations(&mut tx, source).await?;
        if !assignments.is_empty() {
            let lead = lead::read_state(&mut tx, &origin, channel, source, true).await?;
            tx.commit().await.map_err(driver)?;
            return Ok(Ok(DelegationList {
                assignments,
                lead,
                requeued: None,
            }));
        }
        let effective = lead::read_state(&mut tx, &origin, channel, source, false).await?;
        if effective.as_ref().is_some_and(|state| {
            state.status == LeadDelegationStatus::AwaitingAlignment
                || (origin.structured && state.status != LeadDelegationStatus::Failed)
        }) {
            tx.commit().await.map_err(driver)?;
            return Ok(Ok(DelegationList {
                assignments,
                lead: effective,
                requeued: None,
            }));
        }
        let Some((reply_id, plan)) =
            lead::find_legacy_plan(&mut tx, &origin, channel, source).await?
        else {
            let state = LeadDelegationState {
                status: LeadDelegationStatus::Planning,
                message_id: None,
                error: None,
            };
            if !lead::is_available(&mut tx, channel, agent).await? {
                return Ok(Err(DelegationFailure::LeadUnavailable));
            }
            let Some(queued_message) = lead::requeue(&mut tx, channel, source, agent).await? else {
                return Ok(Err(DelegationFailure::LeadPlanUnavailable));
            };
            lead::write_state(&mut tx, source, &state).await?;
            tx.commit().await.map_err(driver)?;
            return Ok(Ok(DelegationList {
                assignments,
                lead: Some(state),
                requeued: Some((agent.clone(), queued_message)),
            }));
        };
        let author = TaskSystemActor::User {
            id: actor.clone(),
            name: "user".into(),
        };
        let assignments = match append_delegations(
            &mut tx,
            &origin,
            channel,
            source,
            &author,
            &plan,
            self.clock.now(),
        )
        .await?
        {
            Ok(assignments) => assignments,
            Err(error) => return Ok(Err(error)),
        };
        let state = LeadDelegationState {
            status: LeadDelegationStatus::Dispatched,
            message_id: Some(reply_id),
            error: None,
        };
        lead::write_state(&mut tx, source, &state).await?;
        tx.commit().await.map_err(driver)?;
        Ok(Ok(DelegationList {
            assignments,
            lead: Some(state),
            requeued: None,
        }))
    }

    async fn retry_delivery(
        &self,
        actor: &UserId,
        channel: &ConversationId,
        source: &SourceMessageId,
        task: &TaskId,
    ) -> Result<Result<DelegationList, DelegationFailure>, PersistenceFailure> {
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await.map_err(driver)?;
        let origin = match writable_origin(&mut tx, actor, channel, source).await? {
            Ok(origin) => origin,
            Err(error) => return Ok(Err(error)),
        };
        if origin.user.as_ref() != Some(actor) || origin.lead.is_none() {
            return Ok(Err(DelegationFailure::NotMember));
        }
        let row = sqlx::query(
            "SELECT i.id,i.agent_id,i.message_id
             FROM message_task_delegations d
             JOIN tasks t ON t.id=d.task_id
             JOIN conversation_inboxes i ON i.conversation_id=t.conversation_id
               AND i.message_id=d.event_message_id AND i.agent_id=d.initial_agent_id
             WHERE d.source_message_id=? AND d.task_id=? AND t.workspace_id=? AND t.conversation_id=?
               AND t.status='todo' AND t.assignee_agent_id=d.initial_agent_id AND i.delivery_kind='turn'",
        )
        .bind(source.as_str())
        .bind(task.as_str())
        .bind(origin.workspace.as_str())
        .bind(channel.as_str())
        .fetch_optional(&mut *tx).await.map_err(driver)?;
        let Some(row) = row else {
            return Ok(Err(DelegationFailure::Conflict));
        };
        let agent = AgentId::parse(row.get::<String, _>("agent_id"))
            .map_err(|_| corrupt("delegation.agent"))?;
        if !lead::is_available(&mut tx, channel, &agent).await? {
            return Ok(Err(DelegationFailure::MissingAgent));
        }
        if !super::super::authorities::TaskWriteAuthorityReader::new(&mut tx)
            .may_write_tasks(&origin.workspace, &agent).await?
        {
            return Ok(Err(DelegationFailure::CannotClaim));
        }
        let changed = sqlx::query(
            "UPDATE conversation_inboxes SET failed_at=NULL,failed_reason=NULL
             WHERE id=? AND failed_at IS NOT NULL AND delivered_at IS NULL AND in_flight_owner IS NULL",
        )
        .bind(row.get::<i64, _>("id"))
        .execute(&mut *tx).await.map_err(driver)?.rows_affected();
        let assignments = existing_delegations(&mut tx, source).await?;
        let lead = lead::read_state(&mut tx, &origin, channel, source, !assignments.is_empty()).await?;
        tx.commit().await.map_err(driver)?;
        Ok(Ok(DelegationList {
            assignments,
            lead,
            requeued: (changed == 1).then(|| (agent, row.get("message_id"))),
        }))
    }
}

async fn writable_origin(
    tx: &mut Transaction<'_, Sqlite>,
    actor: &UserId,
    channel: &ConversationId,
    source: &SourceMessageId,
) -> Result<Result<LeadOrigin, DelegationFailure>, PersistenceFailure> {
    match user_gate(tx, channel, actor).await? {
        GateVerdict::Admit => (),
        GateVerdict::ReadOnly => return Ok(Err(DelegationFailure::ReadOnly)),
        _ => return Ok(Err(DelegationFailure::NotMember)),
    }
    let Some(origin) = read_lead_origin(tx, channel, source).await? else {
        return Ok(Err(DelegationFailure::MissingSource));
    };
    if origin.read_only {
        return Ok(Err(DelegationFailure::ReadOnly));
    }
    Ok(Ok(origin))
}

async fn existing_delegations(
    tx: &mut Transaction<'_, Sqlite>,
    source: &SourceMessageId,
) -> Result<Vec<DelegatedTask>, PersistenceFailure> {
    sqlx::query(RECORDS)
        .bind(source.as_str())
        .fetch_all(&mut **tx)
        .await
        .map_err(driver)?
        .iter()
        .map(existing_task)
        .collect()
}

async fn append_delegations(
    tx: &mut Transaction<'_, Sqlite>,
    origin: &LeadOrigin,
    channel: &ConversationId,
    source: &SourceMessageId,
    task_actor: &TaskSystemActor,
    items: &[Delegation],
    now: i64,
) -> Result<Result<Vec<DelegatedTask>, DelegationFailure>, PersistenceFailure> {
    let workspace = &origin.workspace;
    let root = &origin.root;
    let existing = sqlx::query(RECORDS)
        .bind(source.as_str())
        .fetch_all(&mut **tx)
        .await
        .map_err(driver)?;
    let (creator_kind, creator_agent, creator_user) = match task_actor {
        TaskSystemActor::User { id, .. } => ("user", None, Some(id.as_str())),
        TaskSystemActor::Agent { id, .. } => ("agent", Some(id.as_str()), None),
    };
    let board_key = format!("ws:{}", workspace.as_str());
    let mut result = Vec::with_capacity(items.len());
    for item in items {
        if let Some(row) = existing
            .iter()
            .find(|row| row.get::<&str, _>("initial_agent_id") == item.agent.as_str())
        {
            if row.get::<String, _>("initial_title") != item.title.as_str() {
                return Ok(Err(DelegationFailure::Conflict));
            }
            result.push(existing_task(row)?);
            continue;
        }
        let names: Option<(String,String)>=sqlx::query_as("SELECT a.name, COALESCE(NULLIF(a.display_name,''),a.name) FROM agents a JOIN conversation_agents ca ON ca.agent_id=a.id AND ca.conversation_id=? JOIN workspace_members wm ON wm.agent_id=a.id AND wm.workspace_id=? WHERE a.id=? AND a.deletion_started_at IS NULL AND a.materialization_status='active'")
            .bind(channel.as_str()).bind(workspace.as_str()).bind(item.agent.as_str()).fetch_optional(&mut **tx).await.map_err(driver)?;
        let Some((handle, display)) = names else {
            return Ok(Err(DelegationFailure::MissingAgent));
        };
        if origin.lead.is_some() && !crate::foundation::capability::agent_has_workspace_capability(
            &mut **tx, workspace.as_str(), item.agent.as_str(), "send_messages",
        ).await.map_err(driver)? {
            return Ok(Err(DelegationFailure::CannotClaim));
        }
        let mut authority = super::super::authorities::TaskWriteAuthorityReader::new(tx);
        if !authority.may_write_tasks(workspace, &item.agent).await? {
            return Ok(Err(DelegationFailure::CannotClaim));
        }
        let number: i64 = sqlx::query_scalar(ALLOCATE_TASK_NUMBER)
            .bind(&board_key)
            .fetch_one(&mut **tx)
            .await
            .map_err(driver)?;
        let id = TaskId::parse(new_id()?).map_err(|_| corrupt("tasks.id"))?;
        let number = TaskNumber::new(number).map_err(|_| corrupt("tasks.task_number"))?;
        let assignee = TaskEventAssignee::Agent {
            id: item.agent.clone(),
            names: AgentEventNames::new(&handle, &display),
        };
        let facts = TaskEventFacts {
            task_id: id.clone(),
            task_number: number,
            title: item.title.clone(),
            status: TaskStatus::Todo,
            assignee: Some(assignee.clone()),
            actor: task_actor.clone(),
        };
        sqlx::query(INSERT_TASK)
            .bind(id.as_str())
            .bind(workspace.as_str())
            .bind(&board_key)
            .bind(number.get())
            .bind(channel.as_str())
            .bind(root)
            .bind(item.title.as_str())
            .bind(&item.details)
            .bind("todo")
            .bind(item.agent.as_str())
            .bind(creator_kind)
            .bind(creator_agent)
            .bind(creator_user)
            .bind(None::<&str>)
            .bind(now)
            .execute(&mut **tx)
            .await
            .map_err(driver)?;
        let mut event = compose_create_event(&facts, CreatePlacement::Filed);
        let shell_arg = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
        let workspace_arg = shell_arg(workspace.as_str());
        let thread_arg = shell_arg(&format!("#conv:{}/thread:{root}", channel.as_str()));
        event.content = format!(
            "Assigned task #{} to @{}: {}\nSource message: {}. Read this thread for context.{} Before starting any work, use `ateam task claim {} --workspace-id {workspace_arg}`. Only proceed after a successful claim. If the task is reassigned, closed, or the claim fails, stop without doing the work.\nBefore reporting, read the latest replies with `ateam message history --target {thread_arg}`. Report completed work in this thread using `ateam task report --id {} --target {thread_arg}` with your report on stdin. If sending returns message_stale, run `ateam message stale-receive --stale-event-id <id>` using details.stale_event_id, incorporate the delivered input, then retry. After delivering the result, record completion with `ateam task status {} --workspace-id {workspace_arg} --status done`.",
            number.get(),
            handle,
            item.title.as_str(),
            source.as_str(),
            if item.details.is_empty() {
                String::new()
            } else {
                format!("\nAssignment brief: {}\n", item.details)
            },
            number.get(),
            shell_arg(id.as_str()),
            number.get(),
        );
        let mut metadata: serde_json::Value =
            serde_json::from_str(&event.metadata).map_err(PersistenceFailure::from_source)?;
        metadata["delegation"] =
            serde_json::json!({"source_message_id":source.as_str(),"agent_id":item.agent.as_str()});
        event.metadata = metadata.to_string();
        let event_message = append_task_event(tx, channel, Some(root), &event, now).await?;
        sqlx::query(BACKFILL_CREATED_EVENT)
            .bind(event_message.id.as_str())
            .bind(id.as_str())
            .execute(&mut **tx)
            .await
            .map_err(driver)?;
        sqlx::query("INSERT INTO message_task_delegations(task_id,event_message_id,source_message_id,initial_agent_id,initial_title) VALUES(?,?,?,?,?)")
            .bind(id.as_str()).bind(event_message.id.as_str()).bind(source.as_str()).bind(item.agent.as_str()).bind(item.title.as_str()).execute(&mut **tx).await.map_err(driver)?;
        sqlx::query("INSERT INTO conversation_inboxes(conversation_id,agent_id,message_id,delivery_kind,created_at) VALUES(?,?,?,'turn',?)")
            .bind(channel.as_str()).bind(item.agent.as_str()).bind(event_message.id.as_str()).bind(now).execute(&mut **tx).await.map_err(driver)?;
        let witness = TaskMutationWitness {
            kind: TaskEventKind::Create,
            task_id: id.clone(),
            task_number: number,
            thread_root_id: event_message.thread_root_id.clone(),
            event_message,
            conversation_id: channel.clone(),
            board: BoardKey::Workspace(workspace.clone()),
            title: item.title.clone(),
            status: TaskStatus::Todo,
            assignee: Some(assignee),
            closed_at: None,
            source_message_id: None,
        };
        result.push(DelegatedTask {
            agent: item.agent.clone(),
            id,
            number,
            title: item.title.clone(),
            status: TaskStatus::Todo,
            delivery: DelegationDelivery::Queued,
            assignee_agent: Some(item.agent.as_str().to_owned()),
            assignee_user: None,
            report_message_id: None,
            created: Some(witness),
        });
    }
    Ok(Ok(result))
}

/// The scheduler has already checked the human grant and pinned the host.
/// Reuse the normal assignment, claim, report and inbox protocol.
pub(in crate::conversation_messaging) async fn commissioned_task(
 tx:&mut Transaction<'_,Sqlite>, room:&ConversationId, workspace:&str, root:&str, source:&str, user:&str, item:Delegation, now:i64
)->Result<TaskMutationWitness,PersistenceFailure>{
 let origin=lead::commissioned(ateam_backend_core::foundation::identity::WorkspaceId::parse(workspace).map_err(|_|corrupt("bot.workspace"))?,root.into());
 let actor=TaskSystemActor::User{id:UserId::parse(user).map_err(|_|corrupt("bot.actor"))?,name:"user".into()};
 let source=SourceMessageId::parse(source).map_err(|_|corrupt("bot.source"))?;
 append_delegations(tx,&origin,room,&source,&actor,&[item],now).await?.ok()
 .and_then(|mut tasks|tasks.pop()).and_then(|task|task.created).ok_or_else(||corrupt("bot.assignment"))
}
