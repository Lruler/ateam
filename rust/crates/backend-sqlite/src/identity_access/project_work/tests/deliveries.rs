use super::*;
use crate::conversation_messaging::messaging::task::SqliteTaskStatusWrite;
use ateam_backend_core::{
    conversation_messaging::messaging::task::{
        HumanStatusWriteOutcome, HumanTaskStatusWrite, TaskStatus,
    },
    identity_access::project_work::deliveries::{
        AcceptLeadDelivery, DeliveryQuery, ProjectDeliveries,
    },
};

async fn read(db: &SqliteProjects, query: DeliveryQuery) -> ProjectDeliveries {
    db.deliveries(
        &UserId::parse("viewer").unwrap(),
        &WorkspaceId::parse("p").unwrap(),
        query,
        21 * 86_400_000,
    )
    .await
    .unwrap()
}

async fn by_task(db: &SqliteProjects, id: &str) -> ProjectDeliveries {
    read(
        db,
        DeliveryQuery {
            task_id: Some(id.into()),
            ..Default::default()
        },
    )
    .await
}

#[tokio::test]
async fn paging_and_point_lookup_only_count_authorized_groups_after_retention() {
    let db = store().await;
    setup_dm_work(&db).await;
    db.pool.writer().execute(sqlx::raw_sql(
        "INSERT INTO tasks(id,conversation_id,task_number,title,status,creator_kind,created_at,board_key)
          SELECT 'dm_task','dm',1,'private request','done','system',1,'pair:' || pair_key
            FROM conversations WHERE id='dm';
         INSERT INTO task_delivery_records VALUES('t','viewer','dm','e','private_fingerprint','file','private file',1);
         UPDATE tasks SET source_message_id='request-p' WHERE id='t';
         WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<65)
         INSERT INTO messages(id,conversation_id,from_kind,content,metadata,seq,created_at)
            SELECT 'change-' || n,'c','system','edited',json_object('subtype','task_edit','task_id','t'),n+1,n FROM seq;
         WITH RECURSIVE seq(n) AS (SELECT 4 UNION ALL SELECT n+1 FROM seq WHERE n<25)
         INSERT INTO tasks(id,workspace_id,task_number,conversation_id,title,status,creator_kind,created_at,board_key)
            SELECT 'task-' || n,'p',n,'c','test','done','system',1,'ws:p' FROM seq;"
    )).await.unwrap();
    let page = read(
        &db,
        DeliveryQuery {
            limit: Some(20),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(page.total, 23);
    assert_eq!(page.items.len(), 20);
    assert_eq!(page.items[0].number, 25);
    let tail = read(
        &db,
        DeliveryQuery {
            cursor: Some(page.next_cursor.unwrap().parse().unwrap()),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(tail.total, 23);
    assert_eq!(tail.items.len(), 3);
    assert!(tail.next_cursor.is_none());
    let last = tail.items.last().unwrap();
    assert_eq!(last.id, "task:t");
    assert_eq!(last.events.len(), 65);
    assert_eq!(last.source_message_id, None);
    for hidden in ["private-task", "preview-task", "dm_task", "q-task"] {
        let result = by_task(&db, hidden).await;
        assert!(result.items.is_empty());
        assert_eq!(result.total, 0);
    }
    let point = by_task(&db, "t").await;
    assert_eq!(point.items[0].events[64].id, "change-65");
    let wire = serde_json::to_string(&point).unwrap();
    for secret in [
        "private file",
        "private_fingerprint",
        "request-p",
        "Handle P",
    ] {
        assert!(!wire.contains(secret));
    }
    assert!(matches!(
        db.deliveries(
            &UserId::parse("other").unwrap(),
            &WorkspaceId::parse("q").unwrap(),
            DeliveryQuery::default(),
            0
        )
        .await,
        Err(ProjectError::NotFound)
    ));
}

async fn lead_project() -> SqliteProjects {
    let db = store().await;
    add_review_agent(&db).await;
    setup_dm_work(&db).await;
    db.pool.writer().execute(sqlx::raw_sql(r#"
       INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,metadata,seq,created_at)
           VALUES ('source','c','user','viewer','Build the report','{"lead_agent_id":"b"}',2,12);
       INSERT INTO messages(id,conversation_id,thread_root_id,from_kind,content,metadata,seq,created_at)
           VALUES ('dispatch-a','c','source','system','Assigned','{"subtype":"task_create","task_id":"t"}',3,13),
                  ('dispatch-b','c','source','system','Assigned','{"subtype":"task_create","task_id":"sibling"}',4,14);
       UPDATE tasks SET thread_root_id='source' WHERE id='t';
       INSERT INTO tasks(id,workspace_id,task_number,conversation_id,thread_root_id,title,status,assignee_agent_id,creator_kind,created_at,board_key)
           VALUES ('sibling','p',4,'c','source','Verify','done','b','system',14,'ws:p'),
                  ('unrelated','p',5,'c','source','Independent','done','a','system',15,'ws:p');
       INSERT INTO attachments (id,channel_id,filename,size,content_type,storage,storage_key,created_by_kind,created_by_id,created_at)
           VALUES ('file','c','public.md',7,'text/markdown','local','test','agent','a',1),
                  ('private','dm','private.md',8,'text/markdown','local','other','agent','a',1);
       INSERT INTO messages(id,conversation_id,thread_root_id,from_kind,from_agent_id,content,metadata,seq,created_at)
           VALUES ('r1','c','source','agent','a','v1','{"attachments":[{"id":"file"},{"id":"private"}]}',5,16);
       INSERT INTO message_task_delegations(task_id,event_message_id,source_message_id,initial_agent_id,initial_title,report_message_id) VALUES ('t','dispatch-a','source','a','Assigned','r1'),
                                                   ('sibling','dispatch-b','source','b','Verify',null);
       UPDATE conversations SET latest_message_seq=5 WHERE id='c';
    "#)).await.unwrap();
    db
}

#[tokio::test]
async fn lead_groups_only_explicit_delegations_and_keeps_returned_reports() {
    let db = lead_project().await;
    let page = read(&db, DeliveryQuery::default()).await;
    assert_eq!(page.total, 2);
    assert_eq!(page.items[0].id, "task:unrelated");
    let group = &page.items[1];
    assert_eq!(group.id, "lead:source");
    assert_eq!(group.title, "Build the report");
    assert_eq!(group.tasks.len(), 2);
    let report = &group.reports[0];
    assert_eq!(report.attachments.len(), 1);
    assert_eq!(report.attachments[0].filename, "public.md");
    assert_eq!(report.attachments[0].size, 7);
    assert_eq!(report.fingerprint.len(), 64);
    let id = TaskId::parse("t").unwrap();
    let user = UserId::parse("viewer").unwrap();
    let writer = SqliteTaskStatusWrite::from_pool(db.pool.clone());
    for (i, target) in [TaskStatus::InProgress, TaskStatus::Done]
        .into_iter()
        .enumerate()
    {
        assert!(matches!(
            writer
                .apply_human_status(&id, &user, TaskStatus::InReview)
                .await
                .unwrap(),
            HumanStatusWriteOutcome::Applied(_)
        ));
        let page = by_task(&db, "sibling").await;
        let group = &page.items[0];
        assert_eq!(group.number, 1);
        let version = group.tasks[0].review_of.as_deref().unwrap();
        assert!(version.starts_with("snapshot."));
        let HumanStatusWriteOutcome::Applied(witness) = writer
            .apply_human_review(&id, &user, target, version, None)
            .await
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(
            witness.event_message.thread_root_id.unwrap().as_str(),
            "source"
        );
        if i == 0 {
            db.pool.writer().execute(sqlx::raw_sql(
                "INSERT INTO messages(id,conversation_id,thread_root_id,from_kind,from_agent_id,content,seq,created_at)
                  VALUES ('r2','c','source','agent','a','v2',8,17);
                 UPDATE conversations SET latest_message_seq=8 WHERE id='c';
                 UPDATE message_task_delegations SET report_message_id='r2' WHERE task_id='t' AND report_message_id IS NULL;"
            )).await.unwrap();
        }
    }
    let result = read(
        &db,
        DeliveryQuery {
            id: Some("lead:source".into()),
            ..Default::default()
        },
    )
    .await;
    let group = &result.items[0];
    assert_eq!(group.reports.len(), 2);
    assert_eq!(group.reports[1].text, "v2");
    assert_eq!(group.receipts.len(), 2);
    assert_eq!(group.receipts[0].kind, "returned");
    assert_eq!(group.receipts[0].report_message_ids, ["r1"]);
    assert_eq!(group.receipts[1].kind, "accepted");
    assert_eq!(group.receipts[1].report_message_ids, ["r2"]);
}

#[tokio::test]
async fn human_review_uses_original_thread_even_for_a_mainline_task_from_a_reply() {
    let db = store().await;
    db.pool.writer().execute(sqlx::raw_sql(
        "UPDATE conversations SET latest_message_seq=2 WHERE id='c';
         INSERT INTO messages(id,conversation_id,thread_root_id,from_kind,from_user_id,content,seq,created_at)
           VALUES('reply','c','msg','user','viewer','request',2,12);
         UPDATE tasks SET source_message_id='reply' WHERE id='t';"
    )).await.unwrap();
    let id = TaskId::parse("t").unwrap();
    let user = UserId::parse("viewer").unwrap();
    let writer = SqliteTaskStatusWrite::from_pool(db.pool.clone());
    writer
        .apply_human_status(&id, &user, TaskStatus::InReview)
        .await
        .unwrap();
    let result = by_task(&db, "t").await;
    let task = &result.items[0];
    assert_eq!(task.source_message_id.as_deref(), Some("reply"));
    assert_eq!(task.thread_root_id.as_deref(), Some("msg"));
    assert!(task.events[0].thread_root_id.is_none());
    let review_of = task.tasks[0].review_of.as_deref().unwrap();
    let HumanStatusWriteOutcome::Applied(witness) = writer
        .apply_human_review(&id, &user, TaskStatus::Done, review_of, None)
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(
        witness.event_message.thread_root_id.unwrap().as_str(),
        "msg"
    );
    let result = by_task(&db, "t").await;
    assert_eq!(
        result.items[0].events[1].thread_root_id.as_deref(),
        Some("msg")
    );
    assert_eq!(
        result.items[0].receipts[0].message_id.as_deref(),
        Some(witness.event_message.id.as_str())
    );
}

#[tokio::test]
async fn lead_acceptance_is_explicit_owner_only_and_bound_to_the_current_delivery() {
    let db = lead_project().await;
    let user = UserId::parse("viewer").unwrap();
    let other = UserId::parse("other").unwrap();
    let project = WorkspaceId::parse("p").unwrap();
    let id = TaskId::parse("t").unwrap();
    let writer = SqliteTaskStatusWrite::from_pool(db.pool.clone());
    let request = |evidence: &str| AcceptLeadDelivery {
        id: "lead:source".into(),
        evidence: evidence.into(),
    };
    let snapshot = || async { by_task(&db, "sibling").await.items.remove(0).lead.unwrap() };
    assert!(snapshot().await.evidence.is_none());
    // The original fixture includes an invalid DM attachment. A new, public
    // report is the first eligible version, even after marking all tasks done.
    writer
        .apply_human_status(&id, &user, TaskStatus::Done)
        .await
        .unwrap();
    assert!(snapshot().await.evidence.is_none());
    db.pool.writer().execute(sqlx::raw_sql(
        "INSERT INTO messages(id,conversation_id,thread_root_id,from_kind,from_agent_id,content,seq,created_at)
           VALUES ('r2','c','source','agent','a','v2',7,17), ('r3','c','source','agent','a','v3',8,18);
         UPDATE conversations SET latest_message_seq=8 WHERE id='c';
         UPDATE message_task_delegations SET report_message_id='r2' WHERE task_id='t';"
    )).await.unwrap();
    let pending = snapshot().await;
    assert!(!pending.accepted);
    let first = pending.evidence.unwrap();
    let page = db
        .deliveries(
            &other,
            &project,
            DeliveryQuery {
                task_id: Some("t".into()),
                ..Default::default()
            },
            20,
        )
        .await
        .unwrap();
    assert!(page.items[0].lead.as_ref().unwrap().evidence.is_none());
    assert!(
        db.accept_lead_delivery(&other, &project, request(&first), 20)
            .await
            .is_err()
    );
    db.pool
        .writer()
        .execute("UPDATE message_task_delegations SET report_message_id='r3' WHERE task_id='t'")
        .await
        .unwrap();
    assert!(matches!(
        db.accept_lead_delivery(&user, &project, request(&first), 21)
            .await,
        Err(ProjectError::Conflict)
    ));
    let second = snapshot().await.evidence.unwrap();
    db.accept_lead_delivery(&user, &project, request(&second), 22)
        .await
        .unwrap();
    assert!(matches!(
        db.accept_lead_delivery(&user, &project, request(&second), 23)
            .await,
        Err(ProjectError::Conflict)
    ));
    let group = by_task(&db, "t").await.items.remove(0);
    assert!(group.lead.as_ref().unwrap().accepted);
    assert!(group.lead.unwrap().evidence.is_none());
    assert_eq!(group.receipts.len(), 1);
    let receipt = &group.receipts[0];
    assert_eq!(receipt.kind, "accepted");
    assert!(receipt.task_id.is_none());
    assert_eq!(receipt.user_id.as_deref(), Some("viewer"));
    assert_eq!(receipt.report_message_ids, ["r3"]);
    let event = group
        .events
        .iter()
        .find(|e| e.message_id == receipt.message_id)
        .unwrap();
    assert_eq!(event.thread_root_id.as_deref(), Some("source"));
    writer
        .apply_human_status(&id, &user, TaskStatus::InProgress)
        .await
        .unwrap();
    let reopened = snapshot().await;
    assert!(!reopened.accepted && reopened.evidence.is_none());
    writer
        .apply_human_status(&id, &user, TaskStatus::Done)
        .await
        .unwrap();
    let redone = snapshot().await;
    assert!(!redone.accepted);
    assert_ne!(redone.evidence.unwrap(), second);
    db.pool
        .writer()
        .execute("UPDATE message_task_delegations SET report_message_id='r2' WHERE task_id='t'")
        .await
        .unwrap();
    let group = by_task(&db, "t").await.items.remove(0);
    assert_eq!(group.receipts[0].report_message_ids, ["r3"]);
    assert_eq!(group.lead.unwrap().report_message_ids, ["r2"]);
}
