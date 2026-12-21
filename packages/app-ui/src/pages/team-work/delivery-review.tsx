import { useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useNav } from "@/router";
import { recordedDiff, ProjectDiff } from "@/features/workspaces/project-file-diff";
import type { DiffLine } from "@/features/workspaces/project-diff-renderer";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  ProjectOverviewSchema,
  type ProjectRepository,
  type ProjectWork,
} from "@ateam/shared";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { useChannelsForWorkspace } from "@/features/workspaces/hooks";
import { joinedProjectChats } from "@/features/workspaces/project-studio-model";
import { useOpenReviewDiscussion } from "./review-discussion";
import { ProjectRepositories } from "@/features/workspaces/project-repositories";
import {
  ArrowUpRightIcon,
  ChatsIcon,
  CloseIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CodeIcon,
  FileIcon,
  SearchIcon,
} from "@/icons";
import { api } from "@/lib/api";
import { localeTag, t } from "@/lib/i18n";
import { getPlatform } from "@/platform";
import { useEvidenceActions } from "./agent-evidence";
import "@/features/workspaces/project.css";
import {
  filterDeliveries,
  projectEvidence,
  visibleReviewRecord,
  workPath,
} from "./team-work-model";

function LocalRepositories({ project }: { project: string }) {
  const client = useQueryClient();
  const key = ["workspaces", project, "project"] as const;
  const overview = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      ProjectOverviewSchema.parse(await api(apiPaths.project(project), { signal })),
    retry: false,
    refetchOnWindowFocus: "always",
  });
  const data = overview.data;
  async function save(repositories: ProjectRepository[]) {
    if (!data?.can_edit) throw new Error("git_access_changed");
    try {
      const updated = ProjectOverviewSchema.parse(
        await api(apiPaths.project(project), {
          method: "PUT",
          body: JSON.stringify({
            expected_revision: data.revision,
            expected_goal: data.revision === 0 ? data.brief.goal : undefined,
            brief: {
              goal: data.brief.goal,
              acceptance: data.brief.acceptance,
              links: data.brief.links,
              repositories,
            },
          }),
        }),
      );
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, updated);
      void client.invalidateQueries({ queryKey: ["workspaces", "projects"], exact: true });
    } catch (error) {
      void overview.refetch();
      throw error;
    }
  }
  return (
    <section className="tw-git-review" aria-label={t("teamWork.localGit")}>
      {overview.isError ? (
        <p role="alert">
          {t("teamWork.readFailure")}{" "}
          <button
            type="button"
            className="tw-more focus-outline"
            onClick={() => void overview.refetch()}
          >
            {t("common.retry")}
          </button>
        </p>
      ) : !data ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <ProjectRepositories
          project={project}
          repos={data.brief.repositories ?? []}
          canEdit={data.can_edit}
          save={save}
        />
      )}
    </section>
  );
}

export function DeliveryReview({
  project,
  work,
  onJump,
  pending = false,
  failed = false,
  retry,
}: {
  project: string;
  work?: ProjectWork;
  onJump: (target: MessageJumpTarget) => boolean;
  pending?: boolean;
  failed?: boolean;
  retry: () => void;
}) {
  const { pathname, search } = useLocation();
  const nav = useNav();
  const params = new URLSearchParams(search);
  const gitAvailable =
    typeof getPlatform().projectGit?.worktree === "function" &&
    typeof getPlatform().projectGit?.patch === "function";
  const git = gitAvailable && params.get("source") === "git";
  const selectSource = (local: boolean) => {
    const next = new URLSearchParams(search);
    next.set("view", "changes");
    next.set("project", project);
    next.delete("member");
    next.delete("record");
    next.delete("kind");
    if (local) next.set("source", "git");
    else next.delete("source");
    nav.go(pathname + "?" + next.toString());
  };
  return (
    <div className="tw-inspect">
      <div className="tw-source-tabs" role="group" aria-label={t("teamWork.reviewSource")}>
        <button
          type="button"
          aria-pressed={!git}
          className="focus-outline"
          onClick={() => selectSource(false)}
        >
          <FileIcon aria-hidden />
          {t("teamWork.toolRecords")}
        </button>
        {gitAvailable && (
          <button
            type="button"
            aria-pressed={git}
            className="focus-outline"
            onClick={() => selectSource(true)}
          >
            <CodeIcon aria-hidden />
            {t("teamWork.localGit")}
          </button>
        )}
        {!git && <small>{t("projects.changeWindow")}</small>}
      </div>
      {git ? (
        <LocalRepositories key={project} project={project} />
      ) : failed ? (
        <div className="tw-inspect-empty" role="alert">
          {t("teamWork.readFailure")}{" "}
          <button className="tw-more focus-outline" onClick={retry}>
            {t("common.retry")}
          </button>
        </div>
      ) : pending || !work ? (
        <p className="tw-inspect-empty" role="status">
          {t("common.loading")}
        </p>
      ) : (
        <ToolFileBrowser
          key={project}
          project={project}
          work={work}
          onJump={onJump}
          selection={params.get("record")}
          filterKind={params.get("kind")}
          changeSelection={(record, kind) => {
            const next = new URLSearchParams(search);
            next.set("project", project);
            next.set("view", "changes");
            next.delete("member");
            if (record) next.set("record", record);
            else next.delete("record");
            if (kind === "file" || kind === "commit") next.set("kind", kind);
            else next.delete("kind");
            nav.go(pathname + "?" + next.toString(), { replace: true });
          }}
        />
      )}
    </div>
  );
}
function ToolFileBrowser({
  project,
  work,
  onJump,
  selection,
  filterKind,
  changeSelection,
}: {
  project: string;
  work: ProjectWork;
  onJump: (target: MessageJumpTarget) => boolean;
  selection: string | null;
  filterKind: string | null;
  changeSelection: (record: string | null, kind: string) => void;
}) {
  const records = useMemo(() => projectEvidence(work), [work]);
  const [query, setQuery] = useState("");
  const kind = filterKind === "file" || filterKind === "commit" ? filterKind : "all";
  const items = kind === "all" ? records : records.filter((e) => e.kind === kind);
  const key = (e: (typeof items)[number]) => e.kind + ":" + e.record.id;
  const filtered = filterDeliveries(items, query);
  const { picked, missing } = visibleReviewRecord(
    items,
    filtered,
    selection,
    key,
    (e) => e.kind === "file" && !!recordedDiff(e.record),
  );
  const { source } = useEvidenceActions(project, work, onJump);
  const fmt = new Intl.DateTimeFormat(localeTag, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const name = (e: (typeof items)[number]) => (e.kind === "file" ? e.record.path : e.record.title);
  const action = (e: (typeof items)[number]) =>
    e.kind === "file" ? t(`projects.change_${e.record.kind}`) : t("projects.timelineCommit");
  const index = picked ? filtered.indexOf(picked) : -1;
  const r = picked?.record;
  const file = picked?.kind === "file" ? picked.record : null;
  const fileDiff = file ? recordedDiff(file) : undefined;
  const openReviewDiscussion = useOpenReviewDiscussion();
  const channelList = useChannelsForWorkspace(
    project,
    file != null && file.source_kind !== "direct_pair",
  );
  const quoteAvailable =
    file &&
    file.source_kind !== "direct_pair" &&
    !channelList.isError &&
    joinedProjectChats(project, channelList.data ?? []).some(
      (c) => c.id === file.channel_id && c.closed_at === null,
    );
  const [excerpt, setExcerpt] = useState<{ record: string; text: string; line?: DiffLine } | null>(
    null,
  );
  const selectedLine = picked && excerpt?.record === key(picked) ? excerpt : null;
  const selectedLineLabel =
    selectedLine?.line &&
    t(selectedLine.line.side === "old" ? "teamWork.reviewLineBefore" : "teamWork.reviewLineAfter", {
      number: selectedLine.line.number,
    });
  const chooseLine = (line: DiffLine) => {
    if (!quoteAvailable || !picked) return;
    setExcerpt({ record: key(picked), text: line.text.trim().slice(0, 240), line });
  };
  // A quote must come from one visible code cell of the selected revision.
  const captureLine = (container: HTMLElement) => {
    if (!quoteAvailable || !picked) return;
    const sel = window.getSelection();
    const cell = (node: Node | null) =>
      (node instanceof Element ? node : node?.parentElement)?.closest(".diff-code");
    const start = cell(sel?.anchorNode ?? null);
    const end = cell(sel?.focusNode ?? null);
    const text =
      sel && !sel.isCollapsed && start && start === end && container.contains(start)
        ? sel.toString().trim().slice(0, 240)
        : "";
    setExcerpt(text ? { record: key(picked), text } : null);
  };
  const quote = () => {
    if (!quoteAvailable || !file) return;
    openReviewDiscussion({
      workspaceId: project,
      channelId: file.channel_id,
      threadId: file.source_message?.thread_root_id ?? undefined,
      messageId: file.source_message?.message_id,
      path: file.path,
      summary:
        (selectedLine && [selectedLineLabel, selectedLine.text].filter(Boolean).join(" · ")) ||
        [t(`projects.change_${file.kind}`), file.agent_name, fmt.format(file.at)].join(" · "),
    });
  };
  const step = (offset: number) => {
    const target = filtered[index + offset];
    if (target) {
      setExcerpt(null);
      changeSelection(key(target), kind);
    }
  };
  return (
    <div className="tw-file-browser">
      <section className="tw-file-list" aria-label={t("teamWork.recordList")}>
        <div className="tw-file-list-head">
          <h2>
            {t("teamWork.recordList")} <b>{filtered.length}</b>
          </h2>
        </div>
        <div className="tw-evidence-kinds" role="group" aria-label={t("teamWork.filterEvidence")}>
          {(["all", "file", "commit"] as const).map((value) => (
            <button
              className="focus-outline"
              type="button"
              key={value}
              aria-pressed={kind === value}
              onClick={() => {
                if (value === kind) return;
                setExcerpt(null);
                changeSelection(null, value);
              }}
            >
              {t(
                value === "all"
                  ? "teamWork.allRecords"
                  : value === "file"
                    ? "teamWork.files"
                    : "teamWork.commits",
              )}
            </button>
          ))}
        </div>
        <label className="tw-file-search">
          <SearchIcon aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setExcerpt(null);
            }}
            placeholder={t("teamWork.searchRecords")}
            aria-label={t("teamWork.searchRecords")}
          />
        </label>
        {filtered.length ? (
          <ul>
            {filtered.map((e) => (
              <li key={key(e)}>
                <button
                  className="tw-file-choice focus-outline"
                  type="button"
                  aria-pressed={picked === e}
                  title={name(e)}
                  onClick={() => {
                    setExcerpt(null);
                    changeSelection(key(e), kind);
                  }}
                >
                  {e.kind === "file" ? <FileIcon aria-hidden /> : <CodeIcon aria-hidden />}
                  <span>
                    <strong dir="auto">
                      {e.kind === "file" ? workPath(e.record.path).name : e.record.title}
                    </strong>
                    {e.kind === "file" && workPath(e.record.path).directory && (
                      <span className="tw-file-dir" dir="auto">
                        {workPath(e.record.path).directory}
                      </span>
                    )}
                    <small>
                      {action(e)} · {e.record.agent_name} · {fmt.format(e.record.at)}
                    </small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="tw-inspect-empty" role="status">
            {t(query.trim() && items.length ? "teamWork.noMatches" : "teamWork.noReviewRecords")}
          </p>
        )}
        {work.has_more_changes && (
          <small className="tw-tail">{t("projects.timelineLimited")}</small>
        )}
      </section>
      <section className="tw-record-reader" aria-label={t("projects.fileComparison")}>
        {picked && r ? (
          <>
            <div className="tw-reader-bar">
              <span>
                <strong>{r.agent_name}</strong> · {action(picked)}
              </span>
              {index >= 0 && filtered.length > 1 && (
                <div
                  className="tw-record-pager"
                  aria-label={t("teamWork.recordPosition", {
                    current: index + 1,
                    total: filtered.length,
                  })}
                >
                  <button
                    type="button"
                    className="focus-outline"
                    disabled={index === 0}
                    aria-label={t("teamWork.previousRecord")}
                    title={t("teamWork.previousRecord")}
                    onClick={() => step(-1)}
                  >
                    <ChevronLeftIcon aria-hidden />
                  </button>
                  <small aria-hidden>
                    {index + 1} / {filtered.length}
                  </small>
                  <button
                    type="button"
                    className="focus-outline"
                    disabled={index + 1 === filtered.length}
                    aria-label={t("teamWork.nextRecord")}
                    title={t("teamWork.nextRecord")}
                    onClick={() => step(1)}
                  >
                    <ChevronRightIcon aria-hidden />
                  </button>
                </div>
              )}
              {quoteAvailable && (
                <button
                  type="button"
                  className="tw-record-open tw-record-quote focus-outline"
                  onClick={quote}
                >
                  <ChatsIcon aria-hidden />
                  {t(
                    file.source_message?.thread_root_id
                      ? "teamWork.quoteThread"
                      : "teamWork.quoteGroup",
                  )}
                </button>
              )}
              <button
                type="button"
                className="tw-record-open focus-outline"
                onClick={() => source(r)}
              >
                {t("teamWork.source")}
                <ArrowUpRightIcon aria-hidden />
              </button>
            </div>
            {quoteAvailable && selectedLine && (
              <div className="tw-quote-excerpt" role="status">
                <span>{selectedLineLabel || t("teamWork.selectedLine")}</span>
                <code>{selectedLine.text}</code>
                <button
                  type="button"
                  className="focus-outline"
                  aria-label={t("teamWork.clearLine")}
                  onClick={() => setExcerpt(null)}
                >
                  <CloseIcon aria-hidden />
                </button>
              </div>
            )}
            {picked.kind === "file" ? (
              <div
                className="tw-diff-area"
                onPointerUp={(e) => captureLine(e.currentTarget)}
                onKeyUp={(e) => {
                  if (!(e.target instanceof Element && e.target.closest("[data-review-line]"))) {
                    captureLine(e.currentTarget);
                  }
                }}
              >
                <ProjectDiff
                  key={key(picked)}
                  path={picked.record.path}
                  caption={[
                    fmt.format(r.at),
                    r.channel_title,
                    fileDiff && !("patch" in fileDiff) ? t("teamWork.snippet") : null,
                    picked.record.truncated ? t("projects.truncated") : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  source={fileDiff}
                  onSelectLine={quoteAvailable ? chooseLine : undefined}
                  fallback={
                    picked.record.kind === "move" && picked.record.after ? (
                      t("projects.movedTo", { path: picked.record.after })
                    ) : picked.record.kind !== "upload" && picked.record.after != null ? (
                      <>
                        <p>{t("projects.afterOnly")}</p>
                        <pre>{picked.record.after}</pre>
                      </>
                    ) : (
                      t("projects.noRecordedPatch")
                    )
                  }
                />
              </div>
            ) : (
              <div className="tw-commit-reader">
                <CodeIcon aria-hidden />
                <div>
                  <strong dir="auto">{picked.record.title}</strong>
                  <p>{[picked.record.repository, fmt.format(r.at)].filter(Boolean).join(" · ")}</p>
                  <p>{t("teamWork.commitRecord")}</p>
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="tw-inspect-empty">
            {t(
              missing
                ? "teamWork.missingFileRecord"
                : query.trim() && !filtered.length
                  ? "teamWork.noMatches"
                  : "teamWork.noFileSelection",
            )}
          </p>
        )}
      </section>
    </div>
  );
}
