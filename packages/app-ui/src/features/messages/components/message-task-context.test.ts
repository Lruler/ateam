import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  decodeMessageSeq,
  type DirectPairListItem,
  type MessageDto,
  type TaskDetailDto,
} from "@ateam/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { directPairsKey } from "@/features/direct-pairs/hooks";
import { clearCurrentUser, setCurrentUserId } from "@/features/session/current-user";
import { taskDetailKey } from "@/features/tasks/model/task-detail";
import { NavigationReaderContext, type Driver } from "@/navigation/provider";
import { MessageTaskContext, readSentTaskContextId } from "./message-task-context";

const message: MessageDto = {
  id: "message",
  conversation_id: "private",
  from_kind: "user",
  from_agent_id: null,
  from_user_id: "viewer",
  author: null,
  content: "Please check this",
  metadata: { task_context_id: "project-task" },
  attachments: null,
  reactions: null,
  seq: decodeMessageSeq(1),
  created_at: 1,
  thread_root_id: null,
  linked_task: null,
};

const task: TaskDetailDto = {
  id: "project-task",
  task_number: 2,
  place: {
    kind: "workspace",
    workspace_id: "project",
    conversation_id: "group",
    channel_name: "Review",
  },
  thread_root_id: null,
  status: "done",
  title: "Acceptance task",
  content: "Task body must not be copied into the private conversation.",
  assignee: { type: "agent", id: "agent", name: "Agent" },
  creator: { type: "user", id: "viewer", name: "Viewer" },
  created_at: 1,
  closed_at: 2,
  last_editor: null,
  last_edited_at: null,
  source_message_id: "source",
  nav: {
    kind: "source",
    ref: { conversation_id: "group", message_id: "source", thread_root_id: null },
  },
};

const pair: DirectPairListItem = {
  conversation_id: "private",
  read_only: false,
  unread_count: 0,
  created_at: 1,
  counterpart: { kind: "agent", status: "deleted", id: "agent" },
};

const navigation: Driver = {
  session: "task-context",
  page: "/chat/d/private",
  tab: "chat",
  canBack: false,
  backPage: null,
  keptPages: ["/chat/d/private"],
  go: () => false,
  back: () => false,
  selectTab: () => {},
  openSection: () => {},
  registerLeaveGuard: () => () => {},
};

function renderContext(pairs: DirectPairListItem[], detail?: TaskDetailDto) {
  const client = new QueryClient();
  client.setQueryData(directPairsKey, { direct_pairs: pairs });
  if (detail) client.setQueryData(taskDetailKey(task.id), detail);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        NavigationReaderContext.Provider,
        {
          value: () => ({
            driver: navigation,
            location: {
              pathname: "/chat/d/private",
              search: "",
              hash: "",
              key: "private",
              state: null,
            },
          }),
        },
        createElement(MessageTaskContext, {
          conversationId: message.conversation_id,
          taskId: task.id,
        }),
      ),
    ),
  );
}

afterEach(clearCurrentUser);

describe("private message task context", () => {
  it("accepts only server metadata on an own committed user message", () => {
    setCurrentUserId("viewer");
    expect(readSentTaskContextId(message)).toBe(task.id);
    expect(readSentTaskContextId({ ...message, pending: true })).toBeNull();
    expect(readSentTaskContextId({ ...message, from_user_id: "other" })).toBeNull();
    expect(readSentTaskContextId({ ...message, from_kind: "agent" })).toBeNull();
    expect(readSentTaskContextId({ ...message, metadata: null, content: "#task:2" })).toBeNull();
    expect(readSentTaskContextId({ ...message, metadata: { task_context_id: ".." } })).toBeNull();
    expect(
      readSentTaskContextId({ ...message, metadata: { task_context_id: { id: task.id } } }),
    ).toBeNull();
  });

  it("opens the authorised project task on its own board without showing its body", () => {
    const html = renderContext([pair], task);
    expect(html).toContain("data-message-task-context");
    expect(html).toContain('href="/tasks?project=project&amp;task=project-task"');
    expect(html).toContain(task.title);
    expect(html).not.toContain(task.content);
  });

  it("does not expose a task in a human private conversation or without an authorised detail", () => {
    expect(renderContext([pair])).toBe("");
    expect(renderContext([], task)).toBe("");
    expect(
      renderContext(
        [{ ...pair, counterpart: { kind: "human", status: "deleted", id: "other" } }],
        task,
      ),
    ).toBe("");
    expect(renderContext([pair], { ...task, id: "different-task" })).toBe("");
  });
});
