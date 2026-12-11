import { describe, expect, it } from "vitest";
import { parseInspectorAction } from "./preview-inspector.js";

const selection = "e82bf469-c285-42e0-ab2f-64f2ea8ab1a0";

describe("the right-pane Inspector command boundary", () => {
  it("accepts a bounded text edit for the current selection", () => {
    const action = {
      kind: "apply",
      selection,
      text: "新增待办",
    };
    expect(parseInspectorAction(action)).toEqual(action);
  });

  it("limits operations to the Inspector controls", () => {
    expect(() =>
      parseInspectorAction({ kind: "evaluate", expression: "document.title" }),
    ).toThrow();
    expect(() => parseInspectorAction({ kind: "restore", selection: "button" })).toThrow();
    expect(() =>
      parseInspectorAction({
        kind: "apply",
        selection,
        text: "新增待办",
        style: { property: "transition", value: "none" },
      }),
    ).toThrow();
    expect(() =>
      parseInspectorAction({
        kind: "apply",
        selection,
        text: "x".repeat(4097),
      }),
    ).toThrow();
  });
});
