import { useState } from "react";
import { ChannelIcon } from "@/components/channel-icon";
import { Button } from "@/components/ui/button";
import { ChevronRightIcon, PlusIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { useNav } from "@/router";
import { CreateChannelDialog } from "./create-channel-dialog";
import { useArchivedChannelsForWorkspace, useChannelsForWorkspace } from "./hooks";
import { workspaceCapabilities } from "./workspace-capabilities";

export function ProjectChannels({
  workspaceId,
  canCreate,
}: {
  workspaceId: string;
  canCreate: boolean;
}) {
  const nav = useNav();
  const [creating, setCreating] = useState(false);
  // Mounted only after the project is resolved. These are the same viewer-scoped
  // directories as Chats, including discoverable public and joined archived channels.
  const active = useChannelsForWorkspace(workspaceId, true);
  const archived = useArchivedChannelsForWorkspace(workspaceId, true);
  const current = active.isSuccess ? active.data : [];
  const history = archived.isSuccess ? archived.data : [];
  const currentIds = new Set(current.map((c) => c.id));
  const rows = [...current, ...history.filter((c) => !currentIds.has(c.id))];
  const open = (channelId: string) => nav.toChannel(workspaceId, channelId);

  return (
    <section className="project-card" aria-label={t("projects.channels")}>
      <div className="project-card-head">
        <h2>{t("projects.channels")}</h2>
        {canCreate && (
          <Button size="sm" variant="ghost" onClick={() => setCreating(true)}>
            <PlusIcon className="size-3.5" aria-hidden />
            {t("workspaces.newChannel")}
          </Button>
        )}
      </div>
      {rows.length > 0 ? (
        <ul className="project-channel-list">
          {rows.map((channel) => {
            const visibility =
              channel.visibility === "public" ? t("workspaces.public") : t("workspaces.private");
            return (
              <li key={channel.id}>
                <button type="button" className="focus-outline" onClick={() => open(channel.id)}>
                  <span title={visibility}>
                    <ChannelIcon variant="sticker" visibility={channel.visibility} />
                    <span className="sr-only">{visibility}</span>
                  </span>
                  <span className="min-w-0 flex-1 truncate text-start" title={channel.title}>
                    {channel.title}
                  </span>
                  {channel.archived_at != null ? (
                    <small>{t("common.archived")}</small>
                  ) : channel.is_member === false ? (
                    <small>{t("projects.notJoined")}</small>
                  ) : null}
                  <ChevronRightIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : active.isSuccess && archived.isSuccess ? (
        <p className="project-muted">{t("chat.noChannels")}</p>
      ) : null}
      {!rows.length && (active.isPending || archived.isPending) && (
        <p role="status" className="project-muted">
          {t("chat.loadingChannels")}
        </p>
      )}
      {(active.isError || archived.isError) && (
        <div role="alert" className="flex items-center gap-2 project-muted">
          {active.isError ? t("projects.channelsFailed") : t("projects.archivedChannelsFailed")}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (active.isError) void active.refetch();
              if (archived.isError) void archived.refetch();
            }}
          >
            {t("projects.retry")}
          </Button>
        </div>
      )}
      {canCreate && creating && (
        <CreateChannelDialog
          open
          onOpenChange={setCreating}
          workspaceId={workspaceId}
          capabilities={workspaceCapabilities({ owner_agent_id: null })}
          onCreated={open}
        />
      )}
    </section>
  );
}
