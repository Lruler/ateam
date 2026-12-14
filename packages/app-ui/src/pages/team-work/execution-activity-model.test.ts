import { describe, expect, it } from "vitest";
import type { ProjectWork } from "@ateam/shared";
import { executionBuckets, groupExecutionActivity } from "./execution-activity-model";

const day = new Date(2026, 11, 10, 16).getTime();
const start = new Date(2026, 11, 10).getTime();
const at4 = new Date(2026, 11, 10, 4).getTime();

describe("team activity buckets", () => {
  it("scopes returned events to roster members and places a boundary event in one cell", () => {
    const common = {
      agent_id: "current",
      agent_name: "Current",
      channel_id: "c",
      channel_title: "Project",
    };
    const work: ProjectWork = {
      changes: [],
      assignments: [],
      runs: [{ ...common, tool: null, subject: null, status: "thinking", started_at: start + 1 }],
      task_events: [
        {
          ...common,
          id: "task-event",
          task_id: "task",
          number: 1,
          title: "Tests",
          at: at4,
          kind: "task_started",
        },
      ],
      commits: [
        { ...common, id: "visible", at: at4 + 1, title: "Changes", repository: null },
        {
          ...common,
          agent_id: "outside",
          id: "outside",
          at: at4 + 1,
          title: "Other workspace",
          repository: null,
        },
        { ...common, id: "yesterday", at: start - 1, title: "Earlier", repository: null },
      ],
    };
    const result = groupExecutionActivity(
      ["current", "quiet"],
      work,
      executionBuckets("today", day),
    );
    expect([...result.keys()]).toEqual(["current", "quiet"]);
    expect(result.get("current")?.map((events) => events.map((event) => event.key))).toEqual([
      [],
      ["commit:visible", "task-event"],
      [],
      [],
      [],
      [],
    ]);
    expect(result.get("quiet")).toEqual([[], [], [], [], [], []]);
  });

  it("uses contiguous local calendar days and includes today in the seven-day view", () => {
    const buckets = executionBuckets("week", day);
    expect(buckets.map((bucket) => new Date(bucket.start).getDate())).toEqual([
      4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(buckets.at(-1)?.end).toBe(new Date(2026, 11, 11).getTime());
    expect(buckets.slice(1).map((bucket) => bucket.start)).toEqual(
      buckets.slice(0, -1).map((bucket) => bucket.end),
    );
  });
});
