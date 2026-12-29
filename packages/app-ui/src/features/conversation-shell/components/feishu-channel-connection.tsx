import { useState, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import type { AgentDto } from "@ateam/shared";
import type {
  FeishuOnboardingCapability,
  FeishuOnboardingSnapshot,
  FeishuOnboardingTarget,
} from "@ateam/client";
import { AVATAR_PX } from "@/components/avatar-scale";
import { AgentAvatar, agentAvatarImage } from "@/components/agent-avatar";
import { loadAvatarBlobUrl } from "@/features/identity/avatar-blob-cache";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FormSelect } from "@/components/ui/form-select";
import { CheckIcon, ChevronRightIcon, LinkIcon, OpenExternalIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { getPlatform } from "@/platform";

type Agent = Pick<AgentDto, "id" | "name" | "display_name" | "runtime" | "avatar_url">;

async function avatarPng(agent: Agent): Promise<Uint8Array> {
  try {
    const custom = agent.avatar_url ? await loadAvatarBlobUrl(agent.avatar_url) : null;
    if (agent.avatar_url && !custom) throw Error();
    const image = new Image();
    image.src = agentAvatarImage(agent.runtime, custom);
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw Error();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    context.drawImage(
      image,
      (image.naturalWidth - side) / 2,
      (image.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      256,
      256,
    );
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw Error();
    return new Uint8Array(await png.arrayBuffer());
  } catch {
    throw new Error(t("conversationShell.feishuAvatarFailed"));
  }
}

export function FeishuChannelConnection({
  capability,
  workspaceId,
  channelId,
  agents,
  avatarUrls,
}: {
  capability: FeishuOnboardingCapability;
  /** Both null binds the Agent on its own, through its direct pair. */
  workspaceId: string | null;
  channelId: string | null;
  agents: Agent[];
  avatarUrls: Map<string, string | null>;
}) {
  const [dialog, setDialog] = useState<AbortController>();
  const [chosen, setChosen] = useState("");
  const agent = agents.length === 1 ? agents[0] : agents.find((item) => item.id === chosen);
  // Leaving channel settings closes any unapproved scan as well.
  useEffect(() => () => dialog?.abort(), [dialog]);
  if (!agents.length) return null;
  return (
    <Dialog
      open={!!dialog}
      onOpenChange={(open) => {
        if (open) setDialog(new AbortController());
        else {
          dialog?.abort();
          setDialog(undefined);
          setChosen("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="neutral" size="md" className="w-full justify-start">
          <LinkIcon className="size-4" />
          {t("conversationShell.feishuConnect")}
          <ChevronRightIcon className="ml-auto size-4 text-text-muted" />
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="max-w-[24rem]">
        <DialogHeader>
          <DialogTitle>{t("conversationShell.feishuConnect")}</DialogTitle>
        </DialogHeader>
        {!agent ? (
          <FormSelect
            aria-label={t("conversationShell.feishuChooseAgent")}
            placeholder={t("conversationShell.feishuChooseAgent")}
            value={chosen}
            onValueChange={setChosen}
            options={agents.map((item) => ({
              value: item.id,
              label: item.display_name || item.name,
            }))}
          />
        ) : (
          <>
            <div className="flex items-center gap-3">
              <AgentAvatar
                runtime={agent.runtime}
                size={AVATAR_PX["2xl"]}
                avatarObjectUrl={avatarUrls.get(agent.id)}
                alt=""
              />
              <span className="break-words text-sm font-semibold text-text-primary">
                {agent.display_name || agent.name}
              </span>
            </div>
            {dialog && (
              <ConnectionState
                key={agent.id}
                capability={capability}
                agent={agent}
                signal={dialog.signal}
                target={{ workspaceId, channelId, agentId: agent.id }}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConnectionState({
  capability,
  target,
  agent,
  signal,
}: {
  capability: FeishuOnboardingCapability;
  target: FeishuOnboardingTarget;
  agent: Agent;
  signal: AbortSignal;
}) {
  const client = useQueryClient();
  const key = ["feishu-onboarding", target.workspaceId, target.channelId, target.agentId];
  const [scan] = useState(() =>
    trackPendingScan((id) => {
      void capability.cancel({ ...target, sessionId: id }).catch(() => {});
    }),
  );
  useEffect(() => {
    const close = () => scan.close();
    signal.addEventListener("abort", close);
    if (signal.aborted) close();
    return () => signal.removeEventListener("abort", close);
  }, [scan, signal]);
  const status = useQuery({
    queryKey: key,
    queryFn: async () => scan.observe(await capability.status(target)),
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => {
      if (state.data?.status === "connected") return 12_000;
      return state.data?.status === "waiting" || state.data?.status === "connecting" ? 2500 : false;
    },
  });
  const updateSnapshot = async (next: FeishuOnboardingSnapshot | undefined) => {
    if (!next || signal.aborted) return;
    await client.cancelQueries({ queryKey: key });
    if (!signal.aborted) client.setQueryData(key, next);
  };
  const reconnect = useMutation({
    mutationFn: (enabled: boolean) => capability.setAutoReconnect({ ...target, enabled }),
    onMutate: () => client.cancelQueries({ queryKey: key }),
    onSuccess: updateSnapshot,
    onError: () => toast.error(t("conversationShell.feishuPreferenceFailed")),
  });
  const start = useMutation({
    mutationFn: async () => {
      const avatar = status.data?.hasBinding ? undefined : await avatarPng(agent);
      if (signal.aborted) return;
      return scan.observe(await capability.start({ ...target, avatarPng: avatar }));
    },
    onMutate: () => client.cancelQueries({ queryKey: key }),
    onSuccess: updateSnapshot,
  });
  if (status.isError || start.isError)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-text-secondary">
          {start.error?.message === t("conversationShell.feishuAvatarFailed")
            ? start.error.message
            : t(
                status.isError
                  ? "conversationShell.feishuStatusFailed"
                  : "conversationShell.feishuFailed",
              )}
        </p>
        <Button
          className="w-full"
          disabled={status.isFetching || start.isPending}
          onClick={() => {
            if (status.isError) void status.refetch();
            else start.mutate();
          }}
        >
          {t("common.retry")}
        </Button>
      </div>
    );
  if (!status.data)
    return (
      <p role="status" className="text-sm text-text-muted">
        {t("common.loading")}…
      </p>
    );
  return (
    <FeishuConnectionStatus
      snapshot={status.data}
      busy={start.isPending || reconnect.isPending}
      onSetAutoReconnect={(enabled) => reconnect.mutate(enabled)}
      onStart={() => start.mutate()}
      onOpen={(url) => {
        void getPlatform()
          .files.openExternal(url)
          .catch(() => toast.error(t("conversationShell.feishuOpenFailed")));
      }}
    />
  );
}

// The start or status response may first deliver the session ID after the user has closed the dialog.
export function trackPendingScan(cancel: (id: string) => void) {
  let pendingId: string | undefined;
  let cancelledId: string | undefined;
  let closed = false;
  const cancelPending = () => {
    if (pendingId && cancelledId !== pendingId) {
      cancelledId = pendingId;
      cancel(pendingId);
    }
  };
  return {
    observe(snapshot: FeishuOnboardingSnapshot) {
      pendingId =
        (!snapshot.hasBinding || snapshot.needsPrivateChatPermission) &&
        (snapshot.status === "waiting" || snapshot.status === "connecting")
          ? snapshot.sessionId
          : undefined;
      if (closed) cancelPending();
      return snapshot;
    },
    close() {
      closed = true;
      cancelPending();
    },
  };
}

export function FeishuConnectionStatus({
  snapshot,
  busy,
  onStart,
  onSetAutoReconnect,
  onOpen,
}: {
  snapshot: FeishuOnboardingSnapshot;
  busy: boolean;
  onStart: () => void;
  onSetAutoReconnect: (enabled: boolean) => void;
  onOpen: (url: string) => void;
}) {
  const { verificationUrl, groupUrl, privateChatUrl, needsPrivateChatPermission } = snapshot;
  if (snapshot.status === "waiting" && verificationUrl)
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="rounded-xl border border-border bg-white p-1">
          <QRCodeSVG
            value={verificationUrl}
            size={196}
            marginSize={4}
            level="M"
            role="img"
            title={t("conversationShell.feishuQr")}
          />
        </div>
        <p role="status" className="text-center text-sm text-text-secondary">
          {t("conversationShell.feishuScan")}
        </p>
      </div>
    );
  if (snapshot.status === "connecting")
    return (
      <p role="status" className="text-sm text-text-secondary">
        {t("conversationShell.feishuConnecting")}
      </p>
    );
  const preference =
    (snapshot.status === "connected" || snapshot.autoReconnect) && snapshot.hasBinding ? (
      <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border-subtle bg-base p-3">
        <Checkbox
          className="mt-0.5"
          checked={!!snapshot.autoReconnect}
          disabled={busy}
          onCheckedChange={onSetAutoReconnect}
          aria-label={t("conversationShell.feishuAutoReconnect")}
        />
        <span className="text-sm font-medium text-text-primary">
          {t("conversationShell.feishuAutoReconnect")}
          <span className="mt-1 block text-xs font-normal leading-relaxed text-text-secondary">
            {t("conversationShell.feishuAutoReconnectHint")}
          </span>
        </span>
      </label>
    ) : null;
  if (snapshot.status === "saved" || snapshot.status === "locked")
    return (
      <div className="space-y-3">
        <p role="status" className="text-sm leading-relaxed text-text-secondary">
          {t(
            snapshot.status === "saved"
              ? "conversationShell.feishuSaved"
              : "conversationShell.feishuLocked",
          )}
        </p>
        <Button className="w-full" disabled={busy} onClick={onStart}>
          {t(snapshot.status === "saved" ? "conversationShell.feishuRestore" : "common.retry")}
        </Button>
        {preference}
      </div>
    );
  if (snapshot.status === "connected" && groupUrl)
    return (
      <div className="space-y-3">
        <p role="status" className="flex items-center gap-2 text-sm font-medium text-text-primary">
          <CheckIcon className="size-4 text-accent" />
          {t("conversationShell.feishuConnected")}
        </p>
        {needsPrivateChatPermission && (
          <Button className="w-full" disabled={busy} onClick={onStart}>
            {t("conversationShell.feishuAuthorizePrivateChat")}
          </Button>
        )}
        {privateChatUrl && (
          <Button className="w-full" onClick={() => onOpen(privateChatUrl)}>
            {t("conversationShell.feishuOpenChat")}
            <OpenExternalIcon className="size-3.5" />
          </Button>
        )}
        <Button
          className="w-full"
          variant={privateChatUrl || needsPrivateChatPermission ? "neutral" : undefined}
          onClick={() => onOpen(groupUrl)}
        >
          {t("conversationShell.feishuOpenGroup")}
          <OpenExternalIcon className="size-3.5" />
        </Button>
        {preference}
      </div>
    );
  const idle = snapshot.status === "idle";
  return (
    <div className="space-y-3">
      {!idle && (
        <p role="status" className="text-sm text-text-secondary">
          {snapshot.status === "failed" && snapshot.hasBinding && !needsPrivateChatPermission
            ? t("conversationShell.feishuInterrupted")
            : t(
                snapshot.status === "expired"
                  ? "conversationShell.feishuExpired"
                  : needsPrivateChatPermission
                    ? "conversationShell.feishuPrivateChatFailed"
                    : "conversationShell.feishuFailed",
              )}
        </p>
      )}
      <Button className="w-full" disabled={busy} onClick={onStart}>
        {busy
          ? t("common.loading") + "…"
          : t(
              idle
                ? "conversationShell.feishuStart"
                : needsPrivateChatPermission
                  ? "conversationShell.feishuAuthorizePrivateChat"
                  : "common.retry",
            )}
      </Button>
      {preference}
      {needsPrivateChatPermission && groupUrl && (
        <Button className="w-full" variant="neutral" onClick={() => onOpen(groupUrl)}>
          {t("conversationShell.feishuOpenGroup")}
          <OpenExternalIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
