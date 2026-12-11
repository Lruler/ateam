//! A deterministic daemon consumes a directed group-chat turn. Its script calls the same
//! authenticated task and message routes as a runtime, without launching a model.
use super::*;
use serde_json::{Value, json};

async fn post(address: SocketAddr, path: &str, bearer: &str, body: Value) -> Value {
    let response = http_over_tcp(address, "POST", path, Some(bearer), &body.to_string()).await;
    assert!(response.starts_with("HTTP/1.1 20"), "{path}: {response}");
    http_json_body(&response)
}

#[tokio::test]
async fn group_mention_to_thread_task_and_reply_uses_one_runtime_and_source() {
    const AGENT: &str = "context-agent";
    let fixture = fixture(true).await;
    seed_human(&fixture.path).await;
    seed_workspace_conversation(&fixture.path).await;
    seed_runtime_agent(&fixture.path, AGENT).await;
    let pool = SqlitePoolOptions::new()
        .connect(fixture.path.to_str().unwrap())
        .await
        .unwrap();
    sqlx::query("UPDATE conversations SET status='idle' WHERE id=?")
        .bind(CONVERSATION_ID)
        .execute(&pool)
        .await
        .unwrap();
    let app = prepare(&config(fixture.path.clone())).await.unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel();
    let server = tokio::spawn(serve(listener, app, async move {
        let _ = stopped.await;
        Ok::<(), std::io::Error>(())
    }));
    let human = format!("Bearer {TOKEN}");
    let message_path = format!("/api/channels/{CONVERSATION_ID}/messages");
    let other = post(
        address,
        &message_path,
        &human,
        json!({"content":"Unrelated channel topic"}),
    )
    .await;
    let other = other["message"]["id"].as_str().unwrap();
    let root = post(
        address,
        &message_path,
        &human,
        json!({"content":"Review the star map"}),
    )
    .await;
    let root = root["message"]["id"].as_str().unwrap();
    sqlx::query("INSERT INTO workspace_members(workspace_id,agent_id,joined_at) VALUES(?,?,1)")
        .bind(WORKSPACE_ID)
        .bind(AGENT)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO conversation_agents(conversation_id,agent_id,joined_at) VALUES(?,?,1)",
    )
    .bind(CONVERSATION_ID)
    .bind(AGENT)
    .execute(&pool)
    .await
    .unwrap();
    for capability in [
        "read_messages",
        "send_messages",
        "create_tasks",
        "write_tasks",
        "read_tasks",
    ] {
        sqlx::query("INSERT INTO workspace_agent_capabilities(workspace_id,agent_id,capability) VALUES(?,?,?)")
            .bind(WORKSPACE_ID).bind(AGENT).bind(capability).execute(&pool).await.unwrap();
    }
    let daemon = AttachedDeliveryDaemon::connect_with_consumption(address, true).await;
    let input = post(
        address,
        &message_path,
        &human,
        json!({
            "content":"<silverhand://agent/registry-probe> Verify the chart legend",
            "reply_to_message_id":root
        }),
    )
    .await;
    let source = input["message"]["id"].as_str().unwrap();
    // A thread delivery may include its root as context before the directed turn.
    let stamp = format!("[msg_id={source} ");
    let (params, body) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let found = daemon
                .seen
                .lock()
                .unwrap()
                .iter()
                .filter(|cmd| cmd["kind"] == "runtime_deliver")
                .find_map(|cmd| {
                    let p = &cmd["params"];
                    p["deliveries"].as_array()?.iter().find_map(|item| {
                        let body = item["presentation"]["body"].as_str()?;
                        body.starts_with(&stamp)
                            .then(|| (p.clone(), body.to_owned()))
                    })
                });
            if let Some(found) = found {
                break found;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("runtime must receive the directed reply");
    let (bearer, target) = {
        let p = &params;
        assert_eq!(p["agent_id"], AGENT);
        assert_eq!(p["conversation_id"], CONVERSATION_ID);
        assert!(body.contains("Verify the chart legend"));
        let target = body
            .split("target=")
            .nth(1)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .to_owned();
        assert!(
            target.ends_with(&format!("/thread:{root}")),
            "directed input must name its thread"
        );
        let token = p["spawn_options"]["env_policy"]["silverhand"]["auth_token"]
            .as_str()
            .unwrap();
        (format!("Bearer {token}"), target)
    };
    let agent_path = format!("/internal/agents/{AGENT}");
    // The actual history tool reconstructs the thread from persisted messages.
    // Compare the visible text as well as its identity: another topic in the same group stays out.
    let history = post(
        address,
        &format!("{agent_path}/read-history"),
        &bearer,
        json!({"target":target,"include_content":true}),
    )
    .await;
    assert_eq!(history["target"]["thread_root_id"], root);
    let messages = history["messages"].as_array().unwrap();
    assert!(
        messages
            .iter()
            .any(|m| m["message_ref"]["id"] == root && m["content"] == "Review the star map"),
        "{messages:?}"
    );
    assert!(messages.iter().any(|m| m["message_ref"]["id"] == source));
    assert!(messages.iter().all(|m| m["message_ref"]["id"] != other));
    let created = post(
        address,
        &format!("{agent_path}/tasks/create"),
        &bearer,
        json!({
            "target": target, "claim":true,
            "tasks":[{"title":"Verify the chart legend","source_message_id":source}]
        }),
    )
    .await;
    let id = created["tasks"][0]["id"].as_str().unwrap();
    // Wait for the consumed frame to settle before the normal, freshness-checked public reply.
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let delivered: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conversation_inboxes WHERE agent_id=? AND message_id=? AND delivered_at IS NOT NULL")
                .bind(AGENT).bind(source).fetch_one(&pool).await.unwrap();
            if delivered == 1 { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await.expect("agent input must settle");
    let reply = post(
        address,
        &format!("{agent_path}/send-message"),
        &bearer,
        json!({
            "target":target, "content":"Verified the chart legend."
        }),
    )
    .await;
    assert_eq!(reply["conversation_id"], CONVERSATION_ID);
    assert_eq!(reply["thread_root_id"], root);
    let update = post(
        address,
        &format!("{agent_path}/tasks/update-status"),
        &bearer,
        json!({"task_id":id,"status":"done"}),
    )
    .await;
    assert_eq!(update["success"], true, "{update}");
    // Read the same viewer-facing detail projection used by the workbench task link.
    let detail = http_over_tcp(
        address,
        "GET",
        &format!("/api/tasks/{id}"),
        Some(&human),
        "",
    )
    .await;
    assert!(detail.starts_with("HTTP/1.1 200"), "{detail}");
    let detail = http_json_body(&detail);
    let task = &detail["task"];
    assert_eq!(task["id"], id);
    assert_eq!(task["status"], "done");
    assert_eq!(task["assignee"]["id"], AGENT);
    assert_eq!(task["place"]["conversation_id"], CONVERSATION_ID);
    assert_eq!(task["thread_root_id"], root);
    assert_eq!(task["source_message_id"], source);
    assert_eq!(
        task["nav"],
        json!({"kind":"source","ref":{
            "conversation_id": CONVERSATION_ID, "thread_root_id": root, "message_id": source
        }})
    );
    let recorded: (String, String, String) =
        sqlx::query_as("SELECT from_agent_id,thread_root_id,content FROM messages WHERE id=?")
            .bind(reply["message_id"].as_str().unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        recorded,
        (
            AGENT.into(),
            root.into(),
            "Verified the chart legend.".into()
        )
    );
    pool.close().await;
    daemon.close().await;
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
}
