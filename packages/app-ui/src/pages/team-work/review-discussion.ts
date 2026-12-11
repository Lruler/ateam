import {
  appendComposerReference,
  composerScopeKey,
} from "@/features/messages/composer-draft-cache";
import { buildQuoteBlock } from "@/features/messages/quote-to-composer";
import { t } from "@/lib/i18n";
import { routes, useNav } from "@/router";

export interface ReviewDiscussion {
  workspaceId: string;
  channelId: string;
  threadId?: string | null;
  messageId?: string | null;
  path: string;
  summary?: string | null;
}

/** The caller resolves access to the source channel from current project membership. */
export function useOpenReviewDiscussion() {
  const nav = useNav();
  return (input: ReviewDiscussion) => {
    const key = composerScopeKey(input.channelId, input.threadId);
    const path = input.path.replace(/[\r\n]/g, " ");
    const summary = input.summary?.trim().split(/\r?\n/).slice(0, 8).join("\n").slice(0, 1200);
    appendComposerReference(
      key,
      buildQuoteBlock(
        [t("ui.studio.reviewReference") + " · " + path, summary].filter(Boolean).join("\n"),
      ),
    );
    const channel = routes.chatChannel(input.workspaceId, input.channelId);
    nav.go(channel + (input.threadId ? "?" + new URLSearchParams({ thread: input.threadId }) : ""));
  };
}
