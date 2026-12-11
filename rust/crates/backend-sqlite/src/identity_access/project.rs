use crate::conversation_messaging::messaging::MessagingStore;
use silverhand_backend_core::{
    foundation::{
        identity::{UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
    identity_access::{
        access::{WorkspaceRole, role_governs_workspace},
        project::{
            ProjectBrief, ProjectError, ProjectOverview, ProjectStageChange, ProjectStore,
            ProjectSummary,
        },
        workspace_creation::WorkspaceProvisionClock,
    },
};
use sqlx::{Row, SqliteConnection};

#[derive(Clone)]
pub struct SqliteProjects {
    pub(super) pool: crate::foundation::database::SqliteDatabase,
}

impl SqliteProjects {
    pub fn from_pool(pool: impl Into<crate::foundation::database::SqliteDatabase>) -> Self {
        Self { pool: pool.into() }
    }
}

impl<E> MessagingStore<E> {
    pub fn projects(&self) -> SqliteProjects {
        SqliteProjects::from_pool(self.pool().clone())
    }
}

fn failure(e: impl std::error::Error + Send + Sync + 'static) -> PersistenceFailure {
    PersistenceFailure::from_source(e)
}

/// Called inside the same write transaction as workspace creation or the revision check.
pub(super) async fn save_brief(
    conn: &mut SqliteConnection,
    workspace: &WorkspaceId,
    viewer: &UserId,
    brief: &ProjectBrief,
    revision: i64,
    stage_changed: bool,
    now: i64,
) -> Result<(), PersistenceFailure> {
    let body = serde_json::to_string(brief).map_err(failure)?;
    sqlx::query("INSERT INTO workspace_project_briefs(workspace_id,revision,brief_json) VALUES(?,?,?)
                 ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision,brief_json=excluded.brief_json")
        .bind(workspace.as_str()).bind(revision).bind(&body).execute(&mut *conn).await.map_err(failure)?;
    sqlx::query("UPDATE workspaces SET updated_at=max(updated_at,?) WHERE id=?")
        .bind(now)
        .bind(workspace.as_str())
        .execute(&mut *conn)
        .await
        .map_err(failure)?;
    if stage_changed && brief.stage.is_some() {
        sqlx::query("INSERT INTO workspace_project_stages(workspace_id,revision,stage,changed_at,changed_by)
                     VALUES(?,?,json_extract(?,'$.stage'),?,?)")
            .bind(workspace.as_str()).bind(revision).bind(&body).bind(now).bind(viewer.as_str())
            .execute(&mut *conn).await.map_err(failure)?;
    }
    Ok(())
}

struct VisibleProject {
    brief: ProjectBrief,
    revision: i64,
    governs: bool,
    name: String,
    created_at: i64,
    archived_at: Option<i64>,
}

async fn visible(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    id: &WorkspaceId,
) -> Result<VisibleProject, ProjectError> {
    // The same membership and regular-workspace boundary guards reads and locked writes.
    let row = sqlx::query(
        "SELECT w.name,w.created_at,w.description,w.archived_at,u.role,p.brief_json,p.revision
        FROM workspaces w JOIN workspace_users u ON u.workspace_id=w.id AND u.user_id=?
        LEFT JOIN workspace_project_briefs p ON p.workspace_id=w.id
        WHERE w.id=? AND w.owner_agent_id IS NULL",
    )
    .bind(viewer.as_str())
    .bind(id.as_str())
    .fetch_optional(&mut *conn)
    .await
    .map_err(failure)?
    .ok_or(ProjectError::NotFound)?;
    let brief = match row.get::<Option<String>, _>("brief_json") {
        Some(body) => serde_json::from_str(&body).map_err(failure)?,
        None => ProjectBrief {
            goal: row
                .get::<Option<String>, _>("description")
                .unwrap_or_default(),
            ..Default::default()
        },
    };
    Ok(VisibleProject {
        brief,
        revision: row.get::<Option<i64>, _>("revision").unwrap_or(0),
        governs: role_governs_workspace(WorkspaceRole::parse(row.get("role"))),
        name: row.get("name"),
        created_at: row.get("created_at"),
        archived_at: row.get("archived_at"),
    })
}

async fn overview(
    conn: &mut SqliteConnection,
    id: &WorkspaceId,
    project: VisibleProject,
) -> Result<ProjectOverview, ProjectError> {
    let rows = sqlx::query(
        "SELECT s.revision,s.stage,s.changed_at,coalesce(nullif(u.display_name,''),u.name) AS actor
        FROM workspace_project_stages s LEFT JOIN users u ON s.changed_by=u.id
        WHERE s.workspace_id=? ORDER BY s.revision DESC LIMIT 50",
    )
    .bind(id.as_str())
    .fetch_all(&mut *conn)
    .await
    .map_err(failure)?;
    let mut history = Vec::with_capacity(rows.len());
    for row in rows {
        history.push(ProjectStageChange {
            revision: row.get("revision"),
            stage: serde_json::from_value(serde_json::Value::String(row.get("stage")))
                .map_err(failure)?,
            changed_at: row.get("changed_at"),
            changed_by: row.get("actor"),
        });
    }
    // Older desktop clients require a stage on the wire. Supply their display
    // default only in the response; an unstructured project stores no stage or history.
    let mut brief = project.brief;
    brief.stage.get_or_insert_with(Default::default);
    Ok(ProjectOverview {
        brief,
        revision: project.revision,
        can_edit: project.governs && project.archived_at.is_none(),
        name: project.name,
        created_at: project.created_at,
        archived_at: project.archived_at,
        history,
    })
}

impl ProjectStore for SqliteProjects {
    async fn list_projects(&self, viewer: &UserId) -> Result<Vec<ProjectSummary>, ProjectError> {
        let rows = sqlx::query(
            "SELECT w.id,w.name,w.updated_at,w.archived_at,
             substr(coalesce(json_extract(p.brief_json,'$.goal'),w.description,''),1,240) AS goal,
             coalesce(json_extract(p.brief_json,'$.stage'),'planned') AS stage
             FROM workspace_users u JOIN workspaces w ON w.id=u.workspace_id
             LEFT JOIN workspace_project_briefs p ON p.workspace_id=w.id
             WHERE u.user_id=? AND w.owner_agent_id IS NULL ORDER BY w.updated_at DESC,w.id",
        )
        .bind(viewer.as_str())
        .fetch_all(&self.pool)
        .await
        .map_err(failure)?;
        rows.into_iter()
            .map(|row| {
                Ok(ProjectSummary {
                    id: row.get("id"),
                    name: row.get("name"),
                    goal: row.get("goal"),
                    stage: row
                        .get::<Option<String>, _>("stage")
                        .map(|s| serde_json::from_value(serde_json::Value::String(s)))
                        .transpose()
                        .map_err(failure)?,
                    updated_at: row.get("updated_at"),
                    archived_at: row.get("archived_at"),
                })
            })
            .collect()
    }
    async fn read_project(
        &self,
        viewer: &UserId,
        id: &WorkspaceId,
    ) -> Result<ProjectOverview, ProjectError> {
        let mut tx = self.pool.begin().await.map_err(failure)?;
        let project = visible(&mut tx, viewer, id).await?;
        let result = overview(&mut tx, id, project).await?;
        tx.commit().await.map_err(failure)?;
        Ok(result)
    }

    async fn update_project<C: WorkspaceProvisionClock>(
        &self,
        viewer: &UserId,
        id: &WorkspaceId,
        revision: i64,
        expected_goal: Option<&str>,
        brief: ProjectBrief,
        clock: &C,
    ) -> Result<ProjectOverview, ProjectError> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(failure)?;
        let mut project = visible(&mut tx, viewer, id).await?;
        if !project.governs {
            return Err(ProjectError::Forbidden);
        }
        if project.archived_at.is_some() {
            return Err(ProjectError::Archived);
        }
        // Before the first brief, the editable workspace description supplies the goal.
        // A concurrent metadata writer can change it without advancing the brief revision.
        if project.revision != revision
            || (revision == 0 && expected_goal != Some(&project.brief.goal))
        {
            return Err(ProjectError::Conflict);
        }
        let mut brief = brief;
        brief.stage = brief.stage.or(project.brief.stage);
        if brief.repositories.is_none() {
            brief.repositories.clone_from(&project.brief.repositories);
        }
        let brief = brief
            .validated_with_previous(Some(&project.brief))
            .map_err(ProjectError::Invalid)?;
        if project.brief != brief || revision == 0 {
            let stage_changed = revision == 0 || project.brief.stage != brief.stage;
            project.revision += 1;
            save_brief(
                &mut tx,
                id,
                viewer,
                &brief,
                project.revision,
                stage_changed,
                clock.now_ms(),
            )
            .await?;
            project.brief = brief;
        }
        let result = overview(&mut tx, id, project).await?;
        tx.commit().await.map_err(failure)?;
        Ok(result)
    }
}
