import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import type { ProjectOverview } from "@ateam/shared";
import { api } from "@/lib/api";
import { routes, useNav } from "@/router";
import { studioTaskUrl } from "@/navigation/project-studio";
import { Button } from "@/components/ui/button";
import type { MessageJumpTarget } from "../channels/use-message-jump-controller";
import { useLocalPreview } from "../local-preview/local-preview-context";
import type { ProjectDeliveries, ProjectDelivery } from "./delivery-types";
import { copy, origin, stamp, deliveryState, statusName } from "./delivery-model";
import { Progress } from "./delivery-progress";
import { Results, Receipts } from "./delivery-results";
import { DeliveryHistory } from "./delivery-history";
import { ProjectWorkTree } from "./project-work-tree";
import "./deliveries.css";

type Props = {
  project: string;
  data: ProjectOverview;
  onJump: (target: MessageJumpTarget) => boolean;
  setup: () => void;
};
function DeliveryBadge({ item }: { item: ProjectDelivery }) {
  const { label, tone } = deliveryState(item);
  return (
    <span className="dl-badge" data-tone={tone}>
      {label}
    </span>
  );
}

export function ProjectTools({ project, setup }: { project: string; setup: () => void }) {
  const preview = useLocalPreview();
  if (!preview?.workbench) return null;
  const ws = preview.workspace?.projectId === project ? preview.workspace : null;
  return (
    <div className="dl-actions">
      <button title={ws?.folder.path} onClick={setup}>
        {ws ? copy("本机 · ", "Local · ") + ws.folder.name : copy("绑定工作区", "Link folder")}
      </button>
      {ws && (
        <>
          {ws.executionId && (
            <button onClick={() => void preview.selectWorkspace({ repositoryId: null })}>
              {copy("返回项目目录", "Project root")}
            </button>
          )}
          <button onClick={(e) => preview.showTab("files", e.currentTarget)}>
            {copy("文件", "Files")}
          </button>
          <button onClick={(e) => preview.showTab("terminal", e.currentTarget)}>
            {copy("终端", "Terminal")}
          </button>
        </>
      )}
    </div>
  );
}

export function ProjectDeliveriesView({ project, data, onJump, setup }: Props) {
  const [params, setParams] = useSearchParams();
  const nav = useNav();
  const [search, setSearch] = useState("");
  const id = params.get("change"),
    task = params.get("task_id"),
    run = params.get("run_id");
  const target: Record<string, string> | null = id
    ? { id }
    : task
      ? { task_id: task }
      : run
        ? { run_id: run }
        : null;
  const tab = params.get("panel") ?? "overview";
  const all = params.get("scope") === "all";
  const key = ["workspaces", project, "deliveries"];
  const url = "/api/projects/" + encodeURIComponent(project) + "/deliveries?";
  const change = (values: Record<string, string>) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (values.change || values.scope)
          ["change", "task_id", "run_id", "scope", "panel"].forEach((k) => next.delete(k));
        for (const [k, v] of Object.entries(values)) next.set(k, v);
        next.set("view", "deliveries");
        return next;
      },
      { replace: true },
    );
  const list = useInfiniteQuery({
    queryKey: [...key, "list"],
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      api<ProjectDeliveries>(
        url + new URLSearchParams({ limit: "30", ...(pageParam && { cursor: pageParam }) }),
        { signal },
      ),
    getNextPageParam: (p) => p.next_cursor ?? undefined,
    refetchInterval: 6000,
    retry: false,
  });
  const items = Array.from(
    new Map(list.data?.pages.flatMap((p) => p.items.map((i) => [i.id, i] as const))).values(),
  );
  const inList = items.find(
    (d) =>
      d.id === id ||
      d.bot?.id === run ||
      (d.kind === "bot" && d.id === "bot:" + run) ||
      d.tasks.some((a) => a.id === task),
  );
  const single = useQuery({
    queryKey: [...key, "detail", target],
    enabled: !!target && !inList,
    queryFn: ({ signal }) =>
      api<ProjectDeliveries>(url + new URLSearchParams(target ?? {}), { signal }),
    refetchInterval: 6000,
    retry: false,
  });
  const selected = all ? undefined : target ? (inList ?? single.data?.items[0]) : items[0];
  const scope = selected ? [selected] : items;
  const rows = selected && !inList && target ? [selected, ...items] : items;
  const filtered = rows.filter((d) =>
    [
      d.title,
      d.channel_title,
      origin(d),
      ...d.tasks.flatMap((a) => [a.agent_name, a.title, "#" + a.number]),
    ]
      .join(" ")
      .toLowerCase()
      .includes(search.toLowerCase().trim()),
  );
  const jump = (d: ProjectDelivery, message?: string | null) => {
    const actual = message ? d.events.find((e) => e.message_id === message) : null;
    const anchor = message ?? d.source_message_id ?? d.thread_root_id;
    if (
      !anchor ||
      !onJump({
        workspaceId: project,
        channelId: d.channel_id,
        messageId: anchor,
        threadRootId: actual
          ? actual.thread_root_id
          : d.thread_root_id === anchor
            ? null
            : d.thread_root_id,
      })
    )
      nav.toChannel(project, d.channel_id);
  };
  const trees = Array.from(
    new Map(
      scope.flatMap((d) => {
        const source = d.delegation_source_id ?? (d.kind === "lead" ? d.source_message_id : null);
        return source ? [[source, d] as const] : [];
      }),
    ),
  );
  const tabs = [
    ["overview", copy("概览", "Overview")],
    ...(trees.length || tab === "tree" ? [["tree", copy("协作工作树", "Work tree")] as const] : []),
    ["results", copy("产物", "Outputs")],
    ["git", copy("提交树", "Commits")],
    ["progress", copy("执行节奏", "Timeline")],
  ] as const;
  const panel = (name: string) => change({ panel: name });
  const error = list.isError || (!!target && !inList && single.isError);
  if (error)
    return (
      <div role="alert" className="dl-empty">
        {copy("无法获取项目交付记录", "Cannot load deliveries")}
        <button
          onClick={() => {
            void list.refetch();
            if (target && !inList) void single.refetch();
          }}
        >
          {copy("重试", "Retry")}
        </button>
      </div>
    );
  if (list.isPending) return <div className="dl-empty">{copy("加载变更…", "Loading…")}</div>;
  if (!items.length && !target && tab === "overview")
    return (
      <div className="dl-empty dl-first">
        <h2>{copy("从第一项协作开始", "Start collaborating")}</h2>
        <p>
          {data.brief.goal ||
            copy(
              "在群聊里讨论需求，分工后的进展和交付会出现在这里。",
              "Discuss the brief in a chat. Work and deliveries will appear here.",
            )}
        </p>
        {data.archived_at == null && (
          <Button variant="outline" size="sm" onClick={() => setParams({ view: "channels" })}>
            {copy("进入项目群聊", "Open project chats")} ↗
          </Button>
        )}
      </div>
    );
  return (
    <div className="dl-grid">
      <aside>
        <button className="dl-all" aria-pressed={all} onClick={() => change({ scope: "all" })}>
          {copy("全部变更", "All changes")} <b>{list.data.pages[0]?.total}</b>
        </button>
        {items.length > 0 && (
          <input
            type="search"
            aria-label={copy("筛选已加载的变更", "Filter loaded changes")}
            placeholder={copy("筛选已加载的变更", "Filter loaded changes")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
        <div className="dl-list">
          {filtered.map((d) => (
            <button
              key={d.id}
              aria-pressed={d.id === selected?.id}
              onClick={() =>
                change({
                  change: d.id,
                  ...(tab === "tree" && (d.delegation_source_id || d.kind === "lead")
                    ? { panel: "tree" }
                    : {}),
                })
              }
            >
              <small>
                #{d.number} · {origin(d)}
                <DeliveryBadge item={d} />
              </small>
              <strong dir="auto">{d.title}</strong>
              <small>
                {d.channel_title} · {stamp(d.updated_at)}
              </small>
            </button>
          ))}
          {list.hasNextPage && (
            <button onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              {copy("加载更早变更", "Load older")}
            </button>
          )}
        </div>
      </aside>
      <article key={selected?.id ?? "all"}>
        {target && !selected && !all ? (
          <div role="status">
            {single.isPending ? "…" : copy("变更不可见或已移除", "Unavailable change")}
          </div>
        ) : (
          <>
            <div className="dl-actions dl-dim">
              {selected ? (
                <>
                  <button onClick={() => jump(selected)}># {selected.channel_title} ↗</button>
                  <span>{origin(selected)}</span>
                  <span>#{selected.number}</span>
                  <DeliveryBadge item={selected} />
                </>
              ) : (
                <span>
                  {copy("项目全景", "Project overview")} · {items.length}{" "}
                  {copy("条已加载变更", "loaded")}
                </span>
              )}
              {params.get("from") === "tasks" && (
                <button
                  onClick={() =>
                    nav.go(
                      routes.tasks() +
                        "?" +
                        new URLSearchParams({
                          project: params.get("originProject") === project ? project : "",
                          ...(params.get("stage") === "in_review" && { stage: "in_review" }),
                        }),
                    )
                  }
                >
                  ← {copy("我的任务", "My tasks")}
                </button>
              )}
            </div>
            <h2 dir="auto">{selected?.title ?? copy("全部变更", "All changes")}</h2>
            <nav>
              {tabs.map(([k, label]) => (
                <button key={k} aria-pressed={tab === k} onClick={() => panel(k)}>
                  {label}
                  {k === "results" && " " + scope.reduce((n, i) => n + i.reports.length, 0)}
                </button>
              ))}
            </nav>
            {tab === "tree" ? (
              selected && trees[0] ? (
                <ProjectWorkTree
                  key={trees[0][0]}
                  project={project}
                  item={selected}
                  source={trees[0][0]}
                  jump={(message) => jump(selected, message)}
                  openTask={(id) => nav.go(studioTaskUrl(project, id))}
                />
              ) : (
                <div className="dl-list">
                  {trees.map(([source, d]) => (
                    <button key={source} onClick={() => change({ change: d.id, panel: "tree" })}>
                      <small>
                        # {d.channel_title} · {deliveryState(d).label}
                      </small>
                      <strong dir="auto">{d.source_text || d.title}</strong>
                    </button>
                  ))}
                  {!trees.length && (
                    <p>
                      {copy(
                        "已加载的变更中没有群聊分工记录。",
                        "No group assignments in the loaded changes.",
                      )}
                    </p>
                  )}
                </div>
              )
            ) : tab === "git" ? (
              <DeliveryHistory
                selectedId={selected?.id}
                project={project}
                repos={data.brief.repositories ?? []}
                items={scope}
                setup={setup}
              />
            ) : tab === "progress" ? (
              <Progress project={project} items={scope} jump={jump} />
            ) : tab === "results" ? (
              <>
                {scope.map((d) => (
                  <section key={d.id}>
                    {!selected && (
                      <button className="dl-link" onClick={() => change({ change: d.id })}>
                        #{d.number} · {d.title} ↗
                      </button>
                    )}
                    <Results
                      reviewProject={selected && data.archived_at == null ? project : undefined}
                      item={d}
                      jump={(m) => jump(d, m)}
                    />
                    <Receipts item={d} jump={(m) => jump(d, m)} />
                  </section>
                ))}
                {!scope.length && <p>{copy("暂无产物", "No outputs")}</p>}
              </>
            ) : selected ? (
              <>
                {selected.source_text && selected.source_text !== selected.title && (
                  <p className="dl-source">
                    {selected.source_text.startsWith(selected.title + "\n")
                      ? selected.source_text.slice(selected.title.length + 1)
                      : selected.source_text}
                  </p>
                )}
                <div className="dl-actions">
                  {selected.tasks.map((a) => (
                    <button
                      key={a.id}
                      data-status={a.status}
                      title={a.title}
                      onClick={() => nav.go(studioTaskUrl(project, a.id))}
                    >
                      #{a.number} · {a.agent_name ?? a.title} · {statusName(a.status)} ↗
                    </button>
                  ))}
                </div>
                <section>
                  <button className="dl-heading" onClick={() => panel("results")}>
                    {copy("交付产物", "Outputs")} · {selected.reports.length} ↗
                  </button>
                  <Results
                    reviewProject={data.archived_at == null ? project : undefined}
                    item={selected}
                    jump={(m) => jump(selected, m)}
                    compact
                  />
                  <Receipts item={selected} jump={(m) => jump(selected, m)} />
                </section>
                <section>
                  <button className="dl-heading" onClick={() => panel("progress")}>
                    {copy("执行节奏", "Execution timeline")} ↗
                  </button>
                  <Progress project={project} items={[selected]} jump={jump} compact />
                </section>
              </>
            ) : (
              <>
                <p className="dl-source">{data.brief.goal}</p>
                {data.brief.acceptance && <p className="dl-source">{data.brief.acceptance}</p>}
                {items.length > 0 && (
                  <Progress project={project} items={items} jump={jump} compact />
                )}
              </>
            )}
          </>
        )}
      </article>
    </div>
  );
}
