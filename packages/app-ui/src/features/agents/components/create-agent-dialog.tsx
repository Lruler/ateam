import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeftIcon, RefreshIcon, UploadIcon } from "@/icons";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import type {
  AgentSessionScope,
  CreateAgentInput,
  RuntimeAvailabilityState,
  RuntimeKind,
} from "@ateam/shared";
import {
  AVATAR_ALLOWED_CONTENT_TYPES,
  DisplayNameSchema,
  ParticipantNameSchema,
  RUNTIME_CATALOG,
  runtimeDefaultModel,
  validateAvatarFile,
} from "@ateam/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ModelSelect } from "@/features/agents/components/model-select";
import { AvatarMakerDialog } from "@/features/avatar-maker/components/avatar-maker-dialog";
import { avatarDesignField } from "@/features/avatar-maker/model/avatar-design-wire";
import {
  defaultPortraitAvatar,
  type PortraitAvatarConfig,
} from "@/features/avatar-maker/model/avatar-portraits";
import { useRuntimeModels } from "@/features/computers/hooks/use-runtime-models";
import { RuntimeModelStatus } from "@/features/agents/components/runtime-model-status";
import { Input, Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { AVATAR_PORTRAIT_IDS } from "@/lib/agent-portraits";
import { describeApiError } from "@/lib/api-error-message";
import { rejectDisplayName } from "@/features/identity/display-name";
import {
  NameAvailabilityHint,
  NameCheckingIcon,
  useNameAvailability,
  type NameCheck,
} from "@/features/identity/use-name-availability";
import {
  useHostAvailabilityMap,
  useHostRuntimeCatalog,
  useHostsQuery,
} from "@/features/computers/hooks/hooks";
import { isComputerAvailable } from "@/features/computers/model/host-display";
import { ComputerPicker } from "@/features/computers/components/computer-picker";
import { formatAvatarMutationError } from "./editable-agent-avatar";
import {
  useClearAgentAvatar,
  useCreateAgent,
  useUploadAgentAvatar,
  type AgentCreateRequest,
} from "../hooks/hooks";
import {
  deriveRuntimePickerMode,
  runtimeChipDisabled,
  runtimeSectionHint,
} from "../model/runtime-detection-ui";
import { t } from "@/lib/i18n";
import "./agent-setup.css";

// The picker lists only offerable runtimes (`selectable`) — shiki: 没支持的
// 直接不展示 (no roadmap/"coming soon" rows in a focused create task). Which
// of these is actually installed on the chosen computer is detected per host
// at runtime (see the runtime-catalog probe below), never baked in here.
const SELECTABLE_RUNTIMES = RUNTIME_CATALOG.filter((entry) => entry.selectable);

const CHIP_BASE =
  "rounded-[var(--control-radius)] border-[length:var(--control-border-width)] px-3 py-1.5 text-xs transition-colors ";

function chipClass(isSelected: boolean, isDisabled = false): string {
  if (isDisabled) {
    return CHIP_BASE + "cursor-not-allowed border-border-subtle text-text-muted opacity-50";
  }
  return (
    CHIP_BASE +
    (isSelected
      ? "border-text-primary bg-[var(--bg-row-selected)] text-text-on-selected"
      : "border-border-subtle text-text-primary hover:border-border")
  );
}

interface CreateAgentDialogProps {
  inline?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (id: string) => void;
  /** Optional project flow: only invokes enrollment if the viewer leaves the checkbox enabled. */
  projectEnrollment?: { onEnroll: (id: string) => void };
  /** Prefer this computer when it is available; preserve explicit choices. */
  preferredHostId?: string;
}

/** The only two runtime-detection facts the parent form needs from the
 *  self-contained <RuntimePicker/>: whether to disable Create (nothing
 *  installed) and the submit backstop (the picked runtime is absent). The
 *  probe, its states, and the Recheck churn all stay inside the child. */
interface RuntimeGate {
  allAbsent: boolean;
  selectedAbsent: boolean;
}

const EMPTY_RUNTIME_GATE: RuntimeGate = {
  allAbsent: false,
  selectedAbsent: false,
};

export interface CreateAgentSubmitDraft {
  name: string;
  /** Kept for the form session so a retry uses the same immutable address. */
  generatedHandle?: string;
  runtime: RuntimeKind;
  model: string | null;
  hostId: string | null;
  sessionScope: AgentSessionScope;
}

/** Canonical product submit shape. Conversation scope remains the wire
 * default for old clients; only a positive Agent-scoped choice widens the
 * payload. This function is the path the real form submits through, so tests
 * can exercise both branches without a second form-only mirror. */
export function createAgentInputFromDraft(draft: CreateAgentSubmitDraft): CreateAgentInput {
  const displayName = DisplayNameSchema.parse(draft.name);
  const isHandle = ParticipantNameSchema.safeParse(displayName).success;
  const input: CreateAgentInput = {
    name: isHandle
      ? displayName
      : ParticipantNameSchema.parse(draft.generatedHandle ?? newAgentHandle()),
    ...(!isHandle ? { display_name: displayName } : {}),
    runtime: draft.runtime,
  };
  const trimmedModel = draft.model?.trim();
  if (trimmedModel) input.model = trimmedModel;
  if (draft.hostId) input.host_id = draft.hostId;
  if (draft.sessionScope === "agent") input.session_scope = "agent";
  return input;
}

function newAgentHandle(): string {
  return `agent-${crypto.randomUUID()}`;
}

/** Preserve the complete creation intent after a lost response. Editing any
 * submitted field starts a new intent with a fresh generated address and key. */
export function prepareAgentCreateRequest(
  draft: CreateAgentSubmitDraft,
  previous: AgentCreateRequest | null,
): AgentCreateRequest {
  if (previous && matchesAgentCreateRequest(draft, previous)) return previous;
  return { input: createAgentInputFromDraft(draft), idempotencyKey: crypto.randomUUID() };
}

function matchesAgentCreateRequest(
  draft: CreateAgentSubmitDraft,
  previous: AgentCreateRequest,
): boolean {
  if (DisplayNameSchema.safeParse(draft.name).success) {
    const candidate = createAgentInputFromDraft({ ...draft, generatedHandle: previous.input.name });
    return JSON.stringify(candidate) === JSON.stringify(previous.input);
  }
  return false;
}

/** A handle taken by our own unknown-outcome request must still be replayable. */
export function agentCreateNameCheck(
  check: NameCheck,
  draft: CreateAgentSubmitDraft,
  previous: AgentCreateRequest | null,
): NameCheck {
  return check.status === "taken" && previous && matchesAgentCreateRequest(draft, previous)
    ? { ...check, status: "idle", message: null, blocking: false }
    : check;
}

/** File picker MIME types describe the filename, so read the image header before uploading. */
export function agentAvatarContentType(
  bytes: Uint8Array,
): (typeof AVATAR_ALLOWED_CONTENT_TYPES)[number] | null {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte))
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "image/gif";
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return "image/webp";
  return null;
}

interface AgentAvatarDraft {
  file: File;
  url: string;
  portrait?: PortraitAvatarConfig;
}

export function CreateAgentDialog({
  inline = false,
  open,
  onOpenChange,
  onCreated,
  preferredHostId,
  projectEnrollment,
}: CreateAgentDialogProps): JSX.Element {
  const [name, setName] = useState("");
  const [joinProject, setJoinProject] = useState(true);
  const createRequest = useRef<AgentCreateRequest | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeKind>("claude");
  const [sessionScope, setSessionScope] = useState<AgentSessionScope>("agent");
  // Model tracks the selected runtime's catalog default (qoder → `Ultimate`,
  // others → null = the runtime's own CLI default). Switching runtime resets
  // it to that runtime's default so the field always reflects what will be
  // stored (the backend applies the same default, but showing it here keeps
  // create WYSIWYG). Any suggested tier or custom model-id is accepted.
  const [model, setModel] = useState<string | null>(runtimeDefaultModel("claude"));
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const createAgent = useCreateAgent();
  const [avatar, setAvatar] = useState<AgentAvatarDraft | null>(null);
  const [avatarMakerOpen, setAvatarMakerOpen] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [checkingAvatar, setCheckingAvatar] = useState(false);
  const [createdAgentId, setCreatedAgentId] = useState<string | null>(null);
  const [saving, setSaving] = useState<"creating" | "avatar" | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const avatarSelection = useRef(0);
  const submitInFlight = useRef(false);
  const uploadAvatar = useUploadAgentAvatar();
  const clearAvatar = useClearAgentAvatar(createdAgentId);
  const avatarUrl = avatar?.url;

  useEffect(() => {
    if (avatarUrl) return () => URL.revokeObjectURL(avatarUrl);
  }, [avatarUrl]);
  useEffect(
    () => () => {
      avatarSelection.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (open) return;
    avatarSelection.current += 1;
    setAvatar(null);
    setAvatarMakerOpen(false);
    setAvatarError(null);
    setCheckingAvatar(false);
  }, [open]);

  const selectAvatar = async (file: File): Promise<void> => {
    const selection = ++avatarSelection.current;
    setAvatarError(null);
    setCheckingAvatar(true);
    let preview: string | null = null;
    try {
      const type = agentAvatarContentType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
      const validation = validateAvatarFile({ size: file.size, type: type ?? "" });
      if (validation || !type) {
        const messages = {
          avatar_too_large: "agents.avatarMustBe5",
          avatar_unsupported_type: "agents.avatarMustBeA",
          avatar_missing: "agents.avatarFileIsEmpty",
        } as const;
        throw new Error(t(messages[validation?.code ?? "avatar_unsupported_type"]));
      }
      const imageFile =
        file.type === type
          ? file
          : new File([file], file.name, {
              type,
              lastModified: file.lastModified,
            });
      preview = URL.createObjectURL(imageFile);
      const image = new Image();
      image.src = preview;
      await image.decode().catch(() => {
        throw new Error(t("agentPage.avatarUnreadable"));
      });
      if (selection === avatarSelection.current) {
        setAvatar({ file: imageFile, url: preview });
        preview = null;
      }
    } catch (err) {
      if (selection === avatarSelection.current) {
        setAvatarError(err instanceof Error ? err.message : t("agentPage.avatarUnreadable"));
      }
    } finally {
      if (preview) URL.revokeObjectURL(preview);
      if (selection === avatarSelection.current) setCheckingAvatar(false);
    }
  };
  // Keep established ASCII handles and their uniqueness probe. Other display
  // names get a separate address; they must never be probed as handles.
  const isHandle = ParticipantNameSchema.safeParse(name.trim()).success;
  const handleCheck = useNameAvailability("agent", isHandle ? name : "");
  const displayNameError = name.trim() ? rejectDisplayName(name) : null;
  const visibleNameError = nameTouched ? displayNameError : null;

  // Switching runtime resets the model to the new runtime's default. A model-id
  // is runtime-specific (qoder tiers vs a codex/claude id), so carrying a stale
  // value across a runtime switch would be meaningless — mirror the backend's
  // per-runtime normalization at the form. `useCallback` keeps a stable
  // identity so passing it to <RuntimePicker/> doesn't churn that child's
  // effects.
  const selectRuntime = useCallback((next: RuntimeKind): void => {
    setRuntime(next);
    setModel(runtimeDefaultModel(next));
    setError(null);
  }, []);

  const hostsQuery = useHostsQuery();

  // Placement candidates come straight from the backend's `placeable`
  // predicate — a single, kind-independent eligibility source (doc §5.4). An
  // online, finalized user-managed (daemon) computer is just as valid a target
  // as the local one, so we never re-derive eligibility from `kind` here.
  const placeableHosts = useMemo(
    () => (hostsQuery.data?.hosts ?? []).filter((host) => host.placeable),
    [hostsQuery.data],
  );
  const placeableHostIds = useMemo(() => placeableHosts.map((host) => host.id), [placeableHosts]);

  // Second placement axis: a `placeable` computer can only actually run an
  // agent if its daemon is online right now. We probe live availability per
  // candidate; offline/unreachable ones stay visible but disabled in the
  // picker, and only `available` computers count toward the default and the
  // submit check (shiki #task:1359).
  const { availabilityById, allSettled } = useHostAvailabilityMap(placeableHostIds);
  const availableHosts = useMemo(
    () => placeableHosts.filter((host) => isComputerAvailable(availabilityById.get(host.id))),
    [placeableHosts, availabilityById],
  );

  // The computer picker is always present (0 available → nothing to pick,
  // 1 → preselected, several → no default so the user must choose).
  // `defaultHostId` seeds the selection; `selectedHostId` is the single source
  // of the chosen host. Gate the default on `allSettled` (Cindy P1): while
  // probes resolve one by one, a transient single `available` must NOT
  // auto-select, or two online computers could still end up with a default.
  const defaultHostId =
    preferredHostId && availableHosts.some((host) => host.id === preferredHostId)
      ? preferredHostId
      : allSettled && availableHosts.length === 1
        ? (availableHosts[0]?.id ?? null)
        : null;

  // Choose once. A later probe must never move the draft to a different computer.
  useEffect(() => {
    if (!open) {
      setSelectedHostId(null);
      setSessionScope("agent");
      setRuntimeGate(EMPTY_RUNTIME_GATE);
      return;
    }
    setSelectedHostId((prev) => prev ?? defaultHostId);
  }, [open, defaultHostId]);

  // The picker is the single source of the chosen host; when no placeable
  // computer exists `selectedHostId` stays null and the backend resolves.
  const effectiveHostId = selectedHostId;

  // Runtime detection is host-local and lives entirely inside <RuntimePicker/>
  // below: it probes the selected computer and reports back only the two gating
  // facts the rest of the form needs (`allAbsent` for the Create button,
  // `selectedAbsent` for the submit backstop). Keeping the probe — and its
  // Recheck / isReprobing churn — inside that child means a Recheck re-renders
  // just the runtime chips, never the whole dialog (shiki: 只刷新 runtime 那些
  //值的状态).
  const selectedHostAvailable = selectedHostId
    ? isComputerAvailable(availabilityById.get(selectedHostId))
    : false;
  const [runtimeGate, setRuntimeGate] = useState<RuntimeGate>(EMPTY_RUNTIME_GATE);
  const modelCatalog = useRuntimeModels(selectedHostId, runtime, {
    enabled: open && selectedHostAvailable,
  });
  const modelIncomplete = model !== null && !model.trim();
  const draft: CreateAgentSubmitDraft = {
    name,
    runtime,
    model,
    hostId: effectiveHostId,
    sessionScope,
  };
  const nameCheck = agentCreateNameCheck(handleCheck, draft, createRequest.current);
  const nameBlocking = Boolean(displayNameError) || nameCheck.blocking;
  const createBlocked =
    hostsQuery.isLoading ||
    (placeableHosts.length > 0 && !allSettled) ||
    (selectedHostId !== null && !selectedHostAvailable) ||
    runtimeGate.selectedAbsent ||
    runtimeGate.allAbsent ||
    modelIncomplete ||
    nameBlocking;
  const submitLabel =
    saving === "creating"
      ? "agentPage.creating"
      : saving === "avatar"
        ? "agentPage.savingAgentAvatar"
        : createdAgentId
          ? "agentPage.retryAgentAvatar"
          : "agentPage.create";

  const finishCreation = (agentId: string) => {
    if (projectEnrollment && joinProject) projectEnrollment.onEnroll(agentId);
    else onCreated?.(agentId);
    setJoinProject(true);
    setName("");
    createRequest.current = null;
    setCreatedAgentId(null);
    setNameTouched(false);
    setRuntime("claude");
    setSessionScope("agent");
    setModel(runtimeDefaultModel("claude"));
    setSelectedHostId(null);
    setRuntimeGate(EMPTY_RUNTIME_GATE);
    onOpenChange(false);
  };

  const dismiss = (next: boolean) => {
    if (!next && submitInFlight.current) return;
    if (!next && createdAgentId) finishCreation(createdAgentId);
    else onOpenChange(next);
  };

  const saveAvatar = async (agentId: string, choice: AgentAvatarDraft | null): Promise<boolean> => {
    setSaving("avatar");
    setAvatarError(null);
    try {
      if (choice) {
        await uploadAvatar.mutateAsync({
          agentId,
          file: choice.file,
          design: choice.portrait ? avatarDesignField(choice.portrait) : undefined,
        });
      } else await clearAvatar.mutateAsync();
      return true;
    } catch (err) {
      setAvatarError(formatAvatarMutationError(err));
      return false;
    }
  };

  const finishAvatar = async (choice: AgentAvatarDraft | null) => {
    if (!createdAgentId || submitInFlight.current || checkingAvatar) return;
    submitInFlight.current = true;
    try {
      if (await saveAvatar(createdAgentId, choice)) finishCreation(createdAgentId);
    } finally {
      submitInFlight.current = false;
      setSaving(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitInFlight.current || checkingAvatar) return;
    if (createdAgentId) {
      if (avatar) await finishAvatar(avatar);
      return;
    }
    setError(null);
    if (!name.trim()) {
      setError(t("agentPage.pleaseEnterAnAgent"));
      return;
    }
    if (modelIncomplete) {
      setError(t("agents.modelRequired"));
      return;
    }
    // Final format pass — arms the inline hint even on a field never blurred.
    // Uniqueness is left to create (the authoritative backstop).
    if (displayNameError || (isHandle && !nameCheck.formatValid)) {
      setNameTouched(true);
      nameCheck.markTouched();
      return;
    }
    if (selectedHostId || placeableHosts.length > 0) {
      if (!allSettled) {
        // Probes still landing — the Create button is disabled meanwhile, but
        // guard here too so a stale click can't fall through to a misleading
        // "no computer online".
        setError(t("agentPage.checkingWhichComputersAre"));
        return;
      }
      if (availableHosts.length === 0) {
        setError(t("agentPage.noComputerIsOnline"));
        return;
      }
      if (!selectedHostId || !availableHosts.some((h) => h.id === selectedHostId)) {
        setError(t("agentPage.pleaseChooseAnOnline"));
        return;
      }
    }
    // Keep a manually chosen runtime until the user selects a replacement.
    if (runtimeGate.selectedAbsent) {
      setError(t("agentPage.thatRuntimeIsNot"));
      return;
    }
    submitInFlight.current = true;
    setSaving("creating");
    try {
      createRequest.current = prepareAgentCreateRequest(draft, createRequest.current);
      const res = await createAgent.mutateAsync(createRequest.current);
      if (avatar) {
        setCreatedAgentId(res.agent.id);
        if (!(await saveAvatar(res.agent.id, avatar))) return;
      }
      finishCreation(res.agent.id);
    } catch (err) {
      setError(friendlyCreateError(err));
    } finally {
      submitInFlight.current = false;
      setSaving(null);
    }
  };

  const fields = (
    <form onSubmit={handleSubmit} className="agent-intake" data-inline={inline}>
      <div className="intake-persona">
        <button
          type="button"
          className="intake-portrait focus-outline"
          aria-label={t("agentPage.changeAvatar")}
          disabled={!!saving || checkingAvatar}
          onClick={() =>
            AVATAR_PORTRAIT_IDS.length ? setAvatarMakerOpen(true) : avatarInput.current?.click()
          }
        >
          <AgentAvatar
            runtime={runtime}
            size={inline ? AVATAR_PX.profile : AVATAR_PX["3xl"]}
            avatarObjectUrl={avatarUrl}
            alt={t("agentPage.agentAvatar")}
          />
        </button>
        <div className="intake-person">
          {!createdAgentId && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ag-name" required className="sr-only">
                {t("agentPage.name")}
              </Label>
              <div className="relative">
                <Input
                  id="ag-name"
                  disabled={!!saving}
                  placeholder={t("agentPage.createIdentity")}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                  }}
                  onBlur={() => {
                    setNameTouched(true);
                    nameCheck.markTouched();
                  }}
                  aria-invalid={Boolean(visibleNameError) || nameCheck.blocking || undefined}
                  aria-describedby={visibleNameError ? "ag-name-error" : undefined}
                  autoFocus
                  className="pr-8"
                />
                <NameCheckingIcon check={nameCheck} />
              </div>
              {visibleNameError ? (
                <div id="ag-name-error" role="alert" className="text-xs text-error">
                  {visibleNameError}
                </div>
              ) : (
                <NameAvailabilityHint check={nameCheck} />
              )}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <input
                ref={avatarInput}
                type="file"
                className="sr-only"
                aria-hidden
                tabIndex={-1}
                accept={AVATAR_ALLOWED_CONTENT_TYPES.join(",")}
                disabled={!!saving || checkingAvatar}
                data-agent-create-avatar-input
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void selectAvatar(file);
                }}
              />
              <button
                type="button"
                disabled={!!saving || checkingAvatar}
                onClick={() => avatarInput.current?.click()}
                className="focus-outline inline-flex items-center gap-1.5 rounded text-xs font-medium text-text-secondary hover:text-text-primary disabled:opacity-50"
              >
                <UploadIcon className="size-3.5" aria-hidden />
                {t(avatar ? "agentPage.changeAgentAvatar" : "agentPage.uploadAgentAvatar")}
              </button>
              {AVATAR_PORTRAIT_IDS.length > 0 && (
                <button
                  type="button"
                  disabled={!!saving || checkingAvatar}
                  onClick={() => setAvatarMakerOpen(true)}
                  className="focus-outline rounded text-xs font-medium text-text-secondary hover:text-text-primary disabled:opacity-50"
                >
                  {t("avatarMaker.chooseAvatar")}
                </button>
              )}
              {avatar && !createdAgentId && (
                <button
                  type="button"
                  disabled={!!saving || checkingAvatar}
                  onClick={() => {
                    setAvatar(null);
                    setAvatarError(null);
                  }}
                  className="focus-outline rounded text-xs text-text-muted hover:text-text-primary disabled:opacity-50"
                >
                  {t("agentPage.useDefaultAgentAvatar")}
                </button>
              )}
            </div>
            {avatarError && (
              <p role="alert" className="mt-1.5 text-xs text-error">
                {avatarError}
              </p>
            )}
          </div>
        </div>
      </div>
      {!createdAgentId && (
        <fieldset disabled={!!saving} className="intake-choices">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ag-host" required className="font-semibold">
              {t("agentPage.computer")}
            </Label>
            <ComputerPicker
              id="ag-host"
              hosts={placeableHosts}
              availabilityById={availabilityById}
              value={selectedHostId}
              onChange={(id) => {
                setSelectedHostId(id);
                setError(null);
              }}
              ariaLabel={t("agentPage.computer")}
            />
            {allSettled && selectedHostId && !selectedHostAvailable && (
              <span role="status" className="text-xs text-error">
                {t("agentPage.pleaseChooseAnOnline")}
              </span>
            )}
          </div>

          <RuntimePicker
            hostId={selectedHostId}
            hostAvailable={selectedHostAvailable}
            value={runtime}
            onSelect={selectRuntime}
            onGateChange={setRuntimeGate}
          />

          <section className="intake-settings" aria-label={t("agentPage.createSettings")}>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ag-model" className="font-semibold">
                {t("agentPage.model")}
              </Label>
              <ModelSelect
                key={runtime}
                id="ag-model"
                ariaLabel={t("agentPage.model")}
                value={model}
                onChange={(value) => {
                  setError(null);
                  setModel(value);
                }}
                suggestions={modelCatalog.suggestions}
                modelNames={modelCatalog.modelNames}
                className="h-8"
              />
              {modelIncomplete ? (
                <span role="status" className="text-xs text-error">
                  {t("agents.modelRequired")}
                </span>
              ) : (
                <RuntimeModelStatus runtime={runtime} catalog={modelCatalog} />
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <span id="ag-scope" className="text-xs font-semibold text-text-secondary">
                {t("agentPage.sessionModel")}
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="ag-scope">
                <button
                  type="button"
                  className={chipClass(sessionScope === "agent")}
                  aria-pressed={sessionScope === "agent"}
                  onClick={() => {
                    setSessionScope("agent");
                    setError(null);
                  }}
                >
                  {t("agentPage.acrossConversations")}
                </button>
                <button
                  type="button"
                  className={chipClass(sessionScope === "conversation")}
                  aria-pressed={sessionScope === "conversation"}
                  onClick={() => {
                    setSessionScope("conversation");
                    setError(null);
                  }}
                >
                  {t("agentPage.perConversation")}
                </button>
              </div>
            </div>
          </section>
          {projectEnrollment ? (
            <label className="flex items-center gap-2 text-sm text-text-primary">
              <input
                type="checkbox"
                checked={joinProject}
                disabled={!!saving}
                onChange={(event) => setJoinProject(event.currentTarget.checked)}
                className="size-4 accent-accent"
              />
              {t("agentPage.joinCurrentProject")}
            </label>
          ) : null}

          {/* Submit-only failure line: rendered conditionally so it reserves no
                  space at rest, and every field edit clears it (setError(null) in
                  the handlers above) so a stale error never lingers past the change
                  that fixes it. */}
          {error ? <div className="text-xs text-error">{error}</div> : null}
        </fieldset>
      )}

      {createdAgentId && !saving && (
        <p role="status" className="text-xs text-text-secondary">
          {t("agentPage.agentCreatedAvatarRetry")}
        </p>
      )}

      <div className="intake-actions">
        <Button
          type="button"
          variant="cancel"
          disabled={!!saving || (!!createdAgentId && checkingAvatar)}
          onClick={() => (createdAgentId ? void finishAvatar(null) : dismiss(false))}
        >
          {t(createdAgentId ? "agentPage.useDefaultAgentAvatar" : "common.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={!!saving || checkingAvatar || (createdAgentId ? !avatar : createBlocked)}
        >
          {t(submitLabel)}
        </Button>
      </div>
    </form>
  );
  const portraitMaker = (
    <AvatarMakerDialog
      open={open && avatarMakerOpen}
      onOpenChange={setAvatarMakerOpen}
      initialConfig={avatar?.portrait ?? defaultPortraitAvatar(runtime)}
      runtime={runtime}
      onSave={async ({ config, png }) => {
        setAvatar({ file: png, url: URL.createObjectURL(png), portrait: config });
        setAvatarError(null);
      }}
    />
  );
  if (inline)
    return (
      <section className="agent-intake-page" data-create-agent-page>
        <header>
          <button
            type="button"
            className="focus-outline"
            disabled={!!saving}
            onClick={() => dismiss(false)}
            aria-label={t("agentPage.agents")}
          >
            <ArrowLeftIcon aria-hidden />
          </button>
          <h1>{t("agentPage.newAgent2")}</h1>
        </header>
        {fields}
        {portraitMaker}
      </section>
    );
  return (
    <Dialog open={open} onOpenChange={dismiss}>
      <DialogContent
        data-create-agent-dialog
        aria-describedby={undefined}
        className="max-h-[86vh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{t("agentPage.newAgent2")}</DialogTitle>
        </DialogHeader>
        {fields}
      </DialogContent>
      {portraitMaker}
    </Dialog>
  );
}

interface RuntimePickerProps {
  hostId: string | null;
  hostAvailable: boolean;
  value: RuntimeKind;
  onSelect: (kind: RuntimeKind) => void;
  onGateChange: (gate: RuntimeGate) => void;
}

/**
 * Self-contained runtime section for the create dialog (#task:1376). It owns
 * the per-host detection probe (`useHostRuntimeCatalog`) and its Recheck /
 * isReprobing state, so a Recheck re-renders ONLY these chips — not the host /
 * name / model fields (shiki: 只刷新 runtime 那些值的状态). The parent gets back
 * just the two gating booleans via `onGateChange`, and only when they actually
 * flip, so an unchanged Recheck never re-renders the whole form.
 *
 * Disable rules live in the pure core (`runtime-detection-ui.ts`): a chip is
 * disabled ONLY on a fresh probe of an available host reporting deterministic
 * `absent`; every probe gap (offline / probing / probe-failed) leaves the chip
 * pickable — spawn is the ground truth, so a probe hiccup must not trap an
 * installed runtime.
 */
function RuntimePicker({
  hostId,
  hostAvailable,
  value,
  onSelect,
  onGateChange,
}: RuntimePickerProps): JSX.Element {
  const runtimeCatalog = useHostRuntimeCatalog(hostId, {
    enabled: hostAvailable,
  });
  const runtimeStateByKind = useMemo(() => {
    const map = new Map<RuntimeKind, RuntimeAvailabilityState>();
    for (const info of runtimeCatalog.data?.runtimes ?? []) {
      map.set(info.kind, info.state);
    }
    return map;
  }, [runtimeCatalog.data]);

  const mode = deriveRuntimePickerMode({
    hasHost: Boolean(hostId),
    // RuntimePicker mounts only after the host availability map has resolved
    // (see the `allSettled` gate in the parent), so this axis is always
    // settled at this point — pass false explicitly to keep the pure core's
    // signature honest instead of hiding the invariant.
    isHostAvailabilityLoading: false,
    hostAvailable,
    isLoading: runtimeCatalog.isLoading,
    isError: runtimeCatalog.isError,
  });
  const detectionActive = mode === "detected";
  const sectionHint = runtimeSectionHint(mode);

  const allAbsent =
    detectionActive &&
    SELECTABLE_RUNTIMES.every((entry) => runtimeStateByKind.get(entry.kind) === "absent");
  const selectedAbsent = detectionActive && runtimeStateByKind.get(value) === "absent";
  const runtimeHint =
    sectionHint ??
    (allAbsent
      ? t("agentPage.noSupportedRuntimeDetected")
      : selectedAbsent
        ? t("agents.chooseRuntime")
        : null);

  // Report the gating facts up. Deps are the two primitives, so this fires only
  // when they actually flip — the isReprobing spinner toggling or a Recheck
  // that finds no change never re-renders the parent form.
  useEffect(() => {
    onGateChange({ allAbsent, selectedAbsent });
  }, [allAbsent, selectedAbsent, onGateChange]);

  const checking = runtimeCatalog.isLoading || runtimeCatalog.isReprobing;

  function chip(entry: (typeof SELECTABLE_RUNTIMES)[number]) {
    const absent = runtimeChipDisabled(mode, runtimeStateByKind.get(entry.kind));
    const isSelected = !absent && value === entry.kind;
    const state = detectionActive ? runtimeStateByKind.get(entry.kind) : undefined;
    const title =
      state === "absent"
        ? t("agentPage.notDetectedOnThis")
        : state === "present_unverified"
          ? t("agentPage.installedVersionUnverified")
          : state === "unknown"
            ? t("agentPage.couldntVerifyYouCan")
            : undefined;
    return (
      <button
        key={entry.kind}
        type="button"
        disabled={absent}
        title={title}
        onClick={() => {
          if (!absent && !isSelected) onSelect(entry.kind);
        }}
        className={chipClass(isSelected, absent)}
        aria-pressed={isSelected}
      >
        {entry.cliLabel}
        {absent ? (
          <span className="ml-1.5 text-text-muted">{t("agentPage.notInstalled")}</span>
        ) : null}
      </button>
    );
  }
  const hidden = (entry: (typeof SELECTABLE_RUNTIMES)[number]) =>
    !allAbsent && runtimeChipDisabled(mode, runtimeStateByKind.get(entry.kind));
  const unavailable = SELECTABLE_RUNTIMES.filter(hidden);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Label required className="font-semibold">
            {t("agentPage.runtime")}
          </Label>
          {/* Light in-progress tip while a probe / Recheck runs. It lives in
              the label row so showing it never changes the section height — the
              dialog is vertically centered, so any height delta would re-center
              the whole modal and read as a jump (shiki). */}
          {checking ? (
            <span className="text-xs font-normal text-text-muted">{t("agentPage.detecting")}</span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">
          {hostAvailable ? (
            <button
              type="button"
              onClick={() => void runtimeCatalog.reprobe()}
              disabled={checking}
              aria-label={t("agentPage.recheckInstalledRuntimes")}
              title={t("agentPage.recheck")}
              className="border border-transparent p-1 text-text-muted transition-colors hover:text-text-primary disabled:cursor-default disabled:opacity-60"
            >
              <RefreshIcon className={cn("size-3.5", checking && "animate-spin")} />
            </button>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {SELECTABLE_RUNTIMES.filter((entry) => !hidden(entry)).map(chip)}
      </div>
      {!!unavailable.length && (
        <details className="intake-unavailable">
          <summary>
            {t("agentPage.runtimeOptions")} · {unavailable.length}
          </summary>
          <div className="flex flex-wrap gap-2">{unavailable.map(chip)}</div>
        </details>
      )}
      {runtimeHint ? <div className="text-xs text-text-muted">{runtimeHint}</div> : null}
    </div>
  );
}

const agentCreateErrorMessages = (): Record<string, string> => ({
  local_host_ambiguous: t("agentPage.chooseWhichComputerShould"),
  local_host_unbound: t("agentPage.noConnectedComputerCan"),
  host_attach_pending: t("agentPage.thatComputerIsNot"),
  host_revoked: t("agentPage.thatComputerIsntAvailable"),
  host_not_owned: t("agentPage.thatComputerIsntAvailable"),
  host_missing: t("agentPage.thatComputerIsntAvailable"),
});

/** Map a create-agent failure to a calm, user-facing line. Known
 *  host-placement codes keep their tailored copy; new backend errors still
 *  surface their structured reason instead of disappearing behind a generic
 *  retry message. */
function friendlyCreateError(err: unknown): string {
  return describeApiError(err, {
    actionLabel: t("agentPage.couldntCreateTheAgent"),
    backendUnreachableMessage: t("agentPage.cantReachTheBackend"),
    fallbackMessage: t("agentPage.couldntCreateTheAgent2"),
    knownCodeMessages: agentCreateErrorMessages(),
  });
}
