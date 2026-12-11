use silverhand_backend_core::foundation::blob_store::BlobStore;
use silverhand_backend_filesystem::foundation::blob_store::LocalBlobAliasStore;
use silverhand_backend_server::identity_access::archive_purge::ArchiveDiskCleanup;
use silverhand_backend_sqlite::identity_access::workspace_deletion::SqliteWorkspaceDeletion;
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Clone)]
pub(super) struct ArchiveCleanup<B> {
    store: SqliteWorkspaceDeletion,
    blobs: B,
    lock: Arc<Mutex<()>>,
}

impl<B> ArchiveCleanup<B> {
    pub(super) fn new(store: SqliteWorkspaceDeletion, blobs: B) -> Self {
        Self {
            store,
            blobs,
            lock: Arc::default(),
        }
    }
}

impl<B: BlobStore + LocalBlobAliasStore> ArchiveCleanup<B> {
    pub(super) async fn recover_until_shutdown(self) {
        loop {
            match self.store.has_pending_purge().await {
                Ok(false) => {}
                Ok(true) => {
                    self.reclaim().await;
                }
                Err(error) => tracing::warn!(%error, "could not inspect archive cleanup queue"),
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    }
}

impl<B: BlobStore + LocalBlobAliasStore> ArchiveDiskCleanup for ArchiveCleanup<B> {
    async fn reclaim(&self) -> bool {
        let _guard = self.lock.lock().await;
        let mut complete = true;
        match self.store.pending_purge_files().await {
            Err(error) => {
                tracing::warn!(%error,"could not read archive cleanup queue");
                complete = false;
            }
            Ok(files) => {
                for file in files {
                    let Ok(file) = file else {
                        tracing::warn!("invalid archive attachment reference remains queued");
                        complete = false;
                        continue;
                    };
                    // Remove only an alias still pointing at this version. A physical
                    // blob can outlive its channel when another attachment refers to it.
                    let alias = self.blobs.delete_alias(&file.blob, &file.alias).await;
                    let physical = if file.still_referenced {
                        Ok(())
                    } else {
                        self.blobs.delete(&file.blob).await.map(|_| ())
                    };
                    if alias.is_err() || physical.is_err() {
                        tracing::warn!("archive attachment cleanup remains pending");
                        complete = false;
                    } else if let Err(error) = self.store.finish_purge_file(&file).await {
                        tracing::warn!(%error, "could not acknowledge archive attachment cleanup");
                        complete = false;
                    }
                }
            }
        }
        if let Err(error) = self.store.compact_after_purge().await {
            tracing::warn!(%error,"archive database compaction remains pending");
            complete = false;
        }
        complete
    }
}
