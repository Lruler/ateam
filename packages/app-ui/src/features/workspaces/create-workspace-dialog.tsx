import { useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import type { AgentDto, CreateWorkspaceInput, ProjectRepository, UserDto } from "@ateam/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { describeApiError } from "@/lib/api-error-message";
import {
  NameAvailabilityHint,
  NameCheckingIcon,
  useNameAvailability,
} from "@/features/identity/use-name-availability";
import { useAgents } from "@/features/agents/hooks/hooks";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import { useUsers } from "@/features/users/hooks";
import { LocalWorkspacePicker, useWorkspacePicker } from "./local-workspace-picker";
import { ProjectMemberChoices } from "./project-member-choices";
import { candidateKey, type MemberCandidate } from "./member-search";
import "./project.css";
import { useCreateWorkspace } from "./hooks";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";

interface CreateWorkspaceDialogProps {
  open: boolean;
  withRequirementGoal?: boolean;
  returnFocusTo?: RefObject<HTMLElement | null>;
  onOpenChange: (open: boolean) => void;
  onCreated?: (created: { workspaceId: string; channelId: string }) => void;
}

export function workspaceCreateInput(
  name: string,
  selected: readonly MemberCandidate[],
  goal?: string,
  repositories: ProjectRepository[] = [],
): CreateWorkspaceInput {
  const input: CreateWorkspaceInput = {
    name: name.trim(),
    // Onboarding addresses agents in the order the creator chose them.
    member_agent_ids: selected.flatMap((c) => (c.kind === "agent" ? [c.agent.id] : [])),
    member_user_ids: selected.flatMap((c) => (c.kind === "human" ? [c.user.id] : [])),
  };
  if (goal !== undefined || repositories.length)
    input.project = {
      goal: goal?.trim() ?? "",
      acceptance: "",
      links: [],
      ...(repositories.length ? { repositories } : {}),
    };
  return input;
}

export function CreateWorkspaceDialog({
  open,
  withRequirementGoal = false,
  returnFocusTo,
  onOpenChange,
  onCreated,
}: CreateWorkspaceDialogProps): JSX.Element {
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<MemberCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const created = useRef(false);
  const picker = useWorkspacePicker(open);
  const [creating, setCreating] = useState(false);

  // Only the agents this viewer created: creating a workspace enrolls its
  // initial `member_agent_ids`, and enrollment is the creator's call
  // (#task:1681). `?scope=owned` is the single authority for "mine" — the
  // renderer passes the flag and never re-filters client-side.
  const agentsQuery = useAgents({ scope: "owned", enabled: open });
  const usersQuery = useUsers({ enabled: open });
  const { data: agents = [] } = agentsQuery;
  const { data: users = [] } = usersQuery;
  const viewer = useViewerUser();
  const viewerUserId =
    viewer.data &&
    !isRegistrationRequired(viewer.data) &&
    !isBackendUnreachable(viewer.data) &&
    !isUpdateRequired(viewer.data)
      ? viewer.data.id
      : null;
  const createWorkspace = useCreateWorkspace();
  // onBlur name validation — format (shared WorkspaceNameSchema) + uniqueness
  // (regular workspaces, global; server probe). Mirrors CreateAgentDialog.
  const nameCheck = useNameAvailability("workspace", name);

  const reset = () => {
    setName("");
    setGoal("");
    setSelectedMembers([]);
    setError(null);
  };

  const memberCandidates = useMemo<MemberCandidate[]>(
    () => [
      ...agents.map((agent: AgentDto) => ({
        kind: "agent" as const,
        agent,
      })),
      // The creator joins automatically. Offer people once their identity is known.
      ...users
        .filter((user: UserDto) => viewerUserId !== null && user.id !== viewerUserId)
        .map((user: UserDto) => ({ kind: "human" as const, user })),
    ],
    [agents, users, viewerUserId],
  );
  const availableKeys = new Set(memberCandidates.map(candidateKey));
  const unavailableMembers = selectedMembers.filter((c) => !availableKeys.has(candidateKey(c)));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (creating || picker.choosing || unavailableMembers.length) return;
    setError(null);
    if (!name.trim()) {
      setError(t("workspaces.pleaseEnterAProject"));
      return;
    }
    // Final format pass — arms the inline hint even on a field never blurred.
    // Uniqueness is left to create (the authoritative backstop).
    if (!nameCheck.formatValid) {
      nameCheck.markTouched();
      return;
    }
    try {
      setCreating(true);
      const res = await createWorkspace.mutateAsync(
        workspaceCreateInput(
          name,
          selectedMembers,
          withRequirementGoal ? goal : undefined,
          picker.repositories,
        ),
      );
      created.current = true;
      // The server project and welcome message already exist. A failed local
      // grant can only be retried from that project's settings.
      if (picker.draft) {
        try {
          await picker.adopt(res.workspace.id);
        } catch {
          toast.warning(t("workspaces.createdWithoutFolder"));
        }
      }
      if (res.onboarding_warning) toast.warning(t("projects.onboardingWarning"));
      onCreated?.({
        workspaceId: res.workspace.id,
        channelId: res.onboarding_channel_id,
      });
      reset();
      onOpenChange(false);
    } catch (err) {
      setError(friendlyCreateWorkspaceError(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!creating) onOpenChange(next);
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="project-dialog project-create-dialog"
        onCloseAutoFocus={(event) => {
          const trigger = returnFocusTo?.current;
          if (!created.current && trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
          created.current = false;
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("workspaces.newProject")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="project-form">
          <fieldset disabled={creating} className="project-form-body">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ch-name" required className="font-semibold">
                {t("projects.name")}
              </Label>
              <div className="relative">
                <Input
                  id="ch-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={nameCheck.markTouched}
                  aria-invalid={nameCheck.blocking || undefined}
                  required
                  autoFocus
                  className="pr-8"
                />
                <NameCheckingIcon check={nameCheck} />
              </div>
              <NameAvailabilityHint check={nameCheck} />
            </div>

            {withRequirementGoal && (
              <div className="project-field">
                <Label htmlFor="project-create-goal">{t("projects.goal")}</Label>
                <Textarea
                  id="project-create-goal"
                  rows={2}
                  maxLength={4000}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </div>
            )}
            <LocalWorkspacePicker picker={picker} />
            {(memberCandidates.length > 0 || unavailableMembers.length > 0) && (
              <ProjectMemberChoices
                label={withRequirementGoal ? t("projects.members") : t("workspaces.initialMembers")}
                candidates={memberCandidates}
                selected={selectedMembers}
                unavailable={unavailableMembers}
                change={setSelectedMembers}
              />
            )}
            {(agentsQuery.isError || usersQuery.isError) && (
              <div className="flex flex-wrap items-center gap-2">
                <span role="alert" className="text-sm text-text-muted">
                  {t("workspaces.failedToLoadMembers")}
                </span>
                <Button
                  type="button"
                  variant="neutral"
                  size="sm"
                  onClick={() => {
                    if (agentsQuery.isError) void agentsQuery.refetch();
                    if (usersQuery.isError) void usersQuery.refetch();
                  }}
                >
                  {t("common.retry")}
                </Button>
              </div>
            )}
          </fieldset>
          <DialogFooter className="project-form-footer">
            {error ? (
              <div role="alert" className="project-error">
                {error}
              </div>
            ) : null}
            <Button
              type="button"
              disabled={creating}
              variant="cancel"
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={
                creating ||
                picker.choosing ||
                !name.trim() ||
                nameCheck.blocking ||
                unavailableMembers.length > 0
              }
            >
              {creating ? t("projects.creating") : t("projects.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const workspaceCreateErrorMessages = (): Record<string, string> => ({
  // #task:1681 — the picker only offers the viewer's own agents, so this is a
  // backstop for a stale pool (an agent transferred or deleted mid-dialog).
  // Same wording as the two member pickers: enrollment is creator-only, so the
  // line names the creator and no role (#task:1682).
  agent_not_owned: t("workspaces.youCanOnlyAdd"),
  // No host-placement arms: a workspace is not stored on a computer, so create
  // sends no computer and the route resolves none. The `local_host_*` / `host_*`
  // refusals belong to create-AGENT, which keeps its own wording (an agent IS
  // placed on a computer).
});

function friendlyCreateWorkspaceError(err: unknown): string {
  return describeApiError(err, {
    actionLabel: t("workspaces.couldntCreateTheProject"),
    backendUnreachableMessage: t("workspaces.cantReachTheBackend"),
    fallbackMessage: t("workspaces.couldntCreateTheProject2"),
    knownCodeMessages: workspaceCreateErrorMessages(),
  });
}
