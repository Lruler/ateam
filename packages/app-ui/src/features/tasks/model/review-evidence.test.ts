import { it, expect } from "vitest";
import { reviewEvidence } from "./review-evidence";
it("keeps unverified claims separate from artifacts and compares checklist items by their text", () => {
  const report = "- [x] 断网恢复\n- [ ] 弱网测试\n- [x] 新增验证";
  const items = reviewEvidence(report, "- [ ] 断网恢复\n- [ ] 弱网测试", []);
  expect(items.map((i) => [i.text, i.state, i.change])).toEqual([
    ["断网恢复", "claimed", "updated"],
    ["弱网测试", "missing", "same"],
    ["新增验证", "claimed", "new"],
  ]);
  expect(reviewEvidence("经检查一切正常", undefined, [])).toEqual([]);
});
it("does not infer application results from the presence of files", () => {
  const items = reviewEvidence("", undefined, [
    { title: "test.log", kind: "file", fingerprint: "abc", at: 100 },
  ]);
  expect(items[0]).toMatchObject({ state: "record", text: "test.log", change: null });
});

it("keeps missing items visible when they disappear from a revision", () => {
  expect(reviewEvidence("All done", "- [ ] Regression logs\n- [x] Checked UI", [])).toEqual([
    { text: "Regression logs", state: "missing", change: "omitted" },
  ]);
});
