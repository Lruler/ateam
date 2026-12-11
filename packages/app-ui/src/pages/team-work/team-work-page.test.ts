import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentDto, ProjectWork } from "@silverhand/shared";
import { t } from "@/lib/i18n";
import { boardColumnKey, boardCountsKey, boardFilterKey } from "@/features/tasks/model/board-query";
import { DEFAULT_TASK_FILTERS } from "@/features/tasks/model/task-filters";
import { TeamWorkPage } from "./team-work-page";
import { resolveStudioScope } from "@/navigation/project-studio";
import {
  activeProjects,
  filterDeliveries,
  projectEvidence,
  recentEvidence,
  teamDeliveries,
  teamRoster,
  workPath,
  reviewQueue,
  visibleReviewRecord,
} from "./team-work-model";

const platform = vi.hoisted(() => ({
  projectGit: undefined as
    | undefined
    | { worktree: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> },
}));
vi.mock("@/platform", () => ({ getPlatform: () => platform }));
vi.mock("@/navigation/page-stack", () => ({ usePageLive: () => true }));
vi.mock("@/router", async (original) => ({
  ...(await original<typeof import("@/router")>()),
  useNav: () => ({ go: vi.fn() }),
}));
vi.mock("@/features/agents/components/create-agent-dialog", () => ({
  CreateAgentDialog: () => null,
}));
vi.mock("@/features/workspaces/create-workspace-dialog", () => ({
  CreateWorkspaceDialog: () => null,
}));

const luna = { id: "l", name: "Luna", runtime: "codex", avatar_url: null } as AgentDto;
const nova = { id: "n", name: "Nova", runtime: "claude", avatar_url: null } as AgentDto;
const change = {
  id: "ev",
  agent_id: luna.id,
  agent_name: luna.name,
  channel_id: "c",
  channel_title: "Design",
  started_at: 1,
  at: 2,
  kind: "edit" as const,
  path: "src/known.ts",
  before: "a",
  after: "b",
  patch: null,
  truncated: false,
};
const work: ProjectWork = {
  agents: [
    { agent_id: luna.id, agent_name: luna.name, status: "running" },
    { agent_id: nova.id, agent_name: nova.name, status: "idle" },
  ],
  runs: [],
  assignments: [{ agent_id: nova.id, id: "next", number: 2, title: "Pending hand-off" }],
  changes: [change, { ...change, id: "ev2", agent_id: nova.id, path: "src/another-agent.ts" }],
  commits: [
    {
      id: "commit",
      agent_id: luna.id,
      agent_name: luna.name,
      channel_id: "c",
      channel_title: "Design",
      at: 3,
      title: "Recorded commit",
      repository: "public",
    },
  ],
};
const summary = (id: string, at: number, archived: number | null = null) => ({
  id,
  name: id,
  updated_at: at,
  archived_at: archived,
  goal: "",
});
let client: QueryClient;
const render = (url = "/work", remembered: string | null = null) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: [url] },
        createElement(TeamWorkPage, {
          onJump: vi.fn(),
          projectScope: resolveStudioScope({
            pathname: "/work",
            search: new URL(url, "http://fixture.test").search,
            workspace: null,
            projectPage: null,
            known: activeProjects(client.getQueryData(["workspaces", "projects"]) ?? []),
            remembered,
          }),
        }),
      ),
    ),
  );
beforeEach(() => {
  platform.projectGit = undefined;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(
    ["workspaces", "projects"],
    [summary("older", 1), summary("archived", 30, 31), summary("recent", 20)],
  );
  client.setQueryData(["workspaces", "recent", "members"], {
    members: [nova, luna],
    human_members: [],
    viewer_role: "owner",
  });
  client.setQueryData(["workspaces", "recent", "channels"], {
    items: [
      {
        id: "joined",
        title: "Joined group",
        closed_at: null,
        workspace_id: "recent",
        placement_kind: "workspace",
        archived_at: null,
        is_member: true,
      },
      {
        id: "closed",
        title: "Closed",
        workspace_id: "recent",
        placement_kind: "workspace",
        archived_at: null,
        closed_at: 10,
        is_member: true,
      },
      {
        id: "public",
        title: "Discovery only",
        workspace_id: "recent",
        placement_kind: "workspace",
        archived_at: null,
        is_member: false,
      },
      {
        id: "unknown",
        title: "Unknown membership",
        workspace_id: "recent",
        placement_kind: "workspace",
        archived_at: null,
      },
      {
        id: "other",
        title: "Other scope",
        workspace_id: "older",
        placement_kind: "workspace",
        archived_at: null,
        is_member: true,
      },
      {
        id: "gone",
        title: "Gone group",
        workspace_id: "recent",
        placement_kind: "workspace",
        archived_at: 5,
        is_member: true,
      },
    ],
  });
  client.setQueryData(["workspaces", "recent", "team-activity"], work);
  client.setQueryData(["agents"], [luna, nova]);
  const f = boardFilterKey({
    ...DEFAULT_TASK_FILTERS,
    workspaceId: "recent",
    assignee: { kind: "person", person: { type: "agent", id: luna.id } },
  });
  client.setQueryData(boardCountsKey(f), {
    counts: { todo: 0, in_progress: 0, in_review: 0, done: 57, closed: 0 },
  });
  client.setQueryData(boardColumnKey("done", f), {
    pages: [
      {
        items: [
          {
            id: "finished",
            task_number: 4,
            title: "Finished delivery",
            place: { kind: "direct_pair", conversation_id: "d", pair_key: "k" },
          },
        ],
        next_cursor: null,
      },
    ],
    pageParams: [null],
  });
});

it("compares everyone in the latest visible project without activating any individual task view", () => {
  const cached = client
    .getQueryCache()
    .getAll()
    .map((q) => q.queryHash);
  const html = render();
  expect(html).toContain(t("teamWork.board"));
  expect(html).toContain(t("teamWork.busyElsewhere"));
  expect(html).toContain("Pending hand-off");
  expect(html).toContain("src/known.ts");
  expect(html).toContain("src/another-agent.ts");
  expect(html).not.toContain('value="archived"');
  expect(html).not.toContain("Finished delivery");
  expect(
    client
      .getQueryCache()
      .getAll()
      .map((q) => q.queryHash),
  ).toEqual(cached);
});
it("keeps member deep links and retrieves only that member’s authoritative task totals", () => {
  const html = render("/work?project=recent&member=l");
  expect(html).toContain("Finished delivery");
  expect(html).toContain(">57</b>");
  expect(html).toContain("src/known.ts");
  expect(html).not.toContain("src/another-agent.ts");
});
it("does not display another member’s completion or claim a file change from a task event", () => {
  const history = {
    id: "M3",
    agent_id: "l",
    agent_name: "Luna",
    actor_kind: "user",
    actor_name: "Sam",
    task_id: "T1",
    number: 5,
    title: "Published notes",
    at: 4,
    channel_id: "c",
    channel_title: "Docs",
    kind: "task_completed",
  };
  client.setQueryData(["workspaces", "recent", "team-activity"], {
    ...work,
    changes: [],
    commits: [],
    task_events: [
      history,
      { ...history, id: "M4", at: 5, agent_id: "outsider", title: "invisible agent" },
    ],
  });
  const html = render();
  const feed = html.split('class="tw-feed-list"')[1]!;
  expect(feed).toContain('data-owner="l"');
  expect(feed).not.toContain('data-owner="n"');
  expect(feed).toContain("Published notes");
  expect(feed).toContain("Sam");
  expect(feed).toContain('data-kind="done"');
  expect(feed).not.toContain('data-kind="file"');
  expect(feed).not.toContain("src/known.ts");
  expect(html).not.toContain("invisible agent");
});
it("offers the complete directory independently of project membership and never borrows project evidence", () => {
  const html = render("/work?project=&member=n");
  expect(html).toContain("Nova");
  expect(html).toContain(t("teamWork.directoryStatus"));
  expect(html).toContain(t("teamWork.chooseEvidence"));
  expect(html).not.toContain("src/known.ts");
  expect(html).not.toContain("Pending hand-off");
});
it("does not fall through to another project or member when a deep link is unavailable", () => {
  const badProject = render("/work?project=gone");
  expect(badProject).toContain(t("teamWork.missingProject"));
  expect(badProject).not.toContain("src/known.ts");
  const badMember = render("/work?project=recent&member=gone");
  expect(badMember).toContain(t("teamWork.missingMember"));
  expect(badMember).not.toContain("src/known.ts");
});
it("has a first-run create action when both projects and agents are empty", () => {
  client.setQueryData(["workspaces", "projects"], []);
  client.setQueryData(["agents"], []);
  const html = render();
  expect(html).toContain(t("teamWork.noAgents"));
  expect(html).toContain(t("teamWork.addAgent"));
  expect(html).not.toContain(t("teamWork.readFailure"));
});
it("does not describe missing evidence as empty while an authoritative read is pending", () => {
  client.removeQueries({ queryKey: ["workspaces", "recent", "team-activity"] });
  const html = render();
  expect(html).toContain(t("common.loading"));
  expect(html).not.toContain(t("teamWork.noEvidence"));
  expect(html).not.toContain(t("teamWork.noProjectAgents"));
});
it("accepts only a reported status or current run and never upgrades assignments to running", () => {
  expect(teamRoster([nova], { ...work, agents: undefined })[0]?.status).toBe("unknown");
  expect(
    teamRoster([nova], {
      ...work,
      agents: undefined,
      runs: [
        {
          agent_id: "n",
          channel_id: "c",
          channel_title: "group",
          status: "thinking",
          tool: null,
          subject: null,
          started_at: 1,
        },
      ],
    })[0]?.status,
  ).toBe("running");
  expect(teamRoster([nova], work)[0]?.status).toBe("idle");
  expect(recentEvidence(work, "l").map((e) => e.record.id)).toEqual(["commit", "ev"]);
});

it("does not claim zero evidence when a project response was truncated", () => {
  client.setQueryData(["workspaces", "recent", "team-activity"], {
    ...work,
    changes: [],
    commits: [],
    has_more_changes: true,
  });
  const html = render();
  expect(html).toContain(t("teamWork.boardWindowLimited"));
  expect(html).toContain(t("teamWork.noVisibleOutput"));
  expect(html).not.toContain(t("teamWork.noEvidence"));
});

it("shows only the document heading and leaves project and chat navigation to the explorer", () => {
  const html = render();
  expect(html).toContain("<h1>" + t("teamWork.execution") + "</h1>");
  expect(html).not.toContain("<select");
  expect(html).not.toContain("<nav");
  expect(html).not.toContain("tw-review-aside");
  expect(html).not.toContain("team-postcard");
  for (const title of [
    "Joined group",
    "Discovery only",
    "Unknown membership",
    "Other scope",
    "Gone group",
  ])
    expect(html).not.toContain(title);
});
it("retains historical records in review even when no current project member remains", () => {
  client.setQueryData(["workspaces", "recent", "members"], {
    members: [],
    human_members: [],
    viewer_role: "owner",
  });
  expect(render()).toContain(t("teamWork.noProjectAgents"));
  const review = render("/work?project=recent&view=changes");
  expect(review).toContain("Recorded commit");
  expect(review).toContain("tw-record-reader");
});
it("opens the independent review from its URL without inventing worktree access", () => {
  const html = render("/work?project=recent&view=changes");
  expect(html).toContain(t("teamWork.toolRecords"));
  expect(html).toContain("Recorded commit");
  expect(html).not.toContain("tw-matrix");
  expect(html).not.toContain(t("teamWork.localGit"));
  expect(html).not.toContain(t("teamWork.noVisibleRun"));
});
it("keeps tool activity and authorized desktop Git reads separate and respects read-only project roles", () => {
  platform.projectGit = { worktree: vi.fn(), patch: vi.fn() };
  client.setQueryData(["workspaces", "recent", "project"], {
    brief: { repositories: [] },
    can_edit: false,
  });
  const html = render("/work?project=recent&view=changes&source=git");
  expect(html).toContain(t("teamWork.toolRecords"));
  expect(html).toContain(t("teamWork.localGit"));
  expect(html).toContain(t("projects.noBoundRepo").replaceAll("'", "&#x27;"));
  expect(html).not.toContain(t("projects.bindRepo"));
  expect(platform.projectGit.worktree).not.toHaveBeenCalled();
});
it("asks for a project in the global review without borrowing cached project records", () => {
  const html = render("/work?project=&view=changes");
  expect(html).toContain(t("teamWork.chooseEvidence"));
  expect(html).not.toContain("Recorded commit");
  expect(html).not.toContain("tw-matrix");
});

it("renders the selected historical commit without inventing a patch", () => {
  const html = render("/work?project=recent&view=changes&record=commit%3Acommit");
  expect(html).toContain(t("teamWork.commitRecord"));
  expect(html).toContain("tw-record-open");
  expect(html).not.toContain("project-diff-toolbar");
});
it("distinguishes assigned queue stages, exact open count and unknown counts", () => {
  const titles = ["Todo item", "Review item", "In flight", "Later task"];
  const set = (count?: number) =>
    client.setQueryData(["workspaces", "recent", "team-activity"], {
      ...work,
      assignments: titles.map((title, i) => ({
        agent_id: "n",
        id: "T" + i,
        number: i + 1,
        title,
        status: ["todo", "in_review", "in_progress", "todo"][i],
        ...(count == null ? {} : { open_count: count }),
      })),
    });
  set(9);
  const html = render();
  expect(html).toContain("Todo item");
  expect(html).toContain("Review item");
  expect(html).toContain('data-stage="in_review"');
  expect(html).toContain(t("teamWork.allAssigned", { count: 9 }));
  expect(html).not.toContain("Later task");
  set();
  expect(render()).not.toContain(t("teamWork.allAssigned", { count: 4 }));
});

it("does not show another file as the contents of an unknown review deep link", () => {
  const html = render("/work?project=recent&view=changes&record=file%3Amissing");
  expect(html).toContain(t("teamWork.missingFileRecord"));
  expect(html).not.toContain("project-diff-toolbar");
  expect(html).not.toContain("tw-record-open");
  expect(html).toContain("src/known.ts");
});

it("keeps current work separate from a chronological, member-scoped delivery feed", () => {
  const html = render();
  const [current, feed] = html.split('<section class="tw-feed"');
  expect(current).toContain("Pending hand-off");
  expect(current).not.toContain("src/known.ts");
  expect(feed).not.toContain("Pending hand-off");
  expect(feed).toContain("src/known.ts");
  expect(teamDeliveries(teamRoster([luna], work)).map((entry) => entry.key)).toEqual([
    "commit:commit",
    "file:ev",
  ]);
});

it("searches a complete path, commit title, source chat and author without losing duplicate basenames", () => {
  const items = projectEvidence(work);
  expect(filterDeliveries(items, "KNOWN luna").map((e) => e.record.id)).toEqual(["ev"]);
  expect(filterDeliveries(items, "recorded design").map((e) => e.record.id)).toEqual(["commit"]);
  expect(filterDeliveries(items, "missing")).toEqual([]);
  expect(workPath("other/src/file.ts")).toEqual({ directory: "other/src", name: "file.ts" });
  expect(workPath("C:\\src\\file.ts")).toEqual({ directory: "C:\\src", name: "file.ts" });
  expect(workPath("README")).toEqual({ directory: "", name: "README" });
});

it("offers a draft only in the recorded, joined project chat and distinguishes a known thread", () => {
  const view = (channel: string, direct = false, thread: string | null = null) => {
    client.setQueryData(["workspaces", "recent", "team-activity"], {
      ...work,
      changes: [
        {
          ...change,
          channel_id: channel,
          source_kind: direct ? "direct_pair" : "workspace",
          source_message: { message_id: "msg", thread_root_id: thread },
        },
      ],
    });
    return render("/work?project=recent&view=changes&record=file%3Aev");
  };
  expect(view("joined", false, "thread")).toContain(t("teamWork.quoteThread"));
  expect(view("joined", false)).toContain(t("teamWork.quoteGroup"));
  expect(view("joined", true, "thread")).not.toContain("tw-record-quote");
  for (const channel of ["public", "unknown", "other", "gone", "missing", "closed"]) {
    expect(view(channel)).not.toContain("tw-record-quote");
  }
});

it("previews only search results, clears a zero-result reader and never substitutes for an invalid link", () => {
  const items = [
    { id: "a", path: "CONTRIBUTING.md" },
    { id: "b", path: "docs/quick-start.md" },
  ];
  const choose = (selection: string | null, q: string) =>
    visibleReviewRecord(
      items,
      items.filter((i) => i.path.includes(q)),
      selection,
      (i) => i.id,
      () => true,
    );
  expect(choose("a", "quick").picked).toBe(items[1]);
  expect(choose("a", "unrelated")).toEqual({ missing: false, picked: undefined });
  expect(choose("missing", "quick")).toEqual({ missing: true, picked: undefined });
});
it("does not treat a capped review preview as an exact queue count", () => {
  const set = (n: number, total: number) => ({
    ...work,
    assignments: Array.from({ length: n }, (_, i) => ({
      agent_id: "n",
      id: "r" + i,
      number: i,
      title: "Review",
      status: "in_review" as const,
      open_count: total,
    })),
  });
  expect(reviewQueue(teamRoster([nova], set(3, 6))[0]!).incomplete).toBe(true);
  expect(reviewQueue(teamRoster([nova], set(3, 3))[0]!).incomplete).toBe(false);
  expect(reviewQueue(teamRoster([nova], set(1, 7))[0]!).tasks).toHaveLength(1);
});
