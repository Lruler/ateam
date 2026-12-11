import { useRef, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DeleteIcon } from "@/icons";
import { api, ApiError, toPathSegment } from "@/lib/api";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { formatBytes } from "@/features/messages/components/message-attachments";
import { favoritesKey } from "@/features/workspaces/favorites";
import { channelDetailKey, workspacesKey } from "@/features/workspaces/query-keys";
import { savedKey } from "@/features/messages/saved";
import { activityKey, attentionBadgesKey } from "@/features/attention/hooks";
import { messageUnreadSummaryKey } from "@/features/channels/message-unread";

export interface PurgePreview {
  kind: "workspace" | "channel";
  id: string;
  archived_at: number;
  version: string;
  channel_count: number;
  attachment_count: number;
  attachment_bytes: number;
}

export function usePurgePreviews(
  archivedWorkspaceVersions: readonly (readonly [string, number | null])[],
) {
  return useQuery({
    queryKey: ["archived-channels", "purge-targets", archivedWorkspaceVersions],
    queryFn: () => api<PurgePreview[]>("/api/archived/purge-targets"),
    retry: false,
  });
}

export function ArchivePurgeButton({
  name,
  onSelect,
}: {
  name: string;
  onSelect: (button: HTMLButtonElement) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={(event) => onSelect(event.currentTarget)}
      aria-label={t("chat.purgeNamed", { name })}
      className="focus-outline my-3 mr-3 inline-flex shrink-0 items-center gap-1.5 self-center rounded-(--control-radius) px-2 py-1.5 text-xs text-text-secondary transition-colors hover:bg-error-soft hover:text-error"
    >
      <DeleteIcon className="size-3.5" />
      {t("chat.purgeAction")}
    </button>
  );
}

export function ArchivePurgeDialog({
  preview,
  name,
  onClose,
  restoreFocus,
}: {
  preview: PurgePreview;
  name: string;
  onClose: () => void;
  restoreFocus: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const mutation = useMutation({
    mutationFn: async () => {
      const id = toPathSegment(preview.id);
      if (!id) throw new Error("Invalid archive identifier");
      return api<{ disk_cleanup_pending: boolean }>(
        `/api/archived/${preview.kind}/${id}?archived_at=${preview.archived_at}&version=${encodeURIComponent(preview.version)}`,
        { method: "DELETE" },
      );
    },
    onSuccess: ({ disk_cleanup_pending }) => {
      if (preview.kind === "channel")
        qc.removeQueries({ queryKey: channelDetailKey(preview.id), exact: true });
      for (const queryKey of [
        workspacesKey,
        ["archived-channels"],
        favoritesKey,
        savedKey,
        ["tasks", "board"],
        activityKey(),
        attentionBadgesKey(),
        messageUnreadSummaryKey,
      ]) {
        void qc.invalidateQueries({ queryKey });
      }
      if (disk_cleanup_pending) toast.warning(t("chat.purgeDiskPending"));
      else toast.success(t("chat.purgeSuccess", { name }));
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void qc.invalidateQueries({ queryKey: ["archived-channels"] });
        void qc.invalidateQueries({ queryKey: workspacesKey });
      }
    },
    retry: false,
  });
  const stale = mutation.error instanceof ApiError && mutation.error.status === 409;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
    >
      <DialogContent
        className="max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelButton.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{t("chat.purgeTitle", { name })}</DialogTitle>
        </DialogHeader>
        <DialogDescription className="text-sm leading-relaxed text-text-secondary">
          {preview.kind === "workspace"
            ? t("chat.purgeWorkspaceScope", { count: preview.channel_count })
            : t("chat.purgeChannelScope")}
        </DialogDescription>
        <div className="flex items-center justify-between gap-3 border-y border-border-subtle py-2 text-sm">
          <span className="text-text-secondary">
            {t("chat.purgeAttachments", { count: preview.attachment_count })}
          </span>
          <span className="shrink-0 tabular-nums text-text-primary">
            {formatBytes(preview.attachment_bytes)}
          </span>
        </div>
        {mutation.isError && (
          <p className="text-sm text-error" role="alert">
            {t(stale ? "chat.purgeStale" : "chat.purgeFailed")}
          </p>
        )}
        <DialogFooter>
          <Button
            ref={cancelButton}
            variant="cancel"
            onClick={onClose}
            disabled={mutation.isPending}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="destructive"
            disabled={mutation.isPending || stale}
            onClick={() => mutation.mutate()}
          >
            {t(mutation.isPending ? "chat.purgePending" : "chat.purgeConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
