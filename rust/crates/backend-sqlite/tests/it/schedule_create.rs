//! Real-SQLite gates for the product schedule CREATE atomic command.
//!
//! Drives `SqliteScheduleCreate::insert_within_cap` against a database built
//! from the checked-in current-schema snapshot. Proves the happy-path insert
//! projects the canonical row (including the `target_label` LEFT JOIN and the
//! server-minted id/timestamps/`status='pending'`), the caps round-trip, and —
//! the load-bearing concurrency contract — that two creates racing at a cap of 1
//! settle as exactly one `Created` and one `CapExceeded`, with the loser leaving
//! no row: the cap is enforced INSIDE the single `BEGIN IMMEDIATE` writer, not by
//! a check-then-act split, and lock contention never surfaces as a third
//! outcome.

use ateam_backend_core::conversation_messaging::messaging::schedule::{
    OnceWhen, ScheduleCreateGuardError, ScheduleCreateOutcome, ScheduleCreateRequest,
    ScheduleCreateStore, ScheduleSpecInput, ScheduleStatus,
};
use ateam_backend_core::conversation_messaging::messaging::schedule::{
    ScheduleMessage, ScheduleTitle,
};
use ateam_backend_core::foundation::identity::{AgentId, ConversationId};
use ateam_backend_sqlite::conversation_messaging::messaging::schedule::{
    ProductionCronEvaluator, SqliteScheduleCreate,
};
use sqlx::{Connection, Row, SqliteConnection};
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicI64, Ordering},
};
use tempfile::TempDir;

use crate::current_schema;

const OWNER: &str = "agent-sched";
const TARGET: &str = "conv-1";

#[derive(Clone, Copy)]
struct FixedClock(i64);
impl ateam_backend_core::conversation_messaging::messaging::schedule::Clock for FixedClock {
    fn now(&self) -> i64 {
        self.0
    }
}

#[derive(Clone)]
struct MovingClock(Arc<AtomicI64>);
impl ateam_backend_core::conversation_messaging::messaging::schedule::Clock for MovingClock {
    fn now(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

async fn open_db() -> (TempDir, PathBuf, SqliteConnection) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("schedules.sqlite");
    let mut connection = current_schema::create_current_schema(&path).await;
    seed(&mut connection).await;
    (directory, path, connection)
}

async fn seed(connection: &mut SqliteConnection) {
    sqlx::query(
        "INSERT INTO users (id, name, display_name, created_at, updated_at)
         VALUES ('user-1', 'user-1', 'User One', 1, 1)",
    )
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO hosts (id, name, kind, created_at, user_id)
         VALUES ('host-1', 'host-1', 'remote', 1, 'user-1')",
    )
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO agents (
            id, name, runtime, host_id, created_at, updated_at,
            display_name, created_by_user_id, session_scope
         ) VALUES (?, ?, 'codex', 'host-1', 1, 1, 'Agent', 'user-1', 'conversation')",
    )
    .bind(OWNER)
    .bind(OWNER)
    .execute(&mut *connection)
    .await
    .unwrap();
    // A resolvable target board so the create's label read has a real title.
    // A `workspace` placement requires its workspace row plus `title_key`.
    sqlx::query(
        "INSERT INTO workspaces (id, name, name_key, created_at, updated_at)
         VALUES ('ws-1', 'ws', 'ws', 1, 1)",
    )
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO workspace_members (workspace_id, agent_id, joined_at)
         VALUES ('ws-1', ?, 1)",
    )
    .bind(OWNER)
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO workspace_agent_capabilities (workspace_id, agent_id, capability)
         VALUES ('ws-1', ?, 'manage_schedules')",
    )
    .bind(OWNER)
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO conversations
            (id, workspace_id, placement_kind, roster_policy, title, title_key, status, created_at, updated_at)
         VALUES (?, 'ws-1', 'workspace', 'open', 'general', 'general', 'active', 1, 1)",
    )
    .bind(TARGET)
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO conversation_agents (conversation_id, agent_id, joined_at)
         VALUES (?, ?, 1)",
    )
    .bind(TARGET)
    .bind(OWNER)
    .execute(&mut *connection)
    .await
    .unwrap();
}

/// A once-spec create request firing comfortably inside the delay window.
fn once_request() -> ScheduleCreateRequest {
    ScheduleCreateRequest {
        owner_agent_id: AgentId::parse(OWNER).unwrap(),
        target_conversation_id: ConversationId::parse(TARGET).unwrap(),
        title: ScheduleTitle::parse("digest").unwrap(),
        message: ScheduleMessage::parse("hello").unwrap(),
        spec: ScheduleSpecInput::Once(OnceWhen::FireAt(10_000_000)),
        max_occurrences: None,
        until_at: None,
        allow_unbounded: false,
    }
}

fn cron_request(expression: &str, timezone: &str, bounded: bool) -> ScheduleCreateRequest {
    ScheduleCreateRequest {
        owner_agent_id: AgentId::parse(OWNER).unwrap(),
        target_conversation_id: ConversationId::parse(TARGET).unwrap(),
        title: ScheduleTitle::parse("digest").unwrap(),
        message: ScheduleMessage::parse("hello").unwrap(),
        spec: ScheduleSpecInput::Cron {
            expression: expression.into(),
            timezone: timezone.into(),
        },
        max_occurrences: bounded.then_some(1),
        until_at: None,
        allow_unbounded: false,
    }
}

async fn count_rows(path: &Path, owner: &str) -> i64 {
    let mut connection = SqliteConnection::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    let row = sqlx::query("SELECT COUNT(*) AS c FROM schedules WHERE owner_agent_id = ?")
        .bind(owner)
        .fetch_one(&mut connection)
        .await
        .unwrap();
    row.try_get::<i64, _>("c").unwrap()
}

#[tokio::test]
async fn a_valid_create_inserts_one_pending_row_and_projects_the_canonical_view() {
    let (_dir, path, _connection) = open_db().await;
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();

    // The core canonicalization is exercised in its own unit tests; here the plan
    // is built through the same request→plan path with a trivial cron evaluator
    // (unused by a `once` request).
    let outcome = store.create(once_request(), &NoCron).await.unwrap();

    let view = match outcome {
        ScheduleCreateOutcome::Created(view) => view,
        other => panic!("unexpected non-created outcome on a valid empty board: {other:?}"),
    };
    assert_eq!(view.owner_agent_id.as_str(), OWNER);
    assert_eq!(view.target_conversation_id, TARGET);
    assert_eq!(view.status, ScheduleStatus::Pending);
    assert_eq!(view.fired_count, 0);
    assert_eq!(view.next_fire_at, 10_000_000);
    // A resolvable open board renders `#title`.
    assert_eq!(view.target_label, "#general");
    assert!(!view.id.as_str().is_empty());

    assert_eq!(count_rows(&path, OWNER).await, 1);
}

#[tokio::test]
async fn stateful_agent_participation_and_capability_gates_are_fresh_and_zero_write() {
    enum Mutation {
        Agent,
        Participation,
        Capability,
    }
    for (mutation, expected) in [
        (Mutation::Agent, ScheduleCreateOutcome::AgentNotFound),
        (
            Mutation::Participation,
            ScheduleCreateOutcome::ActorNotParticipant,
        ),
        (
            Mutation::Capability,
            ScheduleCreateOutcome::CapabilityDenied,
        ),
    ] {
        let (_dir, path, mut connection) = open_db().await;
        match mutation {
            Mutation::Agent => {
                sqlx::query("DELETE FROM agents WHERE id=?")
                    .bind(OWNER)
                    .execute(&mut connection)
                    .await
                    .unwrap();
            }
            Mutation::Participation => {
                sqlx::query(
                    "DELETE FROM conversation_agents WHERE conversation_id=? AND agent_id=?",
                )
                .bind(TARGET)
                .bind(OWNER)
                .execute(&mut connection)
                .await
                .unwrap();
            }
            Mutation::Capability => {
                sqlx::query("DELETE FROM workspace_agent_capabilities WHERE workspace_id='ws-1' AND agent_id=? AND capability='manage_schedules'")
                    .bind(OWNER)
                    .execute(&mut connection)
                    .await
                    .unwrap();
            }
        }
        connection.close().await.unwrap();
        let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
            .await
            .unwrap();
        let outcome = store.create(once_request(), &NoCron).await.unwrap();
        assert_eq!(outcome, expected);
        assert_eq!(count_rows(&path, OWNER).await, 0);
    }
}

/// The concurrency contract: two creates racing at a cap of 1 settle as exactly
/// one `Created` and one `CapExceeded`, and the loser leaves no row. The loser
/// must OBSERVE the cap after acquiring the write transaction — a `SQLITE_BUSY`
/// / `PersistenceFailure` is NOT an accepted second outcome.
#[tokio::test]
async fn two_concurrent_creates_at_cap_one_yield_exactly_one_created_and_one_cap_exceeded() {
    // Cap the board at one active schedule for the duration of this test by
    // pre-seeding `SCHEDULE_MAX_ACTIVE_PER_AGENT - 1` active rows, so the two
    // racing creates compete for the single remaining slot.
    use ateam_backend_core::conversation_messaging::messaging::schedule::SCHEDULE_MAX_ACTIVE_PER_AGENT;

    let (_dir, path, mut connection) = open_db().await;
    let filler = SCHEDULE_MAX_ACTIVE_PER_AGENT - 1;
    for index in 0..filler {
        sqlx::query(
            "INSERT INTO schedules (
                id, owner_agent_id, target_conversation_id, title, message, spec_json,
                next_fire_at, status, fired_count, max_occurrences, until_at,
                consecutive_failure_count, created_at, updated_at
             ) VALUES (?, ?, ?, 'digest', 'hi', ?, 100, 'pending', 0, NULL, NULL, 0, 1, 1)",
        )
        .bind(format!("fill-{index}"))
        .bind(OWNER)
        .bind(TARGET)
        .bind(r#"{"kind":"once","fire_at":100}"#)
        .execute(&mut connection)
        .await
        .unwrap();
    }
    drop(connection);

    let store_a = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    let store_b = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    let request_a = once_request();
    let request_b = once_request();

    // Fire both concurrently. One obtains the IMMEDIATE writer first and inserts
    // the last slot; the other waits on the writer (busy_timeout), then observes
    // the now-full count and returns CapExceeded.
    let (a, b) = tokio::join!(
        store_a.create(request_a, &NoCron),
        store_b.create(request_b, &NoCron),
    );
    let a = a.expect("first create must not fail with a lock error");
    let b = b.expect("second create must not fail with a lock error");

    let created = [&a, &b]
        .iter()
        .filter(|o| matches!(o, ScheduleCreateOutcome::Created(_)))
        .count();
    let refused = [&a, &b]
        .iter()
        .filter(|o| matches!(o, ScheduleCreateOutcome::CapExceeded { .. }))
        .count();
    assert_eq!(created, 1, "exactly one create wins the last slot");
    assert_eq!(refused, 1, "exactly one create observes CapExceeded");

    // The loser wrote nothing: the board holds the filler rows plus the single
    // winner, never both racers.
    assert_eq!(
        count_rows(&path, OWNER).await,
        SCHEDULE_MAX_ACTIVE_PER_AGENT
    );
}

/// A cron evaluator stub. The tests here use only `once` specs, which never
/// consult it; it exists solely to satisfy the `plan` type parameter.
struct NoCron;

/// Under the write lock the store re-decides the target lifecycle: a target that
/// no longer exists at insert time is `TargetNotFound`, with no row written.
#[tokio::test]
async fn a_missing_target_at_insert_time_is_target_not_found() {
    let (_dir, path, _c) = open_db().await;
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    // Point the request at a conversation that was never created.
    let mut request = once_request();
    request.target_conversation_id = ConversationId::parse("conv-missing").unwrap();
    let outcome = store.create(request, &NoCron).await.unwrap();
    assert!(matches!(outcome, ScheduleCreateOutcome::TargetNotFound));
    assert_eq!(count_rows(&path, OWNER).await, 0);
}

/// A closed target (`closed_at` set) is the hard barrier: `TargetClosed`, no row.
#[tokio::test]
async fn a_closed_target_at_insert_time_is_target_closed() {
    let (_dir, path, mut connection) = open_db().await;
    sqlx::query("UPDATE conversations SET closed_at = 123 WHERE id = ?")
        .bind(TARGET)
        .execute(&mut connection)
        .await
        .unwrap();
    drop(connection);

    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    let outcome = store.create(once_request(), &NoCron).await.unwrap();
    assert!(matches!(outcome, ScheduleCreateOutcome::TargetClosed));
    assert_eq!(count_rows(&path, OWNER).await, 0);
}

/// Seed `count` ACTIVE (`pending`) filler rows for `owner`, so a subsequent
/// create competes for the remaining slot(s) up to the cap.
async fn seed_active_fillers(connection: &mut SqliteConnection, owner: &str, count: i64) {
    seed_active_fillers_for(connection, owner, TARGET, count).await;
}

async fn seed_active_fillers_for(
    connection: &mut SqliteConnection,
    owner: &str,
    target: &str,
    count: i64,
) {
    for index in 0..count {
        sqlx::query(
            "INSERT INTO schedules (
                id, owner_agent_id, target_conversation_id, title, message, spec_json,
                next_fire_at, status, fired_count, max_occurrences, until_at,
                consecutive_failure_count, created_at, updated_at
             ) VALUES (?, ?, ?, 'digest', 'hi', ?, 100, 'pending', 0, NULL, NULL, 0, 1, 1)",
        )
        .bind(format!("{owner}-fill-{index}"))
        .bind(owner)
        .bind(target)
        .bind(r#"{"kind":"once","fire_at":100}"#)
        .execute(&mut *connection)
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn target_state_precedes_cap_and_cap_precedes_time_policy() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::SCHEDULE_MAX_ACTIVE_PER_AGENT;

    for closed in [false, true] {
        let (_dir, path, mut connection) = open_db().await;
        seed_active_fillers_for(
            &mut connection,
            OWNER,
            "home-dm-1",
            SCHEDULE_MAX_ACTIVE_PER_AGENT,
        )
        .await;
        if closed {
            sqlx::query("UPDATE conversations SET closed_at=9 WHERE id=?")
                .bind(TARGET)
                .execute(&mut connection)
                .await
                .unwrap();
        } else {
            sqlx::query("DELETE FROM conversations WHERE id=?")
                .bind(TARGET)
                .execute(&mut connection)
                .await
                .unwrap();
        }
        connection.close().await.unwrap();
        let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
            .await
            .unwrap();
        let outcome = store.create(once_request(), &NoCron).await.unwrap();
        assert!(if closed {
            matches!(outcome, ScheduleCreateOutcome::TargetClosed)
        } else {
            matches!(outcome, ScheduleCreateOutcome::TargetNotFound)
        });
        assert_eq!(
            count_rows(&path, OWNER).await,
            SCHEDULE_MAX_ACTIVE_PER_AGENT
        );
    }

    let (_dir, path, mut connection) = open_db().await;
    seed_active_fillers(&mut connection, OWNER, SCHEDULE_MAX_ACTIVE_PER_AGENT).await;
    connection.close().await.unwrap();
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    let mut invalid_time = once_request();
    invalid_time.spec = ScheduleSpecInput::Once(OnceWhen::FireAt(1_000));
    let outcome = store.create(invalid_time, &NoCron).await.unwrap();
    assert!(matches!(outcome, ScheduleCreateOutcome::CapExceeded { .. }));
    assert_eq!(
        count_rows(&path, OWNER).await,
        SCHEDULE_MAX_ACTIVE_PER_AGENT
    );
}

#[tokio::test]
async fn cron_create_preserves_repeat_bound_then_timezone_then_expression_precedence() {
    let cases = [
        (
            cron_request("not cron", "Mars/Olympus", false),
            ScheduleCreateGuardError::UnboundedRepeatRequiresExplicitLimit,
        ),
        (
            cron_request("not cron", "Mars/Olympus", true),
            ScheduleCreateGuardError::InvalidTimezone("Mars/Olympus".into()),
        ),
        (
            cron_request("not cron", "UTC", true),
            ScheduleCreateGuardError::InvalidCronExpression("not cron".into()),
        ),
    ];

    for (request, expected) in cases {
        let (_dir, path, connection) = open_db().await;
        connection.close().await.unwrap();
        let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
            .await
            .unwrap();
        let outcome = store
            .create(request, &ProductionCronEvaluator)
            .await
            .unwrap();
        assert_eq!(outcome, ScheduleCreateOutcome::Invalid(expected));
        assert_eq!(count_rows(&path, OWNER).await, 0);
    }
}

/// The DETERMINISTIC contention positive-control: a real held write lock forces
/// the create to WAIT at `BEGIN IMMEDIATE`, then — once the lock is released with
/// the board AT the cap — observe `CapExceeded`. This proves the loser's outcome
/// is the business cap seen after acquiring the writer, NOT a `SQLITE_BUSY` /
/// `PersistenceFailure`, and does not infer overlap from any sleep.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_create_blocked_on_a_held_write_lock_resolves_to_cap_exceeded_never_busy() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::SCHEDULE_MAX_ACTIVE_PER_AGENT;
    use futures_util::poll;
    use std::pin::pin;
    use std::task::Poll;

    let (_dir, path, _seed) = open_db().await;

    // Connection A: hold the single writer with `BEGIN IMMEDIATE`, and inside the
    // UNCOMMITTED transaction insert exactly enough active rows to reach the cap.
    // The lock is held until A commits, so no other writer can proceed. A must
    // share the store's WAL journal mode + a busy_timeout, or a journal-mode
    // mismatch on the shared file surfaces as a spurious lock error.
    let mut a = SqliteConnection::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    sqlx::raw_sql("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000")
        .execute(&mut a)
        .await
        .unwrap();
    sqlx::raw_sql("BEGIN IMMEDIATE")
        .execute(&mut a)
        .await
        .unwrap();
    seed_active_fillers(&mut a, OWNER, SCHEDULE_MAX_ACTIVE_PER_AGENT).await;

    // LOCK POSITIVE CONTROL (separately recomputable): an independent connection
    // with `busy_timeout = 0` that tries `BEGIN IMMEDIATE` right now MUST hit a
    // SQLite locked/busy error. This proves the writer is genuinely held at this
    // instant — the lock attribution rides on THIS deterministic probe, not on
    // the `poll!` below. `busy_timeout = 0` means "do not wait", so contention
    // surfaces as an immediate error rather than a wait.
    {
        let mut probe = SqliteConnection::connect(&format!("sqlite://{}", path.display()))
            .await
            .unwrap();
        sqlx::raw_sql("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 0")
            .execute(&mut probe)
            .await
            .unwrap();
        let contended = sqlx::raw_sql("BEGIN IMMEDIATE").execute(&mut probe).await;
        let error = contended.expect_err("a no-wait writer must fail while A holds the lock");
        let sqlite = error
            .as_database_error()
            .and_then(|db| db.code().map(|code| code.into_owned()));
        assert!(
            matches!(sqlite.as_deref(), Some("5") | Some("6")),
            "the immediate probe must report SQLite locked(6)/busy(5), got {sqlite:?}",
        );
    }

    // Connection B: the real create with production config. Its future cannot pass
    // `BEGIN IMMEDIATE` while A holds the writer.
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    let mut b = pin!(store.create(once_request(), &NoCron));

    // Supporting (not lock-attributing) evidence: B is NOT complete before A
    // commits. The lock is already proven held by the probe above; this only
    // shows the production command has not resolved early.
    for _ in 0..8 {
        assert!(
            matches!(poll!(b.as_mut()), Poll::Pending),
            "create must not complete while the write lock is held elsewhere"
        );
        tokio::task::yield_now().await;
    }

    // Release the lock with the board AT the cap. B now acquires the writer,
    // counts the cap-full board, and must return CapExceeded.
    sqlx::raw_sql("COMMIT").execute(&mut a).await.unwrap();

    let outcome = (&mut b)
        .await
        .expect("blocked create must not fail with a lock error");
    assert!(
        matches!(outcome, ScheduleCreateOutcome::CapExceeded { .. }),
        "a create that waited on the lock and then saw a full board is CapExceeded, never a busy/persistence error"
    );

    // The waiter wrote nothing: only A's cap-filling rows remain.
    assert_eq!(
        count_rows(&path, OWNER).await,
        SCHEDULE_MAX_ACTIVE_PER_AGENT
    );
}

#[tokio::test]
async fn policy_clock_is_sampled_after_the_reserved_writer_is_acquired() {
    use futures_util::poll;
    use std::pin::pin;
    use std::task::Poll;

    let (_dir, path, mut a) = open_db().await;
    sqlx::raw_sql("PRAGMA journal_mode = WAL; BEGIN IMMEDIATE")
        .execute(&mut a)
        .await
        .unwrap();

    let clock_value = Arc::new(AtomicI64::new(1_000));
    let store = SqliteScheduleCreate::open_with_clock(&path, MovingClock(clock_value.clone()))
        .await
        .unwrap();
    let mut request = once_request();
    request.spec = ScheduleSpecInput::Once(OnceWhen::FireAt(31_000));
    let mut pending = pin!(store.create(request, &NoCron));
    for _ in 0..4 {
        assert!(matches!(poll!(pending.as_mut()), Poll::Pending));
        tokio::task::yield_now().await;
    }

    // At route-entry time the fire instant is exactly 30 seconds away. While B
    // waits for the writer, advance the injected clock: after linearization it is
    // only 29 seconds away and must be rejected.
    clock_value.store(2_000, Ordering::SeqCst);
    sqlx::raw_sql("COMMIT").execute(&mut a).await.unwrap();
    let outcome = pending.await.unwrap();
    assert!(matches!(
        outcome,
        ScheduleCreateOutcome::Invalid(
            ateam_backend_core::conversation_messaging::messaging::schedule::ScheduleCreateGuardError::FireAtTooSoon
        )
    ));
    assert_eq!(count_rows(&path, OWNER).await, 0);
}

/// Scope, positive: the cap counts the OWNER's active rows only. A second owner
/// at the cap does not consume this owner's quota — a create for an empty owner
/// succeeds even while another owner is full.
#[tokio::test]
async fn the_cap_is_scoped_per_owner_and_does_not_share_quota_across_agents() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::SCHEDULE_MAX_ACTIVE_PER_AGENT;

    let (_dir, path, mut connection) = open_db().await;
    // A DIFFERENT owner, filled to the cap.
    sqlx::query(
        "INSERT INTO agents (
            id, name, runtime, host_id, created_at, updated_at,
            display_name, created_by_user_id, session_scope
         ) VALUES ('agent-other', 'agent-other', 'codex', 'host-1', 1, 1, 'Agent', 'user-1', 'conversation')",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    seed_active_fillers(
        &mut connection,
        "agent-other",
        SCHEDULE_MAX_ACTIVE_PER_AGENT,
    )
    .await;
    drop(connection);

    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    let outcome = store.create(once_request(), &NoCron).await.unwrap();
    assert!(
        matches!(outcome, ScheduleCreateOutcome::Created(_)),
        "OWNER's empty board admits a create even while another owner is at the cap"
    );
    assert_eq!(count_rows(&path, OWNER).await, 1);
}

/// Scope, negative: only ACTIVE (`pending`/`firing`) rows count toward the cap.
/// A board filled to the cap with TERMINAL rows (`done`/`cancelled`/`failed`)
/// still admits a new create.
#[tokio::test]
async fn terminal_rows_do_not_count_toward_the_active_cap() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::SCHEDULE_MAX_ACTIVE_PER_AGENT;

    let (_dir, path, mut connection) = open_db().await;
    // Fill the owner's board to the cap with TERMINAL rows across all three
    // non-active statuses.
    let terminal = ["done", "cancelled", "failed"];
    for index in 0..SCHEDULE_MAX_ACTIVE_PER_AGENT {
        let status = terminal[(index as usize) % terminal.len()];
        sqlx::query(
            "INSERT INTO schedules (
                id, owner_agent_id, target_conversation_id, title, message, spec_json,
                next_fire_at, status, fired_count, max_occurrences, until_at,
                consecutive_failure_count, created_at, updated_at
             ) VALUES (?, ?, ?, 'digest', 'hi', ?, 100, ?, 0, NULL, NULL, 0, 1, 1)",
        )
        .bind(format!("term-{index}"))
        .bind(OWNER)
        .bind(TARGET)
        .bind(r#"{"kind":"once","fire_at":100}"#)
        .bind(status)
        .execute(&mut connection)
        .await
        .unwrap();
    }
    drop(connection);

    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1_000))
        .await
        .unwrap();
    let outcome = store.create(once_request(), &NoCron).await.unwrap();
    assert!(
        matches!(outcome, ScheduleCreateOutcome::Created(_)),
        "terminal rows are not active, so the cap is not reached"
    );
}

impl ateam_backend_core::conversation_messaging::messaging::schedule::CronNextOccurrence
    for NoCron
{
    fn next_after(
        &self,
        _query: ateam_backend_core::conversation_messaging::messaging::schedule::CronQuery<'_>,
    ) -> ateam_backend_core::conversation_messaging::messaging::schedule::CronOutcome {
        ateam_backend_core::conversation_messaging::messaging::schedule::CronOutcome::NoFutureOccurrence
    }
}
#[tokio::test]
async fn desktop_preview_never_writes_and_repeated_activation_is_idempotent() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::automation::*;
    use ateam_backend_core::foundation::identity::UserId;
    let (_dir, path, mut db) = open_db().await;
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1000))
        .await
        .unwrap();
    let user = UserId::parse("user-1").unwrap();
    let owner = AgentId::parse(OWNER).unwrap();
    let submit = |preview| AutomationCommand::Create {
        steps: vec![],
        cron: None,
        timezone: None,
        task_number: None,
        preview,
        key: "request-key-1234".into(),
        conversation: TARGET.into(),
        title: "Review".into(),
        instruction: "Check".into(),
        cadence: 3600,
        quota: 2,
        source: None,
    };
    assert!(
        store
            .manage(&user, &owner, submit(true))
            .await
            .unwrap()
            .is_none()
    );
    sqlx::query("INSERT INTO workspace_users(workspace_id,user_id,role,joined_at) VALUES('ws-1','user-1','member',1)").execute(&mut db).await.unwrap();
    sqlx::query("INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('conv-1','user-1',1)").execute(&mut db).await.unwrap();
    let preview = store
        .manage(&user, &owner, submit(true))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(preview.next, Some(3601000));
    assert_eq!(count_rows(&path, OWNER).await, 0);
    for _ in 0..2 {
        let created = store
            .manage(&user, &owner, submit(false))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(created.rules.len(), 1);
    }
    assert_eq!(count_rows(&path, OWNER).await, 1);
    sqlx::query("DELETE FROM workspace_agent_capabilities")
        .execute(&mut db)
        .await
        .unwrap();
    assert!(
        store
            .manage(
                &user,
                &owner,
                AutomationCommand::Create {
                    steps: vec![],
                    cron: None,
                    timezone: None,
                    task_number: None,
                    preview: false,
                    key: "unrelated-123456".into(),
                    conversation: TARGET.into(),
                    title: "Review".into(),
                    instruction: "Check".into(),
                    cadence: 3600,
                    quota: 2,
                    source: None
                }
            )
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn matching_submission_queues_once_and_pause_cancels_pending_retests() {
    use ateam_backend_core::conversation_messaging::messaging::{
        schedule::automation::*,
        task::{HumanStatusWriteOutcome, HumanTaskStatusWrite, TaskId, TaskStatus},
    };
    use ateam_backend_core::foundation::identity::UserId;
    use ateam_backend_sqlite::conversation_messaging::messaging::task::SqliteTaskStatusWrite;
    let (_dir, path, mut db) = open_db().await;
    for q in [
        "INSERT INTO workspace_users(workspace_id,user_id,role,joined_at) VALUES('ws-1','user-1','member',1)",
        "INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('conv-1','user-1',1)",
        "INSERT INTO agents(id,name,host_id,runtime,created_at,updated_at,created_by_user_id,session_scope) VALUES ('front','front','host-1','codex',1,1,'user-1','conversation')",
        "INSERT INTO workspace_members(workspace_id,agent_id,joined_at) VALUES ('ws-1','front',1)",
        "INSERT INTO conversation_agents(conversation_id,agent_id,joined_at) VALUES('conv-1','front',1)",
        "INSERT INTO tasks(id,workspace_id,task_number,conversation_id,title,status,creator_kind,creator_user_id,created_at,board_key,assignee_agent_id) VALUES('t','ws-1',1,'conv-1','A','in_progress','user','user-1',1,'ws:ws-1','front')",
    ] {
        sqlx::query(q).execute(&mut db).await.unwrap();
    }
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1000))
        .await
        .unwrap();
    let user = UserId::parse("user-1").unwrap();
    let owner = AgentId::parse(OWNER).unwrap();
    let submit = |preview| AutomationCommand::Create {
        steps: vec![],
        cron: None,
        timezone: None,
        task_number: Some(1),
        preview,
        key: "request-key-1234".into(),
        conversation: TARGET.into(),
        title: "Review".into(),
        instruction: "Check".into(),
        cadence: 0,
        quota: 2,
        source: Some("front".into()),
    };
    assert!(
        store
            .manage(&user, &owner, submit(true))
            .await
            .unwrap()
            .is_none()
    );
    sqlx::query("INSERT INTO workspace_agent_capabilities (workspace_id, agent_id, capability) VALUES ('ws-1','agent-sched','read_tasks')").execute(&mut db).await.unwrap();
    for (len, allowed) in [(300, true), (301, false), (450, false)] {
        let mut request = submit(true);
        if let AutomationCommand::Create { instruction, .. } = &mut request {
            *instruction = "a".repeat(len)
        }
        assert_eq!(
            store
                .manage(&user, &owner, request)
                .await
                .unwrap()
                .is_some(),
            allowed
        );
    }
    let mut wrong = submit(true);
    if let AutomationCommand::Create { task_number, .. } = &mut wrong {
        *task_number = Some(2)
    }
    assert!(store.manage(&user, &owner, wrong).await.unwrap().is_none());
    assert!(
        store
            .manage(&user, &owner, submit(true))
            .await
            .unwrap()
            .unwrap()
            .rules
            .is_empty()
    );
    let id = store
        .manage(&user, &owner, submit(false))
        .await
        .unwrap()
        .unwrap()
        .rules[0]
        .id
        .clone();
    assert_eq!(count_rows(&path, OWNER).await, 0);
    let writer = SqliteTaskStatusWrite::open(&path).await.unwrap();
    let task = TaskId::parse("t").unwrap();
    for round in 0..4 {
        if round > 0 {
            writer
                .apply_human_status(&task, &user, TaskStatus::InProgress)
                .await
                .unwrap();
        }
        assert!(matches!(
            writer
                .apply_human_status(&task, &user, TaskStatus::InReview)
                .await
                .unwrap(),
            HumanStatusWriteOutcome::Applied(_)
        ));
        assert_eq!(
            writer
                .apply_human_status(&task, &user, TaskStatus::InReview)
                .await
                .unwrap(),
            HumanStatusWriteOutcome::AlreadyAtStatus
        );
        assert_eq!(
            count_rows(&path, OWNER).await,
            if round < 2 { 1 } else { 2 }
        );
        if round < 2 {
            let changed = store
                .manage(
                    &user,
                    &owner,
                    AutomationCommand::Pause {
                        id: id.clone(),
                        paused: round == 0,
                    },
                )
                .await
                .unwrap()
                .unwrap();
            assert_eq!(changed.rules[0].outcome.as_deref(), Some("cancelled"));
        }
    }
}

#[tokio::test]
async fn bot_commission_is_bounded_sealed_and_resumes_at_the_next_member() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::{
        Advancement, DueCandidate, FiredCount, ScheduleId, ScheduleStore, WakeContext,
        automation::*,
    };
    use ateam_backend_core::foundation::identity::UserId;
    use ateam_backend_sqlite::conversation_messaging::messaging::{
        MessagingStore, schedule::SqliteScheduleStore,
    };
    let (_dir, path, mut db) = open_db().await;
    for q in [
        "INSERT INTO workspace_users(workspace_id,user_id,role,joined_at) VALUES('ws-1','user-1','member',1)",
        "INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('conv-1','user-1',1)",
        "INSERT INTO agents(id,name,host_id,runtime,created_at,updated_at,created_by_user_id,session_scope) VALUES('proof','proof','host-1','codex',1,1,'user-1','conversation')",
        "INSERT INTO workspace_members(workspace_id,agent_id,joined_at) VALUES('ws-1','proof',1)",
        "INSERT INTO attachments(id,channel_id,filename,content_type,size,storage,storage_key,created_by_kind,created_by_id,created_at,content_revision)
         VALUES('artifact','conv-1','report.md','text/markdown',12,'local','k','user','user-1',1,2)",
        "INSERT INTO conversation_agents(conversation_id,agent_id,joined_at) VALUES('conv-1','proof',1)",
        "INSERT OR IGNORE INTO workspace_agent_capabilities(workspace_id,agent_id,capability) SELECT 'ws-1',a.id,c.value FROM agents a CROSS JOIN json_each('[\"read_messages\",\"send_messages\",\"read_tasks\",\"write_tasks\",\"manage_schedules\"]') c",
    ] {
        sqlx::query(q).execute(&mut db).await.unwrap();
    }
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1000))
        .await
        .unwrap();
    let user = UserId::parse("user-1").unwrap();
    let owner = AgentId::parse(OWNER).unwrap();
    let command = |preview: bool, reviewer: &str| {
        serde_json::from_value::<AutomationCommand>(serde_json::json!({
        "action":"commission","key":"test-together-1234","preview":preview,"conversation":TARGET,"reviewer":reviewer,"title":"Quarterly sources","instruction":"Write a brief","cadence":-1,"quota":1
    })).unwrap()
    };
    assert!(
        store
            .manage(&user, &owner, command(true, OWNER))
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .manage(&user, &owner, command(true, "proof"))
            .await
            .unwrap()
            .is_some()
    );
    assert_eq!(count_rows(&path, OWNER).await, 0);
    for _ in 0..2 {
        assert!(
            store
                .manage(&user, &owner, command(false, "proof"))
                .await
                .unwrap()
                .is_some()
        );
    }
    assert_eq!(count_rows(&path, OWNER).await, 1);
    let scheduler = SqliteScheduleStore::open_with_clock(&path, FixedClock(90_000))
        .await
        .unwrap();
    let (id, at): (String, i64) =
        sqlx::query_as("SELECT id,next_fire_at FROM schedules WHERE owner_agent_id=?")
            .bind(OWNER)
            .fetch_one(&mut db)
            .await
            .unwrap();
    let first = scheduler
        .claim(&DueCandidate {
            id: ScheduleId::parse(id).unwrap(),
            expected_fired_count: FiredCount::new(0).unwrap(),
            expected_next_fire_at: at,
        })
        .await
        .unwrap()
        .unwrap();
    let writer = MessagingStore::open(&path)
        .await
        .unwrap()
        .schedule_wake_write();
    let ctx = || WakeContext {
        claimed: &first,
        actual_fire_at: at,
        advancement: &Advancement::Terminal { missed_count: 0 },
    };
    writer.write(ctx()).await.unwrap();
    assert!(writer.write(ctx()).await.is_err());
    let inbox: Vec<String> = sqlx::query_scalar("SELECT agent_id FROM conversation_inboxes")
        .fetch_all(&mut db)
        .await
        .unwrap();
    assert_eq!(inbox, [OWNER]);
    let list = store
        .manage(&user, &owner, AutomationCommand::List)
        .await
        .unwrap()
        .unwrap();
    let data = serde_json::to_value(list).unwrap();
    assert_eq!(data["runs"][0]["phase"], "working");
    assert_eq!(data["runs"][0]["attempts"][0]["number"], 1);
    let created = data["runs"][0]["at"].as_i64().unwrap();
    let later = SqliteScheduleCreate::open_with_clock(&path, FixedClock(created + 120_000))
        .await
        .unwrap();
    assert_eq!(
        later
            .manage(&user, &owner, AutomationCommand::List)
            .await
            .unwrap()
            .unwrap()
            .runs[0]
            .phase,
        "working",
        "queued for the project folder is not stalled"
    );
    sqlx::query("UPDATE conversation_inboxes SET delivered_at=?")
        .bind(created + 20_000)
        .execute(&mut db)
        .await
        .unwrap();
    assert_eq!(
        later
            .manage(&user, &owner, AutomationCommand::List)
            .await
            .unwrap()
            .unwrap()
            .runs[0]
            .phase,
        "recovery",
        "idle after delivery is stalled"
    );
    use ateam_backend_core::conversation_messaging::messaging::{
        task::{AgentEventNames, TaskClaimWrite, TaskId},
        *,
    };
    use ateam_backend_sqlite::conversation_messaging::messaging::task::SqliteTaskClaimWrite;
    struct NoMentions;
    impl ReferencePositions for NoMentions {
        fn autolink_spans(&self, _: &MessageContent) -> Vec<std::ops::Range<usize>> {
            vec![]
        }
    }
    impl DirectLineAuthority for NoMentions {
        async fn direct_lines(
            &self,
            _: &UserId,
            _: &AddressedPrincipals,
        ) -> Result<Vec<AgentId>, ateam_backend_core::foundation::persistence::PersistenceFailure>
        {
            Ok(vec![])
        }
    }
    // A pause stops later triggers only. Keep it in effect across work,
    // verification, a requested revision, and final approval.
    let paused = store
        .manage(
            &user,
            &owner,
            AutomationCommand::Pause {
                id: data["runs"][0]["rule"].as_str().unwrap().to_owned(),
                paused: true,
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert!(paused.rules[0].paused);
    assert_eq!(paused.runs[0].phase, "working");
    let root = data["runs"][0]["id"].as_str().unwrap();
    let claim = SqliteTaskClaimWrite::open(&path).await.unwrap();
    for (idx, executor, report) in [
        (0, OWNER, "Report v1, source A"),
        (1, "proof", "Verified source A"),
        (2, OWNER, "Report v2, source B"),
        (3, "proof", "Verified source B"),
    ] {
        let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(120_000))
            .await
            .unwrap();
        let view = store
            .manage(&user, &owner, AutomationCommand::List)
            .await
            .unwrap()
            .unwrap();
        let attempt = &view.runs[0].attempts[idx];
        assert_eq!(attempt.agent, executor);
        let agent = AgentId::parse(executor).unwrap();
        let task = TaskId::parse(&attempt.task).unwrap();
        claim
            .agent_claim(&task, &agent, &AgentEventNames::new(executor, executor))
            .await
            .unwrap();
        // Deliveries have already reached the runtime by the time it sends.
        sqlx::query("UPDATE conversation_inboxes SET delivered_at=10000 WHERE agent_id=?")
            .bind(executor)
            .execute(&mut db)
            .await
            .unwrap();
        let msg = SendMessage::prepare(
            SendMessageDraft {
                source_conversation: ConversationId::parse(TARGET).unwrap(),
                target_conversation: ConversationId::parse(TARGET).unwrap(),
                actor: SendActor::Agent(agent),
                content: MessageContent::parse(report).unwrap(),
                destination: SendDestination::Thread(ThreadRootId::parse(root).unwrap()),
                attachment_refs: if idx % 2 == 0 {
                    vec![attachments::AttachmentRef {
                        id: AttachmentId::parse("artifact").unwrap(),
                        label: None,
                    }]
                } else {
                    vec![]
                },
                freshness_bypass: false,
            },
            &NoMentions,
            &NoMentions,
        )
        .await
        .unwrap()
        .with_task_report(Some(task));
        let product = MessagingStore::open(&path).await.unwrap();
        product.send_message(msg).await.unwrap();
        use ateam_backend_core::conversation_messaging::messaging::task::{
            TaskStatus, TaskStatusWrite,
        };
        use ateam_backend_sqlite::conversation_messaging::messaging::task::SqliteTaskStatusWrite;
        let status_writer = SqliteTaskStatusWrite::open(&path).await.unwrap();
        status_writer
            .apply_agent_status(
                &TaskId::parse(&attempt.task).unwrap(),
                &AgentId::parse(executor).unwrap(),
                &AgentEventNames::new(executor, executor),
                TaskStatus::Done,
            )
            .await
            .unwrap();
        let turns: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM conversation_inboxes WHERE delivery_kind='turn'",
        )
        .fetch_one(&mut db)
        .await
        .unwrap();
        assert_eq!(
            turns,
            idx as i64 + 1,
            "reports cannot wake thread followers"
        );
        let view = store
            .manage(&user, &owner, AutomationCommand::List)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(view.runs[0].attempts[idx].report.as_deref(), Some(report));
        if idx < 3 {
            if idx == 1 {
                let run = &view.runs[0];
                assert_eq!(run.phase, "review");
                assert!(run.evidence.is_some());
                sqlx::query("UPDATE attachments SET content_revision=3 WHERE id='artifact'")
                    .execute(&mut db)
                    .await
                    .unwrap();
                let refreshed = store
                    .manage(&user, &owner, AutomationCommand::List)
                    .await
                    .unwrap()
                    .unwrap();
                let run = &refreshed.runs[0];
                assert!(run.evidence.is_none());
                let next = store
                    .manage(
                        &user,
                        &owner,
                        AutomationCommand::Resolve {
                            id: run.id.clone(),
                            revision: run.revision,
                            evidence: run.evidence.clone(),
                            choice: BotChoice::Return,
                            note: Some("private unique feedback".to_owned()),
                            worker: None,
                        },
                    )
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(next.runs[0].phase, "queued");
                sqlx::query("UPDATE attachments SET content_revision=2 WHERE id='artifact'")
                    .execute(&mut db)
                    .await
                    .unwrap();
            } else {
                assert_eq!(view.runs[0].phase, "queued");
            }
            let (id, at): (String, i64) = sqlx::query_as(
                "SELECT s.id,s.next_fire_at FROM schedules s JOIN bot_runs b ON s.id=b.pending WHERE b.id=?",
            )
            .bind(root)
            .fetch_one(&mut db)
            .await
            .unwrap();
            let second = scheduler
                .claim(&DueCandidate {
                    id: ScheduleId::parse(id).unwrap(),
                    expected_fired_count: FiredCount::new(0).unwrap(),
                    expected_next_fire_at: at,
                })
                .await
                .unwrap()
                .unwrap();
            writer
                .write(WakeContext {
                    claimed: &second,
                    actual_fire_at: at,
                    advancement: &Advancement::Terminal { missed_count: 0 },
                })
                .await
                .unwrap();
        } else {
            let run = &view.runs[0];
            assert_eq!(run.phase, "review");
            assert!(run.evidence.is_some());
            use ateam_backend_core::{
                foundation::identity::WorkspaceId,
                identity_access::project_work::{ProjectWorkStore, deliveries::DeliveryQuery},
            };
            let project = WorkspaceId::parse("ws-1").unwrap();
            let history = product.projects();
            let query = || DeliveryQuery {
                run_id: Some(run.id.clone()),
                ..Default::default()
            };
            let page = history
                .deliveries(&user, &project, query(), 120_000)
                .await
                .unwrap();
            assert_eq!(page.total, 1);
            let group = &page.items[0];
            assert_eq!(group.kind, "bot");
            assert_eq!(group.source_text.as_deref(), Some("Write a brief"));
            assert_eq!(group.thread_root_id.as_deref(), Some(root));
            assert_eq!(group.tasks.len(), 4);
            assert!(group.tasks.iter().all(|task| task.review_of.is_none()));
            assert_eq!(group.reports.len(), 4);
            assert_eq!(group.reports[3].text, "Verified source B");
            assert!(
                !serde_json::to_string(group)
                    .unwrap()
                    .contains("private unique feedback")
            );
            let attachment = &group.reports[0].attachments[0];
            assert_eq!(attachment.revision, 2);
            assert!(attachment.available);
            assert_eq!(group.reports[0].stage.as_deref(), Some("work"));
            assert_eq!(group.reports[1].stage.as_deref(), Some("verify"));
            assert_eq!(group.reports[1].text, "Verified source A");
            let bot = group.bot.as_ref().unwrap();
            assert_eq!(bot.owner, OWNER);
            assert!(bot.paused);
            assert!(bot.can_resolve);
            assert_eq!(bot.phase, "review");
            assert_eq!(bot.evidence, run.evidence);
            assert_eq!(bot.revision, run.revision);
            assert_eq!(bot.rule, run.rule);
            let reports = group
                .reports
                .iter()
                .map(|r| r.message_id.clone())
                .collect::<Vec<_>>();
            for stmt in [
                "INSERT INTO users(id,name,display_name,created_at,updated_at) VALUES('witness','witness','Observer',1,1)",
                "INSERT INTO workspace_users VALUES('ws-1','witness',1,'member')",
                "INSERT INTO conversation_users VALUES('conv-1','witness',1)",
            ] {
                sqlx::query(stmt).execute(&mut db).await.unwrap();
            }
            let other = UserId::parse("witness").unwrap();
            let observer = history
                .deliveries(&other, &project, query(), 120_000)
                .await
                .unwrap();
            let restricted = observer.items[0].bot.as_ref().unwrap();
            assert!(!restricted.can_resolve);
            assert!(restricted.evidence.is_none());
            let accept = |revision| AutomationCommand::Resolve {
                id: run.id.clone(),
                revision,
                evidence: run.evidence.clone(),
                choice: BotChoice::Accept,
                note: None,
                worker: None,
            };
            assert!(
                store
                    .manage(&user, &owner, accept(1))
                    .await
                    .unwrap()
                    .is_none()
            );
            sqlx::query("UPDATE attachments SET content_revision=3,size=50 WHERE id='artifact'")
                .execute(&mut db)
                .await
                .unwrap();
            assert!(
                store
                    .manage(&user, &owner, accept(run.revision))
                    .await
                    .unwrap()
                    .is_none()
            );
            let changed = history
                .deliveries(&user, &project, query(), 120_000)
                .await
                .unwrap();
            let attachment = &changed.items[0].reports[0].attachments[0];
            assert_eq!(attachment.revision, 2);
            assert_eq!(attachment.size, 12);
            assert!(!attachment.available);
            assert!(changed.items[0].bot.as_ref().unwrap().evidence.is_none());
            let refreshed = store
                .manage(&user, &owner, AutomationCommand::List)
                .await
                .unwrap()
                .unwrap();
            let latest = &refreshed.runs[0];
            assert_eq!(latest.phase, "review");
            assert!(latest.evidence.is_none());
            assert!(
                store
                    .manage(
                        &user,
                        &owner,
                        AutomationCommand::Resolve {
                            id: latest.id.clone(),
                            revision: latest.revision,
                            evidence: latest.evidence.clone(),
                            choice: BotChoice::Accept,
                            note: None,
                            worker: None,
                        }
                    )
                    .await
                    .unwrap()
                    .is_none()
            );
            sqlx::query("UPDATE attachments SET content_revision=2,size=12 WHERE id='artifact'")
                .execute(&mut db)
                .await
                .unwrap();
            sqlx::query("UPDATE tasks SET status='in_progress' WHERE task_number=3")
                .execute(&mut db)
                .await
                .unwrap();
            assert!(
                store
                    .manage(&user, &owner, accept(run.revision))
                    .await
                    .unwrap()
                    .is_none(),
                "A withdrawn producer report cannot be approved"
            );
            sqlx::query("UPDATE tasks SET status='done' WHERE task_number=3")
                .execute(&mut db)
                .await
                .unwrap();
            assert_eq!(
                store
                    .manage(&user, &owner, accept(run.revision))
                    .await
                    .unwrap()
                    .unwrap()
                    .runs[0]
                    .phase,
                "accepted"
            );
            assert!(
                store
                    .manage(&user, &owner, accept(run.revision))
                    .await
                    .unwrap()
                    .is_none()
            );
            let accepted = history
                .deliveries(
                    &user,
                    &project,
                    DeliveryQuery {
                        task_id: Some(run.attempts[1].task.clone()),
                        ..Default::default()
                    },
                    21 * 86_400_000,
                )
                .await
                .unwrap();
            let group = &accepted.items[0];
            assert_eq!(group.tasks.len(), 4);
            assert_eq!(group.receipts.len(), 2);
            assert_eq!(group.receipts[0].kind, "returned");
            assert_eq!(group.receipts[0].report_message_ids, reports[..2]);
            let receipt = &group.receipts[1];
            assert_eq!(receipt.kind, "accepted");
            assert_eq!(receipt.revision, Some(run.revision));
            assert_eq!(receipt.report_message_ids, reports[2..]);
            let message: (String, String, String) =
                sqlx::query_as("SELECT thread_root_id,from_kind,metadata FROM messages WHERE id=?")
                    .bind(receipt.message_id.as_deref().unwrap())
                    .fetch_one(&mut db)
                    .await
                    .unwrap();
            assert_eq!(message.0, root);
            assert_eq!(message.1, "system");
            assert!(!message.2.contains(run.evidence.as_deref().unwrap()));
            let turns: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM conversation_inboxes WHERE delivery_kind='turn'",
            )
            .fetch_one(&mut db)
            .await
            .unwrap();
            assert_eq!(turns, 4);

            // Rule deletion (including an agent cascade) must not split
            // history into four tasks or leave a stale management grant.
            sqlx::query("DELETE FROM delivery_rules WHERE id=?")
                .bind(&run.rule)
                .execute(&mut db)
                .await
                .unwrap();
            let archived = history
                .deliveries(&user, &project, query(), 21 * 86_400_000)
                .await
                .unwrap();
            assert_eq!(archived.total, 1);
            let group = &archived.items[0];
            assert!(group.bot.is_none());
            assert_eq!(group.tasks.len(), 4);
            assert_eq!(group.reports[3].stage.as_deref(), Some("verify"));
            assert_eq!(group.receipts[1].report_message_ids, reports[2..]);
        }
    }

    // Simulate the pause race after the task has reached a runtime but before claim.
    let request=serde_json::from_value::<AutomationCommand>(serde_json::json!({
       "action":"commission","key":"pause-at-claim-456","preview":false,"conversation":TARGET,"reviewer":"proof","title":"Wait for owner","instruction":"Check sources","cadence":-1,"quota":1
    })).unwrap();
    let scheduled = store.manage(&user, &owner, request).await.unwrap().unwrap();
    let rule = scheduled
        .rules
        .iter()
        .find(|r| r.title == "Wait for owner")
        .unwrap();
    // Before a run starts, the same switch must suppress its future wake.
    for paused in [true, false] {
        store
            .manage(
                &user,
                &owner,
                AutomationCommand::Pause {
                    id: rule.id.clone(),
                    paused,
                },
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            scheduler.next_pending_fire_at().await.unwrap(),
            if paused { None } else { rule.next_at }
        );
    }
    let wake = scheduler
        .claim(&DueCandidate {
            id: ScheduleId::parse(rule.schedule_id.as_deref().unwrap()).unwrap(),
            expected_fired_count: FiredCount::new(0).unwrap(),
            expected_next_fire_at: rule.next_at.unwrap(),
        })
        .await
        .unwrap()
        .unwrap();
    writer
        .write(WakeContext {
            claimed: &wake,
            actual_fire_at: rule.next_at.unwrap(),
            advancement: &Advancement::Terminal { missed_count: 0 },
        })
        .await
        .unwrap();
    let before = store
        .manage(&user, &owner, AutomationCommand::List)
        .await
        .unwrap()
        .unwrap();
    let queued = before.runs.iter().find(|run| run.rule == rule.id).unwrap();
    let task = TaskId::parse(&queued.attempts[0].task).unwrap();
    sqlx::query("UPDATE conversation_inboxes SET delivered_at=999999 WHERE agent_id=?")
        .bind(OWNER)
        .execute(&mut db)
        .await
        .unwrap();
    store
        .manage(
            &user,
            &owner,
            AutomationCommand::Pause {
                id: rule.id.clone(),
                paused: true,
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        claim
            .agent_claim(&task, &owner, &AgentEventNames::new(OWNER, OWNER))
            .await
            .unwrap(),
        ateam_backend_core::conversation_messaging::messaging::task::AgentClaimOutcome::Claimed { .. }
    ));
    // Only an explicit stop can terminate the in-flight task.
    let next = store
        .manage(
            &user,
            &owner,
            AutomationCommand::Resolve {
                id: queued.id.clone(),
                revision: queued.revision,
                choice: BotChoice::Stop,
                worker: None,
                note: None,
                evidence: None,
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        next.runs
            .iter()
            .find(|run| run.rule == rule.id)
            .unwrap()
            .phase,
        "stopped"
    );
    assert!(matches!(
        claim
            .agent_claim(&task, &owner, &AgentEventNames::new(OWNER, OWNER))
            .await
            .unwrap(),
        ateam_backend_core::conversation_messaging::messaging::task::AgentClaimOutcome::TaskClosed
    ));
    let private_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM schedules WHERE message LIKE '%private unique feedback%'",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(private_count, 0);
    let leaked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM messages WHERE content LIKE '%private unique feedback%' OR metadata LIKE '%private unique feedback%'",
    ).fetch_one(&mut db).await.unwrap();
    assert_eq!(leaked, 0);
    assert!(next.receipt.is_some());
}

#[tokio::test]
async fn scheduled_steps_are_idempotent_and_join_across_repeated_owners() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::{
        Advancement, DueCandidate, FiredCount, ScheduleId, ScheduleStore, WakeContext,
        automation::*,
    };
    use ateam_backend_core::foundation::identity::UserId;
    use ateam_backend_sqlite::conversation_messaging::messaging::{
        MessagingStore, schedule::SqliteScheduleStore,
    };
    let (_dir, path, mut db) = open_db().await;
    for q in [
        "INSERT INTO workspace_users(workspace_id,user_id,role,joined_at) VALUES('ws-1','user-1','member',1)",
        "INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('conv-1','user-1',1)",
        "INSERT INTO agents(id,name,host_id,runtime,created_at,updated_at,created_by_user_id,session_scope) VALUES('proof','proof','host-1','codex',1,1,'user-1','conversation')",
        "INSERT INTO workspace_members(workspace_id,agent_id,joined_at) VALUES('ws-1','proof',1)",
        "INSERT INTO attachments(id,channel_id,filename,content_type,size,storage,storage_key,created_by_kind,created_by_id,created_at,content_revision)
         VALUES('artifact','conv-1','report.md','text/markdown',12,'local','k','user','user-1',1,2)",
        "INSERT INTO conversation_agents(conversation_id,agent_id,joined_at) VALUES('conv-1','proof',1)",
        "INSERT OR IGNORE INTO workspace_agent_capabilities(workspace_id,agent_id,capability) SELECT 'ws-1',a.id,c.value FROM agents a CROSS JOIN json_each('[\"read_messages\",\"send_messages\",\"read_tasks\",\"write_tasks\",\"manage_schedules\"]') c",
    ] {
        sqlx::query(q).execute(&mut db).await.unwrap();
    }
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1000))
        .await
        .unwrap();
    let user = UserId::parse("user-1").unwrap();
    let owner = AgentId::parse(OWNER).unwrap();

    let plan = |review: &str, dependency: &str| {
        serde_json::from_value::<AutomationCommand>(serde_json::json!({
            "action":"create","key":"multiple-steps-1234","preview":false,"conversation":TARGET,
            "title":"Review a change","instruction":"Verify the change","cadence":3600,"quota":2,
            "steps":[
                {"step_id":"work","agent_id":OWNER,"title":"Initial work"},
                {"step_id":"check","agent_id":review,"title":"Independent review","depends_on":["work"],"independent_review":true},
                {"step_id":"merge","agent_id":OWNER,"title":"Summary","depends_on":["work",dependency]}
            ]
        })).unwrap()
    };
    for invalid in [
        plan(OWNER, "check"),
        plan("proof", "merge"),
        plan("proof", "missing"),
    ] {
        assert!(
            store
                .manage(&user, &owner, invalid)
                .await
                .unwrap()
                .is_none()
        );
    }
    for _ in 0..2 {
        let result = store
            .manage(&user, &owner, plan("proof", "check"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result.rules.len(), 1);
    }
    assert_eq!(count_rows(&path, OWNER).await, 1);
    let scheduler = SqliteScheduleStore::open_with_clock(&path, FixedClock(4_000_000))
        .await
        .unwrap();
    let (id, at): (String, i64) =
        sqlx::query_as("SELECT id,next_fire_at FROM schedules WHERE owner_agent_id=?")
            .bind(OWNER)
            .fetch_one(&mut db)
            .await
            .unwrap();
    let first = scheduler
        .claim(&DueCandidate {
            id: ScheduleId::parse(id).unwrap(),
            expected_fired_count: FiredCount::new(0).unwrap(),
            expected_next_fire_at: at,
        })
        .await
        .unwrap()
        .unwrap();
    let writer = MessagingStore::open(&path)
        .await
        .unwrap()
        .schedule_wake_write();
    let ctx = || WakeContext {
        claimed: &first,
        actual_fire_at: at,
        advancement: &Advancement::Terminal { missed_count: 0 },
    };

    sqlx::query("DELETE FROM conversation_agents WHERE agent_id='proof'")
        .execute(&mut db)
        .await
        .unwrap();
    assert!(writer.write(ctx()).await.is_err());
    sqlx::query("INSERT INTO conversation_agents(conversation_id,agent_id,joined_at) VALUES('conv-1','proof',1)").execute(&mut db).await.unwrap();
    let wake = writer.write(ctx()).await.unwrap();
    assert_eq!(wake.assignments.len(), 3);
    assert_eq!(
        wake.assignments
            .iter()
            .filter(|(_, _, agent)| agent.is_some())
            .count(),
        1
    );
    assert!(writer.write(ctx()).await.is_err());
    let counts:(i64,i64,i64,i64)=sqlx::query_as("SELECT (SELECT count(*) FROM tasks),(SELECT count(*) FROM task_handoffs),(SELECT count(*) FROM conversation_inboxes),(SELECT count(*) FROM automation_firings)").fetch_one(&mut db).await.unwrap();
    assert_eq!(counts, (3, 3, 1, 1));
    let result = store
        .manage(&user, &owner, AutomationCommand::List)
        .await
        .unwrap()
        .unwrap();
    let firing=&result.rules[0].history[0];
    assert_eq!(firing.total, 3);
    assert_eq!(firing.failed,0);
    assert!(firing.delivered+firing.pending>0);
    assert_eq!(result.rules[0].history[0].message, wake.message_id.as_str());
}

#[tokio::test]
async fn direct_automation_requires_only_its_live_pair_and_rechecks_ownership() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::{
        Advancement, DueCandidate, FiredCount, ScheduleId, ScheduleStore, WakeContext,
        automation::*,
    };
    use ateam_backend_core::foundation::identity::UserId;
    use ateam_backend_sqlite::conversation_messaging::messaging::{
        MessagingStore, schedule::SqliteScheduleStore,
    };
    let (_dir, path, mut db) = open_db().await;
    sqlx::query("INSERT INTO conversations (id,placement_kind,roster_policy,title,endpoint_a_kind,endpoint_a_id,endpoint_b_kind,endpoint_b_id,status,created_at,updated_at)
      VALUES('dm1','direct_pair','fixed','Agent','agent',?,'human','user-1','active',1,1)").bind(OWNER).execute(&mut db).await.unwrap();
    sqlx::query("DELETE FROM workspace_agent_capabilities")
        .execute(&mut db)
        .await
        .unwrap();
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1000))
        .await
        .unwrap();
    let owner = AgentId::parse(OWNER).unwrap();
    let user = UserId::parse("user-1").unwrap();
    let command = |preview| {
        serde_json::from_value::<AutomationCommand>(serde_json::json!({
        "action":"create","key":"personal-steps-1234","preview":preview,"conversation":"dm1",
        "title":"My day","instruction":"My priorities","cadence":86400,"quota":2,"cron":"0 9 * * 1-5","timezone":"Asia/Shanghai"
    })).unwrap()
    };
    assert!(
        store
            .manage(&UserId::parse("stranger").unwrap(), &owner, command(false))
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .manage(&user, &owner, command(true))
            .await
            .unwrap()
            .unwrap()
            .next
            .is_some()
    );
    assert_eq!(count_rows(&path, OWNER).await, 0);
    let result = store
        .manage(&user, &owner, command(false))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result.rules[0].workspace, "");
    assert_eq!(result.rules[0].cron.as_deref(), Some("0 9 * * 1-5"));
    let scheduler = SqliteScheduleStore::open_with_clock(&path, FixedClock(3_600_000))
        .await
        .unwrap();
    let (id, at): (String, i64) =
        sqlx::query_as("SELECT id,next_fire_at FROM schedules WHERE owner_agent_id=?")
            .bind(OWNER)
            .fetch_one(&mut db)
            .await
            .unwrap();
    let first = scheduler
        .claim(&DueCandidate {
            id: ScheduleId::parse(id).unwrap(),
            expected_fired_count: FiredCount::new(0).unwrap(),
            expected_next_fire_at: at,
        })
        .await
        .unwrap()
        .unwrap();
    let writer = MessagingStore::open(&path)
        .await
        .unwrap()
        .schedule_wake_write();
    let ctx = || WakeContext {
        claimed: &first,
        actual_fire_at: at,
        advancement: &Advancement::Terminal { missed_count: 0 },
    };

    sqlx::query("UPDATE conversations SET closed_at=2 WHERE id='dm1'")
        .execute(&mut db)
        .await
        .unwrap();
    assert!(writer.write(ctx()).await.is_err());
    assert!(
        store
            .manage(&user, &owner, AutomationCommand::List)
            .await
            .unwrap()
            .unwrap()
            .rules
            .is_empty()
    );
    sqlx::query("UPDATE conversations SET closed_at=NULL WHERE id='dm1'")
        .execute(&mut db)
        .await
        .unwrap();
    let wake = writer.write(ctx()).await.unwrap();
    assert!(wake.assignments.is_empty());
    assert!(writer.write(ctx()).await.is_err());
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM conversation_inboxes WHERE conversation_id='dm1'")
            .fetch_one(&mut db)
            .await
            .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn attention_includes_questions_and_unsent_notices_without_duplicating_board_reviews() {
    use ateam_backend_core::conversation_messaging::messaging::schedule::automation::*;
    use ateam_backend_core::foundation::identity::UserId;
    let (_dir, path, mut db) = open_db().await;
    for statement in [
        "INSERT INTO workspace_users(workspace_id,user_id,role,joined_at) VALUES('ws-1','user-1','member',1)",
        "INSERT INTO conversation_users(conversation_id,user_id,joined_at) VALUES('conv-1','user-1',1)",
        "INSERT INTO tasks(id,workspace_id,task_number,conversation_id,title,status,creator_kind,creator_user_id,created_at,board_key,assignee_agent_id)
         VALUES ('submitted','ws-1',1,'conv-1','Submitted','in_review','user','user-1',1,'ws:ws-1','agent-sched'),
                ('returned','ws-1',2,'conv-1','Returned','in_progress','user','user-1',2,'ws:ws-1','agent-sched')",
        "INSERT INTO messages(id,conversation_id,from_kind,from_agent_id,content,seq,created_at)
         VALUES ('ask','conv-1','agent','agent-sched','Question',1,1),
                ('event','conv-1','system',NULL,'Return',2,2)",
        "INSERT INTO message_options(message_id,mode,items) VALUES('ask','single','[]')",
        "INSERT INTO review_notices(id,user_id,task_id,agent_id,event_id,body,created_at)
         VALUES ('retry','user-1','returned','agent-sched','event','Please revise',3)",
    ] {
        sqlx::query(statement).execute(&mut db).await.unwrap();
    }
    let store = SqliteScheduleCreate::open_with_clock(&path, FixedClock(1000))
        .await
        .unwrap();
    let result = store
        .manage(
            &UserId::parse("user-1").unwrap(),
            &AgentId::parse(OWNER).unwrap(),
            AutomationCommand::List,
        )
        .await
        .unwrap()
        .unwrap();
    let reminders: Vec<_> = result
        .attention
        .iter()
        .map(|item| (item.kind.as_str(), item.object.as_str()))
        .collect();
    assert_eq!(reminders, [("notice", "returned"), ("question", "ask")]);
}
