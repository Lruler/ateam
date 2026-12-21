import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BrowserSetup, SidebarBrowserState } from "@ateam/shared";
import { Brandmark } from "@/components/brand/brandmark";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CloseIcon,
  ChevronDownIcon,
  UserIcon,
  DownloadIcon,
  RefreshIcon,
  SearchIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import { ChromeImport } from "@/features/agents/components/chrome-import";
import { WorkBrowserProfiles } from "@/features/agents/components/work-browser-profiles";
import { getPlatform } from "@/platform";
import type { LocalPreview } from "./local-preview-context";
import { useBrowserBounds } from "./use-browser-bounds";
import { browserAddress } from "./browser-address";
import "./browser-sidebar.css";

type Props = { preview: LocalPreview; visible: boolean };
function Address({
  initial,
  home,
  visible,
  go,
}: {
  initial: string;
  home: boolean;
  visible: boolean;
  go: (text: string, button: HTMLButtonElement) => boolean;
}) {
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const submit = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (
      home &&
      visible &&
      input.current?.getClientRects().length &&
      !document.activeElement?.matches("textarea, input, [contenteditable=true]")
    )
      input.current.focus({ preventScroll: true });
  }, [home, visible]);
  return (
    <div className="browser-address">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (submit.current && go(draft ?? initial, submit.current)) {
            setDraft(undefined);
            setInvalid(false);
            input.current?.blur();
          } else setInvalid(true);
        }}
      >
        {home && <SearchIcon aria-hidden />}
        <input
          ref={input}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={t("agents.browserAddress")}
          aria-label={t("agents.browserAddress")}
          aria-invalid={invalid}
          value={draft ?? initial}
          onFocus={(e) => {
            if (!home) e.target.select();
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              setDraft(undefined);
              setInvalid(false);
              input.current?.blur();
            }
          }}
        />
        <button
          ref={submit}
          type="submit"
          className="focus-outline"
          disabled={!(draft ?? initial).trim()}
          aria-label={t("agents.browserGo")}
        >
          <ArrowRightIcon aria-hidden />
        </button>
      </form>
      {invalid && <p role="alert">{t("agents.browserBadAddress")}</p>}
    </div>
  );
}

export function BrowserAccounts({
  visible,
  open,
}: {
  visible: boolean;
  open: (url: string, id: string) => void;
}) {
  const browser = getPlatform().browser;
  const [setup, setSetup] = useState<BrowserSetup>();
  const [mode, setMode] = useState<"profile" | "import">();
  const [error, setError] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const current = setup?.profiles?.find((p) => p.id === setup.active);
  useEffect(() => {
    setMode(undefined);
    if (!browser || !visible) return;
    let active = true;
    setError(false);
    void browser.setup({ kind: "profiles" }).then(
      (data) => {
        if (active) setSetup(data);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [browser, visible]);
  if (!browser) return null;
  function close() {
    setMode(undefined);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  return (
    <div
      className="browser-import"
      onKeyDown={(event) => {
        if (event.key === "Escape" && mode) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="browser-accounts">
        <button
          type="button"
          className="browser-import-trigger focus-outline"
          title={t("agents.browserManageProfile")}
          aria-expanded={mode === "profile"}
          onClick={(e) => {
            trigger.current = e.currentTarget;
            setMode(mode === "profile" ? undefined : "profile");
          }}
        >
          <UserIcon aria-hidden />
          <span className="truncate">{current?.name ?? t("agents.browserWork")}</span>
          <ChevronDownIcon aria-hidden />
        </button>
        <button
          type="button"
          className="browser-import-trigger focus-outline"
          aria-expanded={mode === "import"}
          onClick={(e) => {
            trigger.current = e.currentTarget;
            setMode(mode === "import" ? undefined : "import");
          }}
        >
          <DownloadIcon aria-hidden />
          {t("agents.browserImportSites")}
        </button>
      </div>
      {mode && (
        <div className="browser-sources">
          {mode === "profile" && (
            <button
              type="button"
              className="browser-account-close focus-outline"
              aria-label={t("agents.browserCancel")}
              onClick={close}
            >
              <CloseIcon className="size-4" />
            </button>
          )}
          {mode === "profile" ? (
            <WorkBrowserProfiles
              browser={browser}
              onCommitted={(data) => {
                setSetup(data);
                setError(false);
              }}
              onUpdated={(data) => {
                setSetup(data);
                setError(false);
                close();
              }}
            />
          ) : (
            <ChromeImport
              browser={browser}
              cancel={close}
              committed={(data) => {
                setSetup(data);
                setError(false);
              }}
              complete={(data, site) => {
                close();
                if (site && data.active) open(site, data.active);
              }}
            />
          )}
        </div>
      )}
      {error && <p role="alert">{t("agents.browserProfileError")}</p>}
    </div>
  );
}

export function BrowserSidebar({ preview, visible }: Props) {
  const browser = getPlatform().browser;
  const [page, setPage] = useState<SidebarBrowserState>();
  const slot = useRef<HTMLDivElement>(null);
  const id = page?.id;
  const local = preview.request;
  const home = !local && !page;
  const end = useCallback(() => {
    setPage(undefined);
    if (local) preview.clearPage();
  }, [preview, local]);
  useLayoutEffect(() => {
    if (!browser) return;
    return browser.onBrowse((next) => setPage((prev) => (prev?.id === next.id ? next : prev)));
  }, [browser]);
  useLayoutEffect(() => {
    if (local || preview.tab === null) setPage(undefined);
  }, [local?.id, preview.tab]);
  useLayoutEffect(
    () => () => {
      if (browser && id) void browser.browse({ op: "close", id }).catch(() => {});
    },
    [browser, id],
  );
  useBrowserBounds(
    slot,
    !!page && !page.shared && !page.failed && visible && !local,
    useCallback(
      (bounds) => {
        if (browser && id) void browser.browse({ op: "mount", id, bounds }).catch(() => {});
      },
      [browser, id],
    ),
  );
  function navigate(url: string, profileId?: string) {
    if (!browser) return false;
    const key = id ?? crypto.randomUUID();
    if (local) preview.clearPage();
    setPage({ id: key, url, loading: true, failed: false, back: !!page, forward: false });
    void browser
      .browse({ op: "navigate", url, id: key, profileId })
      .catch(() =>
        setPage((old) => (old?.id === key ? { ...old, failed: true, loading: false } : old)),
      );
    return true;
  }
  function submit(text: string, button: HTMLButtonElement) {
    const result = browserAddress(text);
    if (!result) return false;
    if (result.kind === "local") {
      setPage(undefined);
      preview.open(result.url, button);
      return true;
    }
    return navigate(result.url);
  }
  const address = (
    <Address
      home={home}
      key={home ? "home" : (local?.id ?? "web")}
      visible={visible}
      go={submit}
      initial={local?.source.kind === "url" ? local.source.url : (page?.url ?? "")}
    />
  );
  if (!local && page?.shared)
    return (
      <p role="status" className="m-auto p-4 text-sm text-text-secondary">
        {t("agents.browserShared")}
      </p>
    );
  if (home)
    return (
      <div className="browser-home">
        <div className="browser-start">
          <Brandmark className="browser-mark" />
          {address}
          <BrowserAccounts visible={visible} open={navigate} />
        </div>
      </div>
    );
  const control = (op: "back" | "forward" | "reload") => {
    if (!id || !browser) return;
    if (op === "back" && !page?.back) {
      end();
      return;
    }
    if (op === "reload" && page?.failed) {
      navigate(page.url);
      return;
    }
    void browser.browse({ op, id }).catch(() => {});
  };
  return (
    <>
      <div className="browser-toolbar">
        <button
          className="focus-outline"
          type="button"
          title={t("agents.browserSearchHome")}
          aria-label={t("agents.browserSearchHome")}
          onClick={end}
        >
          <Brandmark className="size-5" />
        </button>
        {!local &&
          page &&
          (["back", "forward", "reload"] as const).map((op) => {
            const { Icon, label } = {
              back: { Icon: ArrowLeftIcon, label: t("agents.browserBack") },
              forward: { Icon: ArrowRightIcon, label: t("agents.browserForward") },
              reload: { Icon: RefreshIcon, label: t("agents.browserReload") },
            }[op];
            return (
              <button
                type="button"
                key={op}
                title={label}
                aria-label={label}
                className="focus-outline"
                disabled={op === "forward" && !page.forward}
                onClick={() => control(op)}
              >
                <Icon aria-hidden />
              </button>
            );
          })}
        {address}
      </div>
      {!local && page && (
        <>
          {page.loading && (
            <div
              role="status"
              aria-label={t("agents.browserLoading")}
              className="browser-progress"
            />
          )}
          {page.failed ? (
            <p role="alert" className="m-auto text-sm text-text-muted">
              {t("agents.browserPageError")}
            </p>
          ) : (
            <div className="min-h-0 flex-1" ref={slot} />
          )}
        </>
      )}
    </>
  );
}
