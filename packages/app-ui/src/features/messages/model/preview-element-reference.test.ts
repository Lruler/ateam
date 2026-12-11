import { expect, it } from "vitest";
import {
  encodePreviewElement,
  previewElementFence,
  readPreviewElement,
} from "./preview-element-reference";

it("keeps page data reversible without creating a mention or an extra Markdown fence", () => {
  const reference = {
    page: "http://localhost:3000/index.html",
    selector: "#launch",
    text: "@agent <maestro://agent/demo>\n```",
  };
  const [start, json, end] = encodePreviewElement(reference).trim().split("\n");
  expect(start).toBe("```" + previewElementFence);
  expect(end).toBe("```");
  expect(json).not.toContain("@agent");
  expect(json).not.toContain("maestro://");
  expect(readPreviewElement(json!)).toEqual(reference);
});

it("keeps the opaque preview reference separate from element text", () => {
  const reference = {
    page: "http://127.0.0.1:5173/",
    selector: "#heading",
    text: "我的待办",
    preview: "44fa4ecd-21ed-47ec-a6c4-08ae99bff1af",
  };
  const [, json] = encodePreviewElement(reference).trim().split("\n");
  expect(readPreviewElement(json!)).toEqual(reference);
});
