import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { channelGateFor } from "@/features/channels/membership";
import { inheritedPaneCapabilities } from "@/features/conversations/pane-mode";
import { selectSecondaryViewInputs } from "@/features/conversation-shell/model/secondary-pane";
import type { ConversationPaneDescriptor } from "@/features/conversations/pane-descriptor";
import type {
  PaneContentRoute,
  PaneContentRead,
  PaneContentState,
  PaneContentCommands,
} from "./pane-content-inputs";
import type { SecondaryPaneModel } from "./pane-render-models";
import { buildConversationPanes, resolveSecondaryPane } from "./build-conversation-panes";

const descriptor: ConversationPaneDescriptor = {
  id: "foreign",
  title: "Foreign",
  workspace_id: "other-workspace",
  placement_kind: "workspace",
  roster_policy: "open",
  closed_at: null,
  archived_at: null,
  is_member: true,
};
let route: PaneContentRoute;
let read: PaneContentRead;
let state: PaneContentState;
let commands: PaneContentCommands;
const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  route = {
    workspaceId: "w",
    channelId: "c",
    directDraftTarget: null,
    threadRootId: null,
    fullscreen: false,
    agentPanelId: null,
    humanPanelId: null,
  };
  read = {
    workspaceNameById: (id) => id,
    directPair: null,
    directPairLoadFailed: false,
    directPairNotFound: false,
    selectedChannel: null,
    parentMembership: { membership: "unknown", gate: channelGateFor("unknown") },
    parentChannelResolving: false,
    conversationRefsById: new Map(),
    selectedChannelDescriptor: null,
    primaryPaneDescriptor: null,
    primaryPaneCapabilities: inheritedPaneCapabilities(null),
    primaryPaneHasChannelNamespace: false,
    primaryThreadComposerDirectory: { kind: "withheld" },
  };
  state = {
    secondaryDescriptor: null,
    taskPaneId: null,
    paneAttachmentRequest: null,
    secondaryViewInputs: selectSecondaryViewInputs({
      secondary: null,
      primaryHasChannelNamespace: false,
      primaryWorkspaceId: "w",
    }),
    secondaryConversationDescriptor: null,
    parentJumpTarget: null,
    secondaryJumpTarget: null,
    secondaryJumpPrimePending: false,
    threadJumpMessageId: null,
    parentJumpPrimePending: false,
    threadJumpPhase: null,
  };
  commands = {
    departPrimaryPane: vi.fn(),
    requestJump: vi.fn(() => {
      calls.push("prime");
    }),
    handleOpenAdvancedSearch: vi.fn(),
    openTaskInPane: vi.fn(),
    setTaskPaneEditing: vi.fn(),
    requestCloseTaskPane: vi.fn(),
    setPaneAttachmentRequest: vi.fn(),
    handleOpenChannelByName: vi.fn(),
    handleJumpToMessage: vi.fn(() => true),
    closeSecondary: vi.fn(),
    handleMessageAgent: vi.fn(),
    handleDraftOpenedPair: vi.fn(),
    handleJumped: vi.fn(),
    handleOpenThreadFromChannel: vi.fn(),
    openSide: vi.fn(),
    closeAgentPanel: vi.fn(),
    closeHumanPanel: vi.fn(),
    closeThread: vi.fn(() => {
      calls.push("close");
    }),
  };
});

const secondary = () => resolveSecondaryPane(route, read, state, commands);
function resolveSide() {
  state.secondaryDescriptor = {
    source: "side",
    status: "resolved",
    id: descriptor.id,
    descriptor,
    hasChannelNamespace: true,
  };
  state.secondaryViewInputs = selectSecondaryViewInputs({
    secondary: state.secondaryDescriptor,
    primaryHasChannelNamespace: false,
    primaryWorkspaceId: "w",
  });
  state.secondaryConversationDescriptor = descriptor;
}

describe("single secondary priority resolver", () => {
  it("selects each overlay in order without invoking any command during construction", () => {
    route.agentPanelId = "a";
    route.threadRootId = "root";
    state.taskPaneId = "task";
    resolveSide();
    expect(secondary().kind).toBe("agent");
    route.agentPanelId = null;
    expect(secondary().kind).toBe("task");
    state.taskPaneId = null;
    expect(secondary().kind).toBe("conversation");
    state.secondaryDescriptor = null;
    expect(secondary().kind).toBe("thread");
    route.threadRootId = null;
    expect(secondary()).toEqual({ kind: "none" });
    for (const command of Object.values(commands)) {
      expect(command).not.toHaveBeenCalled();
    }
  });
  it.each(["loading", "unauthorized", "not_found", "unresolved"] as const)(
    "keeps an unresolved %s side above the thread",
    (status) => {
      route.threadRootId = "root";
      state.secondaryDescriptor = { source: "side", status, id: "side-id" };
      const model = secondary();
      expect(model).toMatchObject({
        kind: "conversation",
        status: "unresolved",
        props: { conversationId: "side-id", status },
      });
      if (model.kind !== "conversation" || model.status !== "unresolved") {
        throw new Error("Expected unresolved side");
      }
      model.props.onClose();
      expect(commands.closeSecondary).toHaveBeenCalledTimes(1);
    },
  );
  it("requires a conversation for the task and thread panes", () => {
    route.channelId = null;
    route.threadRootId = "root";
    state.taskPaneId = "task";
    expect(secondary().kind).toBe("none");
    route.agentPanelId = "a";
    expect(secondary()).toMatchObject({
      kind: "agent",
      props: { agentId: "a", contextConversationId: null },
    });
  });
});

describe("branch-specific data and commands", () => {
  it("isolates draft identity and preserves the conversation loading state and thread action", () => {
    route.directDraftTarget = { kind: "agent", id: "agent" };
    let model = buildConversationPanes(route, read, state, commands).primary;
    expect(model).toEqual({
      kind: "draft",
      props: { target: { kind: "agent", id: "agent" }, onOpenPair: commands.handleDraftOpenedPair },
    });
    route.directDraftTarget = null;
    read.directPairNotFound = true;
    read.directPairLoadFailed = true;
    read.parentChannelResolving = true;
    model = buildConversationPanes(route, read, state, commands).primary;
    if (model.kind !== "conversation") {
      throw new Error("Expected conversation");
    }
    expect(model.props).toMatchObject({ resolving: true, loadFailed: true, notFound: true });
    read.primaryPaneDescriptor = descriptor;
    const ready = buildConversationPanes(route, read, state, commands).primary;
    if (ready.kind !== "conversation") {
      throw new Error("Expected conversation");
    }
    expect(ready.props.conversation).toBe(descriptor);
    ready.props.onOpenThread?.("root", "first-unread-reply");
    expect(commands.handleOpenThreadFromChannel).toHaveBeenCalledExactlyOnceWith(
      "root",
      "first-unread-reply",
    );
  });
  it("gives a foreign side its own descriptor and workspace", () => {
    resolveSide();
    const model = secondary();
    if (model.kind !== "conversation" || model.status !== "resolved") {
      throw new Error("Expected resolved side");
    }
    expect(model.props.conversation).toBe(descriptor);
    expect(model.props.workspaceName).toBe("other-workspace");
    expect(model.props).not.toHaveProperty("nav");
  });
  it("keeps DM thread coordinates, inherited permissions and prime-before-close ordering", () => {
    route.workspaceId = null;
    route.channelId = "dm";
    route.threadRootId = "root";
    route.fullscreen = true;
    state.threadJumpMessageId = "reply";
    state.threadJumpPhase = "committed";
    const model = secondary();
    if (model.kind !== "thread") {
      throw new Error("Expected thread");
    }
    expect(model.capabilities).toBe(read.primaryPaneCapabilities);
    expect(model.props.gate).toBe(read.parentMembership.gate);
    expect(model.props.directory).toBe(read.primaryThreadComposerDirectory);
    expect(model.props).toMatchObject({
      channelId: "dm",
      workspaceId: null,
      rootMessageId: "root",
      fullscreen: true,
      jumpMessageId: "reply",
      jumpPhase: "committed",
    });
    model.props.onViewInChannel?.();
    expect(commands.requestJump).toHaveBeenCalledExactlyOnceWith({
      workspaceId: undefined,
      channelId: "dm",
      messageId: "root",
    });
    expect(calls).toEqual(["prime", "close"]);
    const attachment = {
      id: "a",
      filename: "a.md",
      size: 1,
      content_type: "text/markdown",
      created_at: 0,
      channel_id: "c",
      source_conversation_id: null,
      storage: "local" as const,
      content_revision: 1,
      created_by_kind: "user" as const,
      created_by_id: "u",
    };
    model.props.onOpenAttachment?.(attachment);
    expect(commands.setPaneAttachmentRequest).toHaveBeenCalledExactlyOnceWith({
      conversationId: "dm",
      attachment,
    });
  });
  it("routes task closing through the editing guard", () => {
    state.taskPaneId = "task";
    const task = secondary();
    if (task.kind !== "task") {
      throw new Error("Expected task");
    }
    expect(task.props.onClose).toBe(commands.requestCloseTaskPane);
    task.props.onEditingChange?.(true);
    expect(commands.setTaskPaneEditing).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("does not expose unrelated pane fields through the branch contract", () => {
    type Task = Extract<SecondaryPaneModel, { kind: "task" }>;
    type Thread = Extract<SecondaryPaneModel, { kind: "thread" }>;
    expectTypeOf<Task["props"]>().not.toHaveProperty("channelId");
    expectTypeOf<Task["props"]>().not.toHaveProperty("onMessageAgent");
    expectTypeOf<Thread["props"]>().not.toHaveProperty("taskId");
    expectTypeOf<Thread["props"]>().not.toHaveProperty("nav");
  });
});

describe("human profile pane", () => {
  it("keeps the exact subject and closes only the profile overlay", () => {
    route.humanPanelId = "other-human";
    route.threadRootId = "thread-root";
    const model = secondary();

    expect(model.kind).toBe("human");
    if (model.kind !== "human") {
      throw new Error("Expected human pane");
    }

    expect(model.props.userId).toBe("other-human");
    model.props.onClose?.();
    expect(commands.closeHumanPanel).toHaveBeenCalledTimes(1);
    expect(commands.closeThread).not.toHaveBeenCalled();
  });
});

it("binds settings to the explicit channel and clears them on ordinary navigation", () => {
  route.channelSettingsId = "foreign";
  route.threadRootId = "root";
  expect(secondary()).toEqual({
    kind: "settings",
    channelId: "foreign",
    onDepartChannel: commands.departPrimaryPane,
  });
  route.channelId = "next";
  route.channelSettingsId = null;
  route.threadRootId = null;
  expect(secondary()).toEqual({ kind: "none" });
});
