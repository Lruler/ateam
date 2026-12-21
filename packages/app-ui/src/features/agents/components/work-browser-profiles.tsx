import { useEffect, useState } from "react";
import type { BrowserCapability } from "@ateam/client";
import type { BrowserSetup, BrowserSetupAction, BrowserTask } from "@ateam/shared";
import { useAgents } from "../hooks/hooks";
import { ChromeImport } from "./chrome-import";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

const field =
  "w-full min-w-0 rounded-lg border border-border-subtle bg-bg-floating px-2 py-2 text-sm text-text-primary focus-outline";
export function WorkBrowserProfiles({
  browser,
  task,
  onCommitted,
  onUpdated,
}: {
  browser: BrowserCapability;
  task?: BrowserTask;
  onCommitted?: (data: BrowserSetup) => void;
  onUpdated?: (data: BrowserSetup) => void;
}) {
  const [data, setData] = useState<BrowserSetup>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"new" | "import" | "clear">();
  const [remember, setRemember] = useState(true);
  const current = data?.profiles?.find((p) => p.id === data.active);
  const agents = useAgents({ scope: "owned", enabled: !task && !!current?.access });
  const grantedAgent = agents.data?.find((a) => a.id === current?.access?.agentId);
  useEffect(() => {
    let active = true;
    void browser.setup({ kind: "profiles" }).then(
      (v) => {
        if (active) setData(v);
      },
      () => {
        if (active) setError(t("agents.browserProfileError"));
      },
    );
    return () => {
      active = false;
    };
  }, [browser]);
  async function run(action: BrowserSetupAction | "allow" | "chrome") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action === "allow" || action === "chrome") {
        if (!task) return;
        const id = { taskId: task.taskId, controlEpoch: task.controlEpoch };
        if (action === "chrome") await browser.panel({ type: "use_chrome", ...id });
        else if (current)
          await browser.panel({ type: "authorize", ...id, profileId: current.id, remember });
      } else {
        const next = await browser.setup(action);
        setData(next);
        onUpdated?.(next);
        setName("");
        setMode(undefined);
      }
    } catch (e) {
      setError(
        t(
          String(e).includes("profile_busy")
            ? "agents.browserProfileBusy"
            : "agents.browserProfileError",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  if (!task && mode === "import")
    return (
      <ChromeImport
        browser={browser}
        cancel={() => setMode(undefined)}
        committed={(result) => {
          setData(result);
          onCommitted?.(result);
        }}
        complete={(result, site) => {
          setMode(undefined);
          if (site && result.active) void run({ kind: "open", site, id: result.active });
          else onUpdated?.(result);
        }}
      />
    );
  const cancel = (
    <Button
      variant="ghost"
      size="xs"
      onClick={() => {
        setMode(undefined);
        setError("");
      }}
    >
      {t("agents.browserCancel")}
    </Button>
  );
  return (
    <fieldset disabled={busy || task?.busy} className="min-w-0 space-y-3 text-sm text-text-primary">
      <legend className="mb-2 font-medium">{t("agents.browserWork")}</legend>
      {onUpdated && (
        <p className="text-xs leading-relaxed text-text-secondary">
          {t("agents.browserSignInHelp")}
        </p>
      )}
      {current && (
        <select
          className={field}
          aria-label={t("agents.browserChooseProfile")}
          value={current.id}
          onChange={(e) => void run({ kind: "choose", id: e.target.value })}
        >
          {data?.profiles?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      {mode === "new" ? (
        <div className="flex items-center gap-1">
          <input
            className={field}
            value={name}
            maxLength={48}
            autoFocus
            placeholder={t("agents.browserProfileName")}
            aria-label={t("agents.browserProfileName")}
            onChange={(e) => setName(e.target.value)}
          />
          <Button
            size="xs"
            disabled={!name.trim()}
            onClick={() => void run({ kind: "create", name: name.trim() })}
          >
            {t("agents.browserNewProfile")}
          </Button>
          {cancel}
        </div>
      ) : mode === "clear" && current ? (
        <div className="space-y-2 text-xs">
          <p>{t("agents.browserClearWarning")}</p>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void run({ kind: "clear", id: current.id })}
          >
            {t("agents.browserClearConfirm")}
          </Button>{" "}
          {cancel}
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-3 gap-y-2 text-xs text-accent">
          <button type="button" className="rounded focus-outline" onClick={() => setMode("new")}>
            {t("agents.browserNewProfile")}
          </button>
          {!task && (
            <button
              type="button"
              className="rounded focus-outline"
              onClick={() => setMode("import")}
            >
              {t("agents.browserImportSites")}
            </button>
          )}
        </div>
      )}
      {!task && current?.access && (
        <p className="break-all text-xs text-text-secondary">
          <bdi>{grantedAgent?.display_name || grantedAgent?.name || current.access.agentId}</bdi> ·{" "}
          {t("agents.browserExistingAccess", { count: current.access.sites.length })} ·{" "}
          {t(
            current.access.intent === "read" ? "agents.browserReadMode" : "agents.browserWriteMode",
          )}
        </p>
      )}
      {!task && current && current.sites.length > 0 && (
        <details className="text-xs text-text-secondary">
          <summary className="w-fit cursor-pointer rounded focus-outline">
            {t("agents.browserShortcuts")} · {current.sites.length}
          </summary>
          <ul className="mt-1 max-h-32 overflow-auto">
            {current.sites.map((site) => (
              <li className="truncate py-1" key={site}>
                <button
                  type="button"
                  className="block max-w-full truncate rounded text-accent focus-outline"
                  title={t("agents.browserOpenSite")}
                  onClick={() => void run({ kind: "open", id: current.id, site })}
                >
                  {site} ↗
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && (
        <div role="alert" className="text-xs text-error">
          {error}{" "}
          <Button size="xs" variant="ghost" onClick={() => void run({ kind: "profiles" })}>
            {t("agents.browserRetry")}
          </Button>
        </div>
      )}
      {task ? (
        <div className="space-y-3 border-t border-border-subtle pt-3">
          <p className="break-all font-medium">{task.origin}</p>
          <p className="text-xs text-text-secondary">
            {t(
              task.intent === "read"
                ? "agents.browserProfileRead"
                : "agents.browserProfileInteract",
            )}
          </p>
          <label className="flex w-fit cursor-pointer items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            {t("agents.browserRemember")}
          </label>
          <Button
            className="w-full"
            disabled={!current || !!mode || !data?.available}
            onClick={() => void run("allow")}
          >
            {t("agents.browserUseProfile")}
          </Button>
          <Button variant="ghost" size="sm" className="w-full" onClick={() => void run("chrome")}>
            {t("agents.browserUseChrome")}
          </Button>
        </div>
      ) : (
        current &&
        !mode && (
          <div className="flex flex-wrap gap-1">
            {current.permissions > 0 && (
              <Button
                variant="outline"
                size="xs"
                onClick={() => void run({ kind: "revoke", id: current.id })}
              >
                {t("agents.browserRevoke")} · {current.permissions}
              </Button>
            )}
            <Button variant="ghost" size="xs" onClick={() => setMode("clear")}>
              {t("agents.browserClearProfile")}
            </Button>
          </div>
        )
      )}
    </fieldset>
  );
}
