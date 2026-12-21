import { ProfileMessageActivity } from "@/features/profile/profile-message-activity";
import { useState, type JSX, type ReactNode } from "react";
import { ClockIcon, ComputerIcon, LinkIcon, ProfileCardIcon, UnlinkIcon } from "@/icons";
import "./agent-profile-hero.css";
import dayjs from "dayjs";
import type { AgentDto, AgentPublicDto } from "@ateam/shared";
import { AVATAR_PX } from "@/components/avatar-scale";
import { cn } from "@/lib/cn";
import { ProfileFact, ProfileFactBand } from "@/features/profile/profile-summary-sections";
import { useUpdateAgent } from "../hooks/hooks";
import { useAgentAvatarObjectUrl } from "../hooks/avatar-hooks";
import { canEditAgentProfile } from "../model/permissions";
import { isPrivilegedAgent } from "../model/agent-read";
import { MemberTools } from "./member-tools";
import { AgentProjects } from "./agent-projects";
import { EditableAgentAvatar } from "./editable-agent-avatar";
import { EditPencilButton } from "@/components/common/edit-pencil-button";
import { InlineText } from "@/components/common/inline-text";
import { rejectDisplayName } from "@/features/identity/display-name";
import { InlineTextarea } from "./inline-textarea";
import { isBackendUnreachable, isUpdateRequired, useViewerUser } from "@/features/session/hooks";
import { unknownComputerLabel } from "@/features/computers/model/host-display";
import { t } from "@/lib/i18n";
import { isGeneratedAgentHandle } from "@/lib/mention-resolution";
import { useNav } from "@/router";

interface AgentProfileCardProps {
  /** A public read renders read-only and drops the facts it does not carry. */
  agent: AgentDto | AgentPublicDto;
}

export function AgentProfileCard({ agent }: AgentProfileCardProps): JSX.Element {
  const { data: viewer } = useViewerUser();
  // D4.a Commit 5d-fixup (Cindy P1-2): the BackendUnreachable arm never
  // reaches the registered shell — but if it ever does, map to `undefined`
  // (deny edit, mirror loading).
  const viewerForPermissions =
    viewer && (isBackendUnreachable(viewer) || isUpdateRequired(viewer)) ? undefined : viewer;
  const full = isPrivilegedAgent(agent) ? agent : null;
  const canEdit = full !== null && canEditAgentProfile(viewerForPermissions, full);
  const update = useUpdateAgent(agent.id);
  const avatarObjectUrl = useAgentAvatarObjectUrl(canEdit ? agent.avatar_url : null);
  // The detail page reads the computer by id at the tier the server grants.
  const computerName = agent.host_label ?? unknownComputerLabel();
  const nav = useNav();

  const generatedHandle = isGeneratedAgentHandle(agent.name);
  const [nameEditing, setNameEditing] = useState(false);
  const [descriptionEditing, setDescriptionEditing] = useState(false);

  return (
    <div data-agent-profile data-profile-layout className="flex min-w-0 flex-col gap-6">
      <section aria-label={t("agents.agentProfile")} className="agent-profile-identity">
        {canEdit ? (
          <EditableAgentAvatar
            agentId={agent.id}
            size={AVATAR_PX.xl}
            runtime={agent.runtime}
            alt={agent.display_name || agent.name}
            avatarObjectUrl={avatarObjectUrl}
            hasAvatar={agent.avatar_url != null}
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div>
            <div className="flex items-start gap-1">
              <div className={cn("min-w-0", nameEditing && "flex-1")}>
                {canEdit ? (
                  <InlineText
                    value={agent.display_name}
                    ariaLabel={t("agents.displayName")}
                    editing={nameEditing}
                    onExitEdit={() => setNameEditing(false)}
                    validate={rejectDisplayName}
                    className="text-base font-semibold"
                    onCommit={async (next) => {
                      await update.mutateAsync({ display_name: next });
                    }}
                  />
                ) : (
                  <div className="wrap-break-word text-base font-semibold text-text-primary">
                    {agent.display_name || agent.name}
                  </div>
                )}
              </div>
              {canEdit ? (
                <EditPencilButton
                  onClick={() => setNameEditing(true)}
                  ariaLabel={t("agents.editDisplayName")}
                  hidden={nameEditing}
                />
              ) : null}
            </div>
            {!generatedHandle && (
              <div
                className="mt-1 truncate font-mono text-xs text-text-muted"
                title={`@${agent.name}`}
              >
                @{agent.name}
              </div>
            )}
          </div>
          <div className={cn("flex gap-1", descriptionEditing ? "items-start" : "items-center")}>
            <div className={cn("min-w-0 wrap-break-word", descriptionEditing && "flex-1")}>
              {canEdit ? (
                <InlineTextarea
                  value={agent.description}
                  placeholder={t("agents.addDescription")}
                  ariaLabel={t("agents.description")}
                  editing={descriptionEditing}
                  onExitEdit={() => setDescriptionEditing(false)}
                  onCommit={async (next) => {
                    await update.mutateAsync({ description: next });
                  }}
                />
              ) : (
                <ReadOnlyValue
                  value={agent.description}
                  placeholder={t("agents.noDescription")}
                  multiline
                />
              )}
            </div>
            {canEdit ? (
              <EditPencilButton
                onClick={() => setDescriptionEditing(true)}
                ariaLabel={t("agents.editDescription")}
                hidden={descriptionEditing}
              />
            ) : null}
          </div>
        </div>
      </section>

      <ProfileFactBand>
        <ProfileFact icon={<ComputerIcon className="size-3.5" />} label={t("agents.computer")}>
          {agent.host_id && agent.host_label ? (
            <button
              type="button"
              onClick={() => nav.toComputer(agent.host_id)}
              className="font-medium text-text-primary underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
            >
              {computerName}
            </button>
          ) : (
            <span className="font-medium text-text-primary">{computerName}</span>
          )}
        </ProfileFact>
        {full ? (
          <ProfileFact
            icon={
              full.session_scope === "agent" ? (
                <LinkIcon className="size-3.5" />
              ) : (
                <UnlinkIcon className="size-3.5" />
              )
            }
            label={t("agents.session")}
          >
            <span className="font-medium text-text-primary">
              {full.session_scope === "agent"
                ? t("agents.acrossConversations")
                : t("agents.perConversation")}
            </span>
          </ProfileFact>
        ) : null}
        <ProfileFact icon={<ClockIcon className="size-3.5" />} label={t("agents.created")}>
          <span
            className="font-medium text-text-primary"
            title={dayjs(agent.created_at).format("YYYY-MM-DD HH:mm:ss")}
          >
            {dayjs(agent.created_at).format("YYYY-MM-DD")}
          </span>
        </ProfileFact>
        <details className="agent-technical-id">
          <summary className="focus-outline">
            <ProfileCardIcon className="size-3.5" aria-hidden />
            {t("agentPage.technicalIdentity")}
          </summary>
          <div>
            {generatedHandle && <code>@{agent.name}</code>}
            <code>ID · {agent.id}</code>
          </div>
        </details>
      </ProfileFactBand>

      {full && canEdit && <MemberTools key={"tools-" + full.id} agent={full} />}
      {full && <AgentProjects key={full.id} agentId={full.id} canEnroll={canEdit} />}
      {full && <ProfileMessageActivity subject={{ kind: "agent", id: agent.id }} />}

      {update.isError && canEdit ? (
        <div className="text-xs text-error">{String(update.error)}</div>
      ) : null}
    </div>
  );
}

function ReadOnlyValue({
  value,
  placeholder,
  multiline = false,
}: {
  value: string | null | undefined;
  placeholder?: string;
  multiline?: boolean;
}): JSX.Element {
  const display = value && value.length > 0 ? value : null;
  return (
    <div
      className={cn(
        "text-sm",
        display ? "text-text-primary" : "text-text-muted",
        multiline ? "whitespace-pre-wrap leading-relaxed" : "",
      )}
    >
      {display ?? placeholder ?? "—"}
    </div>
  );
}
