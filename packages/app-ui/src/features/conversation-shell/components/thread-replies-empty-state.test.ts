import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThreadRepliesEmptyState } from "./thread-replies-empty-state";
import { t } from "@/lib/i18n";

function render(overrides: Partial<ComponentProps<typeof ThreadRepliesEmptyState>>) {
  return renderToStaticMarkup(
    createElement(ThreadRepliesEmptyState, {
      status: "success",
      fetchStatus: "idle",
      replyCount: 0,
      onRetry: () => {},
      ...overrides,
    }),
  );
}

describe("thread detail with no loaded reply rows", () => {
  it("confirms an empty thread after a successful read", () => {
    expect(render({})).toContain(t("conversationShell.noRepliesYet"));
  });

  it.each([0, 1])(
    "allows a failed reply fetch to be retried when the count is %d",
    (replyCount) => {
      const html = render({ status: "error", replyCount });
      expect(html).toContain(t("common.retry"));
      expect(html).not.toContain(t("conversationShell.noRepliesYet"));
    },
  );

  it("waits while a previous empty window refreshes", () => {
    const html = render({ fetchStatus: "fetching", replyCount: 1 });
    expect(html).toContain(t("conversationShell.loading"));
    expect(html).not.toContain(t("conversationShell.noRepliesYet"));
  });

  it("allows a root-only window to be reloaded when the header reports replies", () => {
    expect(render({ replyCount: 1 })).toContain(t("common.retry"));
  });
});
