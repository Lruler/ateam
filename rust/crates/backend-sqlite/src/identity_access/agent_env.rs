//! SQLite adapter for per-agent custom environment variables (`agent_env_vars`).

use silverhand_backend_core::{
    foundation::{identity::AgentId, persistence::PersistenceFailure},
    identity_access::agent_env::{AgentEnvStore, AgentEnvVar, AgentEnvWriteOutcome},
};

const ROOT_WRITE_BEGIN: &str = "BEGIN IMMEDIATE";

#[derive(Clone)]
pub struct SqliteAgentEnvStore {
    pool: crate::foundation::database::SqliteDatabase,
}

impl SqliteAgentEnvStore {
    pub fn from_pool(pool: impl Into<crate::foundation::database::SqliteDatabase>) -> Self {
        Self { pool: pool.into() }
    }
}

pub(crate) async fn read_agent_env_on_conn(
    conn: &mut sqlx::sqlite::SqliteConnection,
    agent: &AgentId,
) -> Result<Vec<AgentEnvVar>, PersistenceFailure> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT name, value FROM agent_env_vars WHERE agent_id = ? ORDER BY position",
    )
    .bind(agent.as_str())
    .fetch_all(conn)
    .await
    .map_err(PersistenceFailure::from_source)?;
    Ok(rows
        .into_iter()
        .map(|(name, value)| AgentEnvVar { name, value })
        .collect())
}

impl AgentEnvStore for SqliteAgentEnvStore {
    async fn read_agent_env(
        &self,
        agent: &AgentId,
    ) -> Result<Vec<AgentEnvVar>, PersistenceFailure> {
        let mut conn = self
            .pool
            .acquire()
            .await
            .map_err(PersistenceFailure::from_source)?;
        read_agent_env_on_conn(&mut conn, agent).await
    }

    async fn replace_agent_env(
        &self,
        agent: &AgentId,
        vars: &[AgentEnvVar],
    ) -> Result<AgentEnvWriteOutcome, PersistenceFailure> {
        let mut tx = self
            .pool
            .begin_with(ROOT_WRITE_BEGIN)
            .await
            .map_err(PersistenceFailure::from_source)?;
        let exists: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM agents WHERE id = ? AND materialization_status = 'active'",
        )
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(PersistenceFailure::from_source)?;
        if exists.is_none() {
            return Ok(AgentEnvWriteOutcome::NoSuchAgent);
        }

        sqlx::query("DELETE FROM agent_env_vars WHERE agent_id = ?")
            .bind(agent.as_str())
            .execute(&mut *tx)
            .await
            .map_err(PersistenceFailure::from_source)?;

        for (index, var) in vars.iter().enumerate() {
            sqlx::query(
                "INSERT INTO agent_env_vars (agent_id, position, name, value)
                 VALUES (?, ?, ?, ?)",
            )
            .bind(agent.as_str())
            .bind(index as i64)
            .bind(&var.name)
            .bind(&var.value)
            .execute(&mut *tx)
            .await
            .map_err(PersistenceFailure::from_source)?;
        }

        tx.commit().await.map_err(PersistenceFailure::from_source)?;
        Ok(AgentEnvWriteOutcome::Replaced(vars.to_vec()))
    }
}
