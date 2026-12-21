import { describe, expect, it } from "vitest";
import { NavigationLaunch } from "./launch";
import {
  canonicalWorkUrl,
  resolveStudioScope,
  scopedStudioUrl,
  studioTaskUrl,
  switchedStudioAction,
} from "./project-studio";

describe("desktop launch", () => {
  it.each(["", "/"])("opens regular chat without a project scope", (url) => {
    expect(new NavigationLaunch(url, "/chat").initialUrl).toBe("/chat");
  });
  it.each([
    "/chat",
    "/chat?entry=project",
    "/chat/w/a/c/b?thread=c",
    "/activity/d/n",
    "/invite/x",
    "/work?project=a&view=changes",
  ])("preserves an explicit %s across registration", (url) => {
    const launch = new NavigationLaunch(url, "/chat");
    expect(launch.initialUrl).toBe(url);
    expect(launch.initialUrl).toBe(url);
    launch.consume();
    expect(launch.initialUrl).toBe("/chat");
  });
  it("keeps other clients' default", () =>
    expect(new NavigationLaunch("").initialUrl).toBe("/chat"));
});

const base = {
  pathname: "/work",
  search: "",
  workspace: null,
  projectPage: null,
  known: [{ id: "new" }, { id: "existing" }],
  remembered: null,
};
it("scopes work, tasks and review to the same project, including explicit all-project and stale links", () => {
  expect(resolveStudioScope(base)).toBe("new");
  expect(resolveStudioScope({ ...base, search: "?project=" })).toBe("");
  expect(resolveStudioScope({ ...base, search: "?project=missing" })).toBe("missing");
  expect(
    resolveStudioScope({
      ...base,
      pathname: "/chat",
      workspace: "personal-agent",
      remembered: "existing",
    }),
  ).toBe("existing");
  expect(
    resolveStudioScope({ ...base, pathname: "/projects/existing", projectPage: "existing" }),
  ).toBe("existing");
  expect(scopedStudioUrl("changes", "A/B")).toBe("/work?project=A%2FB&view=changes");
  expect(scopedStudioUrl("tasks", "b")).toBe("/tasks?project=b");
  expect(scopedStudioUrl("work", "")).toBe("/work?project=");
});

it("keeps project B across a bare work link, an opened task and its dismissed detail", () => {
  const known = [{ id: "a" }, { id: "b" }];
  const b = resolveStudioScope({ ...base, known, remembered: "b" });
  expect(b).toBe("b");
  expect(canonicalWorkUrl("/work", "?view=changes&member=someone", b)).toBe(
    "/work?view=changes&member=someone&project=b",
  );
  expect(canonicalWorkUrl("/work", "?project=a", b)).toBeNull();
  expect(canonicalWorkUrl("/chat", "", b)).toBeNull();
  const task = new URL(studioTaskUrl(b, "task-b"), "http://test");
  expect(task.pathname).toBe("/tasks");
  expect(task.searchParams.get("task")).toBe("task-b");
  task.searchParams.delete("task");
  expect(task.search).toBe("?project=b");
  const all = switchedStudioAction("chat", false, "");
  expect(all).toBe("work");
  expect(scopedStudioUrl("work", "")).toBe("/work?project=");
  expect(resolveStudioScope({ ...base, known, search: "?project=", remembered: "a" })).toBe("");
});
it("keeps automation and review scope inside a selected project", () => {
  expect(scopedStudioUrl("rules", "A/B")).toBe("/work?project=A%2FB&view=rules");
  expect(scopedStudioUrl("inbox", "A/B")).toBe("/work?project=A%2FB&view=inbox");
  expect(scopedStudioUrl("rules", "")).toBe("/work?project=");
});
