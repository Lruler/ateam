import { useState } from "react";
import type {
  AgentDto,
  AgentRuntimeParticipation,
  AgentRuntimeSeatDto,
  AgentRuntimeStateDto,
  ConversationPlacementKind,
} from "@ateam/shared";
import { ArrowRightIcon, ChevronDownIcon } from "@/icons";
import { AgentActivitySkeleton } from "./agent-loading";
import { ConversationGlyph } from "@/components/conversation-glyph";
import { AgentActivityTimeline, AgentStreamActivityTimeline } from "./agent-activity-timeline";
import { t } from "@/lib/i18n";

interface AgentActivityPaneProps {
  agentId: string;
  sessionScope: AgentDto["session_scope"];
  state: AgentRuntimeStateDto | undefined;
  runtimePending: boolean;
  runtimeError: boolean;
  onOpenChat?: (target: { conversationId: string; workspaceId: string | null }) => void;
}

interface RosterGroups {
  active: AgentRuntimeParticipation[];
  recent: AgentRuntimeParticipation[];
}

/**
 * Partition the visible runtime roster into active and recent groups.
 *
 *  - `active` → not closed AND status `active` | `starting`
 *  - `recent` → everything else that survived the allowlist (idle / crashed
 *               / closed)
 *
 * Exported for the roster contract test.
 */
export function partitionRoster(
  rows: ReadonlyArray<AgentRuntimeParticipation>,
  seats: ReadonlyArray<AgentRuntimeSeatDto>,
): RosterGroups {
  const channels = rows;
  const active: AgentRuntimeParticipation[] = [];
  const recent: AgentRuntimeParticipation[] = [];
  for (const r of channels) {
    const seat = seats.find((s) =>
      s.scope.kind === "conversation"
        ? s.scope.conversation_id === r.conversation_id
        : s.focus?.kind === "conversation" && s.focus.conversation_id === r.conversation_id,
    );
    if (r.closed_at === null && (seat?.status === "active" || seat?.status === "starting")) {
      active.push(r);
    } else {
      recent.push(r);
    }
  }
  return { active, recent };
}

/** Agent scope has one stream. Conversation scope reads the selected visible feed. */
export function AgentActivityPane(props: AgentActivityPaneProps): JSX.Element {
  return props.sessionScope === "agent" ? (
    <AgentStreamActivityTimeline agentId={props.agentId} fullPage />
  ) : (
    <ConversationActivityPane {...props} />
  );
}

function ConversationActivityPane({
  agentId,
  state,
  runtimePending,
  runtimeError,
  onOpenChat,
}: AgentActivityPaneProps): JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { active, recent } = partitionRoster(
    state?.visible_participations ?? [],
    state?.seats ?? [],
  );
  const selected =
    [...active, ...recent].find((row) => row.conversation_id === selectedId) ??
    active[0] ??
    recent[0];

  if (!selected) {
    return (
      <div className="agent-activity-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="agent-activity-column">
          {runtimePending ? (
            <AgentActivitySkeleton />
          ) : (
            <p className="agent-activity-empty">
              {t(runtimeError ? "agents.couldntLoadActivity" : "agents.noActivityYetIn")}
            </p>
          )}
        </div>
      </div>
    );
  }

  const source = (
    <details className="agent-activity-source">
      <summary>
        <ConversationGlyph kind={placementGlyphKind(selected.conversation_placement_kind)} />
        <span>{t("agents.activitySourceConversation")}</span>
        <strong>{selected.channel_title}</strong>
        <ChevronDownIcon className="size-4 shrink-0" />
      </summary>
      <div className="agent-activity-source-controls">
        <label>
          <span className="sr-only">{t("agents.activitySourceConversation")}</span>
          <select
            value={selected.conversation_id}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            {active.length ? (
              <optgroup label={t("agents.active")}>
                {active.map((row) => (
                  <SourceOption key={row.conversation_id} row={row} />
                ))}
              </optgroup>
            ) : null}
            {recent.length ? (
              <optgroup label={t("agents.recent")}>
                {recent.map((row) => (
                  <SourceOption key={row.conversation_id} row={row} />
                ))}
              </optgroup>
            ) : null}
          </select>
        </label>
        {onOpenChat ? (
          <button
            type="button"
            onClick={() =>
              onOpenChat({
                conversationId: selected.conversation_id,
                workspaceId: selected.workspace_id,
              })
            }
          >
            {t("agents.activityOpenConversation")} <ArrowRightIcon className="size-3.5" />
          </button>
        ) : null}
      </div>
    </details>
  );

  return (
    <AgentActivityTimeline
      fullPage
      agentId={agentId}
      source={source}
      conversationId={selected.conversation_id}
    />
  );
}

function SourceOption({ row }: { row: AgentRuntimeParticipation }): JSX.Element {
  return (
    <option value={row.conversation_id}>
      {row.workspace_name ? `${row.workspace_name} / ${row.channel_title}` : row.channel_title}
    </option>
  );
}

/**
 * Row identity for a mixed participation roster: the CONVERSATION's PLACEMENT
 * decides the glyph. A `workspace` placement is a channel and wears `#`
 * whatever its roster policy is — an agent space's fixed-roster channel is
 * still a channel (#task:1373) — while a workspace-less placement (a
 * `direct_pair`) is addressed at a person or an agent, so it wears `@`.
 *
 * This replaces a roster-keyed verdict (#task:2077). The #task:2069 / #task:2070
 * reasoning still holds where it was made — among workspace-placed rows
 * `agent_home ⇒ fixed`, so the CONTAINER word added nothing and its removal was
 * right. What was wrong is the other direction: `fixed` was then treated as a
 * SUFFICIENT condition for "private line", and the counter-example is the very
 * one that reasoning cites — an agent home's `dm_channel` is fixed-rostered and
 * is a channel. Roster answers a capability question (can members change);
 * identity is placement's to answer.
 *
 * No default arm, and two different guards keep it honest. At COMPILE time the
 * exhaustive switch forces the next placement added to the union to be handled
 * here, rather than silently defaulting to `@` and mis-labeling. At RUNTIME a
 * wire value outside this build's alphabet (an older client than the server)
 * returns `undefined`, which {@link ConversationGlyph} rejects with a throw — so
 * the runtime guard is that throw, not this switch. That intentionally DIVERGES
 * from `pane-mode.ts`, which fail-safes an unknown placement to `unsupported`: a
 * pane has a graceful unknown state, an identity glyph does not, so it fails loud
 * rather than mis-label.
 */
function placementGlyphKind(placement: ConversationPlacementKind): "channel" | "dm" {
  switch (placement) {
    case "workspace":
      return "channel";
    case "direct_pair":
      return "dm";
  }
}
