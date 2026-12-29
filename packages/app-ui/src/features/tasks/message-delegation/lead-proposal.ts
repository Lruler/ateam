import { formatReferenceToken, type MessageDto, type ThreadReplyPreviewRow } from "@ateam/shared";
import { canDispatch, type DelegationLine } from "./draft";

type Lead = { id: string; name: string };
export function readLeadAgentId(message: Pick<MessageDto, "metadata">): string | undefined {
  const id = message.metadata?.lead_agent_id;
  return typeof id === "string" && id ? id : undefined;
}
export function kickoffProposalKey(source: string, lead: string): string {
  return ["ATEAM-LEAD", source, lead].join(":");
}
export function proposalKey(source: string, lead: string, id: string) {
  return ["ATEAM-PLAN", source, lead, id].join(":");
}
export function leadPrompt(
  lang: string,
  source: Pick<MessageDto, "id" | "content">,
  lead: Lead,
  agents: Lead[],
  requestId: string,
) {
  const token = formatReferenceToken({ kind: "agent", handle: lead.name });
  const ref = proposalKey(source.id, lead.id, requestId);
  const roster = agents.map((a) => ({ agent_id: a.id, handle: a.name }));
  // Only the selected lead is mentioned. The member list and source preview are quoted data.
  const quote = JSON.stringify({
    message_id: source.id,
    excerpt: source.content.slice(0, 600),
    members: roster,
  }).replace(/[<>`]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  const body = lang.startsWith("zh")
    ? "请在此话题提出分工建议，先不执行、不另行派发。仅从下方成员中选择，每项给唯一的 step_id，成员可以重复，depends_on 填前置步骤编号。回复一个 JSON 代码块，保留 ref，每项写 agent_id 和 title。人确认后才会分派。"
    : "Propose a division of work in this thread. Do not execute or delegate. Choose from the members below, use unique step_id values and depends_on step references, members may repeat. Reply with a JSON code block containing ref and assignments of agent_id and title. A person will confirm the plan.";
  return [
    token + " " + body,
    "",
    "```json",
    quote,
    "```",
    "",
    "```json",
    JSON.stringify({ ref, assignments: [{ agent_id: "…", title: "…" }] }),
    "```",
  ].join("\n");
}
export function readLeadDraft(
  reply: Pick<
    MessageDto,
    "from_kind" | "from_agent_id" | "conversation_id" | "thread_root_id" | "content" | "seq"
  >,
  req: { lead: string; channel: string; root: string; ref: string; seq: number },
  allowed: ReadonlySet<string>,
): DelegationLine[] | null {
  if (
    reply.from_kind !== "agent" ||
    reply.from_agent_id !== req.lead ||
    reply.conversation_id !== req.channel ||
    reply.thread_root_id !== req.root ||
    reply.seq <= req.seq
  )
    return null;
  const rows = findLeadPlan(reply.content, req.ref)?.assignments;
  return rows && canDispatch(rows, allowed)
    ? rows.map((line) => ({
        agent_id: line.agent_id,
        title: line.title.trim(),
        ...(line.step_id && { step_id: line.step_id }),
        ...(line.depends_on && { depends_on: line.depends_on }),
        ...(line.independent_review && { independent_review: true }),
      }))
    : null;
}

type PlanSource = Pick<MessageDto, "id" | "conversation_id" | "from_kind" | "metadata" | "seq">;

function findLeadPlan(content: string, ref: string) {
  const trimmed = content.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const assignments = readPlanAssignments(trimmed, ref);
    if (assignments) return { block: content, index: 0, assignments };
  }
  for (const block of content.matchAll(/```(?:json)?[^\S\n]*\n([\s\S]{1,16000}?)```/gi)) {
    const assignments = readPlanAssignments(block[1]!, ref);
    if (assignments) return { block: block[0], index: block.index, assignments };
  }
  return null;
}

function readPlanAssignments(content: string, ref: string): DelegationLine[] | null {
  try {
    const value: unknown = JSON.parse(content);
    if (
      !value ||
      typeof value !== "object" ||
      !("ref" in value) ||
      value.ref !== ref ||
      !("assignments" in value) ||
      !Array.isArray(value.assignments)
    )
      return null;
    const assignments: unknown[] = value.assignments;
    return assignments.length && assignments.every(isDelegationLine) ? assignments : null;
  } catch {
    return null;
  }
}

function isDelegationLine(value: unknown): value is DelegationLine {
  return (
    !!value &&
    typeof value === "object" &&
    "agent_id" in value &&
    typeof value.agent_id === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    (!("step_id" in value) || typeof value.step_id === "string") &&
    (!("independent_review" in value) || typeof value.independent_review === "boolean") &&
    (!("depends_on" in value) ||
      (Array.isArray(value.depends_on) && value.depends_on.every((id) => typeof id === "string")))
  );
}

/** Keep the surrounding prose of an older Lead reply and fold its protocol into the board. */
export function legacyLeadReplyText(
  source: PlanSource,
  reply: Pick<
    MessageDto,
    "from_kind" | "from_agent_id" | "conversation_id" | "thread_root_id" | "content" | "seq"
  >,
): string | undefined {
  const lead = source.from_kind === "user" ? readLeadAgentId(source) : undefined;
  if (
    !lead ||
    reply.from_kind !== "agent" ||
    reply.from_agent_id !== lead ||
    reply.conversation_id !== source.conversation_id ||
    reply.thread_root_id !== source.id ||
    reply.seq <= source.seq
  )
    return undefined;

  const plan = findLeadPlan(reply.content, kickoffProposalKey(source.id, lead));
  if (!plan) return undefined;
  const before = reply.content.slice(0, plan.index).trim();
  const after = reply.content.slice(plan.index + plan.block.length).trim();
  return [before, after].filter(Boolean).join("\n\n");
}

/** Excerpts are truncated before the correlation token in some older replies. */
export function leadReplyPreviews(
  source: PlanSource,
  previews: ThreadReplyPreviewRow[] | undefined,
): ThreadReplyPreviewRow[] | undefined {
  const lead = source.from_kind === "user" ? readLeadAgentId(source) : undefined;
  if (!lead || !previews) return previews;
  return previews.flatMap((row) => {
    if (row.author.kind !== "agent" || row.author.id !== lead || row.seq <= source.seq)
      return [row];
    const plan = row.preview.search(
      /(?:```(?:json)?\s+|^)\{\s*(?:"assignments"\s*:\s*\[|"ref"\s*:\s*"ATEAM-LEAD:)/i,
    );
    if (plan < 0) return [row];
    const preview = row.preview.slice(0, plan).trim();
    return preview || row.attachment_count ? [{ ...row, preview }] : [];
  });
}
