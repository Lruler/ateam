import { AgentPortraitStage } from "@/components/brand/agent-portrait-stage";
import { PaneShell } from "@/components/layout/pane-shell";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

export function ChatWelcome({
  onRetryProjects,
}: {
  onRetryProjects?: () => void;
}): JSX.Element {
  return (
    <PaneShell role="chat" className="chat-welcome">
      <div className="chat-welcome-scroll">
        {onRetryProjects ? (
          <ChatProjectsLoadError onRetry={onRetryProjects} />
        ) : (
          <div className="chat-welcome-content">
            <AgentPortraitStage />
            <h1>{t("chat.chooseConversation")}</h1>
          </div>
        )}
      </div>
    </PaneShell>
  );
}

export function ChatProjectsLoadError({ onRetry }: { onRetry: () => void }): JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 px-2 py-3 text-sm">
      <p role="alert" className="text-text-muted">
        {t("chat.projectsLoadFailed")}
      </p>
      <Button variant="neutral" size="sm" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
