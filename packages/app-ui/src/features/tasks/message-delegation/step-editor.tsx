import { useState } from "react";
import type { AgentDto } from "@ateam/shared";
import { copy } from "@/features/workspaces/delivery-model";
import { PlusIcon } from "@/icons";
import { dependencyIssue, dependencyPath, MAX_DELEGATES, type DelegationLine } from "./draft";
import "./step-editor.css";

export type Step = DelegationLine & { step_id: string };
export function asSteps(rows: DelegationLine[]): Step[] {
  const keys = new Map(rows.map((row) => [row.step_id ?? row.agent_id, crypto.randomUUID()]));
  return rows.map((row) => ({
    ...row,
    step_id: keys.get(row.step_id ?? row.agent_id)!,
    depends_on: (row.depends_on ?? []).map((id) => keys.get(id) ?? id),
  }));
}
export function StepEditor({
  steps,
  agents,
  onChange,
}: {
  steps: Step[];
  agents: AgentDto[];
  onChange: (steps: Step[]) => void;
}) {
  const [expanded, expand] = useState<string[]>([]);
  const issue = dependencyIssue(steps);
  const chain = (path: readonly string[]) =>
    path.map((id) => steps.findIndex((s) => s.step_id === id) + 1).join(" → ");
  const update = (step: Step, patch: Partial<Step>) =>
    onChange(steps.map((s) => (s === step ? { ...s, ...patch } : s)));
  const remove = (step: Step) =>
    onChange(
      steps
        .filter((s) => s !== step)
        .map((s) => {
          const deps = s.depends_on?.filter((id) => id !== step.step_id);
          return {
            ...s,
            depends_on: deps,
            independent_review: !!deps?.length && s.independent_review,
          };
        }),
    );
  return (
    <div className="step-editor">
      {steps.map((step, i) => (
        <section key={step.step_id}>
          <header>
            <b>{String(i + 1).padStart(2, "0")}</b>
            <select
              value={step.agent_id}
              onChange={(e) => update(step, { agent_id: e.target.value })}
              aria-label={copy("负责人", "Assignee")}
            >
              {!agents.some((a) => a.id === step.agent_id) && (
                <option value={step.agent_id} disabled>
                  {copy("成员不可用", "Unavailable")}
                </option>
              )}
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.display_name || a.name}
                </option>
              ))}
            </select>
            <input
              required
              maxLength={200}
              placeholder={copy("这一步交付什么？", "Step deliverable")}
              aria-label={copy("步骤任务", "Step title")}
              value={step.title}
              onChange={(e) => update(step, { title: e.target.value })}
            />
            <button
              type="button"
              aria-label={copy("移除步骤", "Remove step")}
              onClick={() => remove(step)}
            >
              ×
            </button>
          </header>
          {steps.length > 1 && (
            <div className="step-deps">
              <span>{copy("等待结果", "Wait for")}</span>
              {steps.length > 4 && (
                <button
                  type="button"
                  aria-expanded={expanded.includes(step.step_id)}
                  onClick={() =>
                    expand((ids) =>
                      ids.includes(step.step_id)
                        ? ids.filter((id) => id !== step.step_id)
                        : [...ids, step.step_id],
                    )
                  }
                >
                  {expanded.includes(step.step_id)
                    ? copy("收起", "Collapse")
                    : copy("选择前置步骤", "Select prerequisites")}
                </button>
              )}
              {steps.map((other, j) => {
                if (other === step) return null;
                const selected = !!step.depends_on?.includes(other.step_id);
                if (steps.length > 4 && !selected && !expanded.includes(step.step_id)) return null;
                const path = !selected && dependencyPath(steps, other.step_id, step.step_id);
                const reason = path
                  ? copy(
                      `已有依赖 ${chain(path)}，不能互相等待`,
                      `Already waiting: ${chain(path)}. Cannot form a cycle.`,
                    )
                  : null;
                return (
                  <button
                    type="button"
                    key={other.step_id}
                    title={reason ?? other.title}
                    disabled={!!reason}
                    aria-pressed={selected}
                    onClick={() => {
                      const deps = step.depends_on ?? [];
                      const next = deps.includes(other.step_id)
                        ? deps.filter((id) => id !== other.step_id)
                        : [...deps, other.step_id];
                      update(step, {
                        depends_on: next,
                        independent_review: !!next.length && step.independent_review,
                      });
                    }}
                  >
                    {j + 1} · {other.title || copy("未命名", "Untitled")}
                    {reason && <small> · {reason}</small>}
                  </button>
                );
              })}
              {!!step.depends_on?.length && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!step.independent_review}
                    onChange={(e) => update(step, { independent_review: e.target.checked })}
                  />
                  {copy("独立复核", "Independent review")}
                </label>
              )}
            </div>
          )}
        </section>
      ))}
      {issue && (
        <small role="alert">
          {copy("步骤", "Step")} {issue.index + 1} ·{" "}
          {issue.kind === "cycle"
            ? copy("循环依赖 ", "Circular dependency ") + chain(issue.path)
            : issue.kind === "review"
              ? copy(
                  "独立复核需选择其他负责人的前置步骤",
                  "An independent reviewer needs inputs from a different assignee",
                )
              : copy("请检查缺失或重复的步骤", "Check for missing or duplicate steps")}
        </small>
      )}
      {steps.length > 1 && !issue && (
        <small className="step-ready">
          {copy("可先开始", "Ready first")} ·{" "}
          {steps.flatMap((step, i) => (step.depends_on?.length ? [] : [String(i + 1)])).join("、")}
          　{copy("等待交接", "Waiting for input")} ·{" "}
          {steps.filter((step) => step.depends_on?.length).length}
        </small>
      )}
      <button
        type="button"
        className="add-step"
        disabled={steps.length >= MAX_DELEGATES || !agents.length}
        onClick={() =>
          onChange([...steps, { step_id: crypto.randomUUID(), agent_id: agents[0]!.id, title: "" }])
        }
      >
        <PlusIcon />
        {copy("添加步骤", "Add step")} · {steps.length}/{MAX_DELEGATES}
      </button>
    </div>
  );
}
