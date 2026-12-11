import type { FetchStatus, QueryStatus } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

interface ThreadRepliesEmptyStateProps {
  status: QueryStatus;
  fetchStatus: FetchStatus;
  replyCount: number;
  onRetry: () => void;
}

export function ThreadRepliesEmptyState({
  status,
  fetchStatus,
  replyCount,
  onRetry,
}: ThreadRepliesEmptyStateProps): JSX.Element {
  const loading = fetchStatus === "fetching" || (status === "pending" && fetchStatus === "idle");
  const confirmedEmpty = status === "success" && fetchStatus === "idle" && replyCount === 0;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center text-xs text-text-muted">
      {loading ? (
        <span role="status">{t("conversationShell.loading")}</span>
      ) : confirmedEmpty ? (
        t("conversationShell.noRepliesYet")
      ) : (
        <>
          <span role="alert">{t("conversationShell.couldntLoadReplies")}</span>
          <Button variant="neutral" size="sm" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </>
      )}
    </div>
  );
}
