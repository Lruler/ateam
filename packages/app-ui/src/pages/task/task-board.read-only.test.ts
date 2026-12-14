import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  decodeMessageSeq,
  type ConversationMessagesDto,
  type DirectPairListItem,
  type TaskDetailDto,
} from "@ateam/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { taskContainerBaseline } from "@/features/tasks/model/task-container";
import { TaskBoard } from "./task-board";
import { TaskDetailPanel } from "@/features/tasks/components/task-detail-panel";
import { taskDetailKey } from "@/features/tasks/model/task-detail";
import { directPairsKey } from "@/features/direct-pairs/hooks";
import { threadRootKey } from "@/features/channels/message-cache-core";
import { t } from "@/lib/i18n";
import { StaticRouter } from "react-router-dom/server";
import { NavigationContext, type Driver } from "@/navigation/provider";

const navigation: Driver = {
  session: "task-test",
  go: vi.fn(() => false),
  back: () => false,
  selectTab: vi.fn(),
  openSection: vi.fn(),
  tab: "tasks",
  canBack: false,
  page: "/tasks",
  backPage: null,
  keptPages: ["/tasks"],
  registerLeaveGuard: () => () => {},
};

function renderBoard(pair: DirectPairListItem) {
  const filters = taskContainerBaseline({
    kind: "direct_pair",
    conversationId: pair.conversation_id,
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(TaskBoard, {
        directPair: pair,
        filters,
        baselineFilters: filters,
        onFiltersChange: vi.fn(),
        onOpenTask: vi.fn(),
      }),
    ),
  );
}

it("keeps the board for a deleted endpoint and only offers creation on writable pairs", () => {
  const pair: DirectPairListItem = {
    conversation_id: "pair-1",
    read_only: true,
    unread_count: 0,
    created_at: 1,
    counterpart: { kind: "human", status: "deleted", id: "peer" },
  };
  const history = renderBoard(pair);
  expect(history).toContain("data-tasks-board");
  expect(history).not.toContain("data-task-create");

  const active = renderBoard({
    ...pair,
    read_only: false,
    counterpart: {
      kind: "human",
      status: "active",
      id: "peer",
      name: "Peer",
      display_name: "Peer",
      avatar_url: null,
      runtime: null,
    },
  });
  expect(active).toContain("data-task-create");
});

const sourceTask: TaskDetailDto = {
  id: "pair-task",
  task_number: 1,
  place: { kind: "direct_pair", conversation_id: "pair-1", pair_key: "pair:key" },
  thread_root_id: null,
  status: "todo",
  title: "Historical task",
  content: "Keep the task record",
  assignee: { type: "user", id: "me", name: "Me" },
  creator: { type: "user", id: "me", name: "Me" },
  created_at: 1,
  closed_at: null,
  last_editor: null,
  last_edited_at: null,
  source_message_id: "source",
  nav: {
    kind: "source",
    ref: { conversation_id: "pair-1", message_id: "source", thread_root_id: null },
  },
};

function renderDetail(task: TaskDetailDto, pair?: DirectPairListItem, replyCount?: number) {
  const client = new QueryClient();
  if (pair) {
    client.setQueryData(directPairsKey, { direct_pairs: [pair] });
  }
  if (task.nav.kind === "source" && replyCount !== undefined) {
    const { conversation_id, message_id } = task.nav.ref;
    client.setQueryData<ConversationMessagesDto>(threadRootKey(conversation_id, message_id), {
      messages: [
        {
          id: message_id,
          conversation_id,
          from_kind: "user",
          from_agent_id: null,
          from_user_id: "me",
          author: null,
          content: "Source message",
          metadata: null,
          attachments: null,
          reactions: null,
          seq: decodeMessageSeq(1),
          created_at: 1,
          thread_root_id: null,
          linked_task: null,
        },
      ],
      reply_counts_by_root: { [message_id]: replyCount },
      has_more_before: false,
      has_more_after: false,
      stream_head_seq: decodeMessageSeq(1),
    });
  }
  client.setQueryData(taskDetailKey(task.id), task);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        StaticRouter,
        { location: "/tasks" },
        createElement(
          NavigationContext.Provider,
          { value: navigation },
          createElement(TaskDetailPanel, {
            taskId: task.id,
            directConversationId: pair?.conversation_id,
            onEditingChange: vi.fn(),
            onJump: vi.fn(),
          }),
        ),
      ),
    ),
  );
}

it("keeps historical private task details and their source without exposing mutations", () => {
  const pair: DirectPairListItem = {
    conversation_id: "pair-1",
    read_only: true,
    unread_count: 0,
    created_at: 1,
    counterpart: { kind: "human", status: "deleted", id: "peer" },
  };

  const history = renderDetail(sourceTask, pair, 0);
  expect(history).toContain(sourceTask.title);
  expect(history).toContain(sourceTask.content);
  expect(history).toContain("data-task-view-jump");
  expect(history).toContain("data-task-source-menu");
  expect(history).toContain("data-task-detail-files");
  expect(history).toContain(t("taskPage.executionProgress"));
  expect(history).not.toContain(`aria-label="${t("tasks.editTitle")}"`);
  expect(history).not.toContain(`aria-label="${t("tasks.editDescription")}"`);
  expect(history).not.toContain(`aria-label="${t("tasks.clearAssignee")}"`);
  expect(history).not.toContain(t("tasks.changeStatusCurrent", { status: t("tasks.badge.todo") }));

  const writable = renderDetail(sourceTask, {
    ...pair,
    read_only: false,
    counterpart: {
      kind: "human",
      status: "active",
      id: "peer",
      name: "Peer",
      display_name: "Peer",
      avatar_url: null,
      runtime: null,
    },
  });
  expect(writable).toContain(`aria-label="${t("tasks.editTitle")}"`);
  expect(writable).toContain(`aria-label="${t("tasks.editDescription")}"`);
  expect(writable).toContain(`aria-label="${t("tasks.clearAssignee")}"`);
  expect(writable).toContain(t("tasks.changeStatusCurrent", { status: t("tasks.badge.todo") }));
});

it("offers direct access to a discussion for a task sourced from a group root or reply", () => {
  const task: TaskDetailDto = {
    ...sourceTask,
    place: {
      kind: "workspace",
      workspace_id: "workspace",
      conversation_id: "group",
      channel_name: "Release review",
    },
    nav: {
      kind: "source",
      ref: { conversation_id: "group", message_id: "source", thread_root_id: null },
    },
  };
  const beforeThreadLookup = renderDetail(task);
  expect(beforeThreadLookup).toContain("data-task-source-menu");
  expect(beforeThreadLookup).not.toContain("data-task-view-jump");
  expect(beforeThreadLookup).not.toContain("data-task-open-thread");

  const rootWithReplies = renderDetail(task, undefined, 2);
  expect(rootWithReplies).toContain("Release review");
  expect(rootWithReplies).toContain("data-task-open-thread");
  expect(rootWithReplies).toContain("data-task-source-menu");
  expect(rootWithReplies).not.toContain("data-task-view-jump");
  expect(rootWithReplies.indexOf(sourceTask.content)).toBeLessThan(
    rootWithReplies.indexOf(t("taskPage.executionProgress")),
  );

  const reply = renderDetail({
    ...task,
    nav: {
      kind: "source",
      ref: { conversation_id: "group", message_id: "reply", thread_root_id: "source" },
    },
  });
  expect(reply).toContain("data-task-open-thread");
  expect(reply).toContain("data-task-source-menu");

  const crossConversationReply = renderDetail({
    ...task,
    nav: {
      kind: "source",
      ref: { conversation_id: "another-group", message_id: "reply", thread_root_id: "source" },
    },
  });
  expect(crossConversationReply).toContain("data-task-view-jump");
  expect(crossConversationReply).not.toContain("data-task-open-thread");

  const rootWithoutReplies = renderDetail(task, undefined, 0);
  expect(rootWithoutReplies).toContain("data-task-view-jump");
  expect(rootWithoutReplies).toContain("data-task-source-menu");
  expect(rootWithoutReplies).not.toContain("data-task-open-thread");

  const createdEvent = renderDetail({
    ...task,
    source_message_id: null,
    nav: {
      kind: "created_event",
      ref: { conversation_id: "group", message_id: "event", thread_root_id: "source" },
    },
  });
  expect(createdEvent).toContain("data-task-view-jump");
  expect(createdEvent).toContain(t("tasks.viewInConversation"));
  expect(createdEvent).not.toContain("data-task-open-thread");

  const withoutSource = renderDetail({ ...task, nav: { kind: "unavailable" } });
  expect(withoutSource).toContain("data-task-open-conversation");
  expect(withoutSource).not.toContain("data-task-source-menu");
  expect(withoutSource).not.toContain("data-task-view-jump");
});
