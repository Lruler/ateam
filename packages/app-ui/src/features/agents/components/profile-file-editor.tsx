import { useState } from "react";
import { PROFILE_FILE_EDIT_LIMIT } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { parseApiErrorBody } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";
import { useWriteAgentProfileFile } from "../hooks/hooks";

export function ProfileFileEditor({
  agentId,
  path,
  label,
  raw,
  initial = "",
  disabled,
  validate,
  reload,
  onSaved,
  removableName,
}: {
  agentId: string;
  path: string;
  label: string;
  raw: string | null;
  initial?: string;
  disabled?: boolean;
  validate?: (value: string) => string | null;
  reload?: () => Promise<unknown>;
  onSaved?: (removed: boolean) => void;
  removableName?: string;
}) {
  const write = useWriteAgentProfileFile(agentId);
  const [edit, setEdit] = useState<{ previous: string | null; value: string } | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [validation, setValidation] = useState("");
  const value = edit?.value ?? raw ?? initial;
  const tooLarge = new TextEncoder().encode(value).length > PROFILE_FILE_EDIT_LIMIT;
  const limited = new TextEncoder().encode(raw ?? "").length > PROFILE_FILE_EDIT_LIMIT;
  const failure = write.error instanceof ApiError ? parseApiErrorBody(write.error.body) : null;
  const conflict = failure?.code === "file_conflict";
  const error =
    validation ||
    (conflict
      ? t("agents.fileConflict")
      : failure?.code === "host_update_required"
        ? t("agents.profileHostUpdate")
        : failure?.detail || write.error?.message);
  const pending = write.isPending;

  async function save(content: string | null) {
    const message = content === null ? null : validate?.(content);
    if (message) {
      setValidation(message);
      return;
    }
    try {
      await write.mutateAsync({ path, previous: edit ? edit.previous : raw, content });
    } catch {
      return;
    }
    setEdit(null);
    setConfirmRemoval(false);
    onSaved?.(content === null);
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-2 text-sm font-medium text-text-primary">
        {label}
        <textarea
          value={value}
          readOnly={pending || limited}
          spellCheck={false}
          rows={10}
          className="w-full resize-y rounded-(--control-radius) border border-border-subtle bg-bg-base p-3 font-mono text-sm leading-relaxed focus-outline"
          onChange={(event) => {
            setEdit({ previous: edit ? edit.previous : raw, value: event.target.value });
            setValidation("");
            setConfirmRemoval(false);
            write.reset();
          }}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {(tooLarge || limited) && (
        <p role="alert" className="text-sm text-error">
          {t("agents.fileLimit")}
        </p>
      )}
      {conflict && reload && (
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            try {
              await reload();
              setEdit(null);
              write.reset();
            } catch (e) {
              setValidation(String(e));
            }
          }}
        >
          {t("agents.reloadFile")}
        </Button>
      )}
      {confirmRemoval && (
        <p role="alert" className="text-sm">
          {t("agents.removeSkillConfirm", { name: removableName ?? "" })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {confirmRemoval ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => void save(null)}
            >
              {t("agents.removeSkill")}
            </Button>
            <Button
              size="sm"
              variant="cancel"
              disabled={pending}
              onClick={() => setConfirmRemoval(false)}
            >
              {t("common.cancel")}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={
                pending ||
                disabled ||
                limited ||
                tooLarge ||
                (raw !== null ? value === raw : !value.trim())
              }
              onClick={() => void save(value)}
            >
              {t("common.save")}
            </Button>
            {edit && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setEdit(null);
                  setValidation("");
                  write.reset();
                }}
              >
                {t("common.cancel")}
              </Button>
            )}
            {removableName && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending || limited}
                onClick={() => setConfirmRemoval(true)}
              >
                {t("agents.removeSkill")}
              </Button>
            )}
            {write.isSuccess && !edit && (
              <span role="status" className="text-xs text-text-muted">
                {t("agents.fileSaved")}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}
