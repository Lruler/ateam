//! Project workflows reuse the same step validator, assignments, reports and handoffs as Lead.
use super::super::super::task::delegation::commissioned_steps;
use super::super::corrupt;
use super::*;
use ateam_backend_core::conversation_messaging::messaging::task::{
    TaskMutationWitness, TaskTitle,
    delegation::{Delegation, valid_plan},
};

type Pinned = (Vec<WorkflowStep>, Vec<String>);

pub(super) fn unpack(packed: Option<&str>) -> ResultDb<Vec<WorkflowStep>> {
    match packed {
        None => Ok(Vec::new()),
        Some(value) => serde_json::from_str::<Pinned>(value)
            .map(|p| p.0)
            .map_err(|_| corrupt("automation.steps")),
    }
}

pub(super) async fn validate(
    tx: &mut Tx<'_>,
    user: &str,
    room: &str,
    steps: &[WorkflowStep],
    brief: &str,
) -> ResultDb<Option<(Vec<Delegation>, String)>> {
    let mut items = Vec::new();
    let mut hosts = Vec::new();
    for step in steps {
        let (Ok(agent), Ok(title)) = (
            AgentId::parse(&step.agent_id),
            TaskTitle::parse(step.title.trim()),
        ) else {
            return Ok(None);
        };
        let Some(host) = bot::host(tx, user, &step.agent_id, room).await? else {
            return Ok(None);
        };
        hosts.push(host);
        items.push(Delegation {
            agent,
            title,
            details: brief.to_owned(),
            step_id: Some(step.step_id.clone()),
            independent_review: step.independent_review,
            depends_on: step.depends_on.clone(),
        });
    }
    if !valid_plan(&items) {
        return Ok(None);
    }
    Ok(Some((
        items,
        serde_json::to_string(&(steps, hosts)).map_err(|_| corrupt("automation.steps"))?,
    )))
}

pub(in crate::conversation_messaging::messaging::schedule) async fn dispatch(
    tx: &mut Tx<'_>,
    schedule: &str,
    room: &ConversationId,
    root: &str,
    brief: &str,
    now: i64,
) -> ResultDb<Option<Vec<(TaskMutationWitness, bool)>>> {
    let row:Option<(String,String,String)>=sqlx::query_as("SELECT r.steps,r.user_id,c.workspace_id
        FROM delivery_triggers x JOIN delivery_rules r ON r.id=x.rule_id JOIN conversations c ON c.id=r.conversation_id
        WHERE x.schedule_id=? AND c.id=? AND r.steps IS NOT NULL")
        .bind(schedule).bind(room.as_str()).fetch_optional(&mut **tx).await.map_err(driver)?;
    let Some((packed, user, workspace)) = row else {
        return Ok(None);
    };
    let steps = unpack(Some(&packed))?;
    let Some((items, verified)) = validate(tx, &user, room.as_str(), &steps, brief).await? else {
        return Ok(Some(vec![]));
    };
    if verified != packed {
        return Ok(Some(vec![]));
    }
    let tasks = commissioned_steps(tx, room, &workspace, root, root, &user, &items, now).await?;
    Ok(Some(
        tasks
            .into_iter()
            .zip(items.iter().map(|item| item.depends_on.is_empty()))
            .collect(),
    ))
}

pub(super) async fn can_claim(
    tx: &mut Tx<'_>,
    task: &str,
    agent: &str,
    now: i64,
) -> ResultDb<bool> {
    let row=sqlx::query("SELECT r.steps,r.user_id,r.conversation_id,r.agent_id,x.schedule_id,m.created_at,d.step_id
        FROM message_task_delegations d JOIN automation_firings f ON f.message_id=d.source_message_id
        JOIN messages m ON m.id=f.message_id
        LEFT JOIN delivery_triggers x ON x.schedule_id=f.schedule_id LEFT JOIN delivery_rules r ON r.id=x.rule_id
        WHERE d.task_id=? AND d.step_id IS NOT NULL")
        .bind(task).fetch_optional(&mut **tx).await.map_err(driver)?;
    let Some(row) = row else { return Ok(true) };
    let Some(packed) = row.get::<Option<&str>, _>("steps") else {
        return Ok(false);
    };
    if now.saturating_sub(row.get("created_at")) >= 86_400_000 {
        return Ok(false);
    }
    let room = row.get("conversation_id");
    let user = row.get("user_id");
    let (steps, hosts) =
        serde_json::from_str::<Pinned>(packed).map_err(|_| corrupt("automation.steps"))?;
    let Some((step, expected)) = steps
        .iter()
        .zip(&hosts)
        .find(|(s, _)| s.step_id == row.get::<&str, _>("step_id"))
    else {
        return Ok(false);
    };
    let Some(current) = bot::host(tx, user, agent, room).await? else {
        return Ok(false);
    };
    // An explicit reassignment is allowed, but never silently follow an agent to another host.
    Ok((step.agent_id != agent || expected == &current)
        && original_deliverable(tx, row.get("schedule_id"), row.get("agent_id"), room, true)
            .await?)
}

pub(super) async fn history(tx: &mut Tx<'_>, rule: &str) -> ResultDb<Vec<AutomationFiring>> {
    // The scheduled message and every delegated step have independent receipts.
    // An inserted message alone never implies consumption by an Agent.
    let rows=sqlx::query("WITH recent AS (
        SELECT f.message_id,f.planned_at,m.created_at,m.conversation_id
        FROM delivery_triggers x JOIN automation_firings f ON f.schedule_id=x.schedule_id
        JOIN messages m ON m.id=f.message_id WHERE x.rule_id=? ORDER BY f.planned_at DESC LIMIT 30
      ), steps AS (
        SELECT r.*,t.id task,t.status,coalesce(d.event_message_id,r.message_id) event
        FROM recent r LEFT JOIN message_task_delegations d ON d.source_message_id=r.message_id
        LEFT JOIN tasks t ON t.id=d.task_id AND t.conversation_id=r.conversation_id
      )
      SELECT s.message_id,s.planned_at,s.created_at,count(DISTINCT s.task) total,
        count(DISTINCT CASE WHEN s.status='done' THEN s.task END) done,
        count(i.delivered_at) delivered,count(i.failed_at) failed,
        count(CASE WHEN i.delivered_at IS NULL AND i.failed_at IS NULL THEN i.id END) pending
        FROM steps s LEFT JOIN conversation_inboxes i ON i.message_id=s.event AND i.conversation_id=s.conversation_id
        GROUP BY s.message_id ORDER BY s.planned_at DESC")
        .bind(rule).fetch_all(&mut **tx).await.map_err(driver)?;
    Ok(rows
        .into_iter()
        .map(|row| AutomationFiring {
            message: row.get("message_id"),
            at: row.get("created_at"),
            planned_at: row.get("planned_at"),
            total: row.get("total"),
            done: row.get("done"),
            delivered: row.get("delivered"),
            pending: row.get("pending"),
            failed: row.get("failed"),
        })
        .collect())
}
