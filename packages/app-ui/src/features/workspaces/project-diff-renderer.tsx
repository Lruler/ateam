import { useMemo } from "react";
import {
  computeNewLineNumber,
  computeOldLineNumber,
  Diff,
  Hunk,
  parseDiff,
  type RenderGutter,
} from "react-diff-view";
import { createTwoFilesPatch } from "diff";
import "react-diff-view/style/index.css";
import { t } from "@/lib/i18n";

export type DiffSource = { patch: string } | { before: string; after: string };
export type DiffLine = { number: number; side: "old" | "new"; text: string };
export default function ProjectDiffRenderer({
  source,
  split,
  onSelectLine,
  selectedLine,
}: {
  source: DiffSource;
  split: boolean;
  onSelectLine?: (line: DiffLine) => void;
  selectedLine?: Pick<DiffLine, "number" | "side">;
}) {
  const files = useMemo(() => {
    let patch: string;
    if ("patch" in source) {
      patch = source.patch;
      if (!patch.startsWith("diff --git ")) {
        if (!/^@@ /m.test(patch)) return [];
        patch =
          "diff --git a/file b/file\n--- a/file\n+++ b/file\n" + patch.slice(patch.indexOf("@@ "));
      }
    } else {
      const fragment = createTwoFilesPatch(
        "a/file",
        "b/file",
        source.before,
        source.after,
        undefined,
        undefined,
        { context: 3 },
      );
      patch = "diff --git a/file b/file\n" + fragment.slice(fragment.indexOf("--- "));
    }
    try {
      return parseDiff(patch).filter((file) => file.hunks.length);
    } catch {
      return [];
    }
  }, [source]);
  const renderGutter: RenderGutter | undefined =
    onSelectLine && "patch" in source
      ? ({ change, side, renderDefault }) => {
          const number =
            side === "old" ? computeOldLineNumber(change) : computeNewLineNumber(change);
          if (number < 1) return renderDefault();
          const label = t(
            side === "old" ? "teamWork.reviewLineBefore" : "teamWork.reviewLineAfter",
            { number },
          );
          return (
            <button
              type="button"
              className="focus-outline"
              data-review-line
              aria-current={
                selectedLine?.side === side && selectedLine.number === number
                  ? "location"
                  : undefined
              }
              aria-label={label}
              title={label}
              onClick={() => onSelectLine({ number, side, text: change.content })}
            >
              {number}
            </button>
          );
        }
      : undefined;
  if (!files.length) return <div className="project-diff-empty">{t("projects.noTextDiff")}</div>;
  return (
    <div className="project-diff-table">
      {files.map((file, i) => (
        <Diff
          key={i}
          viewType={split ? "split" : "unified"}
          diffType={file.type}
          hunks={file.hunks}
          gutterType={"patch" in source ? "default" : "none"}
          renderGutter={renderGutter}
        >
          {(hunks) => hunks.map((hunk, n) => <Hunk key={n} hunk={hunk} />)}
        </Diff>
      ))}
    </div>
  );
}
