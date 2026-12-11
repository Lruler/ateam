use super::workspace_deletion::{SqliteWorkspaceDeletion, capture_plan};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use futures_util::TryStreamExt;
use sha2::{Digest, Sha256};
use silverhand_backend_core::{
    foundation::{
        blob_store::{BlobAliasId, BlobStorageKey, StorageKind, StoredBlob},
        identity::{UserId, WorkspaceId},
        persistence::PersistenceFailure,
    },
    identity_access::{
        archive_purge::{ArchiveKind, ArchivePurgePreview, ArchivePurgeStore},
        workspace_deletion::WorkspaceTeardownPlan,
    },
};
use sqlx::{Row, Sqlite, SqliteConnection, Transaction};

// The same visible, owner-authorized targets are used for preview and under the
// delete lock. Agent homes and direct-pair conversations cannot be removed.

async fn read_previews(
    conn: &mut SqliteConnection,
    viewer: &UserId,
    kind: Option<ArchiveKind>,
    id: Option<&str>,
) -> Result<Vec<(String, ArchivePurgePreview)>, sqlx::Error> {
    // Count and fingerprint the same snapshot. Equal totals can hide a replaced
    // file or channel, so bind confirmation to identities and content revisions.
    const QUERY: &str = concat!(include_str!("archive_purge_targets.sql"), "
      SELECT t.kind, t.id, t.workspace_id, t.archived_at,
             COUNT(DISTINCT c.id) AS channels, COUNT(a.id) AS attachments, COALESCE(SUM(a.size),0) AS bytes,
             json_array(t.title,t.archived_at,b.revision,json_group_array(
               json_array(c.id,c.updated_at,a.id,a.content_revision,a.size) ORDER BY c.id,a.id
             )) AS snapshot
      FROM targets t LEFT JOIN conversations c ON c.workspace_id=t.workspace_id AND (t.kind='workspace' OR c.id=t.id)
      LEFT JOIN workspace_project_briefs b ON t.kind='workspace' AND b.workspace_id=t.id
      LEFT JOIN attachments a ON a.channel_id=c.id
      WHERE (?2 IS NULL OR (t.kind=?2 AND t.id=?3))
      GROUP BY t.kind, t.id, t.workspace_id, t.archived_at");
    let mut rows = sqlx::query(QUERY)
        .bind(viewer.as_str())
        .bind(kind.map(ArchiveKind::as_str))
        .bind(id)
        .fetch(&mut *conn);
    let mut previews = Vec::new();
    while let Some(row) = rows.try_next().await? {
        let snapshot: &str = row.try_get("snapshot")?;
        previews.push((
            row.try_get("workspace_id")?,
            ArchivePurgePreview {
                kind: if row.try_get::<&str, _>("kind")? == "workspace" {
                    ArchiveKind::Workspace
                } else {
                    ArchiveKind::Channel
                },
                id: row.try_get("id")?,
                archived_at: row.try_get("archived_at")?,
                version: URL_SAFE_NO_PAD.encode(Sha256::digest(snapshot.as_bytes())),
                channel_count: row.try_get("channels")?,
                attachment_count: row.try_get("attachments")?,
                attachment_bytes: row.try_get("bytes")?,
            },
        ));
    }
    Ok(previews)
}

impl ArchivePurgeStore for SqliteWorkspaceDeletion {
    async fn previews(
        &self,
        viewer: &UserId,
    ) -> Result<Vec<ArchivePurgePreview>, PersistenceFailure> {
        let mut conn = self
            .pool
            .reader()
            .acquire()
            .await
            .map_err(PersistenceFailure::from_source)?;
        let rows = read_previews(&mut conn, viewer, None, None)
            .await
            .map_err(PersistenceFailure::from_source)?;
        Ok(rows.into_iter().map(|(_, preview)| preview).collect())
    }

    async fn purge(
        &self,
        viewer: &UserId,
        kind: ArchiveKind,
        id: &str,
        archived_at: i64,
        version: &str,
    ) -> Result<Option<WorkspaceTeardownPlan>, PersistenceFailure> {
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(PersistenceFailure::from_source)?;
        let target = read_previews(&mut tx, viewer, Some(kind), Some(id))
            .await
            .map_err(PersistenceFailure::from_source)?
            .pop();
        let Some((workspace, preview)) = target else {
            return Ok(None);
        };
        if preview.archived_at != archived_at || preview.version != version {
            return Ok(None);
        }
        let workspace = WorkspaceId::parse(workspace).map_err(PersistenceFailure::from_source)?;
        let channel = (kind == ArchiveKind::Channel).then_some(id);
        // The durable queue owns blob removal, including recovery after a crash.
        let plan = capture_plan(&mut tx, &workspace, channel, false).await?;
        remove_archived_rows(&mut tx, &workspace, channel)
            .await
            .map_err(PersistenceFailure::from_source)?;
        tx.commit().await.map_err(PersistenceFailure::from_source)?;
        Ok(Some(plan))
    }
}

async fn remove_archived_rows(
    tx: &mut Transaction<'_, Sqlite>,
    workspace: &WorkspaceId,
    channel: Option<&str>,
) -> Result<(), sqlx::Error> {
    macro_rules! scoped {
        ($prefix:literal) => {
            concat!(
                $prefix,
                " (SELECT id FROM conversations WHERE workspace_id=?1 AND (?2 IS NULL OR id=?2))"
            )
        };
    }
    for statement in [
        scoped!(
            "INSERT INTO archive_purge_files SELECT id,storage,storage_key FROM attachments WHERE channel_id IN"
        ),
        scoped!("DELETE FROM schedules WHERE target_conversation_id IN"),
        scoped!("DELETE FROM notifications WHERE conversation_id IN"),
        scoped!("DELETE FROM user_sort_entry WHERE list_key='channels:' || ?1 AND entity_id IN"),
        scoped!(
            "DELETE FROM user_sort_entry WHERE list_key='favorites' AND entity_id GLOB 'conversation:*' AND substr(entity_id,length('conversation:')+1) IN"
        ),
    ] {
        sqlx::query(statement)
            .bind(workspace.as_str())
            .bind(channel)
            .execute(&mut **tx)
            .await?;
    }
    if let Some(channel) = channel {
        sqlx::query("DELETE FROM conversations WHERE id=? AND workspace_id=?")
            .bind(channel)
            .bind(workspace.as_str())
            .execute(&mut **tx)
            .await?;
    } else {
        sqlx::query(
            "DELETE FROM user_sort_entry WHERE list_key='sidebar' AND entity_id='workspace:' || ?",
        )
        .bind(workspace.as_str())
        .execute(&mut **tx)
        .await?;
        sqlx::query("DELETE FROM user_list_sort_mode WHERE list_key='channels:' || ?")
            .bind(workspace.as_str())
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM workspaces WHERE id=? AND owner_agent_id IS NULL")
            .bind(workspace.as_str())
            .execute(&mut **tx)
            .await?;
    }
    // Version this marker so a second purge during reclamation keeps its own pass.
    sqlx::query("INSERT OR REPLACE INTO app_settings(key,value) VALUES ('archive_purge_compaction',hex(randomblob(16)))")
        .execute(&mut **tx).await?;
    Ok(())
}

pub struct ArchivePurgeFile {
    pub attachment_id: String,
    pub blob: StoredBlob,
    pub alias: BlobAliasId,
    pub still_referenced: bool,
}

impl SqliteWorkspaceDeletion {
    pub async fn has_pending_purge(&self) -> Result<bool, sqlx::Error> {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM app_settings WHERE key='archive_purge_compaction') OR EXISTS(SELECT 1 FROM archive_purge_files)")
            .fetch_one(self.pool.reader()).await
    }

    pub async fn pending_purge_files(
        &self,
    ) -> Result<Vec<Result<ArchivePurgeFile, PersistenceFailure>>, PersistenceFailure> {
        let rows = sqlx::query("SELECT p.*, EXISTS(SELECT 1 FROM attachments a WHERE a.storage=p.storage AND a.storage_key=p.storage_key) AS still_referenced FROM archive_purge_files p")
            .fetch_all(self.pool.reader()).await.map_err(PersistenceFailure::from_source)?;
        Ok(rows
            .into_iter()
            .map(|row| {
                let attachment_id: String = row.get("attachment_id");
                let storage = StorageKind::parse(row.get("storage"))
                    .map_err(PersistenceFailure::from_source)?;
                let key = BlobStorageKey::parse(row.get::<String, _>("storage_key"))
                    .map_err(PersistenceFailure::from_source)?;
                let alias = BlobAliasId::from_semantic_id(&attachment_id)
                    .map_err(PersistenceFailure::from_source)?;
                Ok(ArchivePurgeFile {
                    attachment_id,
                    blob: StoredBlob::new(storage, key),
                    alias,
                    still_referenced: row.get("still_referenced"),
                })
            })
            .collect())
    }

    pub async fn finish_purge_file(&self, file: &ArchivePurgeFile) -> Result<(), sqlx::Error> {
        sqlx::query(
            "DELETE FROM archive_purge_files WHERE attachment_id=? AND storage=? AND storage_key=?",
        )
        .bind(&file.attachment_id)
        .bind(file.blob.storage().as_str())
        .bind(file.blob.key().as_str())
        .execute(self.pool.writer())
        .await?;
        Ok(())
    }

    pub async fn compact_after_purge(&self) -> Result<(), sqlx::Error> {
        let mut conn = self.pool.writer().acquire().await?;
        let marker: Option<String> = sqlx::query_scalar(
            "SELECT value FROM app_settings WHERE key='archive_purge_compaction'",
        )
        .fetch_optional(&mut *conn)
        .await?;
        let Some(marker) = marker else { return Ok(()) };
        let free: i64 = sqlx::query_scalar("PRAGMA freelist_count")
            .fetch_one(&mut *conn)
            .await?;
        if free > 0 {
            sqlx::query("VACUUM").execute(&mut *conn).await?;
        }
        let checkpoint = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .fetch_one(&mut *conn)
            .await?;
        if checkpoint.get::<i64, _>(0) != 0 {
            return Err(sqlx::Error::Protocol("archive checkpoint busy".into()));
        }
        sqlx::query("DELETE FROM app_settings WHERE key='archive_purge_compaction' AND value=?")
            .bind(marker)
            .execute(&mut *conn)
            .await?;
        Ok(())
    }
}
