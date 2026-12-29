import { it, expect, vi } from "vitest";
import { api } from "@/lib/api";
import { projectAttention } from "./project-attention";
vi.mock("@/lib/api", () => ({ api: vi.fn() }));
const row = {
  channel_id: "group",
  title: "Shipment",
  lead_agent_id: null,
  source_text: "unneeded report",
  updated_at: 3,
};
it("keeps manual work and older lead decisions visible past the first page, without retaining the report", async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({
      items: [
        {
          ...row,
          id: "active",
          delegation_source_id: "manual",
          tasks: [{ status: "in_progress" }],
        },
      ],
      next_cursor: "next",
    })
    .mockResolvedValueOnce({
      items: [
        {
          ...row,
          id: "review",
          updated_at: 1,
          kind: "lead",
          source_message_id: "previous",
          tasks: [{ status: "in_review" }],
        },
        { ...row, id: "inbox", lead: { evidence: "proof", accepted: false }, tasks: [] },
        {
          ...row,
          id: "parallel",
          channel_id: "other",
          delegation_source_id: "another",
          tasks: [{ status: "todo" }],
        },
      ],
      next_cursor: null,
    });
  const data = await projectAttention("mine").queryFn({ signal: new AbortController().signal });
  expect(data.items.map((x) => x.id)).toEqual(["inbox"]);
  expect(data.sources.map((x) => x.source)).toEqual(["previous", "another"]);
  expect(JSON.stringify(data)).not.toContain(row.source_text);
});
it("stops on a repeated cursor and does not claim an empty inbox", async () => {
  vi.mocked(api).mockResolvedValue({ items: [], next_cursor: "same" });
  await expect(
    projectAttention("mine").queryFn({ signal: new AbortController().signal }),
  ).rejects.toThrow(/cursor/);
});
