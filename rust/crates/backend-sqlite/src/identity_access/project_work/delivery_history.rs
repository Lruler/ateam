//! One read snapshot per page. This deliberately does not join the DM evidence
//! tables or the activity log: task events, delegation reports, attempts and
//! decisions live with the project channel, independently of log retention.
use super::{SqliteProjects, failure};
use crate::conversation_messaging::messaging::{
    schedule::automation::bot, task::history_read::review_snapshot,
};
use ateam_backend_core::{
    conversation_messaging::messaging::task::TaskId,
    foundation::identity::{UserId, WorkspaceId},
    identity_access::{project::ProjectError, project_work::deliveries::*},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Row, Sqlite, SqliteConnection, Transaction, sqlite::SqliteRow};
use std::collections::HashMap;

mod lead;
pub(super) use lead::accept;

const PAGE: &str = include_str!("delivery_history.sql");

// Read one set of channel messages for this page. Join on the owning channel
// as well as the stable id. Never group by thread, title or task number.
const EVENTS: &str = "
    WITH selected AS (
        SELECT t.id, t.conversation_id, t.task_number, t.thread_root_id, anchor.seq AS legacy_seq
        FROM json_each(?1) ids JOIN tasks t ON t.id=ids.value
        LEFT JOIN messages anchor ON anchor.id=t.id AND anchor.conversation_id=t.conversation_id
            AND anchor.created_at=t.created_at
    ), events AS (
        SELECT m.id, m.created_at, m.seq, m.conversation_id, m.thread_root_id,
               CASE WHEN json_valid(m.metadata) THEN m.metadata END AS meta
        FROM messages m
        WHERE m.conversation_id IN (SELECT conversation_id FROM selected)
          AND m.from_kind='system' AND m.cc_source_message_id IS NULL
    )
    SELECT id,created_at,meta,conversation_id,thread_root_id,
           coalesce(json_extract(meta,'$.task_id'),json_extract(meta,'$.task_message_id'),
                    (SELECT t.id FROM selected t WHERE t.conversation_id=e.conversation_id
                       AND t.task_number=json_extract(meta,'$.task_number') AND t.legacy_seq<e.seq)) AS task
    FROM events e
    WHERE (json_extract(meta,'$.subtype') IN ('task_create','task_claim','task_assign',
           'task_unclaim','task_status','task_edit') AND task IN (SELECT id FROM selected))
       OR (json_extract(meta,'$.subtype')='delivery_receipt'
           AND e.thread_root_id IN (SELECT thread_root_id FROM selected)
           AND (json_extract(meta,'$.run_id')=e.thread_root_id
             OR json_extract(meta,'$.delivery_id')='lead:' || e.thread_root_id))
    ORDER BY e.conversation_id,e.seq";

pub(super) async fn read(
    store: &SqliteProjects,
    viewer: &UserId,
    project: &WorkspaceId,
    query: DeliveryQuery,
    now: i64,
) -> Result<ProjectDeliveries, ProjectError> {
    let mut tx = store.pool.begin().await.map_err(failure)?;
    let page = load(&mut tx, viewer, project, query, now).await?;
    tx.commit().await.map_err(failure)?;
    Ok(page)
}

async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    viewer: &UserId,
    project: &WorkspaceId,
    query: DeliveryQuery,
    now: i64,
) -> Result<ProjectDeliveries, ProjectError> {
    let limit = query.limit.unwrap_or(30);
    let filters = [&query.id, &query.task_id, &query.run_id];
    if !(1..=100).contains(&limit)
        || query.cursor.is_some_and(|n| n <= 0)
        || filters.iter().filter(|v| v.is_some()).count() > 1
        || filters.into_iter().flatten().any(|v| v.is_empty())
    {
        return Err(ProjectError::Invalid("invalid_delivery_query"));
    }
    let admitted: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM workspace_users u JOIN workspaces w ON w.id=u.workspace_id
           WHERE u.user_id=? AND w.id=? AND w.owner_agent_id IS NULL)",
    )
    .bind(viewer.as_str())
    .bind(project.as_str())
    .fetch_one(&mut **tx)
    .await
    .map_err(failure)?;
    if !admitted {
        return Err(ProjectError::NotFound);
    }
    let rows = sqlx::query(PAGE)
        .bind(viewer.as_str())
        .bind(project.as_str())
        .bind(query.task_id)
        .bind(query.run_id)
        .bind(query.id)
        .bind(query.cursor)
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut **tx)
        .await
        .map_err(failure)?;
    let mut page = ProjectDeliveries {
        total: rows.first().map_or(0, |row| row.get("total")),
        items: Vec::new(),
        next_cursor: None,
    };
    let mut positions = HashMap::new();
    let mut runs = HashMap::new();
    let mut leads = HashMap::new();
    let mut reviewable = HashMap::new();
    let mut reports = Vec::new();
    for row in &rows {
        let Some(id) = row.get::<Option<&str>, _>("delivery") else {
            break;
        };
        if page.items.last().is_none_or(|item| item.id != id) {
            if page.items.len() == limit as usize {
                page.next_cursor = page.items.last().map(|d| d.number.to_string());
                break;
            }
            if let Some(run) = row.get::<Option<String>, _>("run") {
                runs.insert(run, page.items.len());
            }
            if id.starts_with("lead:") {
                leads.insert(id.to_owned(), lead::Snapshot::new(page.items.len(), row));
            }
            page.items.push(group(tx, viewer, row, now).await?);
        }
        let index = page.items.len() - 1;
        let item = &mut page.items[index];
        let task = DeliveryTask {
            id: row.get("id"),
            number: row.get("task_number"),
            title: row.get("title"),
            status: row.get("status"),
            agent_id: row.get("assignee_agent_id"),
            agent_name: row.get("agent_name"),
            created_at: row.get("created_at"),
            stage: row.get("stage"),
            version: row.get("version"),
            review_of: None,
        };
        if task.status == "in_review" && item.kind != "bot" && row.get::<bool, _>("writable") {
            reviewable.insert(task.id.clone(), None);
        }
        if let Some(report) = row.get::<Option<String>, _>("report_message_id") {
            if let Some(lead) = leads.get_mut(&item.id) {
                lead.reports.insert(task.id.clone(), report.clone());
            }
            reports.push(json!([task.id, report]));
        }
        positions.insert(task.id.clone(), (index, item.tasks.len()));
        item.updated_at = item
            .updated_at
            .max(task.created_at)
            .max(
                row.get::<Option<i64>, _>("last_edited_at")
                    .unwrap_or_default(),
            )
            .max(row.get::<Option<i64>, _>("closed_at").unwrap_or_default());
        inbox_event(item, &task, row);
        item.tasks.push(task);
    }
    if !positions.is_empty() {
        let ids: Vec<_> = positions.keys().collect();
        let events = sqlx::query(EVENTS)
            .bind(json!(ids).to_string())
            .fetch_all(&mut **tx)
            .await
            .map_err(failure)?;
        for event in &events {
            let Some(meta) = event
                .get::<Option<&str>, _>("meta")
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
            else {
                continue;
            };
            let channel: &str = event.get("conversation_id");
            if meta["subtype"] == "delivery_receipt" {
                if let Some(&idx) = meta["run_id"].as_str().and_then(|run| runs.get(run))
                    && page.items[idx].channel_id == channel
                {
                    group_receipt(&mut page.items[idx], event, &meta);
                } else if let Some(lead) = meta["delivery_id"]
                    .as_str()
                    .and_then(|id| leads.get_mut(id))
                {
                    lead.receipt(&mut page.items[lead.index], event, &meta, &mut reports);
                }
                continue;
            }
            let Some((task_id, &(idx, pos))) = event
                .get::<Option<&str>, _>("task")
                .and_then(|t| positions.get_key_value(t))
            else {
                continue;
            };
            let item = &mut page.items[idx];
            if item.channel_id != channel {
                continue;
            }
            if let Some(lead) = leads.get_mut(&item.id) {
                lead.heads.insert(task_id.clone(), event.get("id"));
            }
            if let Some(head) = reviewable.get_mut(task_id) {
                let task = &item.tasks[pos];
                let assignee = &meta["task_assignee"];
                let agent = (assignee["type"] == "agent")
                    .then(|| assignee["id"].as_str())
                    .flatten();
                *head = (meta["task_status"] == task.status
                    && meta["task_title"] == task.title
                    && agent == task.agent_id.as_deref())
                .then(|| event.get::<String, _>("id"));
            }
            if let Some(report) = meta["review_report_id"].as_str() {
                reports.push(json!([task_id, report]));
            }
            task_event(item, task_id, event, &meta);
        }
        for (id, head) in reviewable {
            let Some(head) = head else { continue };
            let (idx, pos) = positions[&id];
            let task = TaskId::parse(id).map_err(|_| ProjectError::Invalid("invalid_task_id"))?;
            // The existing review endpoint compares this same viewer-bound
            // snapshot. Do not surface its private file and commit records.
            page.items[idx].tasks[pos].review_of =
                Some(review_snapshot(tx, viewer, &task, &head).await?.0);
        }
        read_reports(tx, &mut page.items, &positions, reports).await?;
    }
    for lead in leads.into_values() {
        let item = &mut page.items[lead.index];
        item.lead = Some(lead.review(tx, viewer, item).await?);
    }
    for item in &mut page.items {
        for receipt in &mut item.receipts {
            receipt
                .report_message_ids
                .retain(|id| item.reports.iter().any(|report| &report.message_id == id));
        }
        item.events.sort_by_key(|e| e.at);
        item.receipts.sort_by_key(|r| r.at);
        if let Some(last) = item.events.last() {
            item.updated_at = item.updated_at.max(last.at);
        }
    }
    Ok(page)
}

async fn group(
    tx: &mut Transaction<'_, Sqlite>,
    viewer: &UserId,
    row: &SqliteRow,
    now: i64,
) -> Result<ProjectDelivery, ProjectError> {
    let id: String = row.get("delivery");
    let channel_id: String = row.get("channel_id");
    let source_text: Option<String> = row.get("source_text");
    let kind = if id.starts_with("lead:") {
        "lead"
    } else if id.starts_with("bot:") {
        "bot"
    } else {
        "task"
    };
    let title = if kind == "lead" || id.starts_with("workflow:") {
        source_text
            .as_deref()
            .and_then(|s| s.lines().find(|line| !line.trim().is_empty()))
            .map(|line| line.trim().chars().take(200).collect())
            .unwrap_or_else(|| row.get("title"))
    } else {
        row.get("title")
    };
    let bot = if let Some(run) = row.get::<Option<&str>, _>("run") {
        let mut run = bot::project_run(tx, viewer.as_str(), &channel_id, run, now).await?;
        if !row.get::<bool, _>("writable")
            && let Some(run) = &mut run
        {
            run.can_resolve = false;
            run.evidence = None;
        }
        run
    } else {
        None
    };
    let mut receipts = Vec::new();
    // Older terminal decisions predate thread receipts. Preserve their
    // outcome and timestamp without inventing a message or a revision.
    if let Some(run) = &bot
        && matches!(run.phase.as_str(), "accepted" | "stopped")
    {
        receipts.push(DeliveryReceipt {
            kind: run.phase.clone(),
            task_id: None,
            revision: None,
            message_id: None,
            report_message_ids: vec![],
            user_id: row.get("run_user"),
            at: row.get("run_updated_at"),
        });
    }
    Ok(ProjectDelivery {
        id,
        kind,
        title,
        number: row.get("first_number"),
        channel_id,
        channel_title: row.get("channel_title"),
        thread_root_id: row.get("thread_root_id"),
        source_message_id: row.get("source_message_id"),
        delegation_source_id: row.get("delegation_source_id"),
        source_text,
        lead_agent_id: row.get("lead_agent_id"),
        created_at: row.get("created_at"),
        updated_at: row
            .get::<Option<i64>, _>("run_updated_at")
            .unwrap_or_else(|| row.get("created_at")),
        tasks: Vec::new(),
        events: Vec::new(),
        reports: Vec::new(),
        receipts,
        bot,
        lead: None,
    })
}

fn inbox_event(item: &mut ProjectDelivery, task: &DeliveryTask, row: &SqliteRow) {
    let Some(id) = row.get::<Option<String>, _>("event_message_id") else {
        return;
    };
    let agent_id: Option<String> = row.get("initial_agent_id");
    for (kind, key) in [("delivered", "delivered_at"), ("failed", "failed_at")] {
        if let Some(at) = row.get::<Option<i64>, _>(key) {
            item.events.push(DeliveryEvent {
                id: format!("{kind}:{id}"),
                thread_root_id: item.thread_root_id.clone(),
                task_id: Some(task.id.clone()),
                agent_id: agent_id.clone(),
                agent_name: (task.agent_id == agent_id)
                    .then(|| task.agent_name.clone())
                    .flatten(),
                at,
                kind: kind.into(),
                status: None,
                message_id: Some(id.clone()),
            });
        }
    }
}

fn task_event(item: &mut ProjectDelivery, task_id: &str, row: &SqliteRow, meta: &Value) {
    let id: String = row.get("id");
    let at = row.get("created_at");
    let mut kind = meta["subtype"].as_str().unwrap_or_default();
    if kind == "task_status"
        && meta["review_of"].is_string()
        && meta["actor"]["kind"] == "user"
        && let Some(decision) = match meta["task_status"].as_str() {
            Some("done") => Some("accepted"),
            Some("in_progress") => Some("returned"),
            _ => None,
        }
    {
        kind = decision;
        item.receipts.push(DeliveryReceipt {
            kind: kind.into(),
            task_id: Some(task_id.into()),
            message_id: Some(id.clone()),
            at,
            revision: None,
            report_message_ids: meta["review_report_id"]
                .as_str()
                .map(str::to_owned)
                .into_iter()
                .collect(),
            user_id: meta["actor"]["id"].as_str().map(str::to_owned),
        });
    }
    let agent = if meta["task_assignee"]["type"] == "agent" {
        &meta["task_assignee"]
    } else if meta["actor"]["kind"] == "agent" {
        &meta["actor"]
    } else {
        &Value::Null
    };
    item.events.push(DeliveryEvent {
        id: id.clone(),
        thread_root_id: row.get("thread_root_id"),
        task_id: Some(task_id.into()),
        agent_id: agent["id"].as_str().map(str::to_owned),
        agent_name: agent["name"].as_str().map(str::to_owned),
        at,
        kind: kind.into(),
        status: meta["task_status"].as_str().map(str::to_owned),
        message_id: Some(id),
    });
}

fn group_receipt(item: &mut ProjectDelivery, row: &SqliteRow, meta: &Value) {
    let Some(kind @ ("accepted" | "returned" | "continued" | "stopped" | "reassigned")) =
        meta["decision"].as_str()
    else {
        return;
    };
    let id: String = row.get("id");
    let at = row.get("created_at");
    item.receipts
        .retain(|r| r.kind != kind || r.message_id.is_some());
    item.receipts.push(DeliveryReceipt {
        kind: kind.into(),
        task_id: None,
        revision: meta["revision"].as_i64(),
        at,
        message_id: Some(id.clone()),
        report_message_ids: meta["report_message_ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|id| id.as_str().map(str::to_owned))
            .collect(),
        user_id: meta["user_id"].as_str().map(str::to_owned),
    });
    item.events.push(DeliveryEvent {
        id: id.clone(),
        thread_root_id: row.get("thread_root_id"),
        task_id: None,
        agent_id: None,
        agent_name: None,
        at,
        kind: kind.into(),
        status: None,
        message_id: Some(id),
    });
}

async fn read_reports(
    conn: &mut SqliteConnection,
    items: &mut [ProjectDelivery],
    positions: &HashMap<String, (usize, usize)>,
    reports: Vec<Value>,
) -> Result<(), ProjectError> {
    if reports.is_empty() {
        return Ok(());
    }
    let rows = sqlx::query(
        "WITH refs AS (SELECT DISTINCT json_extract(value,'$[0]') AS task_id,
                       json_extract(value,'$[1]') AS message_id FROM json_each(?))
         SELECT t.id AS task, m.id, m.content, m.created_at, m.from_agent_id,
                coalesce(m.author_display_name, nullif(a.display_name,''), a.name) AS agent_name,
                CASE WHEN j.type='object' AND (f.id IS NOT NULL OR json_type(m.metadata,'$.delivery_attachments')='array')
                  THEN json_extract(j.value,'$.id') END AS attachment,
                CASE WHEN j.type='object' THEN coalesce(json_extract(j.value,'$.filename'),f.filename) END AS filename,
                CASE WHEN j.type='object' THEN coalesce(json_extract(j.value,'$.content_type'),f.content_type) END AS content_type,
                CASE WHEN j.type='object' THEN coalesce(json_extract(j.value,'$.size'),f.size) END AS size,
                CASE WHEN j.type='object' THEN coalesce(json_extract(j.value,'$.revision'),1) END AS revision,
                f.content_revision AS current_revision
         FROM refs r JOIN tasks t ON t.id=r.task_id
         JOIN messages m ON m.id=r.message_id AND m.conversation_id=t.conversation_id
            AND m.thread_root_id=t.thread_root_id AND m.from_kind='agent' AND m.cc_source_message_id IS NULL
         LEFT JOIN agents a ON a.id=m.from_agent_id
         LEFT JOIN json_each(CASE WHEN json_valid(m.metadata) THEN coalesce(
             json_extract(m.metadata,'$.delivery_attachments'), json_extract(m.metadata,'$.attachments')) END) j
         LEFT JOIN attachments f ON f.channel_id=m.conversation_id
             AND f.id=CASE WHEN j.type='object' THEN json_extract(j.value,'$.id') END
             AND (f.source_conversation_id IS NULL OR f.source_conversation_id=m.conversation_id)
         ORDER BY m.created_at,m.seq,m.id,j.key",
    ).bind(Value::Array(reports).to_string()).fetch_all(conn).await.map_err(failure)?;
    for row in rows {
        let task_id: String = row.get("task");
        let (idx, pos) = positions[&task_id];
        let item = &mut items[idx];
        let id: String = row.get("id");
        if item.reports.last().is_none_or(|r| r.message_id != id) {
            let text: String = row.get("content");
            let at = row.get("created_at");
            let report = DeliveryReport {
                version: item.reports.len() + 1,
                task_id: task_id.clone(),
                agent_id: row.get("from_agent_id"),
                agent_name: row.get("agent_name"),
                stage: item.tasks[pos].stage.clone(),
                message_id: id.clone(),
                at,
                fingerprint: Sha256::digest(text.as_bytes())
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect(),
                text,
                attachments: vec![],
            };
            item.events.push(DeliveryEvent {
                id: id.clone(),
                thread_root_id: item.thread_root_id.clone(),
                task_id: Some(task_id),
                agent_id: report.agent_id.clone(),
                agent_name: report.agent_name.clone(),
                at,
                kind: "report".into(),
                status: None,
                message_id: Some(id),
            });
            item.reports.push(report);
        }
        if let Some(id) = row.get::<Option<String>, _>("attachment")
            && let Some(report) = item.reports.last_mut()
        {
            report.attachments.push(DeliveryAttachment {
                id,
                filename: row.get("filename"),
                content_type: row.get("content_type"),
                size: row.get("size"),
                revision: row.get("revision"),
                available: row.get::<Option<i64>, _>("current_revision")
                    == Some(row.get("revision")),
            });
        }
    }
    Ok(())
}
