import { describe, expect, it } from "vitest";
import { desktopTitlebarContext } from "./desktop-titlebar-context";
import { parseRouteState, routes } from "@/router";
import { t } from "@/lib/i18n";

const studio = {
  project: "active",
  projects: [{ id: "active", name: "Active project" }],
  projectCatalog: [
    { id: "active", name: "Active project" },
    { id: "archived", name: "Archived project" },
  ],
  review: false,
  automation: false,
};

function read(path: string, draftLabel?: string) {
  const { pathname, search } = new URL(path, "https://example.test");
  return desktopTitlebarContext(
    {
      chat: { route: parseRouteState(pathname, search), agentsById: new Map(), workspaces: [] },
      panes: { primary: { kind: "draft" } },
    },
    studio,
    pathname,
    search,
    draftLabel,
  );
}

describe("desktop titlebar context", () => {
  it("shows an archived project's title from the route, never the remembered active project", () => {
    expect(read("/projects/archived")).toEqual({
      scope: t("ui.section.projects"),
      title: "Archived project",
    });
    expect(read("/projects/unavailable")).toEqual({ title: t("ui.section.projects") });
  });

  it("keeps unscoped tasks unscoped and titles an explicit project filter", () => {
    expect(read("/tasks?project=")).toEqual({ scope: undefined, title: t("taskPage.myTasks") });
    expect(read("/tasks?project=&stage=in_review").title).toBe(t("taskPage.myTasks"));
    expect(read("/tasks?project=active")).toEqual({
      scope: "Active project",
      title: t("ui.tasks"),
    });
  });

  it("shows settings and an authorized draft's counterpart", () => {
    expect(read("/settings?settingsSection=language")).toEqual({
      scope: t("ui.settings"),
      title: t("settings.sections.language"),
    });
    expect(read(routes.chatDirectDraft({ kind: "human", id: "contact" }), "Lin")).toEqual({
      scope: t("chat.privateChats"),
      title: "Lin",
    });
  });

  it("never titles the next conversation from a deferred previous pane", () => {
    const pathname = routes.chatDirect("next");
    const shell = {
      chat: { route: parseRouteState(pathname, ""), agentsById: new Map(), workspaces: [] },
      panes: {
        primary: {
          kind: "conversation" as const,
          props: {
            conversation: {
              id: "previous",
              title: "Previous conversation",
              workspace_id: null,
              roster_policy: "fixed" as const,
            },
          },
        },
      },
    };
    expect(desktopTitlebarContext(shell, studio, pathname, "")).toEqual({
      title: t("chat.privateChats"),
    });
  });
});
