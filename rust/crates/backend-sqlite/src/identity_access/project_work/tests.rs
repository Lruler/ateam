use super::*;
use serde_json::json;
use ateam_backend_core::{
    foundation::identity::{AgentId, DaemonInstanceId},
    host_runtime::{
        runtime_credential::{RuntimeCustody, RuntimeGeneration, RuntimePrincipal, RuntimeScope},
        runtime_event::RuntimeEventAdmission,
    },
};
use sqlx::{Executor, sqlite::SqlitePoolOptions};

async fn store() -> SqliteProjects {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    pool.execute(sqlx::raw_sql(include_str!(
        "../../../../../../rust/test-fixtures/migration-baseline/schema-current.sql"
    )))
    .await
    .unwrap();
    pool.execute(sqlx::raw_sql("
       INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES ('viewer','v','V',1,1),('other','o','O',1,1);
       INSERT INTO hosts(id,name,kind,created_at) VALUES ('h','h','local',1);
       INSERT INTO agents(id,name,display_name,runtime,host_id,created_by_user_id,created_at,updated_at,session_scope)
           VALUES ('a','a','Agent','claude','h','viewer',1,1,'agent');
       UPDATE agent_runtime_slots SET generation=1,claimed_by_daemon_instance_id='d',observed_status='active' WHERE agent_id='a';
       INSERT INTO workspaces(id,name,name_key,owner_user_id,created_at,updated_at) VALUES ('p','P','p','viewer',1,1),('q','Q','q','viewer',1,1);
       INSERT INTO workspace_users VALUES ('p','viewer',1,'owner'),('q','viewer',1,'owner');
       INSERT INTO workspace_members VALUES ('p','a',1),('q','a',1);
       INSERT INTO conversations(id,workspace_id,placement_kind,roster_policy,title,title_key,status,visibility,created_at,updated_at)
         VALUES ('c','p','workspace','open','C','c','idle','private',1,1),
                ('hidden','p','workspace','open','Hidden','hidden','idle','private',1,1),
                ('public','p','workspace','open','Public','public','idle','public',1,1),
                ('elsewhere','q','workspace','open','Other','other','idle','private',1,1);
       INSERT INTO conversation_users VALUES ('c','viewer',1),('elsewhere','viewer',1);
       INSERT INTO conversation_agents SELECT id,'a',1 FROM conversations;
       INSERT INTO tasks(id,workspace_id,task_number,conversation_id,title,status,assignee_agent_id,creator_kind,created_at,board_key)
         VALUES ('t','p',1,'c','Assigned','in_progress','a','system',1,'ws:p'),
                ('private-task','p',2,'hidden','Hidden','in_progress','a','system',1,'ws:p'),
                ('preview-task','p',3,'public','Unjoined','in_progress','a','system',1,'ws:p');
       INSERT INTO messages(id,conversation_id,from_kind,from_agent_id,content,seq,created_at) VALUES
           ('msg','c','agent','a','Posted update',1,11),('hidden-msg','hidden','agent','a','Hidden update',1,12);
    ")).await.unwrap();
    SqliteProjects::from_pool(pool)
}

#[tokio::test]
async fn execution_board_exposes_joined_open_stages_and_counts_without_closed_or_private_tasks() {
    let store = store().await;
    for (n, status, channel) in [
        (4, "todo", "c"),
        (5, "todo", "c"),
        (6, "todo", "c"),
        (7, "todo", "c"),
        (8, "in_review", "c"),
        (9, "done", "c"),
        (10, "closed", "c"),
        (11, "in_review", "hidden"),
        (12, "todo", "public"),
    ] {
        sqlx::query("INSERT INTO tasks(id,workspace_id,task_number,conversation_id,title,status,assignee_agent_id,creator_kind,created_at,board_key,closed_at) VALUES(?, 'p', ?, ?, 'test', ?, 'a', 'system', 1,'ws:p',?)")
            .bind(format!("task-{n}")).bind(n).bind(channel).bind(status).bind((status == "closed").then_some(1)).execute(&store.pool).await.unwrap();
    }
    let work = project_work_for(&store, "viewer", "p").await;
    let rows = work
        .assignments
        .iter()
        .map(|a| (a.number, a.status.as_str(), a.open_count))
        .collect::<Vec<_>>();
    assert_eq!(
        rows,
        vec![
            (1, "in_progress", 6),
            (8, "in_review", 6),
            (7, "todo", 6),
            (6, "todo", 6),
            (5, "todo", 6)
        ]
    );
}

fn candidate(channel: &str, generation: i64) -> ProjectRunCandidate {
    ProjectRunCandidate {
        admission: RuntimeEventAdmission::new(
            "h".into(),
            RuntimePrincipal::for_scope(
                RuntimeScope::AgentSlot {
                    agent: AgentId::parse("a").unwrap(),
                },
                RuntimeCustody::new(
                    RuntimeGeneration::new(generation).unwrap(),
                    DaemonInstanceId::parse("d").unwrap(),
                ),
            ),
        ),
        conversation: channel.into(),
        status: ProjectRunStatus::ToolRunning,
        started_at: 1,
    }
}

fn runtime_snapshot(runs: Vec<ProjectRunCandidate>) -> ProjectRuntimeSnapshot {
    ProjectRuntimeSnapshot {
        hosts: Some(HashMap::from([("h".to_owned(), ProjectHostState::Ready)])),
        runs,
    }
}

async fn event(store: &SqliteProjects, channel: &str, kind: &str, payload: Value, at: i64) {
    sqlx::query("INSERT INTO conversation_events(conversation_id,agent_id,runtime_generation,kind,payload,created_at) VALUES (?,'a',1,?,?,?)")
      .bind(channel).bind(kind).bind(payload.to_string()).bind(at).execute(store.pool.writer()).await.unwrap();
}
fn edit(id: &str, file: &str) -> Value {
    json!({"name":"Edit","input":{"file_path":file,"old_string":"old","new_string":"new"},"tool_call_id":id})
}
fn result(id: &str, outcome: &str) -> Value {
    json!({"tool_call_id":id,"outcome":outcome})
}

async fn setup_dm_work(store: &SqliteProjects) {
    store
        .pool
        .writer()
        .execute(sqlx::raw_sql(
            "
       INSERT INTO workspace_users VALUES ('p','other',1,'member');
       INSERT INTO conversation_users VALUES ('c','other',1);
       INSERT INTO conversations(id,placement_kind,roster_policy,title,status,endpoint_a_kind,
                                 endpoint_a_id,endpoint_b_kind,endpoint_b_id,created_at,updated_at)
         VALUES ('dm','direct_pair','fixed','','open','agent','a','human','viewer',1,1);
       INSERT INTO tasks(id,workspace_id,task_number,conversation_id,title,status,assignee_agent_id,
                         creator_kind,created_at,board_key)
         VALUES ('q-task','q',1,'elsewhere','Other assignment','in_progress','a','system',1,'ws:q');
       INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at)
         VALUES ('request-p','dm','user','viewer','Handle P',1,2),
                ('request-q','dm','user','viewer','Handle Q',2,3);
       INSERT INTO task_message_requests(message_id,task_id,agent_id)
         VALUES ('request-p','t','a'),('request-q','q-task','a');
    ",
        ))
        .await
        .unwrap();
}

async fn dm_event(
    store: &SqliteProjects,
    request: Option<&str>,
    kind: &str,
    payload: Value,
    at: i64,
) {
    sqlx::query(
        "INSERT INTO conversation_events(conversation_id,agent_id,runtime_generation,kind,
                                         payload,created_at,task_message_id)
         VALUES ('dm','a',1,?,?,?,?)",
    )
    .bind(kind)
    .bind(payload.to_string())
    .bind(at)
    .bind(request)
    .execute(store.pool.writer())
    .await
    .unwrap();
}

async fn project_work_for(store: &SqliteProjects, viewer: &str, project: &str) -> ProjectWork {
    store
        .work(
            &UserId::parse(viewer).unwrap(),
            &WorkspaceId::parse(project).unwrap(),
            ProjectRuntimeSnapshot::default(),
            100,
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn overlapping_dm_work_is_scoped_to_its_task_request_and_dm_viewer() {
    let store = store().await;
    setup_dm_work(&store).await;
    for (request, path, at) in [("request-p", "p.rs", 4), ("request-q", "q.rs", 5)] {
        dm_event(&store, Some(request), "tool_call", edit("reused", path), at).await;
    }
    for (request, at) in [("request-q", 6), ("request-p", 7)] {
        dm_event(
            &store,
            Some(request),
            "tool_output",
            result("reused", "success"),
            at,
        )
        .await;
    }
    dm_event(
        &store,
        Some("request-p"),
        "tool_call",
        edit("wrong-result", "wrong.rs"),
        8,
    )
    .await;
    dm_event(
        &store,
        Some("request-q"),
        "tool_output",
        result("wrong-result", "success"),
        9,
    )
    .await;
    dm_event(
        &store,
        Some("request-p"),
        "tool_call",
        json!({"name":"Bash","input":{"command":"git commit -m 'P result'"},"tool_call_id":"commit"}),
        10,
    ).await;
    dm_event(
        &store,
        Some("request-p"),
        "tool_output",
        result("commit", "success"),
        11,
    )
    .await;

    let p = project_work_for(&store, "viewer", "p").await;
    assert_eq!(p.changes.len(), 1);
    let change = serde_json::to_value(&p.changes[0]).unwrap();
    assert_eq!(change["path"], "p.rs");
    assert_eq!(change["task"]["id"], "t");
    assert_eq!(change["source_kind"], "direct_pair");
    assert_eq!(change["turn_id"], "task-message-request-p");
    assert_eq!(p.commits.len(), 1);
    let commit = serde_json::to_value(&p.commits[0]).unwrap();
    assert_eq!(commit["task"]["id"], "t");
    assert_eq!(commit["turn_id"], change["turn_id"]);

    let q = project_work_for(&store, "viewer", "q").await;
    assert_eq!(q.changes.len(), 1);
    let change = serde_json::to_value(&q.changes[0]).unwrap();
    assert_eq!(change["path"], "q.rs");
    assert_eq!(change["task"]["id"], "q-task");
    assert_eq!(change["turn_id"], "task-message-request-q");
    assert!(q.commits.is_empty());

    let other = project_work_for(&store, "other", "p").await;
    assert_eq!(other.assignments.len(), 1);
    assert!(other.changes.is_empty() && other.commits.is_empty());

    dm_event(
        &store,
        Some("request-q"),
        "message_received",
        json!({"count":1}),
        12,
    )
    .await;
    let live = |viewer, project| {
        store.work(
            viewer,
            project,
            runtime_snapshot(vec![candidate("dm", 1)]),
            20,
        )
    };
    let viewer = UserId::parse("viewer").unwrap();
    let other = UserId::parse("other").unwrap();
    let p = WorkspaceId::parse("p").unwrap();
    let q = WorkspaceId::parse("q").unwrap();
    assert!(live(&viewer, &p).await.unwrap().runs.is_empty());
    assert!(live(&other, &p).await.unwrap().runs.is_empty());
    assert_eq!(
        live(&viewer, &q).await.unwrap().runs[0]
            .task
            .as_ref()
            .unwrap()
            .id,
        "q-task"
    );
    dm_event(&store, Some("request-q"), "turn_end", json!(null), 13).await;
    assert!(live(&viewer, &q).await.unwrap().runs.is_empty());
}

#[tokio::test]
async fn manual_dm_links_are_per_evidence_idempotent_and_private() {
    use ateam_backend_core::conversation_messaging::messaging::task::TaskId;

    let store = store().await;
    setup_dm_work(&store).await;
    store.pool.writer().execute(sqlx::raw_sql(
        "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at)
         VALUES ('private-input','dm','user','viewer','Make both changes',3,4);
         INSERT INTO conversation_inboxes(conversation_id,agent_id,message_id,delivered_at,created_at,delivery_kind)
         VALUES ('dm','a','private-input',5,4,'turn');"
    )).await.unwrap();
    dm_event(&store, None, "message_received", json!({"count":1}), 5).await;
    for (id, path, at) in [("left", "left.rs", 6), ("right", "right.rs", 8)] {
        dm_event(&store, None, "tool_call", edit(id, path), at).await;
        dm_event(&store, None, "tool_output", result(id, "success"), at + 1).await;
    }
    let viewer = UserId::parse("viewer").unwrap();
    let other = UserId::parse("other").unwrap();
    let p = WorkspaceId::parse("p").unwrap();
    let q = WorkspaceId::parse("q").unwrap();
    let t = TaskId::parse("t").unwrap();
    let q_task = TaskId::parse("q-task").unwrap();
    let evidence = store.dm_evidence(&viewer, &p, &t, 100).await.unwrap();
    assert_eq!(evidence.changes.len(), 2);
    let left = evidence
        .changes
        .iter()
        .find(|row| row.path == "left.rs")
        .unwrap();
    let right = evidence
        .changes
        .iter()
        .find(|row| row.path == "right.rs")
        .unwrap();
    let select = |id: &str| LinkProjectDmEvidence {
        change_ids: vec![id.to_owned()],
        commit_ids: Vec::new(),
    };
    assert!(
        project_work_for(&store, "viewer", "p")
            .await
            .changes
            .is_empty()
    );
    for _ in 0..2 {
        store
            .link_dm_evidence(&viewer, &p, &t, select(&left.id), 100)
            .await
            .unwrap();
    }
    store
        .link_dm_evidence(&viewer, &q, &q_task, select(&right.id), 100)
        .await
        .unwrap();
    let retained:Vec<(String,String,String)>=sqlx::query_as("SELECT user_id,kind,title FROM task_delivery_records WHERE task_id='t'").fetch_all(store.pool.writer()).await.unwrap();
    assert_eq!(retained,vec![("viewer".into(),"file".into(),"left.rs".into())]);
    let left_rows = project_work_for(&store, "viewer", "p").await.changes;
    assert_eq!(left_rows.len(), 1);
    assert_eq!(left_rows[0].path, "left.rs");
    assert_eq!(
        left_rows[0]
            .source_message
            .as_ref()
            .map(|source| source.message_id.as_str()),
        Some("private-input"),
    );
    assert_eq!(
        serde_json::to_value(&left_rows[0]).unwrap()["task"]["id"],
        "t"
    );
    let right_rows = project_work_for(&store, "viewer", "q").await.changes;
    assert_eq!(right_rows.len(), 1);
    assert_eq!(right_rows[0].path, "right.rs");
    assert!(
        project_work_for(&store, "other", "p")
            .await
            .changes
            .is_empty()
    );
    assert!(
        store
            .dm_evidence(&other, &p, &t, 100)
            .await
            .unwrap()
            .changes
            .is_empty()
    );
    assert!(matches!(
        store
            .link_dm_evidence(&other, &p, &t, select(&left.id), 100)
            .await,
        Err(ProjectError::NotFound)
    ));

    sqlx::query(
        "INSERT INTO attachments(id,channel_id,filename,size,content_type,storage,storage_key,
                                 created_by_kind,created_by_id,created_at)
         VALUES ('artifact','dm','output.txt',12,'text/plain','local','one','agent','a',10)",
    )
    .execute(store.pool.writer())
    .await
    .unwrap();
    let attachment_token = |evidence: ProjectDmEvidence| {
        evidence
            .changes
            .into_iter()
            .find(|change| change.attachment_id.as_deref() == Some("artifact"))
            .unwrap()
            .id
    };
    let old = attachment_token(store.dm_evidence(&viewer, &p, &t, 100).await.unwrap());
    store
        .link_dm_evidence(&viewer, &p, &t, select(&old), 100)
        .await
        .unwrap();
    assert_eq!(
        project_work_for(&store, "viewer", "p").await.changes.len(),
        2
    );

    sqlx::query("UPDATE attachments SET storage_key='two',content_revision=2 WHERE id='artifact'")
        .execute(store.pool.writer())
        .await
        .unwrap();
    assert_eq!(
        project_work_for(&store, "viewer", "p").await.changes.len(),
        1
    );
    assert!(matches!(
        store
            .link_dm_evidence(&viewer, &p, &t, select(&old), 100)
            .await,
        Err(ProjectError::NotFound)
    ));
    let current = attachment_token(store.dm_evidence(&viewer, &p, &t, 100).await.unwrap());
    assert_ne!(old, current);
    store
        .link_dm_evidence(&viewer, &p, &t, select(&current), 100)
        .await
        .unwrap();
    assert_eq!(
        project_work_for(&store, "viewer", "p").await.changes.len(),
        2
    );
}

#[tokio::test]
async fn projects_only_successful_literal_git_commits_from_joined_channels() {
    let store = store().await;
    let command = "cd '/work/my project' && git add src/main.rs && git commit -m \"fix: save version history\n\nDetails\" 2>&1";
    for (channel, id, input, outcome) in [
        ("c", "commit", command, "success"),
        ("c", "failed", command, "failed"),
        ("c", "unknown", command, "completed"),
        ("public", "preview", command, "success"),
        ("hidden", "private", command, "success"),
        (
            "c",
            "dry-run",
            "git commit --dry-run -m 'dry run'",
            "success",
        ),
        (
            "c",
            "echo",
            "echo 'git commit -m \"not a commit\"'",
            "success",
        ),
        ("c", "fallback", "git commit -m 'failed' || true", "success"),
        (
            "c",
            "truncated",
            "git commit -m \"lost tail...<truncated 42 chars>",
            "success",
        ),
    ] {
        event(
            &store,
            channel,
            "tool_call",
            json!({"name":"Bash","input":{"command":input},"tool_call_id":id}),
            10,
        )
        .await;
        event(&store, channel, "tool_output", result(id, outcome), 11).await;
    }
    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            20,
        )
        .await
        .unwrap();
    assert!(work.changes.is_empty());
    assert_eq!(work.commits.len(), 1);
    assert_eq!(work.commits[0].title, "fix: save version history");
    assert_eq!(work.commits[0].repository.as_deref(), Some("my project"));
}

#[tokio::test]
async fn projects_confirmed_claude_edits_without_promoting_failed_or_unknown_results() {
    let store = store().await;
    for (id, path, outcome) in [
        ("real", "project/go.mod", "success"),
        ("legacy", "legacy.go", "completed"),
        (
            "profile",
            "/app/computers/h/agents/a/system_prompt.md",
            "success",
        ),
        ("failed", "failed.go", "failed"),
        ("cancelled", "cancelled.go", "cancelled"),
    ] {
        event(&store, "c", "tool_call", edit(id, path), 10).await;
        event(&store, "c", "tool_output", result(id, outcome), 11).await;
    }
    event(&store, "c", "tool_call", edit("unknown", "unknown.go"), 12).await;
    event(
        &store,
        "c",
        "tool_output",
        json!({"tool_call_id":"unknown"}),
        13,
    )
    .await;

    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            20,
        )
        .await
        .unwrap();
    assert_eq!(work.changes.len(), 1);
    assert_eq!(work.changes[0].path, "project/go.mod");
    assert_eq!(work.changes[0].after.as_deref(), Some("new"));
}

#[tokio::test]
async fn current_work_uses_origin_and_remaining_calls_and_enforces_each_source_acl() {
    let store = store().await;
    event(
        &store,
        "c",
        "tool_call",
        edit("left", "still-running.ts"),
        2,
    )
    .await;
    event(&store, "c", "tool_call", edit("right", "finished.ts"), 3).await;
    event(&store, "c", "tool_output", result("right", "success"), 4).await;
    for channel in ["hidden", "elsewhere"] {
        event(&store, channel, "tool_call", edit("right", "secret.ts"), 5).await;
        event(
            &store,
            channel,
            "tool_output",
            result("right", "success"),
            6,
        )
        .await;
    }
    let project = WorkspaceId::parse("p").unwrap();
    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &project,
            runtime_snapshot(vec![
                candidate("c", 1),
                candidate("c", 2),
                candidate("hidden", 1),
                candidate("elsewhere", 1),
            ]),
            20,
        )
        .await
        .unwrap();
    assert_eq!(work.runs.len(), 1);
    assert_eq!(work.runs[0].subject.as_deref(), Some("still-running.ts"));
    assert_eq!(work.assignments.len(), 1);
    assert_eq!(work.assignments[0].id, "t");
    assert_eq!(work.assignments[0].channel_id, "c");
    assert_eq!(work.assignments[0].channel_title, "C");
    assert_eq!(work.agents[0].status, ProjectAgentStatus::Running);
    assert_eq!(work.changes.len(), 1);
    assert_eq!(work.changes[0].path, "finished.ts");
    assert_eq!(work.changes[0].before.as_deref(), Some("old"));
    let wire = serde_json::to_value(&work).unwrap();
    assert!(wire.get("reports").is_none());
    assert!(wire.get("actions").is_none());
    assert!(matches!(
        store
            .work(
                &UserId::parse("other").unwrap(),
                &project,
                ProjectRuntimeSnapshot::default(),
                20
            )
            .await,
        Err(ProjectError::NotFound)
    ));
}

#[tokio::test]
async fn confirmed_changes_pair_once_per_turn_and_support_multi_file_codex_patches() {
    let store = store().await;
    sqlx::query("UPDATE agents SET runtime='codex' WHERE id='a'")
        .execute(store.pool.writer())
        .await
        .unwrap();
    event(
        &store,
        "c",
        "tool_call",
        edit("reused", "unconfirmed.ts"),
        1,
    )
    .await;
    event(&store, "c", "turn_end", Value::Null, 2).await;
    event(&store, "c", "tool_call", edit("reused", "confirmed.ts"), 3).await;
    event(&store, "c", "tool_output", result("reused", "success"), 4).await;
    for (id, status) in [
        ("bad", "failed"),
        ("unknown", "completed"),
        ("aborted", "cancelled"),
    ] {
        event(&store, "c", "tool_call", edit(id, "attempted.ts"), 5).await;
        event(&store, "c", "tool_output", result(id, status), 6).await;
    }
    for (tool, id) in [("Read", "read"), ("Edit", "no-op")] {
        event(
            &store,
            "c",
            "tool_call",
            json!({"name":tool,"input":{"file_path":"same.ts","old_string":"same","new_string":"same"},"tool_call_id":id}),
            6,
        )
        .await;
        event(&store, "c", "tool_output", result(id, "success"), 6).await;
    }
    let patch = [
        ("new.ts", json!({"type":"add"})),
        ("from.ts", json!({"type":"update","move_path":"to.ts"})),
        ("old.ts", json!("delete")),
    ];
    for (ordinal, (path, desc)) in patch.iter().enumerate() {
        event(
            &store,
            "c",
            "tool_call",
            json!({"name":"file_change","input":{"path":path,"kind":desc},"tool_call_id":format!("item-5:file:{ordinal}")}),
            7,
        )
        .await;
    }
    for ordinal in 0..patch.len() {
        event(
            &store,
            "c",
            "tool_output",
            result(&format!("item-5:file:{ordinal}"), "success"),
            8,
        )
        .await;
    }
    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            20,
        )
        .await
        .unwrap();
    assert_eq!(work.changes.len(), 4);
    let moved = work
        .changes
        .iter()
        .find(|c| matches!(c.kind, ProjectChangeKind::Move))
        .unwrap();
    assert_eq!(
        (moved.path.as_str(), moved.after.as_deref()),
        ("from.ts", Some("to.ts"))
    );
    assert!(moved.operation_id.is_some());
    let confirmed = work
        .changes
        .iter()
        .find(|c| c.path == "confirmed.ts")
        .unwrap();
    assert_ne!(confirmed.operation_id, moved.operation_id);
    assert_eq!(
        work.changes
            .iter()
            .filter(|c| c.operation_id == moved.operation_id)
            .count(),
        3
    );
}

#[tokio::test]
async fn uploads_share_the_recent_change_limit_and_stay_within_joined_channels() {
    let store = store().await;
    sqlx::query("INSERT INTO attachments(id,channel_id,filename,size,content_type,storage,storage_key,created_by_kind,created_by_id,created_at)
        VALUES ('proof','c','test-results.pdf',1,'application/pdf','local','proof','agent','a',1000),
               ('private','hidden','private.txt',1,'text/plain','local','private','agent','a',1001),
               ('preview','public','not-joined.txt',1,'text/plain','local','preview','agent','a',1002),
               ('human','c','user.txt',1,'text/plain','local','human','user','viewer',1003)")
        .execute(store.pool.writer()).await.unwrap();
    for n in 0..CHANGE_LIMIT {
        let at = n as i64 * 2 + 1;
        event(&store, "c", "tool_call", edit("edit", "changed.ts"), at).await;
        event(
            &store,
            "c",
            "tool_output",
            result("edit", "success"),
            at + 1,
        )
        .await;
    }
    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            1004,
        )
        .await
        .unwrap();
    assert_eq!(work.changes.len(), CHANGE_LIMIT);
    assert!(work.has_more_changes);
    assert_eq!(work.changes[0].attachment_id.as_deref(), Some("proof"));
    assert_eq!(work.changes[0].path, "test-results.pdf");
    assert!(
        work.changes[1..]
            .iter()
            .all(|change| change.attachment_id.is_none())
    );
}

#[tokio::test]
async fn live_project_status_validates_custody_and_keeps_external_work_private() {
    let store = store().await;
    let viewer = UserId::parse("viewer").unwrap();
    let project = WorkspaceId::parse("p").unwrap();
    let work = store
        .work(
            &viewer,
            &project,
            runtime_snapshot(vec![
                candidate("elsewhere", 1),
                candidate("hidden", 1),
                candidate("public", 1),
            ]),
            20,
        )
        .await
        .unwrap();
    assert_eq!(work.agents.len(), 1);
    assert_eq!(work.agents[0].status, ProjectAgentStatus::Running);
    assert!(work.runs.is_empty());
    for (snapshot, status) in [
        (
            runtime_snapshot(vec![candidate("c", 2)]),
            ProjectAgentStatus::Idle,
        ),
        (
            ProjectRuntimeSnapshot::default(),
            ProjectAgentStatus::Unknown,
        ),
        (
            ProjectRuntimeSnapshot {
                hosts: Some(HashMap::from([("h".to_owned(), ProjectHostState::Unknown)])),
                runs: vec![],
            },
            ProjectAgentStatus::Unknown,
        ),
        (
            ProjectRuntimeSnapshot {
                hosts: Some(HashMap::new()),
                runs: vec![],
            },
            ProjectAgentStatus::Unavailable,
        ),
    ] {
        let work = store.work(&viewer, &project, snapshot, 20).await.unwrap();
        assert_eq!(work.agents[0].status, status);
        assert!(work.runs.is_empty());
    }
}

async fn add_review_agent(store: &SqliteProjects) {
    store.pool.writer().execute(sqlx::raw_sql(
        "INSERT INTO agents(id,name,display_name,runtime,host_id,created_by_user_id,created_at,updated_at,session_scope)
            VALUES ('b','b','Reviewer Agent','claude','h','viewer',1,1,'agent');
         INSERT INTO workspace_members VALUES ('p','b',1);
         INSERT INTO conversation_agents VALUES ('c','b',1);"
    )).await.unwrap();
}

#[tokio::test]
async fn task_history_uses_recorded_lifecycle_and_membership() {
    let store = store().await;
    add_review_agent(&store).await;
    for (id, task, channel, from, seq, subtype, status, actor) in [
        (
            "created",
            "t",
            "c",
            "system",
            2,
            "task_create",
            "todo",
            "agent",
        ),
        (
            "claimed",
            "t",
            "c",
            "system",
            3,
            "task_claim",
            "in_progress",
            "agent",
        ),
        (
            "review",
            "t",
            "c",
            "system",
            4,
            "task_status",
            "in_review",
            "agent",
        ),
        (
            "reassigned",
            "t",
            "c",
            "system",
            5,
            "task_assign",
            "in_review",
            "agent",
        ),
        ("done", "t", "c", "system", 6, "task_status", "done", "user"),
        (
            "started",
            "t",
            "c",
            "system",
            9,
            "task_claim",
            "in_progress",
            "user",
        ),
        (
            "repeat",
            "t",
            "c",
            "system",
            10,
            "task_claim",
            "in_progress",
            "user",
        ),
        (
            "reopened",
            "t",
            "c",
            "system",
            7,
            "task_status",
            "todo",
            "user",
        ),
        ("fake", "t", "c", "user", 8, "task_status", "done", "agent"),
        (
            "foreign",
            "private-task",
            "hidden",
            "system",
            2,
            "task_status",
            "done",
            "agent",
        ),
        (
            "preview",
            "preview-task",
            "public",
            "system",
            2,
            "task_status",
            "done",
            "agent",
        ),
    ] {
        let event = json!({
            "subtype":subtype, "task_id":task, "task_number":1, "task_title":"Historic task", "task_status":status,
            "actor":{"kind":actor,"id":if actor=="agent"{"a"}else{"viewer"},"name":if actor=="agent"{"Agent"}else{"Reviewer"}},
            "task_assignee": match id {
                "created" => Value::Null,
                "reassigned" | "done" | "reopened" | "repeat" | "started" =>
                    json!({"type":"agent","id":"b","name":"Recorded reviewer"}),
                _ => json!({"type":"agent","id":"a","name":"Recorded agent"}),
            }
        });
        sqlx::query("INSERT INTO messages(id,conversation_id,from_kind,content,metadata,seq,created_at,thread_root_id) VALUES (?,?,?,'',?,?,?,?)")
            .bind(id).bind(channel).bind(from).bind(event.to_string()).bind(seq).bind(seq + 10).bind((id == "review").then_some("msg"))
            .execute(store.pool.writer()).await.unwrap();
    }
    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            20,
        )
        .await
        .unwrap();
    let observed = work
        .task_events
        .iter()
        .map(|event| (event.id.as_str(), event.kind))
        .collect::<Vec<_>>();
    use ProjectTaskEventKind::*;
    assert_eq!(
        observed,
        [
            ("started", TaskStarted),
            ("reopened", TaskReopened),
            ("done", TaskCompleted),
            ("reassigned", TaskHandoff),
            ("review", TaskInReview),
            ("claimed", TaskClaimed),
            ("created", TaskCreated),
        ]
    );
    assert_eq!(work.task_events[4].thread_root_id.as_deref(), Some("msg"));
    let reassigned = &work.task_events[3];
    assert_eq!(reassigned.thread_root_id, None);
    assert_eq!(reassigned.agent_id, "b");
    let handoff = reassigned.handoff.as_ref().unwrap();
    assert_eq!(handoff.from_agent_id, "a");
    assert_eq!(handoff.from_agent_name, "Recorded agent");
    assert_eq!(handoff.from_event_id.as_deref(), Some("review"));

    let done = &work.task_events[2];
    assert_eq!(
        (done.at, done.title.as_str(), done.agent_name.as_str()),
        (16, "Historic task", "Recorded reviewer")
    );
    assert_eq!(done.actor_kind, Some("user"));
    assert_eq!(done.actor_name.as_deref(), Some("Reviewer"));
}

#[tokio::test]
async fn actual_dispatch_records_prior_owner_even_without_history_and_distinguishes_release() {
    use crate::conversation_messaging::messaging::task::SqliteTaskClaimWrite;
    use ateam_backend_core::conversation_messaging::messaging::task::{
        AssignOutcome, AssignTarget, TaskAssigner, TaskClaimWrite, TaskId, UnclaimOutcome,
    };
    let store = store().await;
    add_review_agent(&store).await;
    sqlx::query("UPDATE conversations SET latest_message_seq=1 WHERE id='c'")
        .execute(store.pool.writer())
        .await
        .unwrap();
    let writer = SqliteTaskClaimWrite::from_pool(store.pool.clone());
    let viewer = UserId::parse("viewer").unwrap();
    let project = WorkspaceId::parse("p").unwrap();
    let task = TaskId::parse("t").unwrap();
    let reviewer = AgentId::parse("b").unwrap();
    let original = AgentId::parse("a").unwrap();

    // The persisted task already has an owner, but its original history is absent.
    let AssignOutcome::Assigned { witness, .. } = writer
        .assign(
            &task,
            &TaskAssigner::User(viewer.clone()),
            &AssignTarget::Agent(reviewer.clone()),
        )
        .await
        .unwrap()
    else {
        panic!("expected dispatch to commit");
    };
    let now = witness.event_message.created_at;
    let work = store
        .work(&viewer, &project, ProjectRuntimeSnapshot::default(), now)
        .await
        .unwrap();
    assert_eq!(work.task_events.len(), 1);
    let event = &work.task_events[0];
    assert_eq!(event.kind, ProjectTaskEventKind::TaskHandoff);
    assert_eq!(event.agent_id, "b");
    let handoff = event.handoff.as_ref().unwrap();
    assert_eq!(handoff.from_agent_id, "a");
    assert_eq!(handoff.from_agent_name, "Agent");
    assert!(handoff.from_event_id.is_none());

    // Same-owner dispatch does not create a milestone. Reassignment after a
    // release is a new assignment from the pool, not an Agent-to-Agent handoff.
    assert!(matches!(
        writer
            .assign(
                &task,
                &TaskAssigner::User(viewer.clone()),
                &AssignTarget::Agent(reviewer.clone())
            )
            .await
            .unwrap(),
        AssignOutcome::Unchanged { .. }
    ));
    assert!(matches!(
        writer.human_unclaim(&task, &viewer).await.unwrap(),
        UnclaimOutcome::Unclaimed(_)
    ));
    assert!(matches!(
        writer
            .assign(
                &task,
                &TaskAssigner::User(viewer.clone()),
                &AssignTarget::Agent(original.clone())
            )
            .await
            .unwrap(),
        AssignOutcome::Assigned { .. }
    ));
    let work = store
        .work(&viewer, &project, ProjectRuntimeSnapshot::default(), now)
        .await
        .unwrap();
    assert_eq!(work.task_events.len(), 2);
    let assignment = &work.task_events[0];
    assert_eq!(assignment.kind, ProjectTaskEventKind::TaskAssigned);
    assert_eq!(assignment.agent_id, "a");
    assert!(assignment.handoff.is_none());

    // Agent teardown clears the current owner without emitting a task
    // lifecycle event. The next dispatch must not use that stale snapshot.
    sqlx::query("DELETE FROM agents WHERE id='a'")
        .execute(store.pool.writer())
        .await
        .unwrap();
    assert!(matches!(
        writer
            .assign(
                &task,
                &TaskAssigner::User(viewer.clone()),
                &AssignTarget::Agent(reviewer.clone())
            )
            .await
            .unwrap(),
        AssignOutcome::Assigned { .. }
    ));
    let work = store
        .work(&viewer, &project, ProjectRuntimeSnapshot::default(), now)
        .await
        .unwrap();
    assert_eq!(work.task_events.len(), 3);
    assert_eq!(work.task_events[0].kind, ProjectTaskEventKind::TaskAssigned);
    assert_eq!(work.task_events[0].agent_id, "b");
    assert!(work.task_events[0].handoff.is_none());
    assert_eq!(
        work.task_events[2]
            .handoff
            .as_ref()
            .map(|from| from.from_agent_id.as_str()),
        Some("a"),
    );
}

#[tokio::test]
async fn tool_sources_use_only_a_unique_turn_delivery_in_the_same_runtime_context() {
    let store = store().await;
    store.pool.writer().execute(sqlx::raw_sql(
        "INSERT INTO messages(id,conversation_id,from_kind,from_user_id,content,seq,created_at,thread_root_id)
         VALUES ('input','c','user','viewer','',2,2,'msg'),('other-input','c','user','viewer','',3,3,NULL),
                ('observed','c','user','viewer','',4,4,NULL),('ambiguous','c','user','viewer','',5,5,NULL),
                ('late','c','user','viewer','',6,6,NULL),('restarted','c','user','viewer','',7,7,NULL),
                ('switched','c','user','viewer','',8,8,NULL),('preview-input','public','user','viewer','',1,1,NULL);
         INSERT INTO conversation_inboxes(conversation_id,agent_id,message_id,delivered_at,created_at,delivery_kind)
         VALUES ('c','a','input',10,2,'turn'),('c','a','other-input',31,3,'turn'),
                ('c','a','observed',40,4,'observe'),('c','a','ambiguous',30,5,'turn'),
                ('c','a','late',51,6,'turn'),('c','a','restarted',60,7,'turn'),
                ('c','a','switched',70,8,'turn'),('public','a','preview-input',80,1,'turn');"
    )).await.unwrap();

    for (at, label) in [
        (10, "exact"),
        (20, "no-receipt"),
        (30, "multiple-receipts"),
        (40, "observe"),
        (50, "after-work"),
        (60, "restart"),
        (70, "different-channel"),
    ] {
        let receipt = json!({"count":1});
        if label != "no-receipt" && label != "after-work" {
            event(&store, "c", "message_received", receipt.clone(), at).await;
        }
        match label {
            "exact" => event(&store, "c", "session_init", json!(null), at + 1).await,
            "multiple-receipts" => event(&store, "c", "message_received", receipt, at + 1).await,
            "after-work" => {
                event(&store, "c", "thinking", json!({"text":"work"}), at).await;
                event(&store, "c", "message_received", receipt, at + 1).await;
            }
            "restart" => {
                event(&store, "c", "thinking", json!({"text":"work"}), at + 1).await;
                event(&store, "c", "session_init", json!(null), at + 2).await;
            }
            "different-channel" => {
                event(&store, "elsewhere", "text", json!({"text":"other"}), at + 1).await;
            }
            _ => {}
        }
        event(
            &store,
            "c",
            "tool_call",
            json!({"name":"Bash","input":{"command":format!("git commit -m '{label}'")},"tool_call_id":"commit"}),
            at + 3,
        )
        .await;
        event(
            &store,
            "c",
            "tool_output",
            result("commit", "success"),
            at + 4,
        )
        .await;
        if label == "exact" {
            event(&store, "c", "tool_call", edit("edit", "exact.rs"), at + 5).await;
            event(
                &store,
                "c",
                "tool_output",
                result("edit", "success"),
                at + 6,
            )
            .await;
        }
        event(&store, "c", "turn_end", json!(null), at + 7).await;
    }
    event(&store, "public", "message_received", json!({"count":1}), 80).await;
    event(
        &store,
        "public",
        "tool_call",
        edit("edit", "preview.rs"),
        81,
    )
    .await;
    event(
        &store,
        "public",
        "tool_output",
        result("edit", "success"),
        82,
    )
    .await;

    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            90,
        )
        .await
        .unwrap();
    assert_eq!(work.commits.len(), 7);
    assert_eq!(work.changes.len(), 2);
    let exact_commit = work
        .commits
        .iter()
        .find(|commit| commit.title == "exact")
        .unwrap();
    let exact_change = work
        .changes
        .iter()
        .find(|change| change.path == "exact.rs")
        .unwrap();
    for source in [&exact_commit.source_message, &exact_change.source_message] {
        let source = source.as_ref().unwrap();
        assert_eq!(source.message_id, "input");
        assert_eq!(source.thread_root_id.as_deref(), Some("msg"));
    }
    assert!(
        work.commits
            .iter()
            .filter(|commit| commit.title != "exact")
            .all(|commit| commit.source_message.is_none())
    );
    assert!(
        work.changes
            .iter()
            .find(|change| change.path == "preview.rs")
            .unwrap()
            .source_message
            .is_none()
    );
}

#[tokio::test]
async fn confirmed_file_changes_share_only_a_durable_turn_boundary() {
    let store = store().await;
    for (at, file) in [
        (10, "legacy.rs"),
        (20, "first.rs"),
        (30, "second.rs"),
        (40, "active.rs"),
        (50, "after-switch.rs"),
    ] {
        match file {
            "first.rs" => event(&store, "c", "session_init", Value::Null, at - 1).await,
            "active.rs" => event(&store, "c", "turn_end", Value::Null, at - 1).await,
            "after-switch.rs" => {
                event(&store, "elsewhere", "text", json!({"text":"other"}), at - 1).await
            }
            _ => {}
        }
        event(&store, "c", "tool_call", edit(file, file), at).await;
        event(&store, "c", "tool_output", result(file, "success"), at + 1).await;
    }
    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            60,
        )
        .await
        .unwrap();
    assert_eq!(work.changes.len(), 5);
    let change = |path| {
        work.changes
            .iter()
            .find(|change| change.path == path)
            .unwrap()
    };
    let first = change("first.rs");
    let second = change("second.rs");
    let active = change("active.rs");
    assert!(first.turn_id.is_some());
    assert_eq!(first.turn_id, second.turn_id);
    assert_ne!(first.operation_id, second.operation_id);
    assert!(active.turn_id.is_some());
    assert_ne!(first.turn_id, active.turn_id);
    assert!(change("legacy.rs").turn_id.is_none());
    assert!(change("after-switch.rs").turn_id.is_none());
}

#[tokio::test]
async fn one_turn_groups_successful_tasks_edits_and_commits_across_stale_notifications() {
    let store = store().await;
    for (id, channel, seq, at, subtype, status, actor, title) in [
        (
            "create",
            "c",
            2,
            12,
            "task_create",
            "todo",
            "agent",
            "Assigned",
        ),
        (
            "claim",
            "c",
            3,
            16,
            "task_claim",
            "in_progress",
            "agent",
            "Assigned",
        ),
        (
            "review",
            "c",
            4,
            22,
            "task_status",
            "in_review",
            "agent",
            "Assigned",
        ),
        (
            "human",
            "c",
            5,
            23,
            "task_status",
            "done",
            "user",
            "Assigned",
        ),
        (
            "unconfirmed",
            "c",
            6,
            27,
            "task_status",
            "closed",
            "agent",
            "Assigned",
        ),
        (
            "second",
            "c",
            7,
            32,
            "task_status",
            "in_progress",
            "agent",
            "Assigned",
        ),
    ] {
        sqlx::query("INSERT INTO messages(id,conversation_id,from_kind,content,metadata,seq,created_at) VALUES (?,?,'system','',?,?,?)")
            .bind(id).bind(channel).bind(json!({
                "subtype":subtype,"task_id":"t","task_number":1,"task_title":title,"task_status":status,
                "actor":{"kind":actor,"id":if actor=="agent"{"a"}else{"viewer"},"name":"actor"},
                "task_assignee":{"type":"agent","id":"a","name":"Agent"}
            }).to_string()).bind(seq).bind(at).execute(store.pool.writer()).await.unwrap();
    }
    event(&store, "c", "session_init", Value::Null, 10).await;
    for (id, cmd, start, end, outcome) in [
        (
            "create",
            "ateam task create --target '#P/C' --title 'Assigned' --body <<EOF\nbody\nEOF",
            11,
            13,
            "success",
        ),
        (
            "claim",
            "ateam task claim 1 --workspace-id p",
            15,
            17,
            "success",
        ),
        (
            "review",
            "ateam task status 1 --workspace 'P' --status in_review 2>&1",
            21,
            24,
            "success",
        ),
        ("commit", "git commit -m 'test work'", 24, 25, "success"),
        (
            "unconfirmed",
            "ateam task status 1 --status closed",
            26,
            28,
            "failed",
        ),
    ] {
        if id == "review" {
            event(&store, "c", "message_stale", Value::Null, 18).await;
            event(&store, "c", "tool_call", edit("edit", "change.rs"), 19).await;
            event(&store, "c", "tool_output", result("edit", "success"), 20).await;
        }
        event(
            &store,
            "c",
            "tool_call",
            json!({"name":"Bash","input":{"command":cmd},"tool_call_id":id}),
            start,
        )
        .await;
        event(&store, "c", "tool_output", result(id, outcome), end).await;
    }
    event(&store, "c", "turn_end", Value::Null, 30).await;
    event(&store, "c", "tool_call", json!({"name":"Bash","input":{"command":"echo 'ateam task status 1 --status in_progress'"},"tool_call_id":"echo"}), 31).await;
    event(&store, "c", "tool_output", result("echo", "success"), 33).await;

    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            40,
        )
        .await
        .unwrap();
    assert_eq!(work.task_events.len(), 6);
    let turn_id = work.changes[0].turn_id.as_deref().unwrap();
    assert_eq!(work.commits[0].turn_id.as_deref(), Some(turn_id));
    for task in work.task_events {
        let matching = matches!(task.id.as_str(), "create" | "claim" | "review");
        assert_eq!(
            task.turn_id.as_deref(),
            matching.then_some(turn_id),
            "{}",
            task.id
        );
    }
}

#[tokio::test]
async fn first_agent_assignment_is_not_a_claim_or_handoff() {
    use crate::conversation_messaging::messaging::task::SqliteTaskClaimWrite;
    use ateam_backend_core::conversation_messaging::messaging::task::{
        AgentEventNames, AssignOutcome, AssignTarget, TaskAssigner, TaskClaimWrite, TaskId,
    };
    let store = store().await;
    add_review_agent(&store).await;
    store.pool.writer().execute(sqlx::raw_sql(
        "UPDATE conversations SET latest_message_seq=1 WHERE id='c';
         UPDATE tasks SET status='todo', assignee_agent_id=NULL WHERE id='t';
         INSERT INTO workspace_agent_capabilities(workspace_id,agent_id,capability) VALUES('p','a','write_tasks');"
    )).await.unwrap();
    let writer = SqliteTaskClaimWrite::from_pool(store.pool.clone());
    let outcome = writer
        .assign(
            &TaskId::parse("t").unwrap(),
            &TaskAssigner::Agent {
                id: AgentId::parse("a").unwrap(),
                names: AgentEventNames::new("a", "Agent"),
            },
            &AssignTarget::Agent(AgentId::parse("b").unwrap()),
        )
        .await
        .unwrap();
    let AssignOutcome::Assigned { witness, .. } = outcome else {
        panic!("expected assignment");
    };
    assert_eq!(witness.status.as_str(), "todo");
    let work = store
        .work(
            &UserId::parse("viewer").unwrap(),
            &WorkspaceId::parse("p").unwrap(),
            ProjectRuntimeSnapshot::default(),
            witness.event_message.created_at,
        )
        .await
        .unwrap();
    assert_eq!(work.task_events.len(), 1);
    let assignment = &work.task_events[0];
    assert_eq!(assignment.kind, ProjectTaskEventKind::TaskAssigned);
    assert_eq!(assignment.agent_id, "b");
    assert_eq!(assignment.actor_kind, Some("agent"));
    assert!(assignment.handoff.is_none());
}

mod deliveries;
