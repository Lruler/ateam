import { it, expect, vi } from "vitest";
import { openEvidenceSource } from "./evidence-source";

it("retains the reply coordinates when a direct pair cannot be resolved yet", () => {
  const jump = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const go = vi.fn();
  const record = {
    source_kind: "direct_pair" as const,
    channel_id: "pair",
    source_message: { message_id: "reply", thread_root_id: "root" },
  };
  expect(openEvidenceSource(record, "project", jump, go)).toBe(false);
  expect(openEvidenceSource(record, "project", jump, go)).toBe(true);
  expect(jump.mock.calls).toEqual(
    Array(2).fill([{ channelId: "pair", messageId: "reply", threadRootId: "root" }]),
  );
  expect(go).not.toHaveBeenCalled();
});

it("opens the originating conversation for an event that lacks a message coordinate", () => {
  const go = vi.fn();
  expect(
    openEvidenceSource(
      { source_kind: "workspace", channel_id: "room", source_message: undefined },
      "project",
      vi.fn(),
      go,
    ),
  ).toBe(true);
  expect(go).toHaveBeenCalledWith("/chat/w/project/c/room");
});
