import { useRef, useState } from "react";
import { useQuery, useInfiniteQuery } from "@tanstack/react-query";
import { apiPaths, ProjectSummarySchema } from "@ateam/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useNav } from "@/router";
import { useLocalPreview } from "../local-preview/local-preview-context";
import { getCurrentUserId } from "../session/current-user";
import { useSendMessage } from "../channels/send-message";
import { createLogicalSend } from "../channels/logical-send";
import { copy, deliveryUrl } from "./delivery-model";
import type { ProjectDeliveries } from "./delivery-types";

// Intentionally accepts no source message, file, quote or conversation ID.
// Only the text authored in this dialog can cross into the target conversation.
export function PrivateProjectDialog({ close }: { close: () => void }) {
  const [viewer] = useState(getCurrentUserId);
  const local = useLocalPreview(),
    nav = useNav();
  const [project, setProject] = useState(""),
    [target, setTarget] = useState("");
  const [text, write] = useState("");
  const [preview, stage] = useState<{
    id: string;
    room: string;
    root: string;
    title: string;
    body: string;
    logical: ReturnType<typeof createLogicalSend>;
  }>();
  const projects = useQuery({
    queryKey: ["workspaces", "projects"],
    queryFn: async ({ signal }) =>
      ProjectSummarySchema.array().parse(await api(apiPaths.projects, { signal })),
  });
  const choices = projects.data?.filter((p) => p.archived_at == null) ?? [];
  const current = choices.find((p) => p.id === project);
  const list = useInfiniteQuery({
    queryKey: ["workspaces", project, "deliveries", "list"],
    enabled: !!current,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      api<ProjectDeliveries>(
        "/api/projects/" +
          encodeURIComponent(project) +
          "/deliveries?" +
          new URLSearchParams({ limit: "30", ...(pageParam && { cursor: pageParam }) }),
        { signal },
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
  });
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  const selected = rows.find((d) => d.id === target);
  const root = selected?.thread_root_id ?? selected?.source_message_id;
  const room = selected?.channel_id ?? null;
  const send = useSendMessage(room, root);
  const busy = useRef(false);
  const title = selected
    ? "#" + selected.channel_title + " · #" + selected.number + " " + selected.title
    : "";
  const valid =
    !!current &&
    !!room &&
    !!root &&
    !!text.trim() &&
    viewer === getCurrentUserId() &&
    !list.isError &&
    !projects.isError;
  function prepare() {
    if (valid && room && root)
      stage({
        id: target,
        room,
        root,
        title,
        body: text.trim(),
        logical: createLogicalSend(room, root),
      });
  }
  async function publish() {
    if (
      busy.current ||
      !preview ||
      !valid ||
      target !== preview.id ||
      preview.room !== room ||
      preview.root !== root ||
      title !== preview.title
    )
      return;
    busy.current = true;
    try {
      await send.mutateAsync({ content: preview.body, logicalSend: preview.logical });
      if (viewer === getCurrentUserId()) {
        close();
        nav.go(deliveryUrl(project, { change: target }));
      }
    } catch {
      /* Keep the same logical send on uncertain acknowledgement. */
    } finally {
      busy.current = false;
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !send.isPending) close();
      }}
    >
      <DialogContent aria-describedby={undefined} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{copy("关联项目", "Project context")}</DialogTitle>
        </DialogHeader>
        <div className="grid min-w-0 gap-3 text-sm">
          {preview ? (
            <>
              <strong>
                {current?.name} · {preview.title}
              </strong>
              <p className="max-h-64 overflow-auto whitespace-pre-wrap break-words">
                {preview.body}
              </p>
              <p className="text-xs text-text-secondary">
                {copy(
                  "仅将以上摘要发送到该话题，群内成员可见。",
                  "Only this summary will be sent to the group thread.",
                )}
              </p>
              {(send.isError || !valid || title !== preview.title) && (
                <p role="alert">
                  {copy("请核对群聊、变更和发送权限", "Check the destination and access")}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={send.isPending}
                  onClick={() => {
                    stage(undefined);
                    send.reset();
                  }}
                >
                  {copy("返回编辑", "Edit")}
                </Button>
                <Button
                  variant="primary"
                  disabled={!valid || send.isPending || title !== preview.title}
                  onClick={() => void publish()}
                >
                  {copy("发送摘要到群聊", "Post summary")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <select
                aria-label={copy("项目", "Project")}
                className="rounded-md border border-border-subtle p-2"
                value={project}
                onChange={(e) => {
                  setProject(e.target.value);
                  setTarget("");
                }}
              >
                <option value="">{copy("选择项目", "Choose project")}</option>
                {choices.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {current && local?.workbench && (
                <Button
                  variant="outline"
                  onClick={() => {
                    local.setProject(project);
                    close();
                    local.showTab("files");
                  }}
                >
                  {copy("仅在本机打开项目文件", "Open project files locally")}
                </Button>
              )}
              {current && (
                <>
                  <select
                    aria-label={copy("目标变更", "Destination")}
                    className="min-w-0 rounded-md border border-border-subtle p-2"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value="">{copy("选择要补充的变更", "Select a change")}</option>
                    {rows.map((d) => (
                      <option
                        key={d.id}
                        value={d.id}
                        disabled={!d.thread_root_id && !d.source_message_id}
                      >
                        #{d.channel_title} · #{d.number} {d.title}
                      </option>
                    ))}
                  </select>
                  {list.hasNextPage && (
                    <button onClick={() => void list.fetchNextPage()}>
                      {copy("更早变更", "Older changes")}
                    </button>
                  )}
                  <textarea
                    aria-label={copy("共享摘要", "Summary")}
                    maxLength={2000}
                    rows={5}
                    className="rounded-md border border-border-subtle p-2"
                    value={text}
                    onChange={(e) => write(e.target.value)}
                    placeholder={copy(
                      "手写共享摘要，不会附带私聊原文、附件或备注",
                      "Write a summary. Private messages and attachments stay here.",
                    )}
                  />
                  <Button disabled={!valid} onClick={prepare} variant="primary">
                    {copy("预览摘要", "Preview summary")}
                  </Button>
                </>
              )}
              {(list.isError || projects.isError) && (
                <p role="alert">{copy("加载失败", "Could not load")}</p>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
