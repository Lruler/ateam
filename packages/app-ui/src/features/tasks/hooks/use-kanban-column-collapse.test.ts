import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  expandColumn,
  toggleColumnCollapse,
  useKanbanColumnCollapse,
} from "./use-kanban-column-collapse";

function groups(surface: "workspace" | "conversation") {
  function Probe() {
    const state = useKanbanColumnCollapse(surface);
    return createElement("span", null, state.isCollapsed("done") ? "closed" : "open");
  }
  return renderToStaticMarkup(createElement(Probe));
}

it("shows completed work on the workspace board and shares explicit choices with the channel", () => {
  expect(groups("workspace")).toContain(">open<");
  expect(groups("conversation")).toContain(">closed<");
  toggleColumnCollapse("done", "workspace");
  expect(groups("workspace")).toContain(">closed<");
  expandColumn("done");
  expect(groups("workspace")).toContain(">open<");
  expect(groups("conversation")).toContain(">open<");
});
