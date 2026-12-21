import { useEffect, useRef, useState } from "react";
import type { AgentDto, TaskSummaryDto, TaskDetailDto } from "@ateam/shared";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { taskStatusLabel } from "@/features/tasks/components/task-status-badge";
import { TaskContextLinks, TaskDetailPanel } from "@/features/tasks/components/task-detail-panel";
import { TaskReview } from "@/features/tasks/components/task-review";
import { TaskHistorySection } from "@/features/tasks/components/task-history-section";
import {
  TaskPrivateEvidenceAction,
  TaskPrivateMessageAction,
  useTaskPrivateWorkTarget,
} from "@/features/tasks/components/task-private-work";
import { useCanWriteTaskDetail } from "@/features/tasks/components/task-detail-shared";
import { TaskDetailFiles, type LineReference } from "@/features/tasks/components/task-detail-files";
import { useTaskDetail } from "@/features/tasks/hooks/hooks";
import { useTaskHistory } from "@/features/tasks/hooks/use-task-history";
import {
  canReferenceChange,
  useTaskExecutionEvidence,
} from "@/features/tasks/hooks/use-task-execution-evidence";
import {
  boardVisibleItems,
  boardColumnCanGrow,
  useBoardColumns,
  useBoardCounts,
} from "@/features/tasks/hooks/use-board";
import { DEFAULT_TASK_FILTERS } from "@/features/tasks/model/task-filters";
import { FIRST_COLUMN_WINDOW, growColumnWindow } from "@/features/tasks/model/column-window";
import { Markdown } from "@/features/messages/components/markdown";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  InboxIcon,
  SearchIcon,
  TaskIcon,
  UserIcon,
  CheckAllIcon,
} from "@/icons";
import { t, localeTag } from "@/lib/i18n";
import { useNav } from "@/router";
import { scopedStudioUrl } from "@/navigation/project-studio";
import { Portrait } from "./flow-parts";
import { agentName, type Team } from "@/features/agents/automation/automation-service";

const stages = ["in_review", "in_progress", "done"] as const;
type Stage = (typeof stages)[number];
type Context = {
  project: string;
  agents: AgentDto[];
  onJump: (target: MessageJumpTarget) => boolean;
};
type Identity = { agents: AgentDto[]; avatars: Team["avatars"] };
type ReviewActions = { lock: (state: boolean) => void; locked: boolean; edit: () => void };
const date = (ms: number) =>
  new Date(ms).toLocaleString(localeTag, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
function Owner({
  task,
  team,
  large = false,
}: {
  task: TaskSummaryDto;
  team: Identity;
  large?: boolean;
}) {
  const person = task.assignee;
  const agent = person?.type === "agent" ? team.agents.find((a) => a.id === person.id) : undefined;
  return (
    <span className="rv-person">
      {agent ? (
        <Portrait agent={agent} avatars={team.avatars} tier={large ? "lg" : "xs"} />
      ) : (
        <UserIcon aria-hidden />
      )}
      <span dir="auto">{agent ? agentName(agent) : (person?.name ?? t("tasks.unassigned"))}</span>
    </span>
  );
}
function Delivery({
  task,
  team,
  onJump,
  locked,
  lock,
  edit,
}: { task: TaskDetailDto; team: Identity; onJump: Context["onJump"] } & ReviewActions) {
  const write = useCanWriteTaskDetail(task);
  const evidence = useTaskExecutionEvidence(task);
  const history = useTaskHistory(task.id);
  const [reference, refer] = useState<LineReference | null>(null);
  const paper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!reference) return;
    const raf = requestAnimationFrame(() => {
      paper.current
        ?.querySelector("[data-review-line][aria-current]")
        ?.scrollIntoView({ block: "center", inline: "nearest" });
    });
    return () => cancelAnimationFrame(raf);
  }, [reference]);
  const privateTarget = useTaskPrivateWorkTarget(task);
  const head = history.data?.[0];
  const inReview = task.status === "in_review";
  const hasEvidence = evidence.changes.length + evidence.commits.length > 0;
  const reviewed = !!(
    head &&
    "review_of" in head.meta &&
    head.meta.review_of &&
    head.meta.task_status === task.status
  );
  const submitted = history.data?.find(
    (e) => e.meta.subtype === "task_status" && e.meta.task_status === "in_review",
  );
  const statusLabel = inReview ? t("teamWork.forReview") : taskStatusLabel(task.status);
  const canQuote = write && inReview && privateTarget?.canMessage;
  // A deleted or replaced record must not silently change the selected feedback target.
  const missing =
    !!reference &&
    (!canQuote ||
      reference.recipient !== privateTarget?.agentId ||
      !evidence.changes.some(
        (change) =>
          change.id === reference.record &&
          change.path === reference.path &&
          canReferenceChange(change, reference.recipient),
      ));
  return (
    <div className="rv-reading">
      <div className="rv-paper" ref={paper} data-scroll-root>
        <div className="rv-content">
          <header className="rv-title">
            <div>
              <span className="rv-status" data-phase={task.status}>
                <i />
                {statusLabel}
              </span>
              <span>#{task.task_number}</span>
            </div>
            <h1 dir="auto">{task.title}</h1>
            <div className="rv-byline">
              <Owner task={task} team={team} large />
              <time dateTime={new Date(submitted?.createdAt ?? task.created_at).toISOString()}>
                {date(submitted?.createdAt ?? task.created_at)}
              </time>
              <TaskPrivateMessageAction detail={task} disabled={locked} />
            </div>
          </header>
          {task.content.trim() && (
            <section className="rv-description">
              <h2>{t("tasks.description")}</h2>
              <Markdown content={task.content} taskReferences="raw" />
            </section>
          )}
          <section className="rv-evidence">
            {hasEvidence ||
            evidence.isPending ||
            evidence.isError ||
            evidence.hasMoreChanges ||
            !evidence.available ? (
              <TaskDetailFiles
                {...evidence}
                onRetry={() => void evidence.refetch()}
                reference={reference}
                recipient={privateTarget?.agentId}
                onReference={canQuote ? refer : undefined}
                actions={<TaskPrivateEvidenceAction detail={task} disabled={locked} />}
              />
            ) : (
              <div className="rv-evidence-empty">
                <TaskIcon aria-hidden />
                <span>{t("teamWork.needEvidence")}</span>
                <TaskPrivateEvidenceAction detail={task} disabled={locked} />
              </div>
            )}
            {evidence.runs.map((run) => (
              <p key={run.agent_id + run.channel_id + run.started_at}>
                <i />
                {run.agentName} · {run.tool || t("teamWork.agentRunning")} {run.subject}
              </p>
            ))}
          </section>
          <TaskContextLinks detail={task} onJump={onJump} />
          <section className="rv-history">
            <h2>
              <HistoryIcon aria-hidden />
              {t("teamWork.lifecycle")}
            </h2>
            <TaskHistorySection taskId={task.id} preview />
          </section>
        </div>
      </div>
      {missing && (
        <p role="alert" className="rv-line-error">
          {t("tasks.reviewStale")}{" "}
          <button type="button" className="af-link focus-outline" onClick={() => refer(null)}>
            {t("teamWork.clearTarget")}
          </button>
        </p>
      )}
      {write && (
        <TaskReview
          detail={task}
          disabled={missing}
          onInteracting={lock}
          reference={reference}
          onClear={() => refer(null)}
        />
      )}
      {!inReview && !reviewed && write && (
        <div className="rv-follow">
          <button type="button" className="af-link focus-outline" onClick={edit}>
            {t("teamWork.reviewDetail")}
            <ArrowUpRightIcon aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}

function ReadingPane({
  id,
  project,
  team,
  onJump,
  previous,
  next,
  back,
  locked,
  lock,
}: {
  id: string;
  project: string;
  team: Identity;
  onJump: Context["onJump"];
  previous?: () => void;
  next?: () => void;
  back: () => void;
  locked: boolean;
  lock: (state: boolean) => void;
}) {
  const [editing, open] = useState(false);
  const query = useTaskDetail(id, { enabled: true });
  const task = query.isSuccess ? query.data : undefined;
  const relevant = task?.place.kind === "workspace" && task.place.workspace_id === project;
  const toggle = () => {
    if (!locked) open(!editing);
  };
  return (
    <>
      <header className="rv-toolbar">
        <button
          type="button"
          className="rv-back focus-outline"
          onClick={back}
          disabled={locked}
          aria-label={t("teamWork.inbox")}
        >
          <ArrowLeftIcon aria-hidden />
        </button>
        <button
          type="button"
          className="rv-switch focus-outline"
          disabled={locked || !relevant}
          onClick={toggle}
        >
          {editing ? <ArrowLeftIcon aria-hidden /> : <TaskIcon aria-hidden />}
          {t(editing ? "teamWork.backReview" : "teamWork.reviewDetail")}
        </button>
        <div>
          <button
            type="button"
            aria-label={t("teamWork.reviewPrev")}
            className="focus-outline"
            title={t("teamWork.reviewPrev")}
            disabled={locked || !previous}
            onClick={previous}
          >
            <ChevronLeftIcon aria-hidden />
          </button>
          <button
            type="button"
            aria-label={t("teamWork.reviewNext")}
            className="focus-outline"
            title={t("teamWork.reviewNext")}
            disabled={locked || !next}
            onClick={next}
          >
            <ChevronRightIcon aria-hidden />
          </button>
        </div>
      </header>
      {query.isPending ? (
        <p className="rv-message">{t("common.loading")}</p>
      ) : query.isError ? (
        <p className="rv-message" role="alert">
          {t("teamWork.readFailure")}{" "}
          <button onClick={() => void query.refetch()}>{t("common.retry")}</button>
        </p>
      ) : !relevant ? (
        <p className="rv-message">{t("tasks.taskNotFound")}</p>
      ) : editing ? (
        <TaskDetailPanel taskId={id} onJump={onJump} onEditingChange={lock} onClose={toggle} />
      ) : (
        <Delivery
          task={task}
          team={team}
          onJump={onJump}
          locked={locked}
          lock={lock}
          edit={toggle}
        />
      )}
    </>
  );
}
export function ReviewInbox({
  project,
  onJump,
  agents,
  initial,
}: Context & { initial?: string | null }) {
  const nav = useNav();
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState<boolean | null>(null);
  const [search, searchFor] = useState("");
  const team = { agents, avatars: useAgentAvatarObjectUrls(agents) };
  const filters = { ...DEFAULT_TASK_FILTERS, workspaceId: project };
  const counts = useBoardCounts(filters);
  const [stage, setStage] = useState<Stage>("in_review");
  const [limit, setLimit] = useState(FIRST_COLUMN_WINDOW);
  const [selected, select] = useState<string | null>(initial ?? null);
  const [locked, lock] = useState(false);
  const columns = useBoardColumns({
    filters,
    window: limit,
    enabled: true,
    isCollapsed: (key) => key !== stage,
  });
  const column = columns[stage];
  const tasks = boardVisibleItems(column, limit, stage);
  const needle = search.trim().toLocaleLowerCase();
  const rows = tasks.filter(
    (task) =>
      !needle ||
      [
        task.title,
        task.assignee?.name,
        "#" + task.task_number,
        task.place.kind === "workspace" ? task.place.channel_name : "",
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle),
  );
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCompact(entry.contentRect.width <= 710);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const first = rows[0]?.id;
  useEffect(() => {
    if (compact === false && first && !selected && !column.isError) select(first);
  }, [first, selected, compact, column.isError]);
  const index = rows.findIndex((item) => item.id === selected);
  const open = (at: number) => {
    const id = rows[at]?.id;
    if (!locked && id) select(id);
  };
  const canGrow = !column.isError && boardColumnCanGrow(column, limit, stage);
  const showing = selected && (!needle || index >= 0 || locked);
  return (
    <div className="rv-desk" ref={ref} data-detail={!!showing}>
      <section className="rv-rail" aria-label={t("teamWork.inbox")}>
        <div className="rv-heading">
          <h2>
            <InboxIcon aria-hidden />
            {t("teamWork.inbox")}
          </h2>
          <button
            type="button"
            onClick={() => nav.go(scopedStudioUrl("tasks", project))}
            className="focus-outline"
            title={t("teamWork.openBoard")}
            aria-label={t("teamWork.openBoard")}
          >
            <TaskIcon aria-hidden />
          </button>
        </div>
        <div className="rv-tabs" role="group" aria-label={t("tasks.status")}>
          {stages.map((key) => (
            <button
              className="focus-outline"
              type="button"
              aria-pressed={stage === key}
              key={key}
              disabled={locked}
              onClick={() => {
                setStage(key);
                select(null);
                searchFor("");
              }}
            >
              {key === "in_review" ? t("teamWork.forReview") : taskStatusLabel(key)}
              {counts.known && <span>{counts.value[key]}</span>}
            </button>
          ))}
        </div>
        <label className="rv-search">
          <SearchIcon aria-hidden />
          <input
            type="search"
            disabled={locked}
            aria-label={t("teamWork.queueSearch")}
            placeholder={t("teamWork.queueSearch")}
            value={search}
            onChange={(e) => {
              searchFor(e.target.value);
              select(null);
            }}
          />
        </label>
        <div
          className="rv-queue"
          onKeyDown={(e) => {
            if (locked || !(e.target instanceof HTMLButtonElement)) return;
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-review-item]"),
            );
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (step) {
              e.preventDefault();
              const at = buttons.indexOf(e.target) + step;
              buttons[at]?.focus();
              open(at);
            }
          }}
        >
          {column.isError ? (
            <p role="alert">
              {t("teamWork.readFailure")}{" "}
              <button type="button" onClick={column.refetch}>
                {t("common.retry")}
              </button>
            </p>
          ) : column.isLoading ? (
            <p role="status">{t("common.loading")}</p>
          ) : rows.length ? (
            rows.map((task) => (
              <button
                type="button"
                className="rv-item focus-outline"
                data-review-item={task.id}
                key={task.id}
                disabled={locked}
                aria-current={selected === task.id ? "true" : undefined}
                onClick={() => select(task.id)}
              >
                <div>
                  <span>#{task.task_number}</span>
                  <span>
                    {task.place.kind === "workspace"
                      ? task.place.channel_name
                      : t("messages.directMessage")}
                  </span>
                </div>
                <strong dir="auto">{task.title}</strong>
                <Owner task={task} team={team} />
              </button>
            ))
          ) : (
            <p>
              {t(
                needle
                  ? canGrow
                    ? "teamWork.queuePartial"
                    : "teamWork.queueEmpty"
                  : stage === "in_review"
                    ? "teamWork.allCaught"
                    : "teamWork.noTasks",
              )}
            </p>
          )}
          {canGrow && (
            <button
              type="button"
              className="af-link focus-outline"
              disabled={column.isFetching}
              onClick={() => setLimit(growColumnWindow(limit, stage))}
            >
              {t(needle ? "teamWork.findMore" : "teamWork.more")}
            </button>
          )}
        </div>
      </section>
      <section className="rv-detail" aria-label={t("teamWork.reviewScope")}>
        {showing ? (
          <ReadingPane
            id={selected}
            key={selected}
            project={project}
            team={team}
            onJump={onJump}
            back={() => select(null)}
            previous={index > 0 ? () => open(index - 1) : undefined}
            next={rows[index + 1] ? () => open(index + 1) : undefined}
            lock={lock}
            locked={locked}
          />
        ) : (
          <div className="rv-blank">
            <CheckAllIcon aria-hidden />
            <h2>
              {t(
                needle
                  ? "teamWork.queueEmpty"
                  : stage === "in_review" && !tasks.length && !column.isLoading && !column.isError
                    ? "teamWork.allCaught"
                    : "teamWork.emptyReview",
              )}
            </h2>
            {stage === "in_review" &&
              !needle &&
              !tasks.length &&
              counts.known &&
              counts.value.in_progress > 0 && (
                <button
                  type="button"
                  className="af-link focus-outline"
                  onClick={() => setStage("in_progress")}
                >
                  {taskStatusLabel("in_progress")} · {counts.value.in_progress}{" "}
                  <ArrowRightIcon aria-hidden />
                </button>
              )}
          </div>
        )}
      </section>
    </div>
  );
}
