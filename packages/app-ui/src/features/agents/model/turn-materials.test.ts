import { describe, expect, it } from "vitest";
import { turnResults, turnSources, type TurnInput } from "./turn-materials";

const input: TurnInput = {
  message_id: "message-1",
  sender: "Ada",
  direct: true,
  channel: null,
  task_number: null,
  kind: "message",
  excerpt: "",
  truncated: false,
  historical: false,
  attachments: [],
  handoffs: [],
};

describe("material sources within one visible turn", () => {
  it("keeps prose in order and ties one URL to each message and handoff that actually cited it", () => {
    const url = "https://example.org/spec?q=1#overview";
    const first = {
      ...input,
      excerpt: "👋 请看 " + url + "，再读[设计稿](" + url + ")。",
      attachments: ["brief.pdf"],
    };
    const second = {
      ...input,
      kind: "assignment" as const,
      message_id: "message-2",
      task_number: 7,
      excerpt: "[方案][spec] 和 www.example.net.\n\n[spec]: " + url,
      handoffs: [{ number: 2, excerpt: "<" + url + ">", truncated: false }],
    };
    const { links, messages, handoffs, files } = turnSources([first, second]);
    expect(messages).toHaveLength(2);
    expect(files).toEqual([{ input: first, name: "brief.pdf" }]);
    expect(links.map((l) => l.href)).toEqual([url, "http://www.example.net/"]);
    expect(links[0]?.label).toBe("设计稿");
    expect(links[0]?.origins).toEqual([
      { input: first },
      { input: second },
      { input: second, handoff: second.handoffs[0] },
    ]);
    expect(messages[0]?.parts).toEqual([
      "👋 请看 ",
      expect.objectContaining({ href: url }),
      "，再读",
      expect.objectContaining({ label: "设计稿", href: url }),
      "。",
    ]);
    expect(messages[1]?.parts[0]).toMatchObject({ label: "方案", href: url });
    expect(messages[1]?.parts.join("")).not.toContain("[spec]:");
    expect(handoffs[0]?.parts[0]).toMatchObject({ href: url });
    expect(turnSources([first]).links[0]?.origins).toHaveLength(1);
  });

  it("does not treat code, image sources, internal references, local previews or unsafe schemes as external links", () => {
    const excerpt = [
      "`https://example.org/code` ![图](https://example.org/a.png)",
      "[script](javascript:alert(1)) [file](file:///tmp/x) <mailto:agent@example.org>",
      "<ateam://workspace/A/B> http://127.0.0.1:3030/ <http://localhost:3030>",
      "[credentials](https://u:pw@example.org/) [invalid](https://bad.example:99999)",
      "```sh\nopen https://example.org/fenced\n```",
    ].join("\n");
    const { links, messages } = turnSources([{ ...input, excerpt }]);
    expect(links).toEqual([]);
    expect(messages[0]?.parts).toEqual([excerpt]);
  });

  it("preserves a cut-off destination as text, including in reference definitions and handoffs", () => {
    const { links, messages, handoffs } = turnSources([
      {
        ...input,
        truncated: true,
        excerpt: "见 [完整](https://example.org/a) https://example.org/partial",
        handoffs: [
          { number: 4, excerpt: "[文档][id]\n\n[id]: https://example.org/part", truncated: true },
          { number: 6, excerpt: "[完整](https://example.org/closed)", truncated: true },
        ],
      },
    ]);
    expect(links.map((l) => l.href)).toEqual([
      "https://example.org/a",
      "https://example.org/closed",
    ]);
    expect(messages[0]?.parts.slice(-2).join("")).toBe(" https://example.org/partial…");
    expect(handoffs[0]?.parts.join("")).toContain("https://example.org/part…");
  });

  it("separates actual result records from unpaired calls and count-only history", () => {
    const result = turnResults({
      tools: [
        { name: "Read", count: 5 },
        { name: "Grep", count: 2 },
      ],
      calls: (["completed", "failed", null, "success", "cancelled"] as const).map(
        (outcome, at) => ({
          name: "Read",
          outcome,
          at,
          elapsed_ms: outcome ? 0 : null,
        }),
      ),
    });
    expect(result.total).toBe(7);
    expect(result.recorded).toBe(4);
    expect(result.counts).toEqual({
      success: 1,
      failed: 1,
      cancelled: 1,
      completed: 1,
      unknown: 1,
      countOnly: 2,
    });
    expect(result.groups[1]).toEqual({ name: "Grep", calls: [], countOnly: 2 });
  });
});
