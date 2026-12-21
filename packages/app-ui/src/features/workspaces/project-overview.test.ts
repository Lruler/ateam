import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProjectOverview } from "@ateam/shared";
import { describe, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { ProjectChannels } from "./project-channels";
import { ProjectOverviewPage } from "./project-overview";
import { archivedChannelsKey, channelsKey } from "./query-keys";

vi.mock("@/router", async (original) => ({
  ...(await original<typeof import("@/router")>()),
  useNav: () => ({ go: vi.fn(), toChannel: vi.fn() }),
}));

function renderProject(
  canEdit: boolean,
  directory = false,
  location = "/projects/project",
  links: ProjectOverview["brief"]["links"] = [],
) {
  const id = "project";
  const now = new Date().setHours(12, 0, 0, 0);
  const client = new QueryClient();
  client.setQueryData<ProjectOverview>(["workspaces", id, "project"], {
    name: "Delivery",
    brief: { goal: "", acceptance: "", links, stage: "planned" },
    created_at: 1,
    archived_at: null,
    revision: 1,
    can_edit: canEdit,
    history: [],
  });
  client.setQueryData(["workspaces", id, "members"], {
    members: [
      { id: "qa", name: "qa", display_name: "Test Agent", runtime: "claude", avatar_url: null },
      { id: "idle", name: "idle", display_name: "Idle Agent", runtime: "claude", avatar_url: null },
      {
        id: "unknown",
        name: "unknown",
        display_name: "Unknown Agent",
        runtime: "claude",
        avatar_url: null,
      },
    ],
    human_members: [],
    viewer_role: "owner",
  });
  client.setQueryData(["workspaces", id, "team-activity"], {
    agents: [
      { agent_id: "qa", agent_name: "Test Agent", status: "running" },
      { agent_id: "idle", agent_name: "Idle Agent", status: "idle" },
    ],
    runs: [
      {
        agent_id: "qa",
        channel_id: "build",
        channel_title: "Engineering",
        status: "tool_running",
        tool: "Edit",
        subject: "src/check.ts",
        started_at: now,
      },
    ],
    assignments: [
      {
        id: "task",
        number: 5,
        title: "Check the release",
        agent_id: "qa",
        channel_id: "build",
        channel_title: "Engineering",
      },
    ],
    task_events: [
      {
        id: "task-completion",
        task_id: "previous",
        number: 4,
        title: "Verify rollout",
        agent_id: "qa",
        agent_name: "Test Agent",
        channel_id: "build",
        channel_title: "Engineering",
        at: now,
        kind: "task_completed",
        actor_kind: "user",
        actor_name: "Reviewer",
      },
      {
        id: "task-reassignment",
        task_id: "task",
        number: 5,
        title: "Check the release",
        agent_id: "qa",
        agent_name: "Test Agent",
        channel_id: "build",
        channel_title: "Engineering",
        at: now - 3,
        kind: "task_handoff",
        handoff: { from_agent_id: "idle", from_agent_name: "Idle Agent" },
        actor_kind: "user",
        actor_name: "Reviewer",
      },
    ],
    reports: [{ text: "An ordinary conversation reply" }],
    actions: [{ tool: "An ordinary read" }],
    changes: [
      {
        id: "event-1",
        agent_id: "qa",
        agent_name: "Test Agent",
        channel_id: "build",
        channel_title: "Engineering",
        at: now - 2,
        started_at: now - 2,
        patch: null,
        truncated: false,
        kind: "edit",
        path: "src/output.ts",
        before: "return 0",
        after: "return 1",
      },
      {
        id: "attachment-proof",
        attachment_id: "proof",
        agent_id: "qa",
        agent_name: "Test Agent",
        channel_id: "build",
        channel_title: "Engineering",
        at: now - 1,
        started_at: now - 1,
        patch: null,
        truncated: false,
        kind: "upload",
        path: "Checklist.pdf",
        before: null,
        after: null,
      },
    ],
  });
  client.setQueryData(channelsKey(id), {
    items: [
      {
        id: "start",
        title: "Onboarding",
        visibility: "private",
        is_member: true,
        archived_at: null,
      },
      {
        id: "build",
        title: "Engineering",
        visibility: "private",
        is_member: true,
        archived_at: null,
      },
      {
        id: "qa",
        title: "Verification",
        visibility: "public",
        is_member: false,
        archived_at: null,
      },
    ],
  });
  client.setQueryData(archivedChannelsKey(id), [
    {
      id: "old",
      title: "Previous design",
      visibility: "private",
      is_member: true,
      archived_at: 20,
    },
  ]);
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [location] },
      createElement(
        QueryClientProvider,
        { client },
        directory
          ? createElement(ProjectChannels, { workspaceId: id, canCreate: canEdit })
          : createElement(ProjectOverviewPage, { id, onJump: () => true }),
      ),
    ),
  );
}

describe("project overview channel directory", () => {
  it("shows every discoverable channel next to the original create action", () => {
    const html = renderProject(true, true);
    for (const title of ["Onboarding", "Engineering", "Verification", "Previous design"]) {
      expect(html).toContain(`>${title}<`);
    }
    expect(html).toContain(t("projects.notJoined"));
    expect(html).toContain(t("common.archived"));
    expect(html).toContain(t("workspaces.newChannel"));
  });

  it("draws task handoffs and outputs beside current Agent work without conversation noise", () => {
    const html = renderProject(true, false, "/projects/project?view=history");
    for (const label of [
      "Test Agent",
      "src/check.ts",
      "Check the release",
      "output.ts",
      "Checklist.pdf",
      t("projects.swimlaneAgents"),
      t("projects.teamStatus_idle"),
      t("projects.teamStatus_unknown"),
      t("projects.task_completed"),
      t("projects.task_handoff"),
      "Verify rollout",
    ])
      expect(html).toContain(label);
    expect(html).toContain('class="project-agent-handoff"');
    expect(html).not.toContain("An ordinary conversation reply");
    expect(html).not.toContain("An ordinary read");
    expect(html).not.toContain("project-stage");
    expect(html).not.toContain("<progress");
    expect(html).not.toContain("<textarea");
  });
  it("opens the change workspace by default and keeps project settings in reach", () => {
    const html = renderProject(true);
    expect(html).toContain('data-deliveries="true"');
    expect(html).toContain(t("projects.projectInfo"));
    expect(html).not.toContain(t("projects.emptyBrief"));
  });
  it("opens project management without a second team board or Git review", () => {
    const html = renderProject(true, false, "/projects/project?view=info");
    expect(html).toContain(t("projects.emptyBrief"));
    expect(html).toContain(t("projects.openTasks"));
    expect(html).not.toContain("project-team-roster");
    expect(html).not.toContain(t("projects.gitCompare"));
  });
  it("shows legacy integrations as ordinary links without exposing their stored kinds", () => {
    const html = renderProject(false, false, "/projects/project?view=info", [
      { kind: "meego", title: "Release notes", url: "https://example.test/planning" },
      { kind: "pipeline", title: "", url: "https://build.example.test/" },
    ]);
    expect(html).toContain("https://example.test/planning");
    expect(html).toContain(">Release notes<");
    expect(html).toContain(">build.example.test<");
    expect(html).not.toMatch(/meego|pipeline/i);
    expect(html).not.toContain(t("projects.addLink"));
  });
  it("distinguishes unnamed links with the same path", () => {
    const urls = ["https://example.test/check?run=1", "https://example.test/check?run=2#log"];
    const html = renderProject(
      true,
      false,
      "/projects/project?view=info",
      urls.map((url) => ({
        kind: "other",
        title: "",
        url,
      })),
    );
    expect(html).toContain(">/check?run=1<");
    expect(html).toContain(">/check?run=2#log<");
    for (const url of urls)
      expect(html).toContain(`aria-label="${t("projects.editNamedLink", { name: url })}"`);
  });
  it("keeps the board visible at a former summary URL", () => {
    const html = renderProject(true, false, "/projects/project?event=artifact%3Aattachment-proof");
    expect(html).toContain("Checklist.pdf");
    expect(html).toContain(t("projects.timelineDownload"));
    expect(html).toContain("project-agent-plot");
  });

  it("keeps members and their live work accessible on a day without timeline records", () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(0, 0, 0, 0);
    const html = renderProject(true, false, `/projects/project?day=${yesterday.getTime()}`);
    expect(html).toContain("project-team-roster");
    expect(html).toContain("Test Agent");
    expect(html).toContain("Check the release");
    expect(html).toContain("src/check.ts");
    expect(html).toContain(t("projects.noTimelineEvents"));
    expect(html).not.toContain("project-agent-plot");
  });

  it("lets a read-only member see channels without offering creation", () => {
    const html = renderProject(false, true);
    expect(html).toContain("Engineering");
    expect(html).not.toContain(t("workspaces.newChannel"));
  });
});
