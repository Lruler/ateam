import { useState } from "react";
import { useQuery, useInfiniteQuery, useMutation } from "@tanstack/react-query";
import type { ProjectRepository } from "@ateam/shared";
import type { GitCommit } from "@ateam/client";
import { getPlatform } from "@/platform";
import { copy, stamp, traceGraph, matchesCommit } from "./delivery-model";
import type { ProjectDelivery } from "./delivery-types";

export function Diff({ lines }: { lines: string[] }) {
  return (
    <pre className="dl-code">
      {lines.map((line, index) => (
        <span key={index} data-sign={line[0]}>
          {line || " "}
        </span>
      ))}
    </pre>
  );
}
function CommitPatch({
  project,
  repo,
  commit,
  focus,
}: {
  project: string;
  repo: string;
  commit: GitCommit;
  focus: (id: string) => void;
}) {
  const [against, set] = useState(commit.parents[0] ?? null);
  const diff = useQuery({
    queryKey: ["workspaces", project, "project-diff", repo, commit.id, against],
    queryFn: () => getPlatform().projectGit!.commitDiff(project, repo, commit.id, against),
    retry: false,
    gcTime: 0,
  });
  return (
    <div className="dl-patch">
      <div className="dl-actions">
        <code>{commit.id}</code>
        <button onClick={() => void navigator.clipboard.writeText(commit.id)}>
          {copy("复制 SHA", "Copy SHA")}
        </button>
      </div>
      {commit.parents.length > 0 && (
        <div className="dl-actions">
          {copy("对比父提交", "Compare parent")}
          {commit.parents.map((p) => (
            <button key={p} aria-pressed={against === p} onClick={() => set(p)}>
              {p.slice(0, 9)}
            </button>
          ))}
          {against && (
            <button onClick={() => focus(against)}>{copy("查看父提交", "Open parent")} ↗</button>
          )}
        </div>
      )}
      {diff.isPending ? (
        "…"
      ) : diff.isError ? (
        <p role="alert">{copy("无法读取差异或文件过大", "Cannot read diff or patch too large")}</p>
      ) : diff.data ? (
        <Diff lines={diff.data.split("\n")} />
      ) : (
        <p>{copy("无文本差异", "No text changes")}</p>
      )}
    </div>
  );
}
export function DeliveryHistory({
  project,
  repos,
  items,
  setup,
  selectedId,
}: {
  project: string;
  repos: ProjectRepository[];
  items: ProjectDelivery[];
  setup: () => void;
  selectedId?: string;
}) {
  const [repository, setRepo] = useState("");
  const [focus, locate] = useState<string>();
  const [chosen, open] = useState<string>();
  const repo = repos.find((r) => r.id === repository) ?? repos[0];
  const git = getPlatform().projectGit;
  const query = useInfiniteQuery({
    queryKey: ["workspaces", project, "project-history", repo?.id, focus],
    enabled: !!git && !!repo,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => git!.history(project, repo!.id, pageParam, focus),
    getNextPageParam: (p, all) =>
      p.more ? all.reduce((n, page) => n + page.commits.length, 0) : undefined,
    retry: false,
    gcTime: 0,
  });
  const ids = new Set(items.flatMap((d) => d.tasks.map((a) => a.id)));
  const commits = Array.from(
    new Map(
      query.data?.pages.flatMap((page) => page.commits.map((c) => [c.id, c] as const)),
    ).values(),
  );
  const graph = traceGraph(commits);

  const reported = new Set(
    items.flatMap((d) =>
      d.reports.flatMap((r) => r.text.match(/\b(?:[a-f0-9]{64}|[a-f0-9]{40})\b/g) ?? []),
    ),
  );
  const candidates = [...reported].slice(0, 64);
  const proof = useQuery({
    queryKey: ["workspaces", project, "commit-proof", repo?.id, selectedId, candidates],
    enabled: !!repo && !!git,
    retry: false,
    gcTime: 0,
    queryFn: () => git!.trace(project, repo!.id, selectedId ?? "all", candidates),
  });
  const witness = (id: string) => proof.data?.find((p) => p.id === id);
  const relates = (c: GitCommit) => matchesCommit(c, ids) || !!witness(c.id)?.manual;
  const linked = commits.filter(relates);
  const link = useMutation({
    mutationFn: ({ sha, add }: { sha: string; add: boolean }) =>
      git!.associate(project, repo!.id, selectedId!, sha, add),
    onSuccess: () => proof.refetch(),
  });
  const width = Math.max(1, ...graph.map((g) => g.width)) * 13 + 8;
  const go = (id?: string) => {
    locate(id);
    open(id);
  };
  if (!repo || !git)
    return (
      <div className="dl-empty">
        {copy("当前设备未关联项目仓库", "No local project repository")}
        <button onClick={setup}>{copy("项目资料", "Project details")} ↗</button>
      </div>
    );
  return (
    <section>
      <div className="dl-actions">
        {repos.map((r) => (
          <button
            key={r.id}
            aria-pressed={repo.id === r.id}
            onClick={() => {
              setRepo(r.id);
              go();
            }}
          >
            {r.name}
          </button>
        ))}
        <button
          onClick={() => {
            void query.refetch();
            void proof.refetch();
          }}
        >
          {copy("刷新", "Refresh")}
        </button>
        {focus && <button onClick={() => go()}>{copy("全部分支", "All branches")}</button>}
      </div>
      {!query.isError && (
        <div className="dl-actions dl-dim">
          {copy("已加载", "Loaded")} {commits.length} · {copy("已关联", "Linked")} {linked.length}
          {linked
            .filter((c) => !witness(c.id))
            .map((c) => (
              <button key={c.id} onClick={() => go(c.id)}>
                {c.id.slice(0, 8)}
              </button>
            ))}
        </div>
      )}
      {proof.data?.map((entry) => {
        const execution = entry.executions.some((t) => ids.has(t));
        const branches = entry.refs
          .filter((r) => r.startsWith("refs/heads/") && !r.startsWith("refs/heads/ateam/"))
          .map((r) => r.slice(11));
        return (
          <div className="dl-actions dl-dim" key={entry.id}>
            <button onClick={() => go(entry.id)}>{entry.id.slice(0, 8)}</button>
            {entry.manual
              ? copy("本机关联", "Linked locally")
              : execution
                ? copy("报告与执行分支一致", "Report matches checkout")
                : copy("报告提及", "Mentioned in report")}
            {branches.length
              ? copy(" · 已包含于 ", " · Included in ") + branches.join(", ")
              : copy(" · 未见于其他本地分支", " · No other local branch")}
          </div>
        );
      })}
      {link.isError && (
        <p role="alert">{copy("关联失败，请刷新后重试", "Could not update link")}</p>
      )}
      {query.isError ? (
        <div className="dl-empty" role="alert">
          {copy("本机仓库或提交不可用", "Local repository or revision unavailable")}
          <button onClick={setup}>{copy("管理绑定", "Manage checkout")}</button>
        </div>
      ) : query.isPending ? (
        "…"
      ) : !commits.length ? (
        <p>{copy("暂无提交", "No commits")}</p>
      ) : null}
      {commits.map((c, i) => {
        const row = graph[i]!,
          x = (lane: number) => lane * 13 + 9;
        const tagged = relates(c);
        return (
          <div key={c.id}>
            <button
              className="dl-rev"
              aria-expanded={chosen === c.id}
              data-linked={tagged}
              onClick={() => open(chosen === c.id ? undefined : c.id)}
            >
              <svg width={width} height={54} aria-hidden>
                {row.links.map(({ from, to }, n) => (
                  <path
                    key={n}
                    d={`M${x(from)} 27 C${x(from)} 42 ${x(to)} 42 ${x(to)} 54`}
                    stroke="currentColor"
                    fill="none"
                    opacity={0.53}
                    strokeWidth={1.6}
                  />
                ))}
                {[...new Set([...row.links.map((e) => e.from), row.lane])].map((l) => (
                  <path
                    key={"v" + l}
                    d={`M${x(l)} 0v27`}
                    stroke="currentColor"
                    opacity={0.53}
                    strokeWidth={1.6}
                  />
                ))}
                <circle cx={x(row.lane)} cy="27" r={tagged ? 5 : 3.3} fill="currentColor" />
              </svg>
              <span>
                <strong>{c.subject}</strong>
                <small>
                  {c.author} · {stamp(c.at)} {c.refs.join(" · ")}
                </small>
              </span>
              <code>
                {tagged && "✓ "}
                {c.id.slice(0, 8)}
              </code>
            </button>
            {chosen === c.id && (
              <>
                <div className="dl-actions">
                  <span>
                    {copy("作者", "Author")} {c.author} · {copy("提交者", "Committer")}{" "}
                    {c.committer}
                  </span>
                  {selectedId && !matchesCommit(c, ids) && (
                    <button
                      disabled={link.isPending}
                      onClick={() => link.mutate({ sha: c.id, add: !witness(c.id)?.manual })}
                    >
                      {witness(c.id)?.manual
                        ? copy("解除本机关联", "Remove local link")
                        : copy("本机关联此变更", "Link locally")}
                    </button>
                  )}
                </div>
                <CommitPatch project={project} repo={repo.id} commit={c} focus={go} />
              </>
            )}
          </div>
        );
      })}
      {query.hasNextPage && (
        <button
          className="dl-link"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {copy("更早的提交", "Older commits")}
        </button>
      )}
    </section>
  );
}
