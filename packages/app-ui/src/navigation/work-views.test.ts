import { expect, it } from "vitest";
import { parseRouteState } from "@/router";
import { mainTab } from "./history";
import { isWorkView } from "./work-views";
import { showsTabBar } from "./presentation";

it.each(["/work", "/tasks", "/projects/p"])("groups %s inside the workbench", (path) => {
  expect(isWorkView(parseRouteState(path, "").section)).toBe(true);
});
it.each([
  "/chat/w/p/c/team",
  "/members/lead",
  "/computers",
  "/settings",
  "/workbench",
  "/activity/d/peer",
])("leaves %s outside the workbench", (path) => {
  expect(isWorkView(parseRouteState(path, "").section)).toBe(false);
});
it("opens a direct team-overview link in compact navigation", () => {
  expect(parseRouteState("/work", "").section).toBe("work");
  expect(mainTab("/work")).toBe("tasks");
  expect(showsTabBar("/work")).toBe(true);
});

it("keeps reminder links with Chats in compact navigation", () => {
  expect(mainTab("/activity/d/peer")).toBe("chat");
  expect(showsTabBar("/activity")).toBe(true);
});
