import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FeishuOnboardingSnapshot } from "@silverhand/client";
import { FeishuConnectionStatus, trackPendingScan } from "./feishu-channel-connection";

function render(snapshot: FeishuOnboardingSnapshot) {
  return renderToStaticMarkup(
    createElement(FeishuConnectionStatus, {
      snapshot,
      busy: false,
      onStart() {},
      onOpen() {},
    }),
  );
}

function buttons(html: string) {
  return html.match(/<button\b/g) ?? [];
}

describe("Feishu onboarding", () => {
  it("shows only the chat action and connected status for an existing binding", () => {
    const html = render({
      status: "connected",
      hasBinding: true,
      groupUrl: "https://applink.feishu.cn/client/chat/open",
      message: "旧版资料维护提示",
    });
    expect(buttons(html)).toHaveLength(1);
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toContain("Connected to Feishu");
    expect(html).toContain("Open Feishu chat");
    expect(html).not.toContain("旧版资料维护提示");
    expect(html).not.toContain("Feishu authorization QR code");
  });

  it("offers one action to get started or recover from failure", () => {
    const idle = render({ status: "idle" });
    expect(buttons(idle)).toHaveLength(1);
    expect(idle).toContain("Show QR code");
    for (const status of ["failed", "expired"] as const) {
      const html = render({ status, hasBinding: status === "failed", message: "旧版维护提示" });
      expect(buttons(html)).toHaveLength(1);
      expect(html).toContain("Retry");
      expect(html).not.toContain("旧版维护提示");
    }
  });

  it("shows the issued QR code without additional actions while authorization is pending", () => {
    const waiting = (code: string) =>
      render({
        status: "waiting",
        sessionId: "s",
        verificationUrl: "https://open.feishu.cn/authorize?code=" + code,
      });
    const first = waiting("A");
    expect(buttons(first)).toHaveLength(0);
    expect(first).toContain("Feishu authorization QR code");
    expect(first).not.toContain("<a ");
    expect(first).not.toBe(waiting("B"));
    expect(buttons(render({ status: "connecting" }))).toHaveLength(0);
  });

  it("cancels the pending QR exactly once, including when its first response arrives after closing", () => {
    for (const closeFirst of [true, false]) {
      const cancel = vi.fn();
      const scan = trackPendingScan(cancel);
      if (closeFirst) scan.close();
      scan.observe({ status: "connecting", sessionId: "s" });
      scan.close();
      scan.observe({ status: "waiting", sessionId: "s" });
      expect(cancel.mock.calls).toEqual([["s"]]);
    }
  });

  it("keeps an authorized or connected binding alive when its dialog closes", () => {
    for (const status of ["connecting", "connected", "failed"] as const) {
      const cancel = vi.fn();
      const scan = trackPendingScan(cancel);
      scan.observe({ status: "waiting", sessionId: "s" });
      scan.observe({ status, sessionId: "s", hasBinding: true });
      scan.close();
      expect(cancel).not.toHaveBeenCalled();
    }
  });
});
