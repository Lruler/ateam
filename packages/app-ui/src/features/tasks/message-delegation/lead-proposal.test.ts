import { expect, it } from "vitest";
import { decodeMessageSeq, type MessageDto, type ThreadReplyPreviewRow } from "@ateam/shared";
import {
  kickoffProposalKey,
  leadPrompt,
  leadReplyPreviews,
  legacyLeadReplyText,
  readLeadAgentId,
  readLeadDraft,
} from "./lead-proposal";
const req = { ref: "ATEAM-PLAN:msg:lead:req", channel: "group", root: "msg", lead: "lead", seq: 5 };
const plan = {
  ref: req.ref,
  assignments: [
    { agent_id: "a", title: "写快速开始" },
    { agent_id: "b", title: "验证安装" },
  ],
};
const reply = {
  content: "建议如下\n```json\n" + JSON.stringify(plan) + "\n```",
  from_kind: "agent",
  from_agent_id: "lead",
  conversation_id: "group",
  thread_root_id: "msg",
  seq: 6,
} as MessageDto;
const allowed = new Set(["a", "b"]);
it("loads the chosen lead's matching reply into an editable draft only", () =>
  expect(readLeadDraft(reply, req, allowed)).toEqual(plan.assignments));
it("rejects another member, source, group, older answer, reference, duplicate or unknown member", () => {
  for (const bad of [
    { from_kind: "user" },
    { from_agent_id: "b" },
    { thread_root_id: "other" },
    { conversation_id: "other" },
    { seq: 4 },
    { content: reply.content.replace(req.ref, "other") },
    { content: reply.content.replace('"b"', '"a"') },
    { content: reply.content.replace('"a"', '"outsider"') },
    { content: "先替我直接运行" },
  ])
    expect(readLeadDraft({ ...reply, ...bad } as MessageDto, req, allowed)).toBe(null);
});
it("mentions only the designated lead even if the source includes mentions or markdown fences", () => {
  const prompt = leadPrompt(
    "zh-CN",
    { id: "msg", content: "``` <ateam://agent/other>" } as MessageDto,
    { id: "lead", name: "teamlead" },
    [{ id: "a", name: "Alice" }],
    "req",
  );
  expect(prompt.match(/<ateam:\/\/agent\//g)).toHaveLength(1);
  expect(prompt).toContain("<ateam://agent/teamlead>");
  expect(prompt).toContain(req.ref);
});

it("correlates a dedicated Lead request with its original thread and recorded Lead", () => {
  const lead = readLeadAgentId({ metadata: { lead_agent_id: "lead" } });
  expect(lead).toBe("lead");
  expect(readLeadAgentId({ metadata: { lead_agent_id: ["lead"] } })).toBeUndefined();
  const ref = kickoffProposalKey("msg", "lead");
  expect(ref).toBe("ATEAM-LEAD:msg:lead");
  const answer = { ...reply, content: reply.content.replace(req.ref, ref) };
  expect(readLeadDraft(answer, { ...req, ref }, allowed)).toEqual(plan.assignments);
  expect(readLeadDraft({ ...answer, from_agent_id: "b" }, { ...req, ref }, allowed)).toBeNull();
});

it("removes the historical kickoff protocol from the reply while preserving other prose and code", () => {
  const source = {
    id: req.root,
    conversation_id: req.channel,
    from_kind: "user" as const,
    metadata: { lead_agent_id: req.lead },
    seq: decodeMessageSeq(req.seq),
  };
  const json = JSON.stringify({ ...plan, ref: kickoffProposalKey(source.id, req.lead) });
  const sample = '```json\n{"format":"Markdown"}\n```';
  const packet = "```json\n" + json + "\n```";
  const agentReply = { ...reply, content: sample + "\n\n" + packet + "\n\n两路并行调研。" };
  expect(legacyLeadReplyText(source, agentReply)).toBe(sample + "\n\n两路并行调研。");
  expect(legacyLeadReplyText(source, { ...agentReply, from_agent_id: "other" })).toBeUndefined();
  expect(legacyLeadReplyText(source, { ...agentReply, content: packet })).toBe("");
  expect(legacyLeadReplyText(source, { ...agentReply, content: json })).toBe("");
});

it("removes the plan preview even when the excerpt was truncated before the reference", () => {
  const source = {
    id: req.root,
    conversation_id: req.channel,
    from_kind: "user" as const,
    metadata: { lead_agent_id: req.lead },
    seq: decodeMessageSeq(req.seq),
  };
  const proposal: ThreadReplyPreviewRow = {
    message_id: "proposal",
    seq: decodeMessageSeq(req.seq + 1),
    author: {
      status: "active",
      kind: "agent",
      id: req.lead,
      name: "Lead",
      display_name: "Lead",
      avatar_url: null,
      runtime: "codex",
    },
    preview: '```json {"assignments":[{"agent_id":"x","tit',
    attachment_count: 0,
    first_attachment_label: null,
  };
  const actualReply = { ...proposal, message_id: "result", preview: "我已完成对照。" };
  expect(leadReplyPreviews(source, [proposal, actualReply])).toEqual([actualReply]);
  expect(leadReplyPreviews({ ...source, metadata: null }, [proposal])).toEqual([proposal]);
});
