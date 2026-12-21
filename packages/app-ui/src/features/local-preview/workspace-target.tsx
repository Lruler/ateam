import { useState } from "react";
import { useWorkspaceMemberLists } from "../workspaces/hooks";
import { t, localeTag } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import type { LocalPreview } from "./local-preview-context";

export function WorkspaceTarget({ preview }: { preview: LocalPreview }) {
  const [busy, setBusy] = useState(false);
  const { workspace, folder } = preview;
  const members = useWorkspaceMemberLists(workspace?.projectId ?? null);
  if (!workspace) return null;
  const manual = folder?.id !== workspace.folder.id;
  const { repositories, executions, root } = workspace;
  if (!manual && !executions.length && !repositories.some((repo) => repo.root !== root))
    return null;
  const selected = manual
    ? "manual"
    : workspace.executionId
      ? "run/" + workspace.executionId
      : (workspace.activeRepositoryId ?? "");
  const change = async (value: string) => {
    setBusy(true);
    try {
      await preview.selectWorkspace(
        value.startsWith("run/")
          ? { executionId: value.slice(4) }
          : { repositoryId: value || null },
      );
    } catch {
      toast.error(t("workspaces.localFolderFailure"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <select
      aria-label={t("workspaces.workingDirectory")}
      title={folder?.path}
      className="h-8 min-w-0 max-w-full truncate rounded-(--control-radius) border border-border-subtle bg-bg-floating px-2 text-xs text-text-secondary focus-outline"
      value={selected}
      disabled={busy}
      onChange={(e) => void change(e.target.value)}
    >
      {manual && (
        <option value="manual" disabled>
          {folder?.path}
        </option>
      )}
      {(!repositories.some((repo) => repo.root === root) || selected === "") && (
        <option value="">
          {t("workspaces.projectDirectory")} · {root.split(/[\\/]/).at(-1)}
        </option>
      )}
      {repositories.map((repo) => (
        <option key={repo.id} value={repo.id}>
          {repo.name}
        </option>
      ))}
      {executions.length > 0 && (
        <optgroup label={t("workspaces.executionDirectory")}>
          {executions.map((run) => (
            <option key={run.id} value={"run/" + run.id}>
              {run.branch || run.root.split(/[\\/]/).at(-1)} ·{" "}
              {members.data?.agents.find((a) => a.id === run.agentId)?.display_name ||
                members.data?.agents.find((a) => a.id === run.agentId)?.name ||
                run.agentId}{" "}
              · {new Date(run.startedAt).toLocaleString(localeTag)}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
