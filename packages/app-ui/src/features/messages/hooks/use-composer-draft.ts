import { useEffect, useRef, useState } from "react";
import {
  isGenericMimeHint,
  mimeFromFilename,
  type AgentDto,
  type MessageDto,
  type MessageQuote,
} from "@ateam/shared";
import {
  createLogicalSend,
  resetUnavailablePreparedAttachment,
  type LogicalSend,
} from "@/features/channels/logical-send";
import { useSendMessage } from "@/features/channels/hooks";
import { getCurrentUserId } from "@/features/session/current-user";
import {
  assignAttachmentLabel,
  clearComposerDraft,
  clearComposerSendAttempt,
  dropSentAttachmentsFromDraft,
  hasComposerDraftInFlightUpload,
  patchComposerAbilities,
  patchComposerDraftQuote,
  patchComposerDraftText,
  composerScopeKey,
  pendingAttachmentsBlockSend,
  readComposerDraft,
  removeComposerDraftAttachment,
  startComposerDraftAttachmentUpload,
  subscribeComposerDraft,
  upsertComposerDraftAttachment,
  writeComposerDraft,
  type CachedPendingAttachment,
  type ComposerDraftSnapshot,
} from "@/features/messages/composer-draft-cache";
import { encodeAbilities, rememberAbilities, type AbilityDraft } from "../model/composer-abilities";
import type { ComposerMentionResolver, ComposerMentionSource } from "../model/composer-picker";
import { ComposerMentionHistory } from "../model/composer-mention-history";
import {
  prepareMentionSend,
  restoreHandleMentions,
  type DraftMention,
} from "../model/composer-mentions";
import { MAX_ATTACHMENTS } from "../model/oversize-paste";
import { t } from "@/lib/i18n";
import { ApiError } from "@/lib/api";
import { toast } from "@/lib/toast";

export type PendingAttachment = CachedPendingAttachment;

/**
 * The content type the backend will store: a usable browser hint, else the
 * filename suffix, as the backend's own hint path does. Labels (`Image #1` /
 * `File #1`) follow it, so a hintless `.png` is not labelled a file and then
 * rejected at send as a kind mismatch.
 */
export function effectiveContentType(file: File): string {
  const hint = file.type;
  if (!isGenericMimeHint(hint)) {
    return hint;
  }
  return mimeFromFilename(file.name) ?? "application/octet-stream";
}

type SubmittingSnapshot = {
  snapshot: ComposerDraftSnapshot;
  editGeneration: number;
  sentAttachmentIds: string[];
};

interface ComposerDraftOptions {
  abilityAgents: readonly AgentDto[];
  mentionAbilityOwner: boolean;
  conversationId: string;
  threadRootId?: string;
  disabled: boolean;
  mentionSource: ComposerMentionSource;
  legacyAgentLabels: ReadonlyMap<string, string>;
  refetchMentionResolver: () => Promise<ComposerMentionResolver | null>;
}

export interface ComposerDraft {
  abilities?: AbilityDraft;
  setAbilities: (next: AbilityDraft | undefined) => void;
  draftKey: string;
  draft: string;
  caret: number;
  mentions: readonly DraftMention[];
  quote: MessageQuote | undefined;
  setQuote: (quote: MessageQuote | undefined) => void;
  pending: PendingAttachment[];
  sending: boolean;
  /** The latest draft, for edits made outside a render. */
  current: () => { text: string; caret: number; pendingCount: number };
  updateDraft: (text: string, caret: number, pick?: DraftMention, inputType?: string) => void;
  updateCaret: (caret: number) => void;
  beginComposition: () => void;
  endComposition: (text: string, caret: number) => void;
  submit: () => void;
  submitLead: (agentId: string, prompt: string) => Promise<MessageDto | undefined>;
  submitLeadAlignment: (questionId: string) => Promise<MessageDto | undefined>;
  sendWithContext: (prompt: string, appendix: string, attempt: LogicalSend) => Promise<void>;
  addFiles: (files: FileList | File[]) => void;
  removePending: (key: string) => void;
}

/**
 * One composer's draft and its send lifecycle.
 *
 * The draft persists per conversation (a reply cluster keeps its own) and
 * survives unmount. Sending clears the composer at once; a failed send puts
 * the author's own bytes back, unless they have started the next message, and
 * a retry reuses the same logical send so the server can deduplicate it.
 */
export function useComposerDraft({
  abilityAgents,
  mentionAbilityOwner,
  conversationId,
  threadRootId,
  disabled,
  mentionSource,
  legacyAgentLabels,
  refetchMentionResolver,
}: ComposerDraftOptions): ComposerDraft {
  // Network calls still target `conversationId`; only the draft is keyed apart.
  const draftKey = composerScopeKey(conversationId, threadRootId);
  const [draftOwner] = useState(getCurrentUserId);
  const [initialDraft] = useState(() => readComposerDraft(draftKey));
  const [abilities, setAbilityState] = useState(initialDraft?.abilities);
  const abilitiesRef = useRef(abilities);
  function reflectAbilities(next: AbilityDraft | undefined) {
    abilitiesRef.current = next;
    setAbilityState(next);
  }
  function setAbilities(next: AbilityDraft | undefined) {
    detachSubmittingDraftForEdit();
    editGenerationRef.current++;
    retrySendRef.current = undefined;
    reflectAbilities(next);
    patchComposerAbilities(draftKey, next);
  }
  const [draft, setDraftState] = useState(initialDraft?.text ?? "");
  const [caret, setCaretState] = useState(initialDraft?.caret ?? 0);
  const [quote, setQuoteState] = useState(initialDraft?.quote);
  const [pending, setPendingState] = useState<PendingAttachment[]>(
    () => initialDraft?.pending ?? [],
  );
  // Async callbacks and the unmount write read these, not stale render state.
  const draftRef = useRef(draft);
  const quoteRef = useRef(quote);
  const caretRef = useRef(caret);
  const mentionsRef = useRef<readonly DraftMention[]>(initialDraft?.mentions ?? []);
  const [mentionHistory] = useState(() => new ComposerMentionHistory());
  const pendingRef = useRef<PendingAttachment[]>(pending);
  const retrySendRef = useRef<LogicalSend | undefined>(initialDraft?.sendAttempt);
  // Bumped by every edit, so a late failure never restores over a new message.
  const editGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const submittingSnapshotRef = useRef<SubmittingSnapshot | null>(null);
  const send = useSendMessage(conversationId, threadRootId);

  useEffect(() => {
    const restored = restoreHandleMentions(
      draftRef.current,
      caretRef.current,
      mentionsRef.current,
      legacyAgentLabels,
    );
    if (!restored) return;
    mentionHistory.clear();
    draftRef.current = restored.text;
    caretRef.current = restored.caret;
    mentionsRef.current = restored.mentions;
    setDraftState(restored.text);
    setCaretState(restored.caret);
    patchComposerDraftText(draftKey, restored.text, restored.caret, restored.mentions);
  }, [draftKey, legacyAgentLabels, mentionHistory]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Resume uploads a previous mount left in flight.
  useEffect(() => {
    for (const item of pendingRef.current) {
      if (
        item.state === "uploading" &&
        item.file &&
        !hasComposerDraftInFlightUpload(draftKey, item.key)
      ) {
        void startComposerDraftAttachmentUpload({
          conversationId: draftKey,
          uploadChannelId: conversationId,
          attachmentKey: item.key,
          file: item.file,
          previewUrl: item.previewUrl,
        });
      }
    }
  }, [draftKey, conversationId]);

  useEffect(() => {
    return subscribeComposerDraft(draftKey, (event) => {
      if (event.type === "lead-draft-change") return;
      if (event.type === "reference-appended") {
        editGenerationRef.current += 1;
        retrySendRef.current = undefined;
        draftRef.current = event.text;
        caretRef.current = event.caret;
        setDraftState(event.text);
        setCaretState(event.caret);
        return;
      }
      if (event.type === "clear") {
        reflectAbilities(undefined);
        mentionHistory.clear();
        retrySendRef.current = undefined;
        draftRef.current = "";
        mentionsRef.current = [];
        setQuoteValue(undefined);
        caretRef.current = 0;
        pendingRef.current = [];
        setDraftState("");
        setCaretState(0);
        setPendingState([]);
        return;
      }
      if (event.type === "attachment-remove") {
        setPendingValue((curr) => curr.filter((item) => item.key !== event.attachmentKey));
        return;
      }
      setPendingValue((curr) =>
        curr.map((item) => (item.key === event.attachmentKey ? { ...item, ...event.patch } : item)),
      );
    });
  }, [draftKey, mentionHistory]);

  // While a send is in flight and untouched, the submitted snapshot is the
  // draft to keep: if it fails after unmount, the author still gets it back.
  useEffect(() => {
    return () => {
      if (getCurrentUserId() !== draftOwner) return;
      const submitting = submittingSnapshotRef.current;
      const snapshot =
        submitting && editGenerationRef.current === submitting.editGeneration
          ? submitting.snapshot
          : {
              conversationId: draftKey,
              sendAttempt: retrySendRef.current,
              abilities: abilitiesRef.current,
              text: draftRef.current,
              caret: caretRef.current,
              mentions: mentionsRef.current,
              quote: quoteRef.current,
              pending: pendingRef.current,
              updatedAt: Date.now(),
            };
      writeComposerDraft({
        ...snapshot,
        updatedAt: Date.now(),
      });
    };
  }, [draftKey, draftOwner]);

  function setPendingValue(
    next: PendingAttachment[] | ((current: PendingAttachment[]) => PendingAttachment[]),
  ): void {
    const value = typeof next === "function" ? next(pendingRef.current) : next;
    pendingRef.current = value;
    setPendingState(value);
  }

  function setQuoteValue(value: MessageQuote | undefined): void {
    quoteRef.current = value;
    setQuoteState(value);
  }

  function setQuote(value: MessageQuote | undefined): void {
    detachSubmittingDraftForEdit();
    editGenerationRef.current += 1;
    setQuoteValue(value);
    patchComposerDraftQuote(draftKey, value);
  }

  function updateDraft(
    nextDraft: string,
    nextCaret: number,
    pick?: DraftMention,
    inputType?: string,
  ): void {
    detachSubmittingDraftForEdit();
    editGenerationRef.current += 1;
    let mentions = mentionHistory.edit(
      draftRef.current,
      nextDraft,
      nextCaret,
      mentionsRef.current,
      inputType,
    );
    if (pick) {
      const end = pick.start + pick.label.length;
      mentions = [
        ...mentions.filter((m) => m.start >= end || m.start + m.label.length <= pick.start),
        pick,
      ].sort((a, b) => a.start - b.start);
    }
    mentionsRef.current = mentions;
    draftRef.current = nextDraft;
    caretRef.current = nextCaret;
    setDraftState(nextDraft);
    setCaretState(nextCaret);
    patchComposerDraftText(draftKey, nextDraft, nextCaret, mentions);
  }

  function endComposition(text: string, caret: number): void {
    if (text !== draftRef.current) updateDraft(text, caret, undefined, "insertCompositionText");
    const restored = mentionHistory.endComposition(text, caret);
    if (restored) {
      mentionsRef.current = restored;
      patchComposerDraftText(draftKey, text, caret, restored);
    }
  }

  function updateCaret(nextCaret: number): void {
    caretRef.current = nextCaret;
    setCaretState(nextCaret);
    patchComposerDraftText(draftKey, draftRef.current, nextCaret, mentionsRef.current);
  }

  /** Editing starts the next message: the in-flight one no longer owns the
   *  draft, and a stale retry identity must not be reused for new content. */
  function detachSubmittingDraftForEdit(): void {
    retrySendRef.current = undefined;
    clearComposerSendAttempt(draftKey);
    const submitting = submittingSnapshotRef.current;
    if (!submitting) {
      return;
    }
    dropSentAttachmentsFromDraft(
      draftKey,
      submitting.snapshot.pending.map((item) => item.key),
    );
    submittingSnapshotRef.current = null;
    patchComposerDraftText(draftKey, draftRef.current, caretRef.current, mentionsRef.current);
    if (submitting.snapshot.abilities) patchComposerAbilities(draftKey, abilitiesRef.current);
    if (submitting.snapshot.quote) patchComposerDraftQuote(draftKey, quoteRef.current);
  }

  function submit(): void {
    // Ordinary sends report failures through the existing draft and notice paths.
    void submitDraft().catch(() => {});
  }

  async function submitDraft(
    lead?: { agentId: string; prompt: string },
    leadQuestionMessageId?: string,
  ): Promise<MessageDto | undefined> {
    // Refs, not state: a native composer sets the text it sends in the same
    // turn as the send.
    const text = draftRef.current;
    const pending = pendingRef.current;
    // The send carries each attachment's compose-time label, the reference
    // its chip showed.
    const ready = pending
      .filter((p) => p.state === "done" && p.attachment)
      .map((p) => ({ ...p.attachment!, label: p.label }));
    if (
      disabled ||
      (lead ? !lead.prompt.trim() || !!threadRootId : !text.trim() && ready.length === 0)
    ) {
      return;
    }
    if (pendingAttachmentsBlockSend(pending)) {
      return;
    }
    const selected = abilitiesRef.current;
    const recipient = abilityAgents.find((a) => a.id === selected?.agentId);
    if (
      selected &&
      (!recipient || (lead && lead.agentId !== recipient.id) || leadQuestionMessageId)
    )
      return;
    const submittedPending = pending.filter((p) => p.state === "done" && p.attachment);
    mentionHistory.clear();
    const sentAttachmentIds = ready.map((item) => item.id);
    const retry = retrySendRef.current;
    const logicalSend =
      retry &&
      retry.leadAgentId === lead?.agentId &&
      retry.leadDraft === lead?.prompt &&
      retry.leadQuestionMessageId === leadQuestionMessageId
        ? retry
        : createLogicalSend(conversationId, threadRootId ?? null);
    logicalSend.leadAgentId = lead?.agentId;
    logicalSend.leadDraft = lead?.prompt;
    logicalSend.leadQuestionMessageId = leadQuestionMessageId;
    retrySendRef.current = undefined;
    // A failed send restores what the author typed (the shorthand), never the
    // rewritten body.
    const submittedSnapshot: ComposerDraftSnapshot = {
      sendAttempt: logicalSend,
      abilities: selected,
      conversationId: draftKey,
      text,
      caret: caretRef.current,
      mentions: mentionsRef.current,
      quote: quoteRef.current,
      pending: submittedPending,
      updatedAt: Date.now(),
    };
    const editGeneration = editGenerationRef.current;
    submittingSnapshotRef.current = {
      snapshot: submittedSnapshot,
      editGeneration,
      sentAttachmentIds,
    };
    reflectAbilities(undefined);
    draftRef.current = "";
    mentionsRef.current = [];
    setQuoteValue(undefined);
    caretRef.current = 0;
    pendingRef.current = [];
    setDraftState("");
    setCaretState(0);
    setPendingState([]);

    function ownsSubmittedDraft(): boolean {
      return (
        logicalSend.userId === getCurrentUserId() &&
        submittingSnapshotRef.current?.editGeneration === editGeneration &&
        (mountedRef.current || readComposerDraft(draftKey)?.sendAttempt === logicalSend)
      );
    }

    /** No-op once the next message has started; idempotent, as it clears the
     *  ref it tests. */
    const restoreDraft = (error?: unknown): void => {
      if (!ownsSubmittedDraft()) return;
      submittingSnapshotRef.current = null;
      retrySendRef.current = logicalSend;
      const goneId = unavailableAttachmentId(error);
      if (goneId) {
        resetUnavailablePreparedAttachment(logicalSend, goneId, sentAttachmentIds);
        submittedSnapshot.pending = submittedSnapshot.pending.map((item) =>
          item.attachment?.id === goneId
            ? { ...item, state: "error", error: t("messages.attachmentUnavailable") }
            : item,
        );
        toast.error(t("messages.attachmentUnavailable"));
      }
      if (mountedRef.current) {
        reflectAbilities(submittedSnapshot.abilities);
        draftRef.current = submittedSnapshot.text;
        mentionsRef.current = submittedSnapshot.mentions ?? [];
        setQuoteValue(submittedSnapshot.quote);
        caretRef.current = submittedSnapshot.caret;
        pendingRef.current = submittedSnapshot.pending;
        setDraftState(submittedSnapshot.text);
        setCaretState(submittedSnapshot.caret);
        setPendingState(submittedSnapshot.pending);
      }
      patchComposerDraftText(
        draftKey,
        submittedSnapshot.text,
        submittedSnapshot.caret,
        submittedSnapshot.mentions,
      );
      for (const item of submittedSnapshot.pending) {
        upsertComposerDraftAttachment(draftKey, item);
      }
      writeComposerDraft(submittedSnapshot);
    };
    const dispatch = async (storedContent: string): Promise<MessageDto> => {
      logicalSend.canonicalContent ??= encodeAbilities(
        storedContent,
        selected,
        recipient,
        lead ? "lead" : mentionAbilityOwner ? "group" : "direct",
      );
      const ack = await send.mutateAsync({
        content: logicalSend.canonicalContent,
        attachmentPreface: selected
          ? encodeAbilities(
              "",
              selected,
              recipient,
              lead ? "lead" : mentionAbilityOwner ? "group" : "direct",
            )
          : undefined,
        attachments: ready,
        quote: submittedSnapshot.quote,
        logicalSend,
      });
      if (selected && logicalSend.userId && logicalSend.userId === getCurrentUserId())
        rememberAbilities(selected, logicalSend.userId);
      if (ownsSubmittedDraft()) {
        clearComposerDraft(draftKey, { sentAttachmentIds });
        submittingSnapshotRef.current = null;
      } else if (logicalSend.userId === getCurrentUserId() && !mountedRef.current) {
        // A replacement composer can already be writing its next draft.
        dropSentAttachmentsFromDraft(
          draftKey,
          submittedPending.map((item) => item.key),
        );
      }
      return ack.message;
    };

    try {
      // A retry ships the body its first attempt stored. A Lead request keeps
      // the visible draft and its attachments, while its recipient is explicit.
      if (logicalSend.canonicalContent !== undefined) {
        return await dispatch(logicalSend.canonicalContent);
      }
      const prompt = lead?.prompt ?? text;
      const message = prepareMentionSend(
        prompt,
        prompt === text ? (submittedSnapshot.mentions ?? []) : [],
      );
      if (message.canResolve(mentionSource.sourceKnown)) {
        return await dispatch(message.encode(mentionSource.resolveShorthand));
      }
      const resolver = await refetchMentionResolver();
      if (!resolver) {
        restoreDraft();
        return;
      }
      return await dispatch(message.encode(resolver));
    } catch (error) {
      restoreDraft(error);
      throw error;
    }
  }

  async function sendWithContext(
    prompt: string,
    appendix: string,
    attempt: LogicalSend,
  ): Promise<void> {
    if (disabled) throw new Error("This conversation cannot send messages");
    if (attempt.canonicalContent === undefined) {
      const message = prepareMentionSend(prompt, []);
      const resolver = message.canResolve(mentionSource.sourceKnown)
        ? mentionSource.resolveShorthand
        : await refetchMentionResolver();
      if (!resolver) throw new Error("The mention directory is unavailable");
      attempt.canonicalContent = message.encode(resolver) + appendix;
    }
    await send.mutateAsync({ content: attempt.canonicalContent, logicalSend: attempt });
  }

  function addFiles(files: FileList | File[]): void {
    const list = Array.from(files);
    if (list.length === 0) {
      return;
    }
    const slotsLeft = MAX_ATTACHMENTS - pendingRef.current.length;
    if (slotsLeft <= 0) {
      return;
    }
    // Detach before assigning labels, so new files number from #1 rather than
    // continuing the sent message's sequence.
    detachSubmittingDraftForEdit();
    editGenerationRef.current += 1;
    for (const file of list.slice(0, slotsLeft)) {
      const key = `att-${crypto.randomUUID()}`;
      const contentType = effectiveContentType(file);
      const previewUrl = contentType.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      // The label is fixed the moment the file enters the draft, so the chip
      // is the reference the agent gets.
      const label = assignAttachmentLabel(draftKey, contentType);
      const item: PendingAttachment = {
        key,
        filename: file.name,
        size: file.size,
        contentType,
        state: "uploading",
        file,
        previewUrl,
        label,
      };
      setPendingValue((curr) => [...curr, item]);
      void startComposerDraftAttachmentUpload({
        conversationId: draftKey,
        uploadChannelId: conversationId,
        attachmentKey: key,
        file,
        previewUrl,
        label,
      });
    }
  }

  function removePending(key: string): void {
    detachSubmittingDraftForEdit();
    editGenerationRef.current += 1;
    setPendingValue((curr) => curr.filter((p) => p.key !== key));
    removeComposerDraftAttachment(draftKey, key);
  }

  return {
    abilities,
    setAbilities,
    draftKey,
    draft,
    caret,
    mentions: mentionsRef.current,
    quote,
    setQuote,
    pending,
    sending: send.isPending,
    current: () => ({
      text: draftRef.current,
      caret: caretRef.current,
      pendingCount: pendingRef.current.length,
    }),
    updateDraft,
    updateCaret,
    beginComposition: () => mentionHistory.beginComposition(draftRef.current, mentionsRef.current),
    endComposition,
    submit,
    submitLead: (agentId, prompt) => submitDraft({ agentId, prompt }),
    submitLeadAlignment: (questionId) => submitDraft(undefined, questionId),
    sendWithContext,
    addFiles,
    removePending,
  };
}

/** The attachment a send was refused for because it no longer exists (an
 *  upload left unsent long enough for the server to clean it up). */
function unavailableAttachmentId(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null;
  }
  try {
    const body = JSON.parse(error.body) as { code?: unknown; attachment_id?: unknown };
    return body.code === "attachment_outside_channel" && typeof body.attachment_id === "string"
      ? body.attachment_id
      : null;
  } catch {
    return null;
  }
}
