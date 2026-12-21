import { useQueries } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { ProjectDeliveries } from "@/features/workspaces/delivery-types";
import { copy } from "@/features/workspaces/delivery-model";
import { useEffect, useState } from "react";
import type { AgentDto, BrowserTask } from "@ateam/shared";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { joinedProjectChats } from "@/features/workspaces/project-studio-model";
import { useChannelsAcrossWorkspaces } from "@/features/workspaces/hooks";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import { getPlatform } from "@/platform";
import { deliveryUrl } from "@/features/workspaces/delivery-model";
import { useNav } from "@/router";
import { studioTaskUrl } from "@/navigation/project-studio";
import { t } from "@/lib/i18n";
import { agentName } from "@/features/agents/automation/automation-service";
import { useBotIndex } from "@/features/agents/automation/use-bot-index";
import { phaseLabels } from "@/features/agents/automation/bot-model";

type Item = { key: string; label: string; name: string; go: () => void; wait?: boolean };
function useHandoffs(ids: string[]) {
  const browser = getPlatform().browser;
  const key = JSON.stringify([...new Set(ids)].sort());
  const [view, update] = useState<{ key: string; rows: { room: string; task: BrowserTask }[] }>();
  useEffect(() => {
    if (!browser) return;
    let alive = true,
      seq = 0;
    const rooms = JSON.parse(key) as string[];
    async function load() {
      const token = ++seq;
      const rows: { room: string; task: BrowserTask }[] = [];
      for (let i = 0; i < rooms.length; i += 6) {
        if (!alive || token !== seq) return;
        const batch = await Promise.all(
          rooms.slice(i, i + 6).map(async (room) => {
            const response = await browser!
              .panel({ type: "list", conversationId: room })
              .catch(() => null);
            return (response?.tasks ?? [])
              .filter((t) => t.owner === "user" && t.status !== "finished")
              .map((task) => ({ task, room }));
          }),
        );
        rows.push(...batch.flat());
      }
      if (alive && token === seq) update({ key, rows });
    }
    void load();
    const off = browser.onChange((room) => {
      if (rooms.includes(room)) void load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [browser, key]);
  return view?.key === key ? view.rows : [];
}
export function ActionQueue({
  project,
  projects,
  agents,
  jump,
}: {
  project: string | null;
  projects: string[];
  agents: AgentDto[];
  jump: (t: MessageJumpTarget) => boolean;
}) {
  const nav = useNav();
  const { plans, signals, failed, refresh, loading } = useBotIndex(agents);
  const scopes = project ? [project] : projects;
  const leadReviews = useQueries({
    queries: scopes.map((id) => ({
      queryKey: ["workspaces", id, "deliveries", "inbox"],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api<ProjectDeliveries>("/api/projects/" + encodeURIComponent(id) + "/deliveries?limit=30", {
          signal,
        }),
      refetchInterval: 15000,
      retry: false,
    })),
  });
  const chats = useChannelsAcrossWorkspaces(scopes);
  const pairs = useDirectPairs();
  const rooms = new Map(
    chats.flatMap((q, i) =>
      q.isError
        ? []
        : joinedProjectChats(scopes[i]!, q.data ?? [])
            .filter((c) => c.closed_at === null)
            .map((c) => [c.id, scopes[i]!] as const),
    ),
  );
  const direct = project ? [] : pairs.filter((p) => !p.read_only).map((p) => p.conversation_id);
  const handoffs = useHandoffs([...rooms.keys(), ...direct]);
  const items: Item[] = [];
  for (const [index, q] of leadReviews.entries()) {
    if (q.isError || !q.data) continue;
    for (const d of q.data.items) {
      if (!d.lead?.evidence || d.lead.accepted) continue;
      const workspace = scopes[index]!;
      items.push({
        key: d.id,
        name: d.title,
        label: copy("Lead · 待整体验收", "Lead · Final review"),
        go: () =>
          nav.go(
            deliveryUrl(workspace, { change: d.id, from: "inbox", originProject: project ?? "" }),
          ),
      });
    }
  }
  for (const { rule, runs } of plans) {
    const workspace = rooms.get(rule.conversation);
    if (!workspace) continue;
    for (const run of runs) {
      if (!["decision", "external", "recovery", "review"].includes(run.phase)) continue;
      items.push({
        key: run.id,
        name: rule.title,
        label: t(phaseLabels[run.phase]),
        wait: run.phase === "external" || run.phase === "recovery",
        go: () =>
          nav.go(
            deliveryUrl(workspace, { run_id: run.id, from: "inbox", originProject: project ?? "" }),
          ),
      });
    }
  }
  for (const signal of signals) {
    if (!rooms.has(signal.room) && !direct.includes(signal.room)) continue;
    if (signal.kind === "review" && project) continue;
    const workspace = signal.workspace ?? undefined;
    items.push({
      key: signal.kind + signal.object,
      name: agentName(signal.agent),
      label: t(
        signal.kind === "question"
          ? "teamWork.botQuestion"
          : signal.kind === "review"
            ? "teamWork.botReview"
            : "teamWork.botDelivery",
      ),
      wait: signal.kind === "notice",
      go: () =>
        signal.kind === "question"
          ? jump({
              workspaceId: workspace,
              channelId: signal.room,
              messageId: signal.object,
              threadRootId: signal.thread,
            })
          : nav.go(
              workspace && rooms.has(signal.room) && signal.kind === "review"
                ? deliveryUrl(workspace, {
                    task_id: signal.object,
                    from: "inbox",
                    originProject: project ?? "",
                  })
                : studioTaskUrl(workspace ?? null, signal.object),
            ),
    });
  }
  for (const { task, room } of handoffs) {
    const agent = agents.find((a) => a.id === task.requesterId);
    items.push({
      key: task.taskId,
      name: agent ? agentName(agent) : (task.origin ?? ""),
      label: t("teamWork.botBrowser"),
      go: () => (rooms.has(room) ? nav.toChannel(rooms.get(room)!, room) : nav.toDirect(room)),
    });
  }
  const decisions = items.filter((i) => !i.wait),
    waiting = items.filter((i) => i.wait);
  if (project && !items.length && !failed) return null;
  return (
    <div className="bt-queue">
      {!project && !items.length && !failed && (
        <p role="status">{t(loading ? "common.loading" : "teamWork.botEmpty")}</p>
      )}
      {failed && (
        <button className="bt-link" onClick={refresh}>
          {t("teamWork.botProblem")} · {t("common.retry")}
        </button>
      )}
      {[decisions, waiting].map((group, i) =>
        group.length ? (
          <section key={i}>
            <b>
              {t(i ? "teamWork.botWaiting" : "teamWork.botDue")} · {group.length}
            </b>
            {group.map((item) => (
              <button key={item.key} onClick={item.go}>
                <strong>{item.label}</strong>
                <span dir="auto">{item.name}</span> ↗
              </button>
            ))}
          </section>
        ) : null,
      )}
    </div>
  );
}
