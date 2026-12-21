import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { FileIcon, FolderIcon } from "@/icons";
import { t } from "@/lib/i18n";
import type { DiffLine, DiffSource } from "./project-diff-renderer";
import type { ProjectWorkChange } from "./project-work-timeline";

const Renderer = lazy(() => import("./project-diff-renderer"));

export function recordedDiff(file: ProjectWorkChange): DiffSource | undefined {
  if (file.patch && !file.truncated && /^@@ /m.test(file.patch)) return { patch: file.patch };
  if (file.kind !== "move" && file.before != null && file.after != null) {
    return { before: file.before, after: file.after };
  }
}

export interface TreeFile {
  key?: string;
  group?: string;
  path: string;
  status: string;
}
interface Directory {
  folders: Map<string, Directory>;
  files: TreeFile[];
}
function directory(): Directory {
  return { folders: new Map(), files: [] };
}
function tree(files: readonly TreeFile[]): Directory {
  const root = directory();
  for (const file of files) {
    const parts = file.path.split("/");
    parts.pop();
    let node = root;
    for (const part of parts) {
      if (!part) continue;
      if (!node.folders.has(part)) node.folders.set(part, directory());
      node = node.folders.get(part)!;
    }
    node.files.push(file);
  }
  return root;
}
function TreeLevel({
  node,
  selected,
  select,
}: {
  node: Directory;
  selected: string;
  select: (path: string) => void;
}) {
  return (
    <ul>
      {[...node.folders]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, child]) => {
          let label = name;
          while (!child.files.length && child.folders.size === 1) {
            const [part, next] = [...child.folders][0]!;
            label += "/" + part;
            child = next;
          }
          return (
            <li key={"dir:" + name}>
              <div className="project-tree-dir">
                <FolderIcon className="size-3.5" />
                <span>{label}</span>
              </div>
              <TreeLevel node={child} selected={selected} select={select} />
            </li>
          );
        })}
      {node.files.map((file) => (
        <li key={"file:" + (file.key ?? file.path)}>
          <button
            type="button"
            className="project-tree-file focus-outline"
            title={file.path}
            aria-current={(file.key ?? file.path) === selected ? "true" : undefined}
            onClick={() => select(file.key ?? file.path)}
          >
            <FileIcon className="size-3.5" />
            <span>{file.path.split("/").pop() || file.path}</span>
            <small data-status={file.status}>{file.status}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ProjectFiles({
  files,
  selected,
  select,
  children,
}: {
  files: readonly TreeFile[];
  selected: string;
  select: (path: string) => void;
  children: ReactNode;
}) {
  const groups = useMemo(() => {
    const buckets = new Map<string, TreeFile[]>();
    for (const file of files) {
      const name = file.group ?? "";
      const bucket = buckets.get(name) ?? [];
      bucket.push(file);
      buckets.set(name, bucket);
    }
    return [...buckets].map(([name, items]) => ({ name, node: tree(items) }));
  }, [files]);
  return (
    <div className="project-files">
      <nav className="project-file-tree" aria-label={t("projects.fileTree")}>
        <div className="project-tree-heading">{t("projects.files", { n: files.length })}</div>
        {groups.map((g) => (
          <div key={g.name}>
            {g.name && <div className="project-tree-origin">{g.name}</div>}
            <TreeLevel node={g.node} selected={selected} select={select} />
          </div>
        ))}
      </nav>
      <section className="project-file-body" aria-label={t("projects.fileComparison")}>
        {children}
      </section>
    </div>
  );
}
export function ProjectDiffLayout({
  split,
  onChange,
}: {
  split: boolean;
  onChange: (split: boolean) => void;
}) {
  return (
    <div className="project-segments" role="group" aria-label={t("projects.diffLayout")}>
      {[false, true].map((value) => (
        <button
          type="button"
          key={String(value)}
          aria-pressed={split === value}
          onClick={() => onChange(value)}
        >
          {t(value ? "projects.split" : "projects.unified")}
        </button>
      ))}
    </div>
  );
}

export function ProjectDiffContent({
  source,
  fallback,
  split,
  onSelectLine,
  selectedLine,
}: {
  source?: DiffSource;
  fallback?: ReactNode;
  split: boolean;
  onSelectLine?: (line: DiffLine) => void;
  selectedLine?: Pick<DiffLine, "number" | "side">;
}) {
  if (!source) {
    return <div className="project-diff-empty">{fallback ?? t("projects.noRecordedPatch")}</div>;
  }
  return (
    <Suspense fallback={<p className="project-diff-empty">{t("common.loading")}</p>}>
      <Renderer
        source={source}
        split={split}
        onSelectLine={onSelectLine}
        selectedLine={selectedLine}
      />
    </Suspense>
  );
}

export function ProjectDiff({
  path,
  caption,
  source,
  fallback,
  onSelectLine,
}: {
  path: string;
  caption?: string;
  source?: DiffSource;
  fallback?: ReactNode;
  onSelectLine?: (line: DiffLine) => void;
}) {
  const [split, setSplit] = useState(false);
  return (
    <>
      <div className="project-diff-toolbar">
        <div className="project-diff-name">
          <strong dir="auto" title={path}>
            {path}
          </strong>
          {caption && <small>{caption}</small>}
        </div>
        {source && <ProjectDiffLayout split={split} onChange={setSplit} />}
      </div>
      <ProjectDiffContent
        source={source}
        fallback={fallback}
        split={split}
        onSelectLine={onSelectLine}
      />
    </>
  );
}
