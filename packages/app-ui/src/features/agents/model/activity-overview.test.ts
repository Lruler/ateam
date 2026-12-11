import { describe, expect, it } from "vitest";
import dayjs from "dayjs";
import type { AgentStreamActivityEvent } from "@silverhand/shared";
import { buildActivityOverview } from "./activity-overview";
import { coalesceActivity } from "./activity-presentation";

const day = dayjs(new Date(2026, 11, 10, 10));
const row = (
  id: number,
  kind: AgentStreamActivityEvent["kind"],
  minute: number,
  payload: AgentStreamActivityEvent["payload"] = null,
): AgentStreamActivityEvent => ({
  id,
  kind,
  agent_id: "agent-1",
  created_at: day.add(minute, "minute").valueOf(),
  payload,
});

describe("buildActivityOverview", () => {
  it("counts only real timeline items in the latest visible turn", () => {
    const events = [
      row(1, "tool_call", 0, { tool_call_id: "old" }),
      row(2, "turn_end", 1),
      row(3, "message_received", 1),
      row(4, "tool_call", 3, { tool_call_id: "current" }),
      row(5, "tool_output", 3, { tool_call_id: "current", outcome: "success" }),
      row(6, "text", 4, { text: "Done" }),
      row(7, "text", 4, { text: " now" }),
      row(8, "turn_end", 5),
    ];
    const overview = buildActivityOverview(events, coalesceActivity(events), "turn");
    expect(overview.count).toBe(3);
    expect(
      overview.columns.flatMap(({ events }) => events.context).map((item) => item.key),
    ).toEqual(["3"]);
    expect(overview.columns.flatMap(({ events }) => events.tool).map((item) => item.key)).toEqual([
      "4",
    ]);
    expect(overview.columns.flatMap(({ events }) => events.output).map((item) => item.key)).toEqual(
      ["g6"],
    );
  });

  it("groups the week by local days and excludes events before the range", () => {
    const now = day.valueOf();
    const first = day.startOf("day").subtract(6, "day");
    const events = [
      { ...row(1, "file_change", 0), created_at: first.valueOf() - 1 },
      { ...row(2, "file_change", 0), created_at: first.valueOf() },
      row(3, "thinking", 0),
    ];
    const overview = buildActivityOverview(events, coalesceActivity(events), "week", now);
    expect(overview.count).toBe(2);
    expect(overview.columns).toHaveLength(7);
    expect(overview.columns[0]?.events.output.map((item) => item.key)).toEqual(["2"]);
    expect(overview.columns[6]?.events.execution.map((item) => item.key)).toEqual(["g3"]);
  });
});
