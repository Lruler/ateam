//! Rules are scoped to the creating person, agent and one explicit destination.
//! A review event and its wake are committed together. Timer rearming is an optimization.
use super::super::{
    FROM_KIND_SYSTEM, SELECT_AGENT_PARTICIPATES, SELECT_USER_PARTICIPATES,
    task::history_read::SELECT_TASK_EVENTS,
};
use super::{
    ProductionCronEvaluator,
    create::{SqliteScheduleCreate, create_on},
    driver,
};
use ateam_backend_core::{
    conversation_messaging::messaging::schedule::{
        Clock, OnceWhen, ScheduleCreateOutcome, ScheduleCreateRequest, ScheduleMessage,
        ScheduleSpecInput, ScheduleTitle, automation::*,
    },
    foundation::{
        identity::{AgentId, ConversationId, UserId},
        persistence::PersistenceFailure,
    },
};
pub(crate) mod bot;
pub(super) mod workflow;
use sha2::{Digest, Sha256};
use sqlx::{Row, Sqlite, Transaction};

type Tx<'a> = Transaction<'a, Sqlite>;
type ResultDb<T> = Result<T, PersistenceFailure>;

async fn visible(tx: &mut Tx<'_>, user: &str, agent: &str, room: &str) -> ResultDb<bool> {
    let member = sqlx::query_scalar::<_, i64>(SELECT_USER_PARTICIPATES)
        .bind(room)
        .bind(user)
        .bind(user)
        .bind(user)
        .bind(user)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?;
    if member.is_none() {
        return Ok(false);
    }
    let workspace=sqlx::query_scalar::<_,String>("SELECT c.workspace_id FROM conversations c JOIN workspaces w ON w.id=c.workspace_id AND w.owner_agent_id IS NULL JOIN agents a ON a.id=? AND a.created_by_user_id=? AND a.materialization_status='active' AND a.deletion_started_at IS NULL WHERE c.id=? AND c.placement_kind='workspace' AND c.closed_at IS NULL AND c.workspace_id IS NOT NULL")
 .bind(agent).bind(user).bind(room).fetch_optional(&mut **tx).await.map_err(driver)?;
    let Some(ws) = workspace else {
        // Both endpoints must match. A user cannot automate a peer's private agent.
        return sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM conversations c JOIN agents a
            ON a.id=?1 AND a.created_by_user_id=?2 AND a.materialization_status='active' AND a.deletion_started_at IS NULL
            WHERE c.id=?3 AND c.placement_kind='direct_pair' AND c.workspace_id IS NULL
              AND c.closed_at IS NULL AND c.archived_at IS NULL AND c.endpoint_a_deleted_at IS NULL AND c.endpoint_b_deleted_at IS NULL
              AND ((c.endpoint_a_kind='agent' AND c.endpoint_a_id=?1 AND c.endpoint_b_kind='human' AND c.endpoint_b_id=?2)
                OR (c.endpoint_b_kind='agent' AND c.endpoint_b_id=?1 AND c.endpoint_a_kind='human' AND c.endpoint_a_id=?2)))")
            .bind(agent).bind(user).bind(room).fetch_one(&mut **tx).await.map_err(driver);
    };
    let present = participant(tx, room, agent).await?;
    if !present {
        return Ok(false);
    }
    crate::foundation::capability::agent_has_workspace_capability(
        &mut **tx,
        &ws,
        agent,
        "manage_schedules",
    )
    .await
    .map_err(driver)
}
async fn can_retest(tx: &mut Tx<'_>, agent: &str, room: &str) -> ResultDb<bool> {
    let workspace: Option<String> =
        sqlx::query_scalar("SELECT workspace_id FROM conversations WHERE id=?")
            .bind(room)
            .fetch_one(&mut **tx)
            .await
            .map_err(driver)?;
    let Some(workspace) = workspace else {
        return Ok(false);
    };
    crate::foundation::capability::agent_has_workspace_capability(
        &mut **tx,
        &workspace,
        agent,
        "read_tasks",
    )
    .await
    .map_err(driver)
}
pub(super) async fn timer_visible(
    tx: &mut Tx<'_>,
    id: &str,
    agent: &str,
    room: &str,
) -> ResultDb<bool> {
    let creator=sqlx::query_scalar::<_,String>("SELECT r.user_id FROM delivery_triggers x JOIN delivery_rules r ON r.id=x.rule_id WHERE x.schedule_id=? AND r.agent_id=? AND r.conversation_id=? AND r.cadence>0").bind(id).bind(agent).bind(room).fetch_optional(&mut **tx).await.map_err(driver)?;
    match creator {
        Some(user) => visible(tx, &user, agent, room).await,
        None => Ok(false),
    }
}
async fn participant(tx: &mut Tx<'_>, room: &str, agent: &str) -> ResultDb<bool> {
    Ok(sqlx::query_scalar::<_, i64>(SELECT_AGENT_PARTICIPATES)
        .bind(room)
        .bind(agent)
        .bind(agent)
        .bind(agent)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?
        .is_some())
}
/// Reserve room inside the 500 UTF-16 unit schedule message for both identifiers
/// and the retest constraints. The normal server-issued IDs are 16 characters.
fn retest(instruction: &str, task: &str, event: &str) -> String {
    format!(
        "{instruction}\nTask {task} • submission {event}. Verify this submission only. Report findings here. Do not change the task status."
    )
}

async fn at_event_limit(tx: &mut Tx<'_>, agent: &str, except: &str) -> ResultDb<bool> {
    let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM delivery_rules WHERE agent_id=? AND id<>? AND cadence=0 AND paused=0 AND (SELECT count(*) FROM delivery_triggers WHERE rule_id=delivery_rules.id)<quota").bind(agent).bind(except).fetch_one(&mut **tx).await.map_err(driver)?;
    Ok(count >= 30)
}
struct Now(i64);
impl Clock for Now {
    fn now(&self) -> i64 {
        self.0
    }
}
struct Wake<'a> {
    calendar: Option<(&'a str, &'a str)>,
    owner: &'a str,
    room: &'a str,
    title: &'a str,
    instruction: &'a str,
    cadence: i64,
    quota: i64,
}
impl Wake<'_> {
    async fn reserve(&self, tx: &mut Tx<'_>, now: i64) -> ResultDb<Option<(String, i64)>> {
        let (Ok(owner_agent_id), Ok(target_conversation_id), Ok(title), Ok(message)) = (
            AgentId::parse(self.owner),
            ConversationId::parse(self.room),
            ScheduleTitle::parse(self.title),
            ScheduleMessage::parse(self.instruction),
        ) else {
            return Ok(None);
        };
        let spec = if let Some((expression, timezone)) = self.calendar {
            ScheduleSpecInput::Cron {
                expression: expression.into(),
                timezone: timezone.into(),
            }
        } else if self.cadence == 0 {
            ScheduleSpecInput::Once(OnceWhen::DelaySeconds(30))
        } else {
            ScheduleSpecInput::Interval {
                every_seconds: self.cadence,
                start_at: None,
            }
        };
        let req = ScheduleCreateRequest {
            owner_agent_id,
            target_conversation_id,
            title,
            message,
            spec,
            max_occurrences: (self.cadence > 0).then_some(self.quota),
            until_at: None,
            allow_unbounded: false,
        };
        match create_on(tx, req, &ProductionCronEvaluator, &Now(now), true).await? {
            ScheduleCreateOutcome::Created(view) => {
                Ok(Some((view.id.as_str().to_owned(), view.next_fire_at)))
            }
            _ => Ok(None),
        }
    }
}
async fn record(
    tx: &mut Tx<'_>,
    rule: &str,
    event: &str,
    schedule: Option<&str>,
    now: i64,
) -> ResultDb<()> {
    sqlx::query("INSERT INTO delivery_triggers(rule_id,event_id,schedule_id,outcome,created_at) VALUES(?,?,?,?,?)").bind(rule).bind(event).bind(schedule).bind(if schedule.is_some(){"queued"}else{"skipped"}).bind(now).execute(&mut **tx).await.map_err(driver)?;
    Ok(())
}
async fn list(tx: &mut Tx<'_>, user: &str, agent: &str) -> ResultDb<Vec<DeliveryRule>> {
    let rows=sqlx::query("SELECT r.*,b.reviewer,b.once_only,(SELECT task_number FROM tasks WHERE id=r.task_id) task_number,c.workspace_id,c.title AS channel, (SELECT count(*) FROM delivery_triggers WHERE rule_id=r.id) AS used,
 x.schedule_id, COALESCE(s.last_failure_at,s.last_fired_at,CASE WHEN r.cadence=0 THEN x.created_at END) AS triggered,
 CASE WHEN s.status='pending' THEN s.next_fire_at END AS next_at,
 COALESCE(s.status,x.outcome) AS outcome, COALESCE(s.consecutive_failure_count,0) AS failures,
 CASE WHEN s.status='failed' THEN s.failure_reason WHEN s.consecutive_failure_count>0 THEN s.last_failure_reason END AS problem,
 COALESCE(s.fired_count,0) AS fired FROM delivery_rules r
 LEFT JOIN bot_plans b ON b.rule_id=r.id
 JOIN conversations c ON c.id=r.conversation_id
 LEFT JOIN delivery_triggers x ON x.rowid=(SELECT rowid FROM delivery_triggers WHERE rule_id=r.id ORDER BY rowid DESC LIMIT 1)
 LEFT JOIN schedules s ON s.id=x.schedule_id
 WHERE r.user_id=? AND r.agent_id=? ORDER BY r.created_at DESC,r.id")
 .bind(user).bind(agent).fetch_all(&mut **tx).await.map_err(driver)?;
    let mut rules = Vec::new();
    for row in rows {
        let room: String = row.get("conversation_id");
        if !visible(tx, user, agent, &room).await? {
            continue;
        }
        let id: String = row.get("id");
        let history = workflow::history(tx, &id).await?;
        let steps = workflow::unpack(row.get("steps"))?;
        rules.push(DeliveryRule {
            history,
            steps,
            cron: row.get("cron"),
            timezone: row.get("timezone"),
            id: row.get("id"),
            title: row.get("title"),
            conversation: room,
            workspace: row
                .get::<Option<String>, _>("workspace_id")
                .unwrap_or_default(),
            channel: row.get::<Option<String>, _>("channel").unwrap_or_default(),
            reviewer: row.get("reviewer"),
            instruction: row.get("instruction"),
            once_only: row.get::<Option<bool>, _>("once_only").unwrap_or(false),
            source: row.get("source_agent_id"),
            task_number: row.get("task_number"),
            cadence: row.get("cadence"),
            quota: row.get("quota"),
            paused: row.get("paused"),
            consumed: if row.get::<i64, _>("cadence") > 0 {
                row.get("fired")
            } else {
                row.get("used")
            },
            next_at: row.get("next_at"),
            failures: row.get("failures"),
            problem: row.get("problem"),
            last_at: row.get("triggered"),
            schedule_id: row.get("schedule_id"),
            outcome: row.get("outcome"),
        });
    }
    Ok(rules)
}
impl<K: Clock + Send + Sync> AutomationStore for SqliteScheduleCreate<K> {
    async fn manage(
        &self,
        user: &UserId,
        owner: &AgentId,
        command: AutomationCommand,
    ) -> ResultDb<Option<AutomationResult>> {
        let user = user.as_str();
        let agent = owner.as_str();
        let mut tx = if matches!(command, AutomationCommand::List) {
            self.pool.begin().await
        } else {
            self.pool.begin_with("BEGIN IMMEDIATE").await
        }
        .map_err(driver)?;
        let mut result = AutomationResult::default();
        let now = self.clock.now();
        let (command, plan) = match command {
            AutomationCommand::Commission {
                preview,
                key,
                conversation,
                title,
                instruction,
                cadence,
                quota,
                source,
                task_number,
                reviewer,
            } => {
                let once = cadence == -1;
                if reviewer == agent
                    || (once && quota != 1)
                    || instruction.encode_utf16().count() > 300
                {
                    return Ok(None);
                }
                let Some(worker_host) = bot::host(&mut tx, user, agent, &conversation).await?
                else {
                    return Ok(None);
                };
                let Some(reviewer_host) =
                    bot::host(&mut tx, user, &reviewer, &conversation).await?
                else {
                    return Ok(None);
                };
                (
                    AutomationCommand::Create {
                        steps: Vec::new(),
                        cron: None,
                        timezone: None,
                        preview,
                        key,
                        conversation,
                        title,
                        instruction,
                        cadence: if once { 3600 } else { cadence },
                        quota,
                        source,
                        task_number,
                    },
                    Some((reviewer, worker_host, reviewer_host, once)),
                )
            }
            other => (other, None),
        };
        match command {
            AutomationCommand::Commission { .. } => unreachable!(),
            AutomationCommand::Resolve {
                id,
                revision,
                evidence,
                choice,
                note,
                worker,
            } => {
                if !bot::resolve(
                    &mut tx, user, agent, &id, revision, evidence, choice, note, worker, now,
                )
                .await?
                {
                    return Ok(None);
                }
                result.receipt = Some(
                    bot::record_decision(&mut tx, user, &id, revision, choice, now).await?,
                );
                result.changed = true;
            }
            AutomationCommand::List => {}
            AutomationCommand::Pause { id, paused } => {
                let room=sqlx::query_scalar::<_,String>("SELECT conversation_id FROM delivery_rules WHERE id=? AND user_id=? AND agent_id=? AND (cadence=0 OR EXISTS(SELECT 1 FROM bot_plans WHERE rule_id=delivery_rules.id))").bind(&id).bind(user).bind(agent).fetch_optional(&mut *tx).await.map_err(driver)?;
                let Some(room) = room else { return Ok(None) };
                if !visible(&mut tx, user, agent, &room).await? {
                    return Ok(None);
                }
                if !paused
                    && (!can_retest(&mut tx, agent, &room).await?
                        || at_event_limit(&mut tx, agent, &id).await?)
                {
                    return Ok(None);
                }
                sqlx::query("UPDATE delivery_rules SET paused=? WHERE id=?")
                    .bind(paused)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await
                    .map_err(driver)?;
                if paused {
                    sqlx::query("UPDATE schedules SET status='cancelled',cancelled_at=?,updated_at=? WHERE status='pending' AND id IN (SELECT schedule_id FROM delivery_triggers x JOIN delivery_rules r ON x.rule_id=r.id WHERE r.cadence=0 AND r.id=?)").bind(now).bind(now).bind(&id).execute(&mut *tx).await.map_err(driver)?;
                }
                result.changed = true;
            }
            AutomationCommand::Create {
                steps,
                cron,
                timezone,
                preview,
                key,
                conversation,
                title,
                instruction,
                cadence,
                quota,
                source,
                task_number,
            } => {
                if cron.is_some() != timezone.is_some()
                    || cron.as_ref().is_some_and(|c| c.len() > 96 || cadence == 0)
                    || timezone.as_ref().is_some_and(|tz| tz.len() > 80)
                    || !(1..=30).contains(&quota)
                    || !(12..=100).contains(&key.len())
                    || title.trim().is_empty()
                    || instruction.trim().is_empty()
                    || instruction.encode_utf16().count() > if cadence == 0 { 300 } else { 500 }
                    || !matches!(cadence, 0 | 3600 | 86400 | 604800)
                    || source.is_some() != (cadence == 0)
                {
                    return Ok(None);
                }
                if !visible(&mut tx, user, agent, &conversation).await? {
                    return Ok(None);
                }
                if let Some(from) = source.as_deref() {
                    if from == agent
                        || !can_retest(&mut tx, agent, &conversation).await?
                        || !participant(&mut tx, &conversation, from).await?
                    {
                        return Ok(None);
                    }
                }
                let steps = if steps.is_empty() {
                    None
                } else {
                    if steps[0].agent_id != agent || steps.len() > 12 {
                        return Ok(None);
                    }
                    let Some((_, packed)) =
                        workflow::validate(&mut tx, user, &conversation, &steps, &instruction)
                            .await?
                    else {
                        return Ok(None);
                    };
                    Some(packed)
                };
                let task_id = if let Some(number) = task_number {
                    let Some(from) = source.as_deref() else {
                        return Ok(None);
                    };
                    let Some(task)=sqlx::query_scalar::<_,String>("SELECT id FROM tasks WHERE conversation_id=? AND assignee_agent_id=? AND task_number=?").bind(&conversation).bind(from).bind(number).fetch_optional(&mut *tx).await.map_err(driver)? else{return Ok(None)};
                    Some(task)
                } else {
                    None
                };
                let id = base64::Engine::encode(
                    &base64::engine::general_purpose::URL_SAFE_NO_PAD,
                    Sha256::digest(serde_json::json!([user, agent, key]).to_string().as_bytes()),
                );
                let existing = sqlx::query("SELECT * FROM delivery_rules WHERE id=?")
                    .bind(&id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(driver)?;
                if let Some(e) = existing {
                    let current:Option<(String,String,String,bool)>=sqlx::query_as("SELECT reviewer,worker_host,reviewer_host,once_only FROM bot_plans WHERE rule_id=?").bind(&id).fetch_optional(&mut *tx).await.map_err(driver)?;
                    if current != plan
                        || e.get::<Option<String>, _>("steps") != steps
                        || e.get::<Option<String>, _>("cron") != cron
                        || e.get::<Option<String>, _>("timezone") != timezone
                    {
                        return Ok(None);
                    }
                    if preview
                        || e.get::<Option<String>, _>("task_id") != task_id
                        || e.get::<String, _>("conversation_id") != conversation
                        || e.get::<String, _>("instruction") != instruction
                        || e.get::<String, _>("title") != title
                        || e.get::<Option<String>, _>("source_agent_id") != source
                        || e.get::<i64, _>("cadence") != cadence
                        || e.get::<i64, _>("quota") != quota
                    {
                        return Ok(None);
                    }
                } else {
                    if cadence == 0 && at_event_limit(&mut tx, agent, &id).await? {
                        return Ok(None);
                    }
                    let message = if cadence == 0 {
                        retest(&instruction, &"t".repeat(48), &"e".repeat(48))
                    } else {
                        instruction.clone()
                    };
                    let wake = Wake {
                        calendar: cron.as_deref().zip(timezone.as_deref()),
                        owner: agent,
                        room: &conversation,
                        title: &title,
                        instruction: &message,
                        cadence: if plan.as_ref().is_some_and(|v| v.3) {
                            0
                        } else {
                            cadence
                        },
                        quota,
                    };
                    // A preview exercises the real production gates, including quota and clock, then rolls back.
                    sqlx::query("SAVEPOINT preview_rule")
                        .execute(&mut *tx)
                        .await
                        .map_err(driver)?;
                    let Some((schedule, next)) = wake.reserve(&mut tx, now).await? else {
                        return Ok(None);
                    };
                    if cadence > 0 {
                        result.next = Some(next)
                    }
                    if preview {
                        tx.rollback().await.map_err(driver)?;
                        return Ok(Some(result));
                    }
                    if cadence == 0 {
                        sqlx::query("ROLLBACK TO preview_rule")
                            .execute(&mut *tx)
                            .await
                            .map_err(driver)?;
                    }
                    sqlx::query("RELEASE preview_rule")
                        .execute(&mut *tx)
                        .await
                        .map_err(driver)?;
                    sqlx::query("INSERT INTO delivery_rules (id,user_id,agent_id,conversation_id,title,instruction,source_agent_id,task_id,cadence,quota,created_at,steps,cron,timezone) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
 .bind(&id).bind(user).bind(agent).bind(&conversation).bind(title).bind(instruction).bind(source).bind(task_id).bind(cadence).bind(quota).bind(now).bind(steps).bind(cron).bind(timezone).execute(&mut *tx).await.map_err(driver)?;
                    if let Some((reviewer, worker_host, reviewer_host, once)) = plan {
                        sqlx::query("INSERT INTO bot_plans(rule_id,worker_host,reviewer,reviewer_host,once_only) VALUES(?,?,?,?,?)")
                          .bind(&id).bind(worker_host).bind(reviewer).bind(reviewer_host).bind(once).execute(&mut *tx).await.map_err(driver)?;
                    }
                    if cadence > 0 {
                        record(&mut tx, &id, "timer", Some(&schedule), now).await?
                    }
                    result.changed = true;
                }
            }
        }
        result.rules = list(&mut tx, user, agent).await?;
        result.attention = bot::attention(&mut tx, user, agent).await?;
        result.runs = bot::runs(&mut tx, &result.rules, now).await?;
        tx.commit().await.map_err(driver)?;
        Ok(Some(result))
    }
}

/// Called by both human and agent status writes inside the status event transaction.
/// No transcript or private file content is copied into a scheduled message.
pub(in crate::conversation_messaging::messaging) async fn submit(
    tx: &mut Tx<'_>,
    room: &ConversationId,
    source: &AgentId,
    task: &str,
    event: &str,
    now: i64,
) -> ResultDb<()> {
    // A task created by a scheduled workflow cannot recursively submit another automation.
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM message_task_delegations d
        JOIN automation_firings f ON f.message_id=d.source_message_id WHERE d.task_id=?)",
    )
    .bind(task)
    .fetch_one(&mut **tx)
    .await
    .map_err(driver)?
    {
        return Ok(());
    }
    let room = room.as_str();
    let rules = sqlx::query(
        "SELECT * FROM delivery_rules r WHERE conversation_id=? AND source_agent_id=? AND (task_id IS NULL OR task_id=?) AND paused=0
 AND (SELECT count(*) FROM delivery_triggers WHERE rule_id=r.id)<quota
 AND NOT EXISTS (SELECT 1 FROM delivery_triggers WHERE rule_id=r.id AND event_id=?)",
    )
    .bind(room)
    .bind(source.as_str())
    .bind(task)
    .bind(event)
    .fetch_all(&mut **tx)
    .await
    .map_err(driver)?;
    for rule in rules {
        let id: String = rule.get("id");
        let user: String = rule.get("user_id");
        let agent: String = rule.get("agent_id");
        let instruction = retest(rule.get::<&str, _>("instruction"), task, event);
        let reserved = if visible(tx, &user, &agent, room).await?
            && can_retest(tx, &agent, room).await?
            && participant(tx, room, source.as_str()).await?
        {
            Wake {
                calendar: None,
                owner: &agent,
                room,
                title: &rule.get::<String, _>("title"),
                instruction: &instruction,
                cadence: 0,
                quota: 1,
            }
            .reserve(tx, now)
            .await?
        } else {
            None
        };
        record(tx, &id, event, reserved.as_ref().map(|v| v.0.as_str()), now).await?;
    }
    Ok(())
}

/// Recheck the original authority and submission immediately before delivering the wake.
pub(in crate::conversation_messaging) async fn deliverable(
    tx: &mut Tx<'_>,
    id: &str,
    agent: &str,
    room: &str,
) -> ResultDb<bool> {
    if !id.starts_with("rule.") {
        return Ok(true);
    }
    if let Some(valid) = bot::continuation(tx, id, agent, room).await? {
        return Ok(valid);
    }
    original_deliverable(tx, id, agent, room, false).await
}

// Pause gates new runs. Existing runs still recheck membership, the trigger
// and source evidence at every transition, including review and acceptance.
async fn original_deliverable(
    tx: &mut Tx<'_>,
    id: &str,
    agent: &str,
    room: &str,
    in_flight: bool,
) -> ResultDb<bool> {
    let row=sqlx::query("SELECT r.user_id,x.event_id,r.source_agent_id FROM delivery_triggers x JOIN delivery_rules r ON r.id=x.rule_id WHERE x.schedule_id=? AND (r.paused=0 OR ?) AND r.agent_id=? AND r.conversation_id=?")
 .bind(id).bind(in_flight).bind(agent).bind(room).fetch_optional(&mut **tx).await.map_err(driver)?;
    let Some(row) = row else { return Ok(false) };
    if !visible(tx, row.get::<&str, _>("user_id"), agent, room).await? {
        return Ok(false);
    }
    let Some(source) = row.get::<Option<String>, _>("source_agent_id") else {
        return Ok(true);
    };
    if !can_retest(tx, agent, room).await? || !participant(tx, room, &source).await? {
        return Ok(false);
    }
    let event: String = row.get("event_id");
    let task=sqlx::query_scalar::<_,String>("SELECT t.id FROM messages m JOIN tasks t ON t.id=json_extract(m.metadata,'$.task_id') WHERE m.id=? AND m.conversation_id=? AND t.status='in_review' AND t.assignee_agent_id=?")
 .bind(&event).bind(room).bind(source).fetch_optional(&mut **tx).await.map_err(driver)?;
    let Some(task) = task else { return Ok(false) };
    let head = sqlx::query_scalar::<_, String>(SELECT_TASK_EVENTS)
        .bind(room)
        .bind(FROM_KIND_SYSTEM)
        .bind(task)
        .fetch_optional(&mut **tx)
        .await
        .map_err(driver)?;
    Ok(head.as_ref() == Some(&event))
}
