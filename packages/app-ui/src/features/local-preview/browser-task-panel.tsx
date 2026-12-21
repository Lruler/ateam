import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { BrowserCapability } from "@ateam/client";
import type { BrowserPanelCommand, BrowserPanelResult, BrowserTask } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { WorkBrowserProfiles } from "@/features/agents/components/work-browser-profiles";
import { ChromeConnection } from "@/features/agents/components/current-chrome-card";
import { GlobeIcon, ShieldCheckIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { useBrowserBounds } from "./use-browser-bounds";
import { getPlatform } from "@/platform";
import { type LocalPreview } from "./local-preview-context";

export function useBrowserTasks(
  id: string | undefined,
  preview: LocalPreview | null | undefined,
  mayReveal: boolean,
) {
  const browser = preview && id ? getPlatform().browser : undefined;
  const [view, setView] = useState<{ id: string; tasks: BrowserTask[] }>();
  const reveal = useRef(mayReveal);
  reveal.current = mayReveal;
  const latest = useRef(preview);
  latest.current = preview;
  useLayoutEffect(() => {
    if (!browser || !id) return;
    let revision = 0;
    let known = new Set<string>();
    const load = () => {
      const at = ++revision;
      void browser.panel({ type: "list", conversationId: id }).then(
        ({ tasks = [] }) => {
          if (revision !== at) return;
          const open = tasks.some((task) => !known.has(task.taskId));
          known = new Set(tasks.map((task) => task.taskId));
          setView({ id, tasks });
          if (open && reveal.current && !latest.current?.tab) latest.current?.showTab("web");
        },
        () => {
          if (revision === at) setView(undefined);
        },
      );
    };
    const stop = browser.onChange((changed) => {
      if (changed === id) load();
    });
    load();
    return () => {
      revision++;
      stop();
    };
  }, [browser, id]);
  return browser && view?.id === id ? view?.tasks : undefined;
}

type Control = Extract<BrowserPanelCommand, { type: "control" }>["action"];
function identity(task: BrowserTask) {
  return { taskId: task.taskId, controlEpoch: task.controlEpoch };
}
function label(task: BrowserTask) {
  if (task.status === "profile") return t("agents.browserChooseProfile");
  if (task.status === "login") return t("agents.browserLogin");
  if (task.status === "verify") return t("agents.browserVerify");
  if (task.status === "denied") return t("agents.browserDenied");
  if (task.status === "unknown") return t("agents.browserUnknown");
  if (task.status === "failed" || task.status === "disconnected") return t("agents.browserError");
  if (task.status === "select")
    return t(task.sidebar ? "agents.browserAuthorize" : "agents.browserSelect");
  if (task.owner === "agent" && task.busy && task.activityLabel) {
    return t(
      (
        {
          open: "agents.browserLoading",
          read: "agents.browserReading",
          click: "agents.browserClicking",
          fill: "agents.browserFilling",
          scroll: "agents.browserScrolling",
          tab: "agents.browserSwitching",
          screenshot: "agents.browserCapturing",
        } as const
      )[task.activityLabel],
    );
  }
  if (task.status === "connect") return t("agents.browserAuthorize");
  if (task.status === "connecting") return t("agents.browserLoading");
  return t(task.owner === "agent" ? "agents.browserActive" : "agents.browserPaused");
}
export function BrowserTaskPanel({ task, requester }: { task: BrowserTask; requester: string }) {
  const browser = getPlatform().browser!;
  const [error, setError] = useState(false);
  const [changed, setChanged] = useState(false);
  const [tabs, setTabs] = useState<BrowserPanelResult["tabs"]>();
  const human = task.owner === "user";
  const chrome = task.backend === "chrome";
  const connect = chrome && ["connect", "disconnected", "failed"].includes(task.status);
  const select = task.status === "select";
  const loadTabs = () =>
    browser.panel({ type: "tabs", ...identity(task) }).then(
      (result) => setTabs(result.tabs),
      () => setError(true),
    );
  useEffect(() => {
    if (select && chrome) void loadTabs();
  }, [select, chrome, task.controlEpoch]);
  const run = async (cmd: BrowserPanelCommand) => {
    setError(false);
    setChanged(false);
    try {
      await browser.panel(cmd);
    } catch (e) {
      if (String(e).includes("stale_page")) setChanged(true);
      else setError(true);
    }
  };
  const control = (action: Control) => run({ type: "control", ...identity(task), action });
  const show =
    task.status !== "profile" &&
    !connect &&
    !select &&
    !["connecting", "disconnected", "denied", "failed"].includes(task.status);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="browser-task-bar" data-busy={task.busy && !human}>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-text-primary">
            <span role="status" className="truncate" title={label(task)}>
              {label(task)}
            </span>
            <span className="browser-intent">
              {t(task.intent === "read" ? "agents.browserReadMode" : "agents.browserWriteMode")}
            </span>
          </div>
          <div className="truncate text-text-secondary" title={task.origin}>
            {chrome
              ? "Chrome"
              : task.borrowed
                ? t("agents.browserHomeTask")
                : task.work
                  ? t("agents.browserWork")
                  : t("agents.browserEmbedded")}
            {(task.tabs ?? 1) > 1 && (
              <span>
                {" "}
                · {(task.activeTab ?? 0) + 1}/{task.tabs}
              </span>
            )}
            {task.origin ? " · " + task.origin.replace(/^https?:\/\//, "") : ""}
          </div>
          {task.expectedAccount && (
            <div className="truncate text-text-secondary">
              {t("agents.requestedAccount")} <bdi>{task.expectedAccount}</bdi>
            </div>
          )}
        </div>
        {human && (task.tabs ?? 0) > 1 && ["handoff", "login", "verify"].includes(task.status) && (
          <select
            aria-label={t("agents.browserChooseTab")}
            className="rounded bg-bg-floating text-xs focus-outline"
            value={task.activeTab}
            disabled={task.busy}
            onChange={(e) =>
              void run({ type: "switch", ...identity(task), index: Number(e.target.value) })
            }
          >
            {Array.from({ length: task.tabs! }, (_, i) => (
              <option key={i} value={i}>
                {i + 1} / {task.tabs}
              </option>
            ))}
          </select>
        )}
        {show && (
          <Button
            size="sm"
            disabled={human && task.busy}
            onClick={() => void control(human ? "return" : "take")}
          >
            {t(human ? "agents.browserReturn" : "agents.browserTake")}
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          disabled={task.busy}
          onClick={() => void control("finish")}
        >
          {t("agents.browserFinish")}
        </Button>
      </div>
      {changed && (
        <p role="alert" className="p-2 text-xs text-text-secondary">
          {t("agents.browserSiteChanged")}
        </p>
      )}
      {error && (
        <p role="alert" className="p-2 text-xs text-error">
          {t("agents.browserError")}
        </p>
      )}
      {task.status === "profile" ? (
        <div className="m-auto w-full max-w-sm overflow-auto p-4">
          <WorkBrowserProfiles browser={browser} task={task} />
        </div>
      ) : connect ? (
        <div className="m-auto w-full max-w-sm overflow-auto rounded-xl border border-border-subtle bg-bg-floating p-4">
          <ChromeConnection
            browser={browser}
            scope={task.borrowed ? "tab" : task.intent}
            continueTask={() => control("retry")}
          />
        </div>
      ) : select && task.sidebar ? (
        <div className="browser-share">
          <ShieldCheckIcon aria-hidden className="size-6 text-accent" />
          <h3>{t("agents.browserChooseCurrent")}</h3>
          <div className="browser-share-site">
            <GlobeIcon aria-hidden className="size-4 shrink-0" />
            <bdi>{task.sidebar.origin}</bdi>
          </div>
          <p>
            {requester} ·{" "}
            {t(task.intent === "read" ? "agents.browserShareRead" : "agents.browserShareInteract")}
          </p>
          <Button
            disabled={task.busy}
            className="w-full"
            onClick={() =>
              void run({ type: "bind_sidebar", ...identity(task), key: task.sidebar!.key })
            }
          >
            {t("agents.browserShareCurrent")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            disabled={task.busy}
            onClick={() => void run({ type: "use_chrome", ...identity(task) })}
          >
            {t("agents.browserUseChrome")}
          </Button>
        </div>
      ) : select ? (
        <div className="flex min-h-0 flex-col gap-2 overflow-auto p-3">
          {tabs?.map((tab) => (
            <button
              key={tab.targetId}
              disabled={task.busy}
              className="rounded-lg border border-border-subtle px-3 py-2 text-left hover:bg-bg-hover focus-outline"
              onClick={() => void run({ type: "bind", ...identity(task), targetId: tab.targetId })}
            >
              <div className="truncate text-sm text-text-primary">{tab.title || tab.origin}</div>
              <div className="truncate text-xs text-text-muted">{tab.origin}</div>
            </button>
          ))}
          {tabs?.length === 0 && (
            <p className="text-xs text-text-muted">{t("agents.browserEmpty")}</p>
          )}
          <Button size="sm" variant="outline" onClick={() => void loadTabs()}>
            {t("agents.browserRefresh")}
          </Button>
        </div>
      ) : show ? (
        <BrowserViewport
          key={task.controlEpoch + "-" + task.activeTab}
          browser={browser}
          task={task}
        />
      ) : (
        <div className="m-auto p-4 text-sm text-text-secondary">{label(task)}</div>
      )}
      {task.canUseChrome &&
        human &&
        ["failed", "login", "denied", "verify"].includes(task.status) && (
          <div className="flex justify-end border-t border-border-subtle p-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={task.busy}
              onClick={() => void run({ type: "use_chrome", ...identity(task) })}
            >
              {t("agents.browserUseChrome")}
            </Button>
          </div>
        )}
      {chrome && human && show && (
        <div className="flex justify-end border-t border-border-subtle p-1">
          <Button size="xs" variant="ghost" onClick={() => void control("focus")}>
            {t("agents.browserFocus")} ↗
          </Button>
        </div>
      )}
    </div>
  );
}

function BrowserViewport({ browser, task }: { browser: BrowserCapability; task: BrowserTask }) {
  const slot = useRef<HTMLDivElement>(null);
  const writing = useRef<HTMLTextAreaElement>(null);
  const [frame, setFrame] = useState<{ src: string; version: number }>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const human = task.owner === "user";
  const native = task.backend === "embedded";
  const { taskId, controlEpoch } = task;
  useBrowserBounds(
    slot,
    native,
    useCallback(
      (bounds) => {
        void browser.panel({ type: "mount", taskId, controlEpoch, bounds }).catch(() => {});
      },
      [browser, taskId, controlEpoch],
    ),
  );

  useEffect(() => {
    if (native) return;
    let stop = false,
      timer: ReturnType<typeof setTimeout>,
      previous: string | undefined,
      quiet = 0;
    const pull = async () => {
      try {
        if (!document.hidden && slot.current?.getClientRects().length) {
          const result = await browser.panel({ type: "frame", taskId, controlEpoch, previous });
          if (stop) return;
          if (result.jpeg && result.pageVersion !== undefined) {
            previous = result.digest;
            setFrame({ src: "data:image/jpeg;base64," + result.jpeg, version: result.pageVersion });
            quiet = 0;
          } else if (result.pageVersion !== undefined) {
            const version = result.pageVersion;
            setFrame((old) => (old && old.version !== version ? { ...old, version } : old));
            quiet++;
          }
          setError(false);
        }
      } catch {
        if (!stop) {
          setError(true);
          quiet++;
        }
      }
      if (!stop) timer = setTimeout(pull, human ? 160 : quiet > 4 ? 1100 : 300);
    };
    void pull();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [browser, taskId, controlEpoch, native, human, refresh]);

  function input(command: BrowserPanelCommand) {
    void browser.panel(command).catch(() => setError(true));
  }
  function point(event: MouseEvent<HTMLImageElement>, deltaY?: number) {
    if (!human || !frame || native) return;
    const r = event.currentTarget.getBoundingClientRect();
    writing.current?.focus({ preventScroll: true });
    input({
      type: "pointer",
      taskId,
      controlEpoch,
      pageVersion: frame.version,
      x: (event.clientX - r.left) / r.width,
      y: (event.clientY - r.top) / r.height,
      deltaY,
    });
  }
  return (
    <div
      ref={slot}
      role="group"
      aria-label={label(task)}
      className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-bg-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
      onKeyDown={(event) => {
        if (
          !human ||
          native ||
          !frame ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.nativeEvent.isComposing
        )
          return;
        // Printable input is committed by the textarea, including IME and paste.
        if (event.key.length === 1) return;
        if (!/^(Enter|Backspace|Delete|Arrow(Up|Down|Left|Right))$/.test(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        input({ type: "key", taskId, controlEpoch, pageVersion: frame.version, key: event.key });
      }}
    >
      {human && !native && frame && (
        <textarea
          ref={writing}
          aria-label={t("agents.browserTextInput")}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className="absolute left-1 top-1 size-px resize-none opacity-0"
          onInput={(event) => {
            if ((event.nativeEvent as InputEvent).isComposing) return;
            const text = event.currentTarget.value;
            event.currentTarget.value = "";
            if (!text) return;
            if (text.length > 128) {
              setError(true);
              return;
            }
            input({
              type: "key",
              taskId,
              controlEpoch,
              pageVersion: frame.version,
              key: text,
              literal: true,
            });
          }}
          onCompositionEnd={(event) => {
            const target = event.currentTarget;
            // Some webviews deliver the final input before compositionend.
            queueMicrotask(() => {
              if (target.isConnected && target.value)
                target.dispatchEvent(new Event("input", { bubbles: true }));
            });
          }}
        />
      )}
      {!native && frame && (
        <img
          alt={task.origin}
          draggable={false}
          src={frame.src}
          className={
            "max-h-full max-w-full select-none " + (human ? "cursor-default" : "cursor-not-allowed")
          }
          title={human ? undefined : t("agents.browserReadOnly")}
          onClick={(e) => point(e)}
          onWheel={(e) => point(e, Math.max(-2000, Math.min(2000, e.deltaY)))}
        />
      )}
      {!native && !frame && !error && (
        <div className="text-xs text-text-muted">{t("agents.browserLoading")}</div>
      )}
      {error && (
        <Button className="absolute bottom-3" size="sm" onClick={() => setRefresh((n) => n + 1)}>
          {t("agents.browserRetry")}
        </Button>
      )}
    </div>
  );
}
