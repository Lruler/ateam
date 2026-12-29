import { useQueries } from "@tanstack/react-query";
import { projectAttention } from "@/features/workspaces/project-attention";

import { copy, deliveryUrl } from "@/features/workspaces/delivery-model";
import { useEffect, useState } from "react";
import { useAgents } from "@/features/agents/hooks/hooks";
import type { BrowserTask } from "@ateam/shared";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { joinedProjectChats } from "@/features/workspaces/project-studio-model";
import { useChannelsAcrossWorkspaces } from "@/features/workspaces/hooks";
import { useDirectPairsList } from "@/features/direct-pairs/hooks";
import { getPlatform } from "@/platform";
import { MagicMark } from "@/features/tasks/message-delegation/magic-moment";
import { useNav } from "@/router";

import { t } from "@/lib/i18n";
import { agentName } from "@/features/agents/automation/automation-service";
import { useBotIndex } from "@/features/agents/automation/use-bot-index";
import { phaseLabels } from "@/features/agents/automation/bot-model";

type Item = { key: string; label: string; name: string; go: () => void };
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

// Only things that cannot be resolved by reviewing a task belong here.
export function TaskReminders({
  project,
  projects,
  channel,
  stage,
  jump,
  onOpenTask,
}: {
  project: string | null;
  projects: string[];
  channel: string | null;
  stage: "all" | "in_review";
  jump: (t: MessageJumpTarget) => boolean;
  onOpenTask: (id: string) => void;
}) {
  const nav = useNav();
  const directory = useAgents();
  const agents = directory.data ?? [];
  const { plans, signals, failed, refresh } = useBotIndex(agents);
  const origin = { from: "tasks", originProject: project ?? "", stage };
  const scopes = project ? [project] : projects;
  const leadReviews = useQueries({
    queries: scopes.map(projectAttention),
  });
  const chats = useChannelsAcrossWorkspaces(scopes);
  const pairQuery = useDirectPairsList();
  const pairs = pairQuery.data?.direct_pairs ?? [];
  const rooms = new Map(
    chats.flatMap((q, i) =>
      q.isError
        ? []
        : joinedProjectChats(scopes[i]!, q.data ?? [])
            .filter((c) => c.closed_at === null && (!channel || c.id === channel))
            .map((c) => [c.id, scopes[i]!] as const),
    ),
  );
  const direct =
    project || channel ? [] : pairs.filter((p) => !p.read_only).map((p) => p.conversation_id);
  const handoffs = useHandoffs([...rooms.keys(), ...direct]);
  const items: Item[] = [];
  for (const [index, q] of leadReviews.entries()) {
    if (q.isError || !q.data) continue;
    for (const d of q.data.items) {
      if (!d.needsReview || (channel && d.channel_id !== channel)) continue;
      const workspace = scopes[index]!;
      items.push({
        key: d.id,
        name: d.title,
        label: copy("Lead · 待整体验收", "Lead · Final review"),
        go: () => nav.go(deliveryUrl(workspace, { change: d.id, ...origin })),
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
        go: () => nav.go(deliveryUrl(workspace, { run_id: run.id, ...origin })),
      });
    }
  }
  for (const signal of signals) {
    if (!rooms.has(signal.room) && !direct.includes(signal.room)) continue;
    const workspace = signal.workspace ?? undefined;
    items.push({
      key: signal.kind + signal.object,
      name: agentName(signal.agent),
      label: t(signal.kind === "question" ? "teamWork.botQuestion" : "teamWork.botDelivery"),
      go: () =>
        signal.kind === "question"
          ? jump({
              workspaceId: workspace,
              channelId: signal.room,
              messageId: signal.object,
              threadRootId: signal.thread,
            })
          : onOpenTask(signal.object),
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
  const unavailable =
    (!project && !channel && pairQuery.isError) ||
    chats.some((q) => q.isError) ||
    failed ||
    directory.isError ||
    leadReviews.some((q) => q.isError);
  if (!items.length && !unavailable) return null;
  return (
    <aside className="task-reminders" aria-label={t("taskPage.reminders")}>
      {items.map(({ key, label, name, go }) => (
        <button key={key} type="button" className="focus-outline" onClick={go}>
          <MagicMark />
          <strong>{label}</strong>
          <span className="truncate" dir="auto">
            {name}
          </span>
          <span aria-hidden>↗</span>
        </button>
      ))}
      {unavailable && (
        <button
          type="button"
          className="focus-outline"
          onClick={() => {
            if (directory.isError) void directory.refetch();
            leadReviews.filter((q) => q.isError).forEach((q) => void q.refetch());
            if (pairQuery.isError) void pairQuery.refetch();
            chats.filter((q) => q.isError).forEach((q) => void q.refetch());
            if (failed) refresh();
          }}
        >
          {t("teamWork.botProblem")} · {t("common.retry")}
        </button>
      )}
    </aside>
  );
}
