import { useEffect, useRef, useState } from "react";
import type { BrowserCapability } from "@ateam/client";
import type { BrowserSetup, ChromeSitePreview } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { useAgents } from "../hooks/hooks";

type Props = {
  browser: BrowserCapability;
  cancel: () => void;
  committed: (result: BrowserSetup) => void;
  complete: (result: BrowserSetup, open?: string) => void;
};
type ImportError =
  | "agents.browserProfileError"
  | "agents.browserProfileBusy"
  | "agents.browserCookieKeychain"
  | "agents.browserCookieKeychainMissing"
  | "agents.browserCookieKeychainDenied"
  | "agents.browserCookieDecryptFailed"
  | "agents.browserCookieUnavailable"
  | "agents.browserCookieUnsupported"
  | "agents.browserCookieEmpty"
  | "agents.browserCookieWriteFailed";
type Source = NonNullable<BrowserSetup["sources"]>[number];

function importError(cause: unknown): ImportError {
  const message = String(cause);
  return message.includes("chrome_cookies_keychain_not_found")
    ? "agents.browserCookieKeychainMissing"
    : message.includes("chrome_cookies_keychain_denied")
      ? "agents.browserCookieKeychainDenied"
      : message.includes("chrome_cookies_keychain")
        ? "agents.browserCookieKeychain"
        : message.includes("chrome_cookies_decrypt_failed")
          ? "agents.browserCookieDecryptFailed"
          : message.includes("chrome_cookies_empty")
            ? "agents.browserCookieEmpty"
            : message.includes("chrome_cookies_unavailable")
              ? "agents.browserCookieUnavailable"
              : message.includes("chrome_cookies_unsupported")
                ? "agents.browserCookieUnsupported"
                : message.includes("chrome_cookies_write_failed")
                  ? "agents.browserCookieWriteFailed"
                  : message.includes("profile_busy")
                    ? "agents.browserProfileBusy"
                    : "agents.browserProfileError";
}

export function ChromeImport({ browser, cancel, committed, complete }: Props) {
  const attempt = useRef<string>();
  useEffect(
    () => () => {
      const pending = attempt.current;
      attempt.current = undefined;
      if (pending) void browser.setup({ kind: "cancel_import", attempt: pending }).catch(() => {});
    },
    [browser],
  );
  const [sources, setSources] = useState<Source[]>();
  const [source, setSource] = useState("");
  const [history, setHistory] = useState(false);
  const [cookies, setCookies] = useState(false);
  const [supported, setSupported] = useState(false);
  const [result, setResult] = useState<BrowserSetup>();
  const [scan, setScan] = useState<ChromeSitePreview>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useState<"quick" | "custom">("quick");
  const [configure, setConfigure] = useState(false);
  const [portal, setPortal] = useState("");
  const [agent, setAgent] = useState("");
  const [interact, setInteract] = useState(false);
  const [error, setError] = useState<ImportError>();
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!saving) return;
    // Disabling the fieldset can move focus to the document during the worker read.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      cancel();
    };
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, [saving, cancel]);
  const agents = useAgents({ scope: "owned", enabled: configure });
  const available = agents.data ?? [];
  useEffect(() => {
    if (source) return;
    let active = true;
    setError(undefined);
    void browser.setup({ kind: "sources" }).then(
      (value) => {
        if (!active) return;
        const rows = value.sources ?? [];
        setSources(rows);
        setSupported(value.supported);
        setSource(rows[0]?.id ?? "");
      },
      () => {
        if (active) setError("agents.browserProfileError");
      },
    );
    return () => {
      active = false;
    };
  }, [browser, source, retry]);
  useEffect(() => {
    if (!source || mode !== "custom") return;
    let active = true;
    setScan(undefined);
    setError(undefined);
    void browser.setup({ kind: "preview_import", source, history, cookies }).then(
      (value) => {
        if (!active) return;
        if (!value.importPreview) {
          setError("agents.browserProfileError");
          return;
        }
        setScan(value.importPreview);
        const valid = new Set([
          ...value.importPreview.startup,
          ...value.importPreview.bookmarks,
          ...value.importPreview.frequent,
          ...(value.importPreview.cookieSites ?? []),
        ]);
        setChosen((previous) => previous.filter((site) => valid.has(site)));
      },
      () => {
        if (active) setError("agents.browserProfileError");
      },
    );
    return () => {
      active = false;
    };
  }, [browser, source, history, cookies, retry, mode]);
  const blocked =
    !scan || (cookies && scan.cookiesUnavailable) || (history && scan.historyUnavailable);
  const groups = scan
    ? [
        { name: t("agents.browserStartSites"), sites: scan.startup },
        { name: t("agents.browserSites"), sites: scan.bookmarks },
        { name: t("agents.browserFrequent"), sites: scan.frequent },
        { name: t("agents.browserCookieSites"), sites: scan.cookieSites ?? [] },
      ]
    : [];
  const rows = groups.flatMap((group) =>
    group.sites
      .filter((site) => new URL(site).host.includes(filter.toLowerCase().trim()))
      .map((site) => ({ site, group: group.name })),
  );
  const all = rows.length > 0 && rows.every((r) => chosen.includes(r.site));
  const clearSelection = all || chosen.length === 128;
  async function confirm() {
    if (
      !source ||
      blocked ||
      !chosen.length ||
      saving ||
      (agent && !available.some((a) => a.id === agent))
    )
      return;
    setSaving(true);
    setError(undefined);
    try {
      attempt.current = crypto.randomUUID();
      const data = await browser.setup({
        attempt: attempt.current,
        kind: "import",
        source,
        sites: chosen,
        cookies,
        ...(agent
          ? {
              access: {
                agentId: agent,
                intent: interact ? ("interact" as const) : ("read" as const),
                sites: chosen,
              },
            }
          : {}),
      });
      attempt.current = undefined;
      committed(data);
      setResult(data);
    } catch (cause) {
      setError(importError(cause));
    } finally {
      attempt.current = undefined;
      setSaving(false);
    }
  }
  async function quickImport() {
    if (!source || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const id = crypto.randomUUID();
      attempt.current = id;
      const prepared = await browser.setup({
        kind: "preview_import",
        source,
        history: false,
        cookies: true,
      });
      if (attempt.current !== id) return;
      const preview = prepared.importPreview;
      if (!preview) throw new Error("browserProfileError");
      setScan(preview);
      if (preview.cookiesUnavailable) throw new Error("chrome_cookies_unavailable");
      const sites = [
        ...new Set([
          ...(preview.cookieSites ?? []),
          ...preview.startup,
          ...preview.bookmarks,
          ...preview.frequent,
        ]),
      ].slice(0, 128);
      if (!sites.length) throw new Error("chrome_cookies_empty");
      const data = await browser.setup({
        attempt: id,
        kind: "import",
        source,
        sites,
        cookies: true,
      });
      attempt.current = undefined;
      setPortal("");
      committed(data);
      setResult(data);
    } catch (cause) {
      setError(importError(cause));
    } finally {
      attempt.current = undefined;
      setSaving(false);
    }
  }
  if (result)
    return (
      <div className="chrome-import">
        <div role="status">
          {result.cookieImport && <p>{t("agents.browserCookieResult", result.cookieImport)}</p>}
          <p>{t("agents.browserCookieResultHelp")}</p>
        </div>
        <Button autoFocus type="button" onClick={() => complete(result, portal || undefined)}>
          {t(portal ? "agents.browserCookieDoneOpen" : "agents.browserCookieDone")}
        </Button>
      </div>
    );
  return (
    <fieldset
      className="chrome-import"
      disabled={saving}
      aria-label={t("agents.browserImportSites")}
    >
      <legend>{t("agents.browserImportSites")}</legend>
      {mode === "quick" ? (
        <div className="chrome-quick">
          {sources && sources.length > 1 && (
            <label>
              {t("agents.browserSource")}
              <select
                autoFocus
                value={source}
                onChange={(e) => {
                  setScan(undefined);
                  setError(undefined);
                  setPortal("");
                  setSource(e.target.value);
                }}
              >
                {sources.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name} · {row.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {sources?.length === 1 && (
            <label>
              {t("agents.browserSource")}
              <span className="chrome-quick-profile">{sources[0]?.name}</span>
            </label>
          )}
          {sources?.length === 0 && <p>{t("agents.browserEmptySources")}</p>}
          {source && !supported && <p role="status">{t("agents.browserCookieUnsupported")}</p>}
          {source && (
            <>
              <Button
                type="button"
                size="lg"
                className="chrome-quick-submit w-full"
                disabled={saving || !sources?.length || !supported}
                onClick={() => void quickImport()}
              >
                {t(saving ? "agents.browserCookieImporting" : "agents.browserQuickImport")}
              </Button>
              <p>{t("agents.browserQuickHelp")}</p>
            </>
          )}
          {!sources && !error && <p role="status">{t("common.loading")}</p>}
        </div>
      ) : !configure ? (
        <>
          {!!sources?.length && (
            <label>
              {t("agents.browserSource")}
              <select
                autoFocus
                value={source}
                onChange={(e) => {
                  setScan(undefined);
                  setSource(e.target.value);
                  setChosen([]);
                  setHistory(false);
                  setCookies(false);
                  setFilter("");
                  setPortal("");
                  setAgent("");
                  setInteract(false);
                }}
              >
                {sources.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name} · {row.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {sources?.length === 0 && <p>{t("agents.browserEmptySources")}</p>}
          {source && (
            <label className="chrome-check">
              <input
                type="checkbox"
                checked={history}
                onChange={(e) => {
                  setScan(undefined);
                  setHistory(e.target.checked);
                  setAgent("");
                  setInteract(false);
                }}
              />
              {t("agents.browserUseHistory")}
            </label>
          )}
          {source && supported && (
            <label className="chrome-check">
              <input
                type="checkbox"
                checked={cookies}
                onChange={(e) => {
                  setScan(undefined);
                  setCookies(e.target.checked);
                }}
              />
              {t("agents.browserImportCookies")}
            </label>
          )}
          {cookies && <p>{t("agents.browserCookieHelp")}</p>}
          {scan?.cookiesUnavailable && (
            <p role="status">{t("agents.browserCookiePreviewFailed")}</p>
          )}
          {scan?.historyUnavailable && <p role="status">{t("agents.browserHistoryUnavailable")}</p>}
          {(!sources || (source && !scan)) && !error && <p role="status">{t("common.loading")}</p>}
          {scan && (
            <>
              <p>{t("agents.browserImportHint")}</p>
              {groups.reduce((total, group) => total + group.sites.length, 0) > 6 && (
                <input
                  type="search"
                  placeholder={t("agents.browserFilterSites")}
                  aria-label={t("agents.browserFilterSites")}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              )}
              {rows.length === 0 ? (
                <p role="status">{t("agents.browserNoSites")}</p>
              ) : (
                <>
                  <div className="chrome-selection">
                    <span>
                      {chosen.length === 128
                        ? t("agents.browserSiteLimit")
                        : t("agents.browserChosenSites", { count: chosen.length })}
                    </span>
                    <button
                      type="button"
                      className="focus-outline"
                      onClick={() => {
                        setChosen(
                          clearSelection
                            ? chosen.length === 128 && !all
                              ? []
                              : chosen.filter((site) => !rows.some((row) => row.site === site))
                            : [...new Set([...chosen, ...rows.map((r) => r.site)])].slice(0, 128),
                        );
                      }}
                    >
                      {t(clearSelection ? "agents.browserUnselect" : "agents.browserSelectSites")}
                    </button>
                  </div>
                  <div className="chrome-sites">
                    {rows.map(({ site, group }) => (
                      <label className="chrome-check" key={site} title={site}>
                        <input
                          type="checkbox"
                          checked={chosen.includes(site)}
                          disabled={chosen.length >= 128 && !chosen.includes(site)}
                          onChange={(e) => {
                            setChosen(
                              e.target.checked
                                ? [...chosen, site]
                                : chosen.filter((s) => s !== site),
                            );
                          }}
                        />
                        <bdi>{new URL(site).host}</bdi>
                        <small>{group}</small>
                      </label>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <div className="chrome-selection">
            <bdi>{sources?.find((row) => row.id === source)?.name}</bdi>
            <span>{t("agents.browserChosenSites", { count: chosen.length })}</span>
          </div>
          <label>
            {t("agents.browserLoginSite")}
            <select autoFocus value={portal} onChange={(e) => setPortal(e.target.value)}>
              <option value="">{t("agents.browserLoginLater")}</option>
              {chosen.map((site) => (
                <option value={site} key={site}>
                  {new URL(site).host}
                </option>
              ))}
            </select>
          </label>
          <p>{t(cookies ? "agents.browserCookieHelp" : "agents.browserSignInOnce")}</p>
          <label>
            {t("agents.browserSiteAgent")}
            <select
              value={agent}
              onChange={(e) => {
                setAgent(e.target.value);
                setInteract(false);
              }}
            >
              <option value="">{t("agents.browserUserOnly")}</option>
              {available.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.display_name || a.name}
                </option>
              ))}
            </select>
          </label>
          {scan?.reimport && <p>{t("agents.browserReplaceSites")}</p>}
          {agents.isError && <p role="alert">{t("agents.browserAgentListFailed")}</p>}
          {agent && (
            <>
              <label className="chrome-check">
                <input
                  type="checkbox"
                  checked={interact}
                  onChange={(e) => setInteract(e.target.checked)}
                />
                {t("agents.browserPermitInteraction")}
              </label>
              <p>{t(interact ? "agents.browserGrantInteraction" : "agents.browserGrantRead")}</p>
              <div className="chrome-sites chrome-grant-sites">
                {chosen.map((site) => (
                  <bdi key={site}>{new URL(site).host}</bdi>
                ))}
              </div>
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-error">
          {t(error)}
        </p>
      )}
      {((mode === "quick" && !sources && error) ||
        (mode === "custom" &&
          !configure &&
          (error || scan?.cookiesUnavailable || scan?.historyUnavailable))) && (
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setScan(undefined);
            setError(undefined);
            setRetry((n) => n + 1);
          }}
        >
          {t("agents.browserRetry")}
        </Button>
      )}
      <div className="chrome-import-actions">
        <span className="chrome-import-action-group">
          {mode === "custom" && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                if (configure) {
                  setAgent("");
                  setInteract(false);
                  setConfigure(false);
                  setError(undefined);
                } else {
                  setMode("quick");
                  setPortal("");
                  setError(undefined);
                }
              }}
            >
              {t(configure ? "agents.browserImportBack" : "agents.browserQuickBack")}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            autoFocus={!!sources && sources.length === 0}
            disabled={saving}
            onClick={cancel}
          >
            {t("agents.browserCancel")}
          </Button>
        </span>
        {mode === "quick" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving || !source}
            onClick={() => {
              setMode("custom");
              setError(undefined);
            }}
          >
            {t("agents.browserQuickCustom")}
          </Button>
        ) : configure ? (
          <Button
            type="button"
            size="sm"
            disabled={blocked || (!!agent && !available.some((a) => a.id === agent))}
            onClick={() => void confirm()}
          >
            {t(saving ? "agents.browserCookieImporting" : "agents.browserImportConfirm")}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={blocked || !chosen.length}
            onClick={() => {
              setPortal("");
              setConfigure(true);
            }}
          >
            {t("agents.browserImportNext")}
          </Button>
        )}
      </div>
    </fieldset>
  );
}
