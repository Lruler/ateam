import { DocumentSkeleton } from "@/components/layout/document-skeleton";
import { FileTreeSkeleton } from "./agent-loading";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronRightIcon,
  CodeIcon,
  CopyIcon,
  DocumentIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  ImageIcon,
  ReloadIcon,
  SpreadsheetIcon,
} from "@/icons";
import dayjs from "dayjs";
import { toast } from "@/lib/toast";
import {
  classifyPreviewFile,
  extOfFilename,
  mimeFromFilename,
  type AgentWorkspaceFileRead,
  type AgentWorkspaceTree,
  type AgentWorkspaceTreeNode,
} from "@ateam/shared";
import { Lightbox } from "@/features/messages/components/lightbox";
import { Markdown } from "@/features/messages/components/markdown";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

/**
 * The read-only file browser for an agent's own files, factored out of
 * `AgentWorkspacePane` so the **same renderer** serves two data sources
 * (#task:1191):
 *
 *  - the full members page → the agent **home** dir (L1 identity:
 *    `system_prompt.md` + the home `MEMORY.md`/`notes`);
 *  - the chat side panel → the **current workspace** L2 dir (`MEMORY.md` +
 *    `notes/` scoped to that workspace).
 *
 * The renderer is deliberately **source-blind**: it never builds a path and
 * never branches on home-vs-workspace. The container owns the queries (which
 * carry the source) and hands the resolved results in; the renderer only knows
 * "here is a tree, here is the selected file, render it." The only source-aware
 * input is the `layout` prop — everything else is identical regardless of which
 * dir is behind the wire. (A `header` prop used to carry per-source descriptive
 * copy; shiki had it removed from the full page 2026-08-07 and the side panel
 * never passed any, so it is gone — the file tree names the files, which is the
 * information that copy was restating.) See Cindy #task:1190 for the backend
 * `workspace_id` scope this pairs with.
 */

/** Structural view of the tree query — just the fields the renderer reads, so
 *  the pure renderer stays decoupled from react-query's generic result type
 *  (any `UseQueryResult<AgentWorkspaceTree>` satisfies it). */
export interface WorkspaceTreeQuery {
  data: AgentWorkspaceTree | undefined;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
}

/** Structural view of the file query (see `WorkspaceTreeQuery`). */
export interface WorkspaceFileQuery {
  data: AgentWorkspaceFileRead | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
}

export type AgentWorkspaceLayout = "full" | "compact";

interface AgentWorkspaceBrowserProps {
  treeQuery: WorkspaceTreeQuery;
  fileQuery: WorkspaceFileQuery;
  selectedPath: string | null;
  onSelect: (path: string | null) => void;
  onRefresh: () => void;
  /** `full` (default) = two-column tree + preview for the wide members page.
   *  `compact` = single-column drill-in for the narrow chat side panel. */
  layout?: AgentWorkspaceLayout;
}

/**
 * Lift selection out of the renderer so BOTH containers (home + scoped) share
 * the same "drop a selection that disappears" behaviour without duplicating the
 * effects. The container runs this against its own tree query, then feeds
 * `selectedPath` to its file query.
 *
 * `autoSelectFirstFile` (default true) auto-picks the first file when nothing is
 * selected — right for the two-column layout whose preview pane is always
 * visible (an empty preview pane looks broken). The compact drill-in passes `false`:
 * it must START at the file list, and auto-selecting would both skip the list
 * and make the `Files` back button (`onSelect(null)`) un-stickable, since this
 * effect would immediately re-pick (Cindy #task:1191 P1).
 */
export function useWorkspaceSelection(
  tree: AgentWorkspaceTree | undefined,
  options?: { autoSelectFirstFile?: boolean },
): {
  selectedPath: string | null;
  setSelectedPath: (path: string | null) => void;
} {
  const autoSelectFirstFile = options?.autoSelectFirstFile ?? true;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  // Default to the first FILE once the tree loads so the preview has something
  // to show. Directories are skipped (no file → no preview). Gated on
  // `autoSelectFirstFile` so the compact drill-in stays on the list.
  useEffect(() => {
    if (!autoSelectFirstFile) return;
    if (selectedPath !== null) return;
    const firstFile = tree?.nodes.find((n) => n.kind === "file");
    if (firstFile) setSelectedPath(firstFile.path);
  }, [tree, selectedPath, autoSelectFirstFile]);

  // If the selected path disappears between refreshes (the agent deleted a note
  // while we were looking at it), drop the selection so the preview falls back
  // to the placeholder; the auto-select effect re-runs next render.
  useEffect(() => {
    if (selectedPath === null) return;
    const stillExists = tree?.nodes.some((n) => n.kind === "file" && n.path === selectedPath);
    if (tree && !stillExists) setSelectedPath(null);
  }, [tree, selectedPath]);

  return { selectedPath, setSelectedPath };
}

export function AgentWorkspaceBrowser({
  treeQuery,
  fileQuery,
  selectedPath,
  onSelect,
  onRefresh,
  layout = "full",
}: AgentWorkspaceBrowserProps): JSX.Element {
  return layout === "compact" ? (
    <CompactBrowser
      treeQuery={treeQuery}
      fileQuery={fileQuery}
      selectedPath={selectedPath}
      onSelect={onSelect}
      onRefresh={onRefresh}
    />
  ) : (
    <FullBrowser
      treeQuery={treeQuery}
      fileQuery={fileQuery}
      selectedPath={selectedPath}
      onSelect={onSelect}
      onRefresh={onRefresh}
    />
  );
}

type LayoutBrowserProps = Omit<AgentWorkspaceBrowserProps, "layout">;

/**
 * Wide two-column layout for the members page: a 280px file tree on the left,
 * the preview filling the rest. Both columns scroll internally — the outer
 * column must NOT add its own scrollbar (#task:812).
 */
function FullBrowser({
  treeQuery,
  fileQuery,
  selectedPath,
  onSelect,
  onRefresh,
}: LayoutBrowserProps): JSX.Element {
  return (
    <div
      // Routed through `--card-radius` so warm/poster stay 0 (poster
      // hard-cut) and slack-dark gets 8px. #task:912 review round 6.
      className="flex h-full min-h-0 overflow-hidden border-y border-border-subtle bg-bg-base"
    >
      <aside className="flex w-[min(15rem,36%)] shrink-0 flex-col overflow-hidden border-e border-border-subtle">
        {/* The tree column owns the refresh (shiki 2026-08-07「刷新按钮应该融合
            进 file tree nav 中」). It used to float alone in a bar above the
            card, which read as orphaned chrome — the same verdict that keeps a
            toolbar off the compact drill-in. Here it sits in the column's own
            header, whose padding + tallest child (a size-6 icon button) match
            the preview header opposite it, so the card reads as ONE top bar
            across both panes. Header is outside the scroll box below so it
            stays put while the tree scrolls. */}
        <header className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-3 py-2">
          <span className="text-(length:--text-meta) uppercase tracking-[0.08em] text-text-muted">
            {t("agents.files")}
          </span>
          <RefreshButton onRefresh={onRefresh} isFetching={treeQuery.isFetching} />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TreeColumn treeQuery={treeQuery} selectedPath={selectedPath} onSelect={onSelect} />
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkspaceFilePreview path={selectedPath} fileQuery={fileQuery} />
      </section>
    </div>
  );
}

/**
 * Narrow single-column drill-in for the chat side panel: the file list fills
 * the panel; tapping a file slides to its preview with a back affordance. A
 * two-column tree+preview doesn't fit a ~360px dock, so we trade simultaneity
 * for fit — one thing on screen at a time, no horizontal cramming (#task:1191).
 */
function CompactBrowser({
  treeQuery,
  fileQuery,
  selectedPath,
  onSelect,
}: LayoutBrowserProps): JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {selectedPath === null ? (
        // No top toolbar in the drill-in list: a bar holding only a refresh
        // icon read as orphaned chrome (shiki). The file list opens directly;
        // refresh rides query staleness + remount-on-reopen. The full members
        // page keeps its refresh.
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TreeColumn treeQuery={treeQuery} selectedPath={selectedPath} onSelect={onSelect} />
        </div>
      ) : (
        <>
          <header className="flex shrink-0 items-center gap-1.5 border-b border-border-subtle px-2 py-2">
            <button
              type="button"
              onClick={() => onSelect(null)}
              className="flex items-center rounded-(--row-radius) p-1 text-text-muted transition-colors hover:text-text-primary"
              aria-label={t("agents.backToFileList")}
              title={t("agents.backToFileList")}
            >
              <ChevronRightIcon className="size-4 rotate-180" />
            </button>
            <FileGlyph name={leafName(selectedPath)} />
            <span
              className="min-w-0 flex-1 truncate font-mono text-(length:--text-meta) text-text-primary"
              title={selectedPath}
            >
              {leafName(selectedPath)}
            </span>
          </header>
          <div className="min-h-0 flex-1 overflow-hidden">
            <WorkspaceFilePreview path={selectedPath} fileQuery={fileQuery} variant="compact" />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Refresh action for the full layout's tree-column header. Sized to the preview
 * header's copy-path button (`size-6`) so both ends of the card's top bar have
 * the same control height; `ml-auto` pins it to the column's right edge.
 */
function RefreshButton({
  onRefresh,
  isFetching,
}: {
  onRefresh: () => void;
  isFetching: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onRefresh}
      disabled={isFetching}
      data-panel-control="row-action"
      className="ml-auto inline-flex size-6 shrink-0 items-center justify-center text-text-muted transition-colors hover:text-text-primary focus-outline disabled:opacity-50"
      aria-label={t("agents.refreshWorkspaceFiles")}
      title={t("agents.refresh")}
    >
      <ReloadIcon className={cn("size-3.5", isFetching && "animate-spin")} />
    </button>
  );
}

/** Tree column states (loading / error / empty / tree) shared by both layouts. */
function TreeColumn({
  treeQuery,
  selectedPath,
  onSelect,
}: {
  treeQuery: WorkspaceTreeQuery;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}): JSX.Element {
  if (treeQuery.isLoading) {
    return (
      <div className="px-1 py-2">
        <FileTreeSkeleton />
      </div>
    );
  }
  if (treeQuery.isError) {
    return <div className="px-3 py-3 text-xs text-error">{t("agents.failedToLoadWorkspace")}</div>;
  }
  if (treeQuery.data && treeQuery.data.nodes.length === 0) {
    return <div className="px-3 py-3 text-xs text-text-muted">{t("agents.noFilesHereYet")}</div>;
  }
  if (treeQuery.data) {
    return (
      <WorkspaceFileTree tree={treeQuery.data} selectedPath={selectedPath} onSelect={onSelect} />
    );
  }
  return <></>;
}

/**
 * Render the flat tree as an indented list. The wire shape is flat
 * (`{ path, kind }[]`), already sorted (parent dir, kind=directory first,
 * name); we walk it once, computing depth from segment count.
 *
 * Directories track an open/closed state — a closed directory hides its
 * descendants from the rendered list (we never re-fetch; the filter is purely
 * UI). Directories themselves are not selectable; their click toggles
 * open/closed.
 */
function WorkspaceFileTree({
  tree,
  selectedPath,
  onSelect,
}: {
  tree: AgentWorkspaceTree;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}): JSX.Element {
  // Default: every directory open. A user with a deeply-nested notes tree can
  // still collapse them; for the common case (top-level files + one `notes/`
  // dir) the tree should read as "everything visible" out of the box.
  const allDirs = useMemo(
    () => tree.nodes.filter((n) => n.kind === "directory").map((n) => n.path),
    [tree],
  );
  const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set(allDirs));
  // Newly-discovered dirs (after a refresh) auto-open so the user doesn't have
  // to chase the new entries down.
  useEffect(() => {
    setOpenDirs((prev) => {
      const next = new Set(prev);
      for (const dir of allDirs) next.add(dir);
      return next;
    });
  }, [allDirs]);

  const toggleDir = (path: string) =>
    setOpenDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const isHidden = (path: string): boolean => {
    // A node is hidden if any of its parent dirs is closed.
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join("/");
      if (!openDirs.has(ancestor)) return true;
    }
    return false;
  };

  return (
    <ul className="flex flex-col py-1 text-xs">
      {tree.nodes.map((node) => {
        if (isHidden(node.path)) return null;
        const depth = node.path.split("/").length - 1;
        return (
          <li key={`${node.kind}:${node.path}`}>
            <TreeRow
              node={node}
              depth={depth}
              selected={node.kind === "file" && node.path === selectedPath}
              isOpen={node.kind === "directory" && openDirs.has(node.path)}
              onSelect={onSelect}
              onToggle={toggleDir}
            />
          </li>
        );
      })}
    </ul>
  );
}

function TreeRow({
  node,
  depth,
  selected,
  isOpen,
  onSelect,
  onToggle,
}: {
  node: AgentWorkspaceTreeNode;
  depth: number;
  selected: boolean;
  isOpen: boolean;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
}): JSX.Element {
  const name = leafName(node.path);
  const indent = 8 + depth * 14;
  if (node.kind === "directory") {
    return (
      <button
        type="button"
        onClick={() => onToggle(node.path)}
        aria-expanded={isOpen}
        className={cn(
          // Row vocabulary — picks up theme `--row-radius` (warm/poster = 0 for
          // scan-line, slack-dark = 6px for Slack-style soft list rows).
          // #task:912 review round 4.
          "flex w-full items-center gap-1.5 rounded-(--row-radius) py-1 pr-2 text-left text-text-secondary hover:bg-bg-hover",
        )}
        style={{ paddingLeft: indent }}
        title={node.path}
      >
        <ChevronRightIcon
          className={cn(
            "size-3 shrink-0 text-text-muted transition-transform duration-150",
            isOpen && "rotate-90",
          )}
        />
        {isOpen ? (
          <FolderOpenIcon className="size-3.5 shrink-0 text-text-muted" />
        ) : (
          <FolderIcon className="size-3.5 shrink-0 text-text-muted" />
        )}
        <span className="truncate font-mono">{name}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onSelect(node.path)}
      aria-current={selected || undefined}
      className={cn(
        // Row vocabulary — see DirNode comment above; same `--row-radius` token
        // covers folder + file rows so the tree reads as a single surface.
        // #task:912 review round 4.
        "flex w-full items-center gap-1.5 rounded-(--row-radius) py-1 pr-2 text-left",
        selected ? "bg-accent text-text-on-accent" : "text-text-primary hover:bg-bg-hover",
      )}
      style={{ paddingLeft: indent + 14 /* align with dir name col */ }}
      title={node.path}
    >
      <FileGlyph name={name} selected={selected} />
      <span className="truncate font-mono">{name}</span>
    </button>
  );
}

const TABLE_EXTENSIONS = new Set(["csv", "tsv", "xls", "xlsx", "ods"]);
const DOCUMENT_EXTENSIONS = new Set([
  "txt",
  "log",
  "pdf",
  "doc",
  "docx",
  "odt",
  "rtf",
  "ppt",
  "pptx",
]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz"]);

function fileGlyph(name: string) {
  const previewType = classifyPreviewFile(name);
  const extension = extOfFilename(name) ?? "";
  if (previewType?.kind === "image") return { Icon: ImageIcon, tone: "text-accent" };
  if (TABLE_EXTENSIONS.has(extension)) return { Icon: SpreadsheetIcon, tone: "text-success" };
  if (ARCHIVE_EXTENSIONS.has(extension)) return { Icon: ArchiveIcon, tone: "text-warning" };
  if (DOCUMENT_EXTENSIONS.has(extension) || previewType?.kind === "markdown") {
    return { Icon: DocumentIcon, tone: "text-text-secondary" };
  }
  if (previewType) return { Icon: CodeIcon, tone: "text-text-secondary" };
  return { Icon: FileIcon, tone: "text-text-muted" };
}

function FileGlyph({ name, selected }: { name: string; selected?: boolean }): JSX.Element {
  const { Icon, tone } = fileGlyph(name);
  return <Icon className={cn("size-3.5 shrink-0", selected ? "text-text-on-accent" : tone)} />;
}

function leafName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

/**
 * File preview, fed an already-resolved file query (no hook coupling — the
 * container owns the source-scoped query). The `full` variant shows the full
 * path + size/mtime + copy-contents header; `compact` drops the chrome (the
 * drill-in header already names the file) and only keeps the truncation banner
 * + body.
 */
function WorkspaceFilePreview({
  path,
  fileQuery,
  variant = "full",
}: {
  path: string | null;
  fileQuery: WorkspaceFileQuery;
  variant?: AgentWorkspaceLayout;
}): JSX.Element {
  if (path === null) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-text-muted">
        {t("agents.selectAFileTo")}
      </div>
    );
  }
  if (fileQuery.isLoading) {
    return <DocumentSkeleton label={t("agents.loadingFile", { file: leafName(path) })} />;
  }
  if (fileQuery.isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-xs text-error">
        <span className="font-medium">{t("agents.readFailed", { file: leafName(path) })}</span>
        <span className="text-text-muted">{t("agents.itMayBeUnavailable")}</span>
      </div>
    );
  }
  if (!fileQuery.data) return <div />;
  const file = fileQuery.data;
  const name = leafName(path);
  const type = classifyPreviewFile(name);
  const preview = file.preview;
  // A host without preview support still sends a text result for every file.
  // Skip that legacy content for images and recognizable binary files.
  const isText =
    !preview &&
    type?.kind !== "image" &&
    (type !== null || mimeFromFilename(name) === null) &&
    !file.content.includes("\0") &&
    (type !== null || !/[\x01-\x08\x0e-\x1f]/.test(file.content));
  return (
    <div className="flex h-full min-h-0 flex-col">
      {variant === "full" ? (
        <header className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-bg-base px-4 py-2">
          <FileGlyph name={name} />
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary"
            title={path}
          >
            {path}
          </span>
          <span className="shrink-0 text-(length:--text-meta) text-text-muted">
            {formatBytes(file.size)} {dayjs(file.mtime).format("YYYY-MM-DD HH:mm")}
          </span>
          {isText && <CopyFileButton file={file} />}
        </header>
      ) : null}
      {isText && file.truncated ? (
        <div
          data-panel-card="placeholder"
          className="shrink-0 border-b border-warning/40 bg-warning/10 px-4 py-2 text-(length:--text-meta) text-text-secondary"
        >
          {t("agents.previewTruncated")}
        </div>
      ) : null}
      {preview?.kind === "image" ? (
        <WorkspaceImage
          key={path}
          name={name}
          src={`data:${preview.mime_type};base64,${preview.data_base64}`}
        />
      ) : isText ? (
        <div className="min-h-0 flex-1 overflow-auto bg-bg-floating px-4 py-3 text-sm text-text-primary">
          {type?.kind === "markdown" ? (
            <Markdown content={file.content} renderBudget="unbounded" />
          ) : (
            <pre className="whitespace-pre-wrap wrap-break-word font-mono text-xs">
              {file.content}
            </pre>
          )}
        </div>
      ) : (
        <PreviewUnavailable
          message={t(
            preview?.reason === "size"
              ? "agents.imagePreviewTooLarge"
              : "agents.filePreviewUnavailable",
          )}
        />
      )}
    </div>
  );
}

function WorkspaceImage({ name, src }: { name: string; src: string }): JSX.Element {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (failedSrc === src) return <PreviewUnavailable message={t("agents.imagePreviewFailed")} />;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-bg-floating p-4 [container-type:size]">
      <button
        ref={trigger}
        type="button"
        className="cursor-zoom-in rounded-(--card-radius) focus-outline"
        aria-label={t("agents.enlargeWorkspaceImage", { file: name })}
        title={t("agents.enlargeWorkspaceImage", { file: name })}
        onClick={() => setOpen(true)}
      >
        <img
          src={src}
          alt={name}
          decoding="async"
          draggable={false}
          className="block max-h-[100cqh] max-w-[100cqw] rounded-(--card-radius) object-contain shadow-sm"
          onError={() => setFailedSrc(src)}
        />
      </button>
      <Lightbox
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
        src={src}
        alt={name}
      />
    </div>
  );
}

function PreviewUnavailable({ message }: { message: string }): JSX.Element {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center bg-bg-floating px-4 text-center text-xs text-text-muted"
    >
      {message}
    </div>
  );
}

/**
 * Copies the file body, not the path: you come here to read a file. A truncated
 * read copies exactly what the preview shows; the banner above already says so.
 */
function CopyFileButton({ file }: { file: AgentWorkspaceFileRead }): JSX.Element {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const onCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(file.content);
      setCopied(true);
    } catch {
      toast.error(t("common.copyFailed"));
    }
  };

  return (
    <button
      type="button"
      data-panel-control="row-action"
      className="inline-flex size-6 items-center justify-center text-text-muted transition-colors hover:text-text-primary"
      aria-label={copied ? t("agents.copied") : t("agents.copyFileContents")}
      title={copied ? t("agents.copied") : t("agents.copyContents")}
      onClick={() => void onCopy()}
    >
      {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
    </button>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
