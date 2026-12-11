import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { ConversationHeaderIdentity, useHeaderIdentityIcon } from "./conversation-header-identity";

vi.mock("@/features/agents/hooks/avatar-hooks", () => ({
  useAgentAvatarObjectUrls: () => new Map(),
}));
vi.mock("@/features/users/avatar-hooks", () => ({
  useUserAvatarObjectUrls: () => new Map(),
}));

describe("conversation header identity", () => {
  it.each([
    ["private", "icon-private-group-chat", "conversationShell.privateChannel"],
    ["public", "icon-group-chat", "conversationShell.publicChannel"],
    [undefined, "icon-group-chat", "messages.channel"],
  ] as const)(
    "matches channel visibility %s in both the glyph and label",
    (visibility, glyph, label) => {
      const html = renderToStaticMarkup(
        createElement(ConversationHeaderIdentity, {
          identity: "channel_hash",
          title: "Delivery",
          visibility,
        }),
      );
      expect(html).toContain(glyph);
      expect(html).toContain(t(label));
    },
  );

  it.each([
    ["public", "icon-group-chat"],
    ["private", "icon-private-group-chat"],
  ] as const)("uses the same native glyph for %s", (visibility, glyph) => {
    function NativeChannelTitle() {
      const icon = useHeaderIdentityIcon("channel_hash", null, visibility);
      return icon && "glyph" in icon ? createElement("span", null, icon.glyph) : null;
    }
    const html = renderToStaticMarkup(createElement(NativeChannelTitle));
    expect(html).toContain(glyph);
  });

  it("keeps a pending direct counterpart free of channel identity", () => {
    const html = renderToStaticMarkup(
      createElement(ConversationHeaderIdentity, {
        identity: "counterpart",
        title: "Ren",
        counterpart: null,
      }),
    );
    expect(html).toContain(t("messages.directMessage"));
    expect(html).not.toContain("data-conversation-hash-icon");
  });
});
