import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  LocalPreviewCapability,
  PreviewElementInspection,
  PreviewInspectorAction,
} from "@silverhand/client";
import { Button } from "@/components/ui/button";
import { ArrowUpIcon, CloseIcon, EditIcon, SelectTextIcon, UndoIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { sendElementMessage } from "@/features/messages/element-message-composer";
import {
  encodePreviewElement,
  previewElementReference,
} from "@/features/messages/model/preview-element-reference";
import { useLocalPreviewOverlay } from "./local-preview-context";
import { inspectorPopoverPosition } from "./inspector-popover-position";

export interface InspectorChatTarget {
  id: string;
  title: string;
}

export function LocalPreviewInspector({
  capability,
  requestId,
  location,
  documentKey,
  webOrigin,
  chatTarget,
  onDismiss,
}: {
  capability: LocalPreviewCapability;
  requestId: number;
  location: string;
  documentKey: string;
  webOrigin?: string;
  chatTarget: InspectorChatTarget | null;
  onDismiss(): void;
}) {
  const [element, setElement] = useState<PreviewElementInspection | null>(null);
  const [frameUrl, setFrameUrl] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"edit" | "chat" | "send" | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const titleId = useId();
  const selected = element !== null;

  useLocalPreviewOverlay(selected);

  useEffect(() => {
    alive.current = true;
    let current = true;
    const unlisten = capability.onNavigation((id) => {
      if (id === requestId) onDismiss();
    });
    void capability.inspect(requestId, { kind: "pick" }).then(
      (result) => {
        if (!current) return;
        if (!result) {
          onDismiss();
          return;
        }
        setElement(result);
        setText(result.text ?? "");
      },
      () => {
        if (!current) return;
        toast.error(t("messages.previewEditFailed"));
        onDismiss();
      },
    );
    return () => {
      alive.current = false;
      current = false;
      unlisten();
      void capability.inspect(requestId, { kind: "cancel" }).catch(() => {});
    };
  }, [capability, requestId, onDismiss]);

  const frame = element?.frame;
  useLayoutEffect(() => {
    if (!frame?.byteLength) return;
    const url = URL.createObjectURL(new Blob([Uint8Array.from(frame)], { type: "image/jpeg" }));
    setFrameUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [frame]);

  const anchor = element?.anchor;
  useLayoutEffect(() => {
    const page = layer.current;
    const bubble = dialog.current;
    if (!anchor || !page || !bubble) return;
    const position = () => {
      const { left, top } = inspectorPopoverPosition(
        anchor,
        { width: page.clientWidth, height: page.clientHeight },
        { width: bubble.offsetWidth, height: bubble.offsetHeight },
      );
      bubble.style.left = left + "px";
      bubble.style.top = top + "px";
    };
    const resize = new ResizeObserver(position);
    resize.observe(page);
    resize.observe(bubble);
    position();
    return () => resize.disconnect();
  }, [anchor]);

  useEffect(() => {
    if (selected) input.current?.focus({ preventScroll: true });
  }, [selected, editing]);

  if (!element || !anchor) return null;

  const page = webOrigin ? webOrigin + element.pagePath : location;
  const reference = previewElementReference(page, element);
  const title = reference.text?.slice(0, 64) || t("messages.previewElementReference");
  const run = async (action: () => Promise<void | false>, failure: "send" | "edit") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      if ((await action()) !== false && alive.current) onDismiss();
    } catch {
      if (alive.current) setError(failure);
      else if (failure === "send") toast.error(t("messages.previewSendFailed"));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const change = (action: PreviewInspectorAction) =>
    run(async () => {
      if (!(await capability.inspect(requestId, action)))
        throw new Error("Element selection changed");
    }, "edit");

  const send = () => {
    const draft = prompt.trim();
    if (inFlight.current || !draft || !chatTarget) return;
    void run(async () => {
      const preview = webOrigin
        ? await capability.shareWithAgent(requestId, element.selection, chatTarget.id)
        : null;
      if (!alive.current) return false;
      const message = sendElementMessage(
        chatTarget.id,
        documentKey,
        draft,
        encodePreviewElement(preview ? { ...reference, preview } : reference),
      );
      if (!message) {
        setError("chat");
        return false;
      }
      await message;
    }, "send");
  };

  const close = () => {
    if (!inFlight.current) onDismiss();
  };
  const icon =
    "flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary hover:bg-bg-hover focus-outline disabled:opacity-40";
  const displayPosition = {
    left: anchor.x * 100 + "%",
    top: anchor.y * 100 + "%",
    width: anchor.width * 100 + "%",
    height: anchor.height * 100 + "%",
  };

  return (
    <div
      ref={layer}
      data-preview-element-layer
      className="absolute inset-0 z-10 overflow-hidden bg-bg-base"
    >
      {frameUrl && (
        <img
          aria-hidden="true"
          src={frameUrl}
          alt=""
          className="pointer-events-none absolute inset-0 size-full select-none object-fill"
        />
      )}
      <button
        type="button"
        aria-label={t("common.close")}
        tabIndex={-1}
        onClick={close}
        className="absolute inset-0 cursor-default bg-black/5"
      />
      <div
        aria-hidden="true"
        style={displayPosition}
        className="pointer-events-none absolute rounded-sm bg-accent/8 ring-2 ring-accent/75"
      />
      <form
        ref={dialog}
        role="dialog"
        aria-labelledby={titleId}
        data-local-preview-inspector
        className="absolute flex min-w-0 flex-col overflow-auto rounded-(--card-radius) border border-border-subtle bg-bg-floating shadow-(--shadow-modal) motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
        style={{ width: "min(21rem, calc(100% - 20px))", maxHeight: "calc(100% - 20px)" }}
        onSubmit={(event) => {
          event.preventDefault();
          if (editing) {
            if (text !== element.text)
              void change({ kind: "apply", selection: element.selection, text });
          } else send();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey) &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }
        }}
      >
        <div className="flex min-w-0 items-center gap-2 border-b border-border-subtle px-2.5 py-1.5">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) bg-accent-soft text-accent">
            <SelectTextIcon className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p id={titleId} className="truncate text-xs font-semibold text-text-primary">
              {t(editing ? "messages.previewEditText" : "messages.previewAskElement")}
            </p>
            <p className="truncate text-xs text-text-muted" title={title}>
              {title}
            </p>
          </div>
          {element.text !== null && (
            <button
              type="button"
              className={icon}
              disabled={busy}
              aria-pressed={editing}
              aria-label={t("messages.previewEditText")}
              title={t("messages.previewEditText")}
              onClick={() => {
                setEditing(!editing);
                setError(null);
              }}
            >
              <EditIcon className="size-3.5" />
            </button>
          )}
          {element.edited && (
            <button
              type="button"
              className={icon}
              disabled={busy}
              aria-label={t("messages.restorePreviewElement")}
              title={t("messages.restorePreviewElement")}
              onClick={() => void change({ kind: "restore", selection: element.selection })}
            >
              <UndoIcon className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            className={icon}
            aria-label={t("common.close")}
            disabled={busy}
            onClick={close}
          >
            <CloseIcon className="size-3.5" />
          </button>
        </div>
        <div className="px-2.5 pt-2.5">
          <textarea
            ref={input}
            rows={3}
            value={editing ? text : prompt}
            maxLength={4096}
            aria-label={t(editing ? "messages.previewEditText" : "messages.previewAskPrompt")}
            placeholder={t(editing ? "messages.previewEditText" : "messages.previewAskPrompt")}
            className="block w-full resize-none rounded-(--control-radius) border border-border-subtle bg-bg-base px-2.5 py-2 text-sm leading-relaxed text-text-primary placeholder:text-text-muted focus-outline"
            readOnly={busy}
            onChange={(event) =>
              editing ? setText(event.target.value) : setPrompt(event.target.value)
            }
          />
          {error && (
            <p role="alert" className="mt-1.5 text-xs text-error">
              {t(
                error === "chat"
                  ? "messages.previewChatUnavailable"
                  : error === "send"
                    ? "messages.previewSendFailed"
                    : "messages.previewEditFailed",
              )}
            </p>
          )}
        </div>
        <div className="flex min-w-0 items-center justify-end gap-2 px-2.5 py-2">
          {!editing && (
            <span
              className="min-w-0 flex-1 truncate text-xs text-text-muted"
              title={chatTarget?.title}
            >
              {chatTarget
                ? t("messages.previewSendTo", { name: chatTarget.title })
                : t("messages.previewChatUnavailable")}
            </span>
          )}
          <Button
            type="submit"
            size="sm"
            disabled={busy || (editing ? text === element.text : !chatTarget || !prompt.trim())}
          >
            {!editing && <ArrowUpIcon className="size-3.5" />}
            {t(editing ? "messages.applyPreviewEdit" : "messages.send")}
          </Button>
        </div>
      </form>
    </div>
  );
}
