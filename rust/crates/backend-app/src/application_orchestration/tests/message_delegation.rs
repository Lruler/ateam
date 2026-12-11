use super::*;
use serde_json::{Value, json};

async fn call(
    addr: SocketAddr,
    method: &str,
    path: &str,
    bearer: &str,
    body: Value,
) -> (u16, Value) {
    let response = http_over_tcp(addr, method, path, Some(bearer), &body.to_string()).await;
    let status = response.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, http_json_body(&response))
}

// The Rust suite runs on its own. Release verification may also supply the bundled Node
// CLI to run the exact claim argv against this live listener with its real runtime token.
async fn accept(
    address: SocketAddr,
    agent: &str,
    token: &str,
    number: i64,
    conversation_scoped: bool,
) {
    if let Some(cli) = std::env::var_os("ATEAM_E2E_CLI_PATH") {
        let mut cmd = std::process::Command::new("node");
        cmd.arg(cli)
            .args([
                "task",
                "claim",
                &number.to_string(),
                "--workspace-id",
                WORKSPACE_ID,
            ])
            .env("SILVERHAND_SERVER_URL", format!("http://{address}"))
            .env(
                "SILVERHAND_AUTH_TOKEN",
                token.strip_prefix("Bearer ").unwrap(),
            )
            .env("SILVERHAND_AGENT_ID", agent)
            .env_remove("SILVERHAND_CONVERSATION_ID");
        if conversation_scoped {
            cmd.env("SILVERHAND_CONVERSATION_ID", CONVERSATION_ID);
        }
        let result = tokio::task::spawn_blocking(move || cmd.output())
            .await
            .unwrap()
            .unwrap();
        assert!(
            result.status.success(),
            "CLI claim failed: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let claim: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(claim["results"][0]["success"], true, "{claim}");
        eprintln!(
            "Native CLI accepted task {number} for {agent}; conversation scoped = {conversation_scoped}"
        );
    } else {
        let (s, claim) = call(
            address,
            "POST",
            &format!("/internal/agents/{agent}/tasks/claim"),
            token,
            json!({"task_numbers":[number],"workspace_id":WORKSPACE_ID}),
        )
        .await;
        assert_eq!(s, 200, "{claim}");
        assert_eq!(claim["results"][0]["success"], true, "{claim}");
    }
}
#[tokio::test]
async fn message_delegations_are_atomic_targeted_replayable_and_keep_the_original_thread() {
    let fixture = fixture(true).await;
    seed_human(&fixture.path).await;
    seed_workspace_conversation(&fixture.path).await;
    seed_runtime_agent(&fixture.path, "delegate-b").await;
    let pool = SqlitePoolOptions::new()
        .connect(fixture.path.to_str().unwrap())
        .await
        .unwrap();
    sqlx::query("UPDATE conversations SET status='idle' WHERE id=?")
        .bind(CONVERSATION_ID)
        .execute(&pool)
        .await
        .unwrap();
    for (agent, scope) in [("delegate-a", "conversation"), ("observer", "agent")] {
        sqlx::query("INSERT INTO agents(id,name,runtime,host_id,created_at,updated_at,created_by_user_id,materialization_status,session_scope) VALUES(?,?,'qoder','h-registry-probe',1,1,'user-1','active',?)")
            .bind(agent).bind(agent).bind(scope).execute(&pool).await.unwrap();
    }
    let app = prepare(&config(fixture.path.clone())).await.unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel();
    let server = tokio::spawn(serve(listener, app, async move {
        let _ = stopped.await;
        Ok::<(), std::io::Error>(())
    }));
    let human = format!("Bearer {TOKEN}");
    let messages = format!("/api/channels/{CONVERSATION_ID}/messages");
    let (status, r) = call(
        address,
        "POST",
        &messages,
        &human,
        json!({"content":"Plan the atlas"}),
    )
    .await;
    assert_eq!(status, 201, "{r}");
    let root = r["message"]["id"].as_str().unwrap();
    let (_, m) = call(
        address,
        "POST",
        &messages,
        &human,
        json!({"content":"Split the verification and documentation","reply_to_message_id":root}),
    )
    .await;
    let source = m["message"]["id"].as_str().unwrap();
    let (s, old) = call(address, "POST", &messages, &human, json!({"content":"Retire this earlier work before the host reconnects","reply_to_message_id":root})).await;
    assert_eq!(s, 201);
    let offline_source = old["message"]["id"].as_str().unwrap();
    let offline_path = format!("{messages}/{offline_source}/delegations");
    for a in ["delegate-a", "delegate-b", "observer"] {
        sqlx::query("INSERT INTO workspace_members(workspace_id,agent_id,joined_at) VALUES(?,?,1)")
            .bind(WORKSPACE_ID)
            .bind(a)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO conversation_agents(conversation_id,agent_id,joined_at) VALUES(?,?,1)",
        )
        .bind(CONVERSATION_ID)
        .bind(a)
        .execute(&pool)
        .await
        .unwrap();
        for cap in [
            "read_messages",
            "send_messages",
            "read_tasks",
            "write_tasks",
        ] {
            sqlx::query("INSERT INTO workspace_agent_capabilities(workspace_id,agent_id,capability) VALUES(?,?,?)")
                .bind(WORKSPACE_ID).bind(a).bind(cap).execute(&pool).await.unwrap();
        }
    }
    let path = format!("{messages}/{source}/delegations");
    let body = json!({"assignments":[{"agent_id":"delegate-a","title":"Verify legend"},{"agent_id":"delegate-b","title":"Write guide"}]});
    let invalid = json!({"assignments":[{"agent_id":"delegate-a","title":"Verify legend"},{"agent_id":"missing","title":"Write guide"}]});
    let (s, v) = call(address, "POST", &path, &human, invalid).await;
    assert_eq!(
        (s, &v["code"]),
        (409, &json!("assignee_not_conversation_member"))
    );
    let (s, v) = call(address, "GET", &path, &human, Value::Null).await;
    assert_eq!(s, 200);
    assert_eq!(v["assignments"], json!([]));
    sqlx::query("DELETE FROM workspace_agent_capabilities WHERE agent_id='observer' AND capability='write_tasks'").execute(&pool).await.unwrap();
    let denied = json!({"assignments":[{"agent_id":"delegate-a","title":"Verify legend"},{"agent_id":"observer","title":"No permission"}]});
    let (s, v) = call(address, "POST", &path, &human, denied).await;
    assert_eq!((s, &v["code"]), (409, &json!("assignee_cannot_claim")));
    let (_, v) = call(address, "GET", &path, &human, Value::Null).await;
    assert_eq!(v["assignments"], json!([]));
    // Neither worker has connected. A human transfers one task and closes the other.
    let (s, offline) = call(
        address,
        "POST",
        &offline_path,
        &human,
        json!({"assignments":[
            {"agent_id":"delegate-a","title":"Previous assignee"},
            {"agent_id":"delegate-b","title":"Closed work"}
        ]}),
    )
    .await;
    assert_eq!(s, 200, "{offline}");
    for (i, verb, change) in [
        (0, "assign", json!({"user_id":"user-1"})),
        (1, "status", json!({"status":"closed"})),
    ] {
        let id = offline["assignments"][i]["task_id"].as_str().unwrap();
        let (s, r) = call(
            address,
            "POST",
            &format!("/api/tasks/{id}/{verb}"),
            &human,
            change,
        )
        .await;
        assert_eq!(s, 200, "{r}");
    }
    let daemon = AttachedDeliveryDaemon::connect_with_consumption(address, true).await;
    let (one, two) = tokio::join!(
        call(address, "POST", &path, &human, body.clone()),
        call(address, "POST", &path, &human, body.clone())
    );
    assert_eq!(one.0, 200, "{:?}", one.1);
    assert_eq!(two.0, 200, "{:?}", two.1);
    let out = &one.1["assignments"];
    let again = &two.1["assignments"];
    for i in [0, 1] {
        assert_eq!(out[i]["task_id"], again[i]["task_id"]);
        assert_ne!(out[i]["created"], again[i]["created"]);
        assert_eq!(out[i]["status"], "todo");
        let id = out[i]["task_id"].as_str().unwrap();
        let (s, t) = call(
            address,
            "GET",
            &format!("/api/tasks/{id}"),
            &human,
            Value::Null,
        )
        .await;
        let t = &t["task"];
        assert_eq!(s, 200, "{t}");
        assert_eq!(t["assignee"]["id"], out[i]["agent_id"]);
        assert_eq!(t["thread_root_id"], root);
        assert_eq!(t["source_message_id"], source);
        assert_eq!(
            t["nav"],
            json!({"kind":"source","ref":{"conversation_id":CONVERSATION_ID,"thread_root_id":root,"message_id":source}})
        );
    }
    sqlx::query("INSERT INTO workspace_agent_capabilities(workspace_id,agent_id,capability) VALUES(?,'observer','write_tasks')").bind(WORKSPACE_ID).execute(&pool).await.unwrap();
    let conflict = json!({"assignments":[{"agent_id":"observer","title":"A third task"},{"agent_id":"delegate-a","title":"Changed work"}]});
    let (s, v) = call(address, "POST", &path, &human, conflict).await;
    assert_eq!((s, &v["code"]), (409, &json!("delegation_conflict")));
    // Read the real run credential from the targeted delivery and let the worker accept and finish its own task.
    let (key, key_b) = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        loop {
            let cmds = daemon.seen.lock().unwrap().clone();
            let mut token = None;
            let mut token_b = None;
            let mut peers = std::collections::BTreeSet::new();
            for c in cmds {
                let p = &c["params"];
                let text = p["text"].as_str().unwrap_or("");
                assert!(
                    !text.contains(&format!("Source message: {offline_source}")),
                    "stale action reached a runtime"
                );
                if !text.contains(&format!("Source message: {source}")) {
                    continue;
                }
                let agent = p["agent_id"].as_str().unwrap();
                assert!(text.contains(&format!("/thread:{root}")));
                assert!(!text.contains("A third task"));
                let number = if agent == "delegate-a" {
                    out[0]["task_number"].as_i64().unwrap()
                } else {
                    out[1]["task_number"].as_i64().unwrap()
                };
                assert!(text.contains(&format!(
                    "ateam task claim {number} --workspace-id '{WORKSPACE_ID}'"
                )));
                assert!(!text.contains("claim --id"));
                assert!(text.contains("Only proceed after a successful claim"));
                assert!(text.contains("ateam task report --id"));
                match agent {
                    "delegate-a" => {
                        assert!(text.contains("Verify legend") && !text.contains("Write guide"));
                        token = Some(format!(
                            "Bearer {}",
                            p["spawn_options"]["env_policy"]["silverhand"]["auth_token"]
                                .as_str()
                                .unwrap()
                        ));
                    }
                    "delegate-b" => {
                        assert!(text.contains("Write guide") && !text.contains("Verify legend"));
                        token_b = Some(format!(
                            "Bearer {}",
                            p["spawn_options"]["env_policy"]["silverhand"]["auth_token"]
                                .as_str()
                                .unwrap()
                        ));
                    }
                    _ => panic!("unexpected recipient"),
                };
                peers.insert(agent.to_owned());
            }
            if peers.len() == 2 {
                break (token.unwrap(), token_b.unwrap());
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("each assignee must receive just its own task");
    let (s, stale) = call(address, "GET", &offline_path, &human, Value::Null).await;
    assert_eq!(s, 200);
    let tasks = &stale["assignments"];
    assert_eq!(tasks[0]["delivery"], "failed");
    assert_eq!(tasks[0]["agent_id"], "delegate-a");
    assert_eq!(tasks[0]["assignee_agent_id"], Value::Null);
    assert_eq!(tasks[0]["assignee_user_id"], "user-1");
    assert_eq!(tasks[1]["delivery"], "failed");
    assert_eq!(tasks[1]["status"], "closed");
    for a in tasks.as_array().unwrap() {
        let id = a["task_id"].as_str().unwrap();
        let (s, t) = call(
            address,
            "GET",
            &format!("/api/tasks/{id}"),
            &human,
            Value::Null,
        )
        .await;
        assert_eq!(s, 200);
        assert_eq!(t["task"]["source_message_id"], offline_source);
        assert_eq!(t["task"]["thread_root_id"], root);
    }
    let target = format!("#conv:{CONVERSATION_ID}/thread:{root}");
    let report_body = json!({
        "target":target, "content":"Legend verified.",
        "task_report_id":out[0]["task_id"], "freshness_bypass":true
    });
    let report = |actor, bearer, body| async move {
        call(
            address,
            "POST",
            &format!("/internal/agents/{actor}/send-message"),
            bearer,
            body,
        )
        .await
    };
    let (s, v) = report("delegate-a", &key, report_body.clone()).await;
    assert_eq!((s, &v["code"]), (404, &json!("task_report_unavailable")));
    accept(
        address,
        "delegate-a",
        &key,
        out[0]["task_number"].as_i64().unwrap(),
        true,
    )
    .await;
    let (s, v) = report("delegate-b", &key_b, report_body.clone()).await;
    assert_eq!((s, &v["code"]), (404, &json!("task_report_unavailable")));
    let (s, v) = report(
        "delegate-a",
        &key,
        json!({"target":target,"content":"Checking the final draft.","freshness_bypass":true}),
    )
    .await;
    assert_eq!(s, 200, "{v}");
    let (_, snapshot) = call(address, "GET", &path, &human, Value::Null).await;
    assert!(snapshot["assignments"][0]["report_message_id"].is_null());
    let (s, first_report) = report("delegate-a", &key, report_body.clone()).await;
    assert_eq!(s, 200, "{first_report}");
    assert_eq!(first_report["thread_root_id"], root);
    assert_ne!(first_report["message_id"], v["message_id"]);
    let (s, v) = call(
        address,
        "POST",
        "/internal/agents/delegate-a/tasks/update-status",
        &key,
        json!({"task_number":out[0]["task_number"],"workspace_id":WORKSPACE_ID,"status":"done"}),
    )
    .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["success"], true, "{v}");
    let (s, v) = call(address, "GET", &path, &human, Value::Null).await;
    assert_eq!(s, 200);
    let a = v["assignments"].as_array().unwrap();
    assert_eq!(a.len(), 2);
    assert_eq!(a[0]["delivery"], "consumed");
    assert_eq!(a[0]["status"], "done");
    assert_eq!(a[0]["report_message_id"], first_report["message_id"]);
    let (s, same) = report("delegate-a", &key, report_body.clone()).await;
    assert_eq!(s, 200, "{same}");
    assert_eq!(same["message_id"], first_report["message_id"]);
    let mut different = report_body;
    different["content"] = json!("Different result");
    let (s, v) = report("delegate-a", &key, different).await;
    assert_eq!((s, &v["code"]), (409, &json!("task_report_conflict")));
    assert_eq!(a[1]["status"], "todo");
    accept(
        address,
        "delegate-b",
        &key_b,
        out[1]["task_number"].as_i64().unwrap(),
        false,
    )
    .await;
    sqlx::query("DELETE FROM workspace_agent_capabilities WHERE agent_id='delegate-a' AND capability='write_tasks'").execute(&pool).await.unwrap();
    let (s, replay) = call(address, "POST", &path, &human, body.clone()).await;
    assert_eq!(s, 200, "{replay}");
    assert_eq!(replay["assignments"][0]["created"], false);
    assert_eq!(replay["assignments"][0]["status"], "done");
    assert_eq!(replay["assignments"][1]["status"], "in_progress");
    sqlx::query("DELETE FROM workspace_users WHERE workspace_id=? AND user_id='user-1'")
        .bind(WORKSPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
    for (method, payload) in [("GET", Value::Null), ("POST", body)] {
        let (s, v) = call(address, method, &path, &human, payload).await;
        assert_eq!((s, &v["code"]), (403, &json!("not_conversation_member")));
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM conversation_inboxes i JOIN tasks t ON t.created_event_message_id=i.message_id
         WHERE i.delivery_kind='turn'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 4);
    pool.close().await;
    daemon.close().await;
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
}

async fn claim_lead_delivery(pool: &sqlx::SqlitePool, database: &Path, at: i64) -> String {
    use silverhand_backend_core::{
        conversation_messaging::{
            messaging::{MessageContent, ReferencePositions},
            runtime_delivery::{ClaimPendingInbox, DeliveryLeaseOwner, RuntimeInboxCustodyPort},
        },
        foundation::identity::{ConversationId, DaemonInstanceId},
        host_runtime::{
            runtime_credential::{RuntimeCustody, RuntimeEventTime, RuntimeGeneration, RuntimePrincipal},
            runtime_event::{CommitRuntimeConsumed, DaemonEventDurablePort, RuntimeEventAdmission},
        },
    };
    use silverhand_backend_sqlite::conversation_messaging::runtime_delivery::SqliteRuntimeDeliveryStore;

    struct NoReferences;
    impl ReferencePositions for NoReferences {
        fn autolink_spans(&self, _: &MessageContent) -> Vec<std::ops::Range<usize>> {
            Vec::new()
        }
    }

    let (generation, daemon): (i64, String) = sqlx::query_as(
        "SELECT generation,claimed_by_daemon_instance_id FROM agent_runtime_slots
         WHERE agent_id='test-lead' AND conversation_id IS NULL",
    ).fetch_one(pool).await.unwrap();
    let runtime = RuntimePrincipal::AgentSlot {
        agent: AgentId::parse("test-lead").unwrap(),
        custody: RuntimeCustody::new(
            RuntimeGeneration::new(generation).unwrap(),
            DaemonInstanceId::parse(daemon).unwrap(),
        ),
    };
    let conversation = ConversationId::parse(CONVERSATION_ID).unwrap();
    let owner = DeliveryLeaseOwner::parse("test-lead-lease").unwrap();
    let host = "h-registry-probe".to_owned();
    let delivery = SqliteRuntimeDeliveryStore::open(database).await.unwrap();
    let claimed = delivery.claim_pending(host.clone(), runtime.clone(), conversation.clone(),
        owner.clone(), at, 500, &NoReferences).await.unwrap();
    let ClaimPendingInbox::Claimed(batch) = claimed else { panic!("expected planning delivery") };
    let [item] = batch.deliveries() else { panic!("planning needs its own turn") };
    let token = item.presentation()
        .split_once("--planning-delivery-id '").unwrap().1
        .split_once('\'').unwrap().0.to_owned();

    let at = RuntimeEventTime::from_unix_millis(at + 1);
    delivery.commit_consumed(CommitRuntimeConsumed::new(
        RuntimeEventAdmission::new(host, runtime), conversation, owner, vec![item.id()], at, at,
    )).await.unwrap();
    token
}

#[tokio::test]
async fn lead_displays_alignment_then_dispatches_the_valid_plan_in_the_original_thread() {
    let fixture = fixture(true).await;
    seed_human(&fixture.path).await;
    seed_workspace_conversation(&fixture.path).await;
    seed_runtime_agent(&fixture.path, "test-lead").await;
    let pool = SqlitePoolOptions::new()
        .connect(fixture.path.to_str().unwrap())
        .await
        .unwrap();
    sqlx::query("UPDATE conversations SET status='idle' WHERE id=?")
        .bind(CONVERSATION_ID)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agents(id,name,runtime,host_id,created_at,updated_at,created_by_user_id,materialization_status,session_scope) VALUES('test-worker','worker','codex','h-registry-probe',1,1,'user-1','active','conversation')")
        .execute(&pool).await.unwrap();
    for id in ["test-lead", "test-worker"] {
        sqlx::query("INSERT INTO workspace_members(workspace_id,agent_id,joined_at) VALUES(?,?,1)")
            .bind(WORKSPACE_ID)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO conversation_agents(conversation_id,agent_id,joined_at) VALUES(?,?,1)",
        )
        .bind(CONVERSATION_ID)
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        for capability in [
            "read_messages",
            "send_messages",
            "read_tasks",
            "write_tasks",
        ] {
            sqlx::query("INSERT INTO workspace_agent_capabilities(workspace_id,agent_id,capability) VALUES(?,?,?)")
                .bind(WORKSPACE_ID).bind(id).bind(capability).execute(&pool).await.unwrap();
        }
    }

    let app = prepare(&config(fixture.path.clone())).await.unwrap();
    let lead = mint_runtime_bearer(&app, "test-lead").await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel();
    let server = tokio::spawn(serve(listener, app, async move {
        let _ = stopped.await;
        Ok::<(), std::io::Error>(())
    }));
    let human = format!("Bearer {TOKEN}");
    let message_path = format!("/api/channels/{CONVERSATION_ID}/messages");
    let (status, request) = call(
        address,
        "POST",
        &format!("/api/channels/{CONVERSATION_ID}/lead-requests/test-lead"),
        &human,
        json!({"content":"Compare public wiki options"}),
    )
    .await;
    assert_eq!(status, 201);
    let source = request["message"]["id"].as_str().unwrap();
    let delegation_path = format!("{message_path}/{source}/delegations");
    let retry_path = format!("{delegation_path}/retry");
    let state = || call(address, "GET", &delegation_path, &human, Value::Null);
    assert_eq!(state().await.1["lead"]["status"], "planning");
    let (status, _) = call(
        address,
        "POST",
        &delegation_path,
        &human,
        json!({
            "assignments":[{"agent_id":"test-worker","title":"Early manual assignment"}]
        }),
    )
    .await;
    assert_eq!(status, 409);

    let target = format!("#conv:{CONVERSATION_ID}/thread:{source}");
    let first_turn = claim_lead_delivery(&pool, &fixture.path, 100).await;
    assert_eq!(
        call(address, "POST", &retry_path, &human, Value::Null).await.1["lead"]["status"],
        "planning"
    );
    let response = |body: Value| {
        call(
            address,
            "POST",
            "/internal/agents/test-lead/lead-submit",
            &lead,
            body,
        )
    };
    let planning_chat = "I am checking the requirements.";
    let (status, chat) = call(address, "POST", "/internal/agents/test-lead/send-message", &lead,
        json!({"target":target,"content":planning_chat,"freshness_bypass":true})).await;
    assert_eq!(status, 200, "{chat}");
    assert_eq!(state().await.1["lead"]["status"], "planning");
    let (status, question) = response(json!({
        "target":target,"planning_delivery_id":first_turn,"freshness_bypass":true,
        "clarification":"Should the wiki be self-hosted?"
    })).await;
    assert_eq!(status, 200, "{question}");
    assert_eq!(state().await.1["lead"]["status"], "awaiting_alignment");
    assert_eq!(
        call(address, "POST", &retry_path, &human, Value::Null).await.1["lead"]["status"],
        "awaiting_alignment"
    );

    let (status, ordinary_chat) = call(
        address,
        "POST",
        &message_path,
        &human,
        json!({
            "content":"Please follow the discussion, <silverhand://agent/worker>.","reply_to_message_id":source
        }),
    )
    .await;
    assert_eq!(status, 201, "{ordinary_chat}");
    let ordinary_id = ordinary_chat["message"]["id"].as_str().unwrap();
    let ordinary_recipients: Vec<String> = sqlx::query_scalar(
        "SELECT agent_id FROM conversation_inboxes WHERE message_id=? AND delivery_kind='turn'",
    ).bind(ordinary_id).fetch_all(&pool).await.unwrap();
    assert!(ordinary_recipients.contains(&"test-worker".to_owned()), "{ordinary_recipients:?}");
    assert_eq!(state().await.1["lead"]["status"], "awaiting_alignment");
    let alignment_path = format!("/api/channels/{CONVERSATION_ID}/lead-requests/{source}/alignment");
    let alignment_body = json!({
        "content":"Yes, compare self-hosted options only.",
        "reply_to_message_id":source,
        "lead_question_message_id":question["message_id"],
        "client_message_id":"00000000-0000-4000-8000-000000000001"
    });
    let (status, alignment) = call(address,"POST",&alignment_path,&human,alignment_body.clone()).await;
    assert_eq!(status, 201, "{alignment}");
    let (status, replayed) = call(address,"POST",&alignment_path,&human,alignment_body).await;
    assert_eq!(status, 201, "{replayed}");
    assert_eq!(alignment["message"]["id"], replayed["message"]["id"]);
    let followup = alignment["message"]["id"].as_str().unwrap();
    let recipients: Vec<String> = sqlx::query_scalar(
        "SELECT agent_id FROM conversation_inboxes WHERE message_id=? AND delivery_kind='turn'",
    )
    .bind(followup)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(recipients, vec!["test-lead".to_owned()]);
    assert_eq!(state().await.1["lead"]["status"], "planning");
    sqlx::query("UPDATE conversation_inboxes SET failed_at=100,failed_reason='encoded_oversize' WHERE message_id=?")
        .bind(followup).execute(&pool).await.unwrap();
    assert_eq!(state().await.1["lead"]["error"], "lead_delivery_failed");
    assert_eq!(
        call(address, "POST", &retry_path, &human, Value::Null)
            .await
            .1["lead"]["status"],
        "planning"
    );
    let still_failed: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM conversation_inboxes WHERE message_id=? AND failed_at IS NOT NULL",
    )
    .bind(followup)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(still_failed, 0);

    // The regular topic reply was a valid turn for its audience. Mark the Lead's
    // copy received in this fixture so the isolated planning input can be claimed.
    sqlx::query("UPDATE conversation_inboxes SET delivered_at=200 WHERE agent_id='test-lead' AND message_id=?")
        .bind(ordinary_id).execute(&pool).await.unwrap();
    let next_turn = claim_lead_delivery(&pool, &fixture.path, 300).await;
    assert_ne!(first_turn, next_turn);
    sqlx::query("INSERT INTO conversation_events(conversation_id,agent_id,kind,created_at,runtime_generation,payload)
        SELECT ?,'test-lead','message_received',305,generation,'{\"count\":1}' FROM agent_runtime_slots
        WHERE agent_id='test-lead' AND conversation_id IS NULL")
        .bind(CONVERSATION_ID).execute(&pool).await.unwrap();
    assert_eq!(state().await.1["lead"]["status"], "planning");
    let (status, rejected) = response(
        json!({"target":target,"planning_delivery_id":next_turn,"freshness_bypass":true,"assignments":[
            {"agent_id":"test-worker","title":"Try one valid worker"},
            {"agent_id":"missing-agent","title":"Reject the whole plan"}
        ]}),
    )
    .await;
    assert_eq!(status, 409);
    assert_eq!(rejected["code"], "assignee_not_conversation_member");
    assert_eq!(state().await.1["assignments"], json!([]));

    let (status, _) = response(json!({
        "target":target,"planning_delivery_id":first_turn,"freshness_bypass":true,
        "assignments":[{"agent_id":"test-worker","title":"Late plan"}]
    })).await;
    assert_eq!(status, 409);

    let summary = "I assigned a comparison of self-hosted wikis.";
    let plan = json!({"target":target,"planning_delivery_id":next_turn,"freshness_bypass":true,"summary":summary,"assignments":[
        {"agent_id":"test-worker","title":"Compare two self-hosted wikis","details":"Return licenses and storage choices."}
    ]});
    let (status, submitted) = response(plan.clone()).await;
    assert_eq!(status, 200, "{submitted}");
    let result = state().await.1;
    assert_eq!(result["lead"]["status"], "dispatched");
    assert_eq!(result["lead"]["message_id"], submitted["message_id"]);
    assert_eq!(result["assignments"].as_array().unwrap().len(), 1);
    let task = &result["assignments"][0];
    assert_eq!(task["agent_id"], "test-worker");
    assert_ne!(task["delivery"], "failed");
    let committed: (String, String, String, String) = sqlx::query_as(
        "SELECT t.creator_agent_id,t.thread_root_id,t.content,m.content FROM tasks t
           JOIN messages m ON m.id=t.created_event_message_id WHERE t.id=?",
    )
    .bind(task["task_id"].as_str().unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(committed.0, "test-lead");
    assert_eq!(committed.1, source);
    assert_eq!(committed.2, "Return licenses and storage choices.");
    assert!(committed.3.contains("Report completed work in this thread"));
    let reply: String = sqlx::query_scalar("SELECT content FROM messages WHERE id=?")
        .bind(submitted["message_id"].as_str().unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(reply, summary);
    assert_eq!(
        response(plan).await.1["message_id"],
        submitted["message_id"]
    );
    let ordinary = call(address, "POST", "/internal/agents/test-lead/send-message", &lead,
        json!({"target":target,"content":"We will compare the two available storage models.","freshness_bypass":true})).await;
    assert_eq!(ordinary.0, 200);
    assert_ne!(ordinary.1["message_id"], submitted["message_id"]);
    assert_eq!(state().await.1["assignments"].as_array().unwrap().len(), 1);
    let task_id = task["task_id"].as_str().unwrap();
    let worker_retry = format!("{retry_path}?task_id={task_id}");
    sqlx::query("UPDATE conversation_inboxes SET failed_at=400,failed_reason='driver_refused'
        WHERE message_id=(SELECT event_message_id FROM message_task_delegations WHERE task_id=?)
          AND agent_id='test-worker'")
        .bind(task_id).execute(&pool).await.unwrap();
    assert_eq!(state().await.1["assignments"][0]["delivery"], "failed");
    for _ in 0..2 {
        let (status, retried) = call(address, "POST", &worker_retry, &human, Value::Null).await;
        assert_eq!(status, 200, "{retried}");
        assert_eq!(retried["assignments"][0]["task_id"], task_id);
        assert_eq!(retried["assignments"][0]["delivery"], "queued");
    }
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
}
