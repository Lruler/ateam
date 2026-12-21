import { describe, expect, it } from "vitest";
import { workbenchProjectScope } from "./workbench-project-scope";

describe("workbench project scope", () => {
  const known = [{ id: "web" }, { id: "api" }];
  it("uses the actual project and its chats or scoped tasks", () => {
    expect(workbenchProjectScope("/projects/web", "", null, known)).toBe("web");
    expect(workbenchProjectScope("/chat/w/api/c/room", "", "api", known)).toBe("api");
    expect(workbenchProjectScope("/tasks", "?project=web", null, known)).toBe("web");
  });
  it("never borrows the last project in a DM, agent space or unknown project", () => {
    expect(workbenchProjectScope("/chat/d/dm", "?project=api", null, known)).toBeNull();
    expect(workbenchProjectScope("/chat/w/home", "", "home", known)).toBeNull();
    expect(workbenchProjectScope("/projects/web", "", null, [])).toBeNull();
    expect(workbenchProjectScope("/tasks", "", null, known)).toBeNull();
  });
});
