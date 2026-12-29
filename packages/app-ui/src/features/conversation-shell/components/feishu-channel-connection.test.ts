import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FeishuOnboardingSnapshot } from "@ateam/client";
import { FeishuConnectionStatus, trackPendingScan } from "./feishu-channel-connection";

function render(snapshot: FeishuOnboardingSnapshot) {
  return renderToStaticMarkup(
    createElement(FeishuConnectionStatus, {
      snapshot,
      busy: false,
      onStart() {},
      onSetAutoReconnect() {},
      onOpen() {},
    }),
  );
}

function buttons(html: string) {
  return html.match(/<button\b(?![^>]*role="checkbox")/g) ?? [];
}

describe("Feishu onboarding", () => {
  it("restores an existing binding without suggesting a new QR scan or automatic authorization", () => {
    const saved = render({ status: "saved", hasBinding: true });
    expect(saved).toContain("Restore connection");
    expect(saved).not.toContain("Show QR code");
    expect(saved).not.toContain('role="checkbox"');
    const locked = render({ status: "locked", hasBinding: true, autoReconnect: true });
    expect(locked).toContain("keychain");
    expect(locked).toContain("Retry");
    expect(locked).toContain('role="checkbox"');
    expect(locked).toContain('aria-checked="true"');
    const active = render({
      status: "connected",
      hasBinding: true,
      groupUrl: "https://applink.feishu.cn/client/chat/open",
    });
    expect(active).toContain("Reconnect at startup");
    expect(active).toContain('aria-checked="false"');
  });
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
    expect(html).toContain("Open Feishu group chat");
    expect(html).not.toContain("旧版资料维护提示");
    expect(html).not.toContain("Feishu authorization QR code");
  });

  it("offers existing Agent connections a permission upgrade and later opens the native private chat", () => {
    const groupUrl = "https://applink.feishu.cn/client/chat/open";
    const needsPermission = render({
      status: "connected",
      hasBinding: true,
      groupUrl,
      needsPrivateChatPermission: true,
    });
    expect(buttons(needsPermission)).toHaveLength(2);
    expect(needsPermission).toContain("Authorize Feishu direct messages");
    expect(needsPermission).toContain("Open Feishu group chat");
    const granted = render({
      status: "connected",
      hasBinding: true,
      groupUrl,
      privateChatUrl: "https://applink.feishu.cn/client/bot/open",
    });
    expect(buttons(granted)).toHaveLength(2);
    expect(granted).toContain("Open Feishu direct chat");
    expect(granted).toContain("Open Feishu group chat");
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

  it("cancels a new permission scan without cancelling the active group binding", () => {
    const cancel = vi.fn();
    const scan = trackPendingScan(cancel);
    scan.observe({
      status: "connected",
      sessionId: "binding",
      hasBinding: true,
      needsPrivateChatPermission: true,
    });
    scan.observe({
      status: "waiting",
      sessionId: "approval",
      hasBinding: true,
      needsPrivateChatPermission: true,
    });
    scan.close();
    expect(cancel.mock.calls).toEqual([["approval"]]);
  });
});
