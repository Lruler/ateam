import { ChannelIcon } from "@/components/channel-icon";
import { useEffect, useId, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiPaths, ProjectWorkSchema, type ProjectWork } from "@silverhand/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { Button } from "@/components/ui/button";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { ActivityIcon, BotIcon, EmptyIcon } from "@/icons";
import { saveAttachmentToDisk } from "@/features/messages/model/save-attachment";
import { api } from "@/lib/api";
import { localeTag, t } from "@/lib/i18n";
import { studioTaskUrl } from "@/navigation/project-studio";
import { useNav } from "@/router";
import { useWorkspaceMemberLists } from "./hooks";
import { ProjectAgentSwimlanes } from "./project-agent-swimlanes";
import {
  hasProjectChangeContent,
  ProjectChangeDialog,
  ProjectTurnDialog,
  taskEventLabel,
} from "./project-work-detail";
import {
  buildWorkTimeline,
  timelineDayBounds,
  type ProjectTaskEvent,
  type ProjectWorkCommit,
  type TimelineItem,
} from "./project-work-timeline";
import "./project-work-timeline.css";

const basename = (path: string) => path.split(/[/\\]/).filter(Boolean).pop() ?? path;

function dateLabel(at: number) {
  return new Intl.DateTimeFormat(localeTag, {
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(at);
}

function runLabel(run: ProjectWork["runs"][number]) {
  if (!run.tool) return t(`projects.run_${run.status}`);
  const name = run.subject && basename(run.subject);
  if (name) {
    const tool = run.tool.toLowerCase();
    if (
      ["edit", "edit_file", "multiedit", "file_change", "apply_patch", "notebookedit"].includes(
        tool,
      )
    )
      return t("projects.editingFile", { name });
    if (["write", "write_file"].includes(tool)) return t("projects.writingFile", { name });
    if (["read", "read_file"].includes(tool)) return t("projects.readingFile", { name });
  }
  return t("projects.workingTool", { tool: run.tool }) + (name ? " · " + name : "");
}

type Agent = NonNullable<ReturnType<typeof useWorkspaceMemberLists>["data"]>["agents"][number];
type Status = NonNullable<ProjectWork["agents"]>[number]["status"] | "former";

function LaneIdentity({
  name,
  agent,
  avatar,
  status,
  runs = [],
  tasks = [],
  openChannel,
  openDirect,
  openTask,
}: {
  name: string;
  agent?: Agent;
  avatar?: string | null;
  status: Status;
  runs?: ProjectWork["runs"];
  tasks?: ProjectWork["assignments"];
  openChannel: (id: string) => void;
  openDirect: (id: string) => void;
  openTask: (id: string) => void;
}) {
  return (
    <>
      <div className="project-work-member">
        {agent ? (
          <AgentAvatar
            runtime={agent.runtime}
            avatarObjectUrl={avatar}
            size={AVATAR_PX.md}
            alt=""
          />
        ) : (
          <span className="project-work-former-avatar" aria-hidden>
            <BotIcon className="size-4" />
          </span>
        )}
        <div className="project-work-member-id">
          <strong dir="auto" title={name}>
            {name}
          </strong>
          <span className="project-work-status" data-status={status}>
            <i aria-hidden />
            {t(status === "former" ? "projects.formerAgent" : `projects.teamStatus_${status}`)}
          </span>
        </div>
      </div>
      {(tasks.length > 0 || runs.length > 0) && (
        <div className="project-work-member-context">
          {tasks.length > 0 && (
            <ul className="project-work-assignments" aria-label={t("projects.teamTasks")}>
              {tasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className="project-work-task focus-outline"
                    title={t("projects.assignedTask", { number: task.number, title: task.title })}
                    onClick={() => openTask(task.id)}
                  >
                    #{task.number} {task.title}
                  </button>
                  {task.channel_id && task.channel_title && (
                    <button
                      type="button"
                      className="project-work-source focus-outline"
                      title={task.channel_title}
                      onClick={() => openChannel(task.channel_id!)}
                    >
                      <ChannelIcon variant="utility" density="sm" /> {task.channel_title}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {runs.map((run) => (
            <div
              className="project-work-context"
              key={`${run.channel_id}:${run.task?.id ?? ""}:${run.started_at}`}
            >
              {run.task && (
                <button
                  type="button"
                  className="project-work-task focus-outline"
                  title={t("projects.assignedTask", run.task)}
                  onClick={() => openTask(run.task!.id)}
                >
                  #{run.task.number} {run.task.title}
                </button>
              )}
              <span title={run.subject ?? undefined}>{runLabel(run)}</span>
              <button
                className="project-work-source focus-outline"
                type="button"
                onClick={() =>
                  run.source_kind === "direct_pair"
                    ? openDirect(run.channel_id)
                    : openChannel(run.channel_id)
                }
              >
                {run.source_kind === "direct_pair" ? (
                  t("messages.directMessage")
                ) : (
                  <>
                    <ChannelIcon variant="utility" density="sm" /> {run.channel_title}
                  </>
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function entryCopy(item: TimelineItem) {
  switch (item.kind) {
    case "turn": {
      const lastTask = item.tasks[0];
      const task = item.taskRef;
      const paths = new Set(item.files.map((file) => file.path));
      const fileAction = item.files[0]?.kind;
      const fileLabel =
        fileAction && item.files.every((file) => file.kind === fileAction)
          ? t(`projects.change_${fileAction}`)
          : t("projects.timelineChanges");
      const previewFiles = [...paths].slice(0, 2).map(basename).join(", ");
      const outcomes = [
        task && paths.size === 1
          ? t("projects.timelineUpdatedFiles", { action: fileLabel, names: previewFiles })
          : paths.size > 0 && t("projects.timelineFileCount", { n: paths.size }),
        item.commits.length > 0 && t("projects.timelineCommitCount", { n: item.commits.length }),
        item.artifacts.length > 0 &&
          t("projects.timelineAttachmentCount", { n: item.artifacts.length }),
      ].filter(Boolean);
      const taskTitle = task?.title.split(/[，。；\n]|,\s|;\s/u)[0]?.trim();
      const title = task
        ? `#${task.number} ${taskTitle || task.title}`
        : (item.commits[0]?.title ??
          (paths.size > 0
            ? t("projects.timelineUpdatedFiles", {
                action: fileLabel,
                names: previewFiles,
              })
            : (item.artifacts[0]?.path ?? t("projects.timelineTurn"))));
      return {
        title,
        fullTitle: task ? `#${task.number} ${task.title}` : title,
        label: lastTask
          ? taskEventLabel(lastTask)
          : item.commits.length
            ? t("projects.timelineCommit")
            : paths.size
              ? t("projects.timelineChanges")
              : t("projects.change_upload"),
        summary: outcomes.join(" · "),
        startedAt: item.startedAt,
      };
    }
    case "task":
      return { title: `#${item.task.number} ${item.task.title}`, label: taskEventLabel(item.task) };
    case "artifact":
      return { title: item.file.path, label: t("projects.change_upload") };
    case "commit":
      return { title: item.commit.title, label: t("projects.timelineCommit") };
    case "change": {
      const paths = new Set(item.files.map((file) => file.path));
      const operations = new Set(item.files.map((file) => file.operation_id ?? file.id));
      return {
        title:
          paths.size === 1
            ? basename(item.files[0]!.path)
            : t("projects.timelineFileCount", { n: paths.size }),
        label:
          operations.size > 1
            ? t("projects.timelineOperationCount", { n: operations.size })
            : paths.size === 1
              ? t(`projects.change_${item.files[0]!.kind}`)
              : t("projects.timelineChanges"),
      };
    }
  }
}

export function ProjectTeamBoard({
  workspaceId,
  onJump,
  onMembers,
  canManage,
}: {
  workspaceId: string;
  onJump: (target: MessageJumpTarget) => boolean;
  onMembers: () => void;
  canManage: boolean;
}) {
  const nav = useNav();
  const roster = useWorkspaceMemberLists(workspaceId);
  const work = useQuery({
    queryKey: ["workspaces", workspaceId, "team-activity"],
    queryFn: async ({ signal }) =>
      ProjectWorkSchema.parse(await api(apiPaths.projectWork(workspaceId), { signal })),
    refetchInterval: 5000,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const agents = roster.data?.agents ?? [];
  const avatars = useAgentAvatarObjectUrls(agents);
  const [params, setParams] = useSearchParams();
  const date = Number(params.get("day"));
  const [detailId, setDetailId] = useState<string | null>(null);
  useEffect(() => {
    // Remove URLs written by the former summary page while preserving the date.
    if (!params.has("event")) return;
    const next = new URLSearchParams(params);
    next.delete("event");
    next.set("view", "history");
    setParams(next, { replace: true });
  }, [params, setParams]);
  const boardId = useId();
  const days = useMemo(
    () =>
      buildWorkTimeline(
        work.data?.changes ?? [],
        work.dataUpdatedAt || Date.now(),
        work.data?.commits,
        work.data?.task_events,
      ),
    [work.data, work.dataUpdatedAt],
  );
  const today = days.at(-1)!;
  const day =
    days.find((entry) => entry.date === date) ??
    days
      .slice()
      .reverse()
      .find((entry) => entry.items.length > 0) ??
    today;
  const selected = detailId ? day.items.find((entry) => entry.id === detailId) : undefined;
  const detail = selected?.kind === "turn" || selected?.kind === "change" ? selected : null;
  useEffect(() => {
    if (detailId && !detail) setDetailId(null);
  }, [detail, detailId]);
  if (work.isError || roster.isError)
    return (
      <div className="project-load" role="alert">
        {t("projects.workUnavailable")}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            void work.refetch();
            void roster.refetch();
          }}
        >
          {t("common.retry")}
        </Button>
      </div>
    );
  if (!work.data || !roster.data)
    return (
      <p className="project-muted" role="status">
        {t("common.loading")}
      </p>
    );

  const openChannel = (id: string) => nav.toChannel(workspaceId, id);
  const openOrigin = (item: TimelineItem) =>
    item.sourceKind === "direct_pair" ? nav.toDirect(item.channelId) : openChannel(item.channelId);
  const openTask = (id: string) => nav.go(studioTaskUrl(workspaceId, id));
  const jumpToTaskEvent = (task: ProjectTaskEvent) =>
    task.thread_root_id !== undefined &&
    onJump({
      workspaceId,
      channelId: task.channel_id,
      messageId: task.id,
      threadRootId: task.thread_root_id,
    });
  const openContext = (
    item: Exclude<TimelineItem, { kind: "task" | "artifact" }>,
    selectedCommit?: ProjectWorkCommit,
  ) => {
    const source =
      selectedCommit?.source_message ??
      (item.kind === "commit"
        ? item.commit.source_message
        : item.kind === "turn"
          ? [...item.commits, ...item.files, ...item.artifacts].find(
              (record) => record.source_message,
            )?.source_message
          : item.files.find((file) => file.source_message)?.source_message);
    if (
      source &&
      onJump({
        ...(item.sourceKind === "workspace" ? { workspaceId } : {}),
        channelId: item.channelId,
        messageId: source.message_id,
        threadRootId: source.thread_root_id,
      })
    )
      return;
    if (item.kind === "turn") {
      const task = item.tasks.find((event) => event.thread_root_id !== undefined);
      if (task && jumpToTaskEvent(task)) return;
    }
    openOrigin(item);
  };

  const openTaskEvent = (task: ProjectTaskEvent) => {
    if (!jumpToTaskEvent(task)) openTask(task.task_id);
  };
  const openNode = (id: string) => {
    const item = day.items.find((entry) => entry.id === id);
    if (!item) return;
    switch (item.kind) {
      case "turn":
        setDetailId(item.id);
        return;
      case "task":
        openTaskEvent(item.task);
        return;
      case "artifact":
        if (item.file.attachment_id) {
          void saveAttachmentToDisk({ id: item.file.attachment_id, filename: item.file.path });
        } else {
          openOrigin(item);
        }
        return;
      case "change":
        if (hasProjectChangeContent(item)) {
          setDetailId(item.id);
          return;
        }
        openContext(item);
        return;
      case "commit":
        openContext(item);
    }
  };

  const statuses = new Map(work.data.agents?.map((agent) => [agent.agent_id, agent.status]));
  const laneNames = new Map(agents.map((agent) => [agent.id, agent.display_name || agent.name]));
  for (const item of day.items) {
    if (!laneNames.has(item.agentId)) laneNames.set(item.agentId, item.agentName);
    if (item.kind === "task" && item.task.handoff) {
      const source = item.task.handoff;
      if (!laneNames.has(source.from_agent_id)) {
        laneNames.set(source.from_agent_id, source.from_agent_name);
      }
    }
  }
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const data = work.data;
  const lanes = [...laneNames].map(([id, name]) => {
    const agent = agentById.get(id);
    const runs = data.runs.filter((run) => run.agent_id === id);
    const tasks = data.assignments.filter(
      (task) => task.agent_id === id && (!task.status || task.status === "in_progress"),
    );
    const status = statuses.get(id) ?? (runs.length ? "running" : agent ? "unknown" : "former");
    return {
      id,
      name,
      content: (
        <LaneIdentity
          name={name}
          agent={agent}
          avatar={avatars.get(id)}
          status={status}
          runs={runs}
          tasks={tasks}
          openChannel={openChannel}
          openDirect={nav.toDirect}
          openTask={openTask}
        />
      ),
    };
  });
  const nodes = day.items.map((item) => ({
    id: item.id,
    agentId: item.agentId,
    at: item.at,
    kind: item.kind,
    channelTitle: item.channelTitle,
    sourceKind: item.sourceKind,
    actionLabel: t(
      item.kind === "turn"
        ? "projects.timelineTurnDetail"
        : item.kind === "artifact" && item.file.attachment_id
          ? "projects.timelineDownload"
          : item.kind === "change" && hasProjectChangeContent(item)
            ? "projects.timelineDiff"
            : "projects.openTimelineEvent",
    ),
    ...entryCopy(item),
  }));
  const detailCopy = detail?.kind === "turn" ? entryCopy(detail) : null;
  const taskNodeIds = new Map<string, string>();
  for (const item of day.items) {
    if (item.kind === "task") taskNodeIds.set(item.task.id, item.id);
    if (item.kind === "turn") {
      for (const task of item.tasks) taskNodeIds.set(task.id, item.id);
    }
  }
  const handoffs = day.items.flatMap((item) => {
    if (item.kind !== "task" || !item.task.handoff) return [];
    const source = item.task.handoff;
    return [
      {
        fromId: source.from_event_id ? taskNodeIds.get(source.from_event_id) : undefined,
        fromAgentId: source.from_agent_id,
        toId: item.id,
        label: t("projects.swimlaneHandoff"),
      },
    ];
  });

  return (
    <div className="project-work">
      <section className="project-work-board" aria-labelledby={boardId}>
        <header className="project-work-board-head">
          <h2 id={boardId}>
            <ActivityIcon className="size-4" aria-hidden />
            {t("projects.timelineRecords")}
          </h2>
          <div className="project-work-filters">
            <select
              className="focus-outline"
              aria-label={t("projects.timeRange")}
              value={day.date}
              onChange={(event) => {
                const next = new URLSearchParams(params);
                next.set("day", event.target.value);
                setParams(next, { replace: true });
              }}
            >
              {days
                .slice()
                .reverse()
                .map((entry) => (
                  <option key={entry.date} value={entry.date}>
                    {entry.date === today.date
                      ? `${t("projects.today")} · ${dateLabel(entry.date)}`
                      : dateLabel(entry.date)}
                  </option>
                ))}
            </select>
            <Button size="sm" variant="ghost" onClick={onMembers}>
              {t(canManage ? "workspaces.manageMembers" : "projects.viewMembers")}
            </Button>
          </div>
        </header>
        {nodes.length > 0 && lanes.length > 0 && (
          <ProjectAgentSwimlanes
            lanes={lanes}
            nodes={nodes}
            handoffs={handoffs}
            {...timelineDayBounds(day)}
            onOpen={openNode}
          />
        )}
        {nodes.length === 0 && lanes.length > 0 && (
          <ul className="project-team-roster" aria-label={t("projects.teamNow")}>
            {lanes.map((lane) => (
              <li key={lane.id}>{lane.content}</li>
            ))}
          </ul>
        )}
        {nodes.length === 0 && (
          <div className="project-work-empty" role="status">
            <EmptyIcon className="size-4" aria-hidden />
            {t(lanes.length ? "projects.noTimelineEvents" : "projects.teamNoMembers")}
          </div>
        )}
        {data.has_more_changes && (
          <p className="project-work-limit">{t("projects.timelineLimited")}</p>
        )}
      </section>
      {detail?.kind === "change" && (
        <ProjectChangeDialog
          item={detail}
          onClose={() => setDetailId(null)}
          openSource={() => {
            setDetailId(null);
            openContext(detail);
          }}
        />
      )}
      {detail?.kind === "turn" && detailCopy && (
        <ProjectTurnDialog
          item={detail}
          title={detailCopy.fullTitle ?? detailCopy.title}
          onClose={() => setDetailId(null)}
          openSource={() => {
            setDetailId(null);
            openContext(detail);
          }}
          openTask={(task) => {
            setDetailId(null);
            openTaskEvent(task);
          }}
          openCommit={(commit) => {
            setDetailId(null);
            openContext(detail, commit);
          }}
        />
      )}
    </div>
  );
}
