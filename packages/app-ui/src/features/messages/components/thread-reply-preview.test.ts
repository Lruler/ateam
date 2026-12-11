import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  decodeMessageSeq,
  type AgentDto,
  type MessageDto,
  type ThreadReplyPreviewRow,
} from "@silverhand/shared";
import { messageThreadSummary } from "./message-thread-summary";

it("carries the message's mention directory into its inline reply preview", () => {
  const frontend = {
    id: "frontend-agent",
    name: "agent-fccf7c22-50bc-433b-a307-118ea6d575a9",
    display_name: "Fe 一生一世切图仔",
  } as AgentDto;
  const reply: ThreadReplyPreviewRow = {
    message_id: "reply-1",
    seq: decodeMessageSeq(2),
    author: {
      status: "active",
      kind: "agent",
      id: "backend-agent",
      name: "backend",
      display_name: "Be CRUD 专业户",
      avatar_url: null,
      runtime: "claude",
    },
    preview: "@agent-fccf7c22 好的，我梳理完了网关和 handler 层",
    attachment_count: 0,
    first_attachment_label: null,
  };
  const { threadPreview } = messageThreadSummary({
    message: { id: "root-1" } as MessageDto,
    alignRight: false,
    threadReplyCount: 1,
    threadReplyPreviews: [reply],
    onStartThread: () => {},
    mentions: { agentsByName: new Map([[frontend.name, frontend]]) },
  });
  const html = renderToStaticMarkup(React.createElement("div", null, threadPreview));
  expect(html).toContain("@Fe 一生一世切图仔 好的，我梳理完了网关和 handler 层");
  expect(html).toContain("Be CRUD 专业户");
  expect(html).not.toContain("@agent-fccf7c22");
});
