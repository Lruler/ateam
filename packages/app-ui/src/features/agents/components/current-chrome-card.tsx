import { useEffect, useState, useRef } from "react";
import type { BrowserCapability } from "@ateam/client";
import type { BrowserSetup } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { GlobeIcon, CopyIcon, CheckIcon } from "@/icons";
import { t } from "@/lib/i18n";

import { WorkBrowserProfiles } from "./work-browser-profiles";

const settings = "chrome://inspect/#remote-debugging";
export function ChromeConnection({
  browser,
  continueTask,
  scope,
}: {
  browser?: BrowserCapability;
  continueTask?: () => Promise<void>;
  scope?: "read" | "interact" | "tab";
}) {
  const [state, setState] = useState<BrowserSetup>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const seq = useRef(0);
  const command = useRef(false);
  useEffect(() => {
    setBusy(false);
    setFailed(false);
    setState(undefined);
    command.current = false;
    if (!browser) return;
    async function refresh() {
      if (!browser || command.current) return;
      const rev = ++seq.current;
      try {
        const next = await browser.setup("status");
        if (rev === seq.current) {
          setState(next);
          setFailed(false);
        }
      } catch {
        if (rev === seq.current) {
          setState(undefined);
          setFailed(true);
        }
      }
    }
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      seq.current++;
      clearInterval(timer);
    };
  }, [browser]);
  const connected = state?.connected;
  async function toggle() {
    if (!browser || command.current) return;
    command.current = true;
    const rev = ++seq.current;
    setBusy(true);
    setFailed(false);
    try {
      const next = await browser.setup(connected && !continueTask ? "disconnect" : "connect");
      if (rev !== seq.current) return;
      setState(next);
      if (next.connected) await continueTask?.();
    } catch {
      if (rev === seq.current) {
        setFailed(true);
        setState(undefined);
      }
    } finally {
      if (rev === seq.current) {
        command.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-2 text-xs">
      {scope && (
        <p className="mb-1 text-sm leading-relaxed text-text-secondary">
          {t(
            scope === "tab"
              ? "agents.browserScopeTab"
              : scope === "read"
                ? "agents.browserScopeRead"
                : "agents.browserScopeInteract",
          )}
        </p>
      )}
      {browser && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span role="status" className="flex items-center gap-2 text-text-secondary">
            <span
              className={"size-2 rounded-full " + (connected ? "bg-accent" : "bg-text-muted/40")}
            />
            {t(
              busy
                ? "agents.browserConnecting"
                : connected
                  ? "agents.browserConnected"
                  : continueTask
                    ? "agents.browserUseConnectionHelp"
                    : "agents.browserOffline",
            )}
          </span>
          <Button
            size="sm"
            variant={connected && !continueTask ? "outline" : "default"}
            disabled={busy || state?.supported === false || state?.available === false}
            onClick={() => void toggle()}
          >
            {t(
              connected
                ? continueTask
                  ? scope === "tab"
                    ? "agents.browserReconnect"
                    : "agents.browserAllow"
                  : "agents.browserDisconnect"
                : "agents.browserConnect",
            )}
          </Button>
        </div>
      )}
      {state?.available === false && (
        <p role="alert" className="text-error">
          {t("agents.browserUnavailable")}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-error">
          {t("agents.browserFailed")}
        </p>
      )}
      {!connected && (
        <details open={!!continueTask || failed} className="min-w-0 text-text-muted">
          <summary
            className={
              continueTask ? "hidden" : "w-fit cursor-pointer rounded-sm py-1 focus-outline"
            }
          >
            {t("agents.browserUseConnectionHelp")}
          </summary>
          <ol className="mt-2 list-inside list-decimal space-y-2 leading-relaxed text-text-secondary">
            <li>
              {t("agents.browserUsePrepare")}
              <div className="mt-2 flex items-center gap-1 rounded-md border border-border-subtle bg-bg-hover px-2 py-1.5">
                <code className="min-w-0 flex-1 select-all break-all text-[11px]">{settings}</code>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={t(copied ? "agents.browserCopied" : "agents.browserCopy")}
                  onClick={() =>
                    void navigator.clipboard.writeText(settings).then(
                      () => setCopied(true),
                      () => setCopied(false),
                    )
                  }
                >
                  {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                </Button>
              </div>
            </li>
            <li>{t("agents.browserUseAuthorize")}</li>
          </ol>
          <p className="mt-2 leading-relaxed">{t("agents.browserUseStatus")}</p>
        </details>
      )}
    </div>
  );
}

export function CurrentChromeCard({ browser }: { browser?: BrowserCapability } = {}): JSX.Element {
  return (
    <section
      className="space-y-3 rounded-xl border border-border-subtle bg-bg-floating p-4"
      aria-label={t("agents.browserUseTitle")}
    >
      <div className="flex items-center gap-2">
        <GlobeIcon className="size-4 shrink-0 text-accent" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-text-primary">{t("agents.browserUseTitle")}</h3>
        <span className="text-xs text-text-muted">{t("agents.browserUseDefault")}</span>
      </div>
      <p className="text-sm leading-relaxed text-text-secondary">
        {t("agents.browserUseDescription")}
      </p>
      <div className="border-t border-border-subtle pt-3">
        {browser && <WorkBrowserProfiles browser={browser} />}
        <details className="mt-2 text-sm text-text-secondary">
          <summary className="cursor-pointer rounded py-1 focus-outline">
            {t("agents.browserOptionalChrome")}
          </summary>
          <div className="pt-2">
            <ChromeConnection browser={browser} />
          </div>
        </details>
      </div>
    </section>
  );
}
