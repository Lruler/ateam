import { describe, expect, it } from "vitest";
import type { AgentDto, UserDto } from "@ateam/shared";
import { normalizeThreadPreviewExcerpt } from "@ateam/shared";
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";
import { messagePreviewText } from "./message-preview-text";

const backend = {
  id: "backend-agent",
  name: "agent-d50e8515-e05f-4a80-95a8-48fb5f6b70a6",
  display_name: "Be CRUD 专业户",
} as AgentDto;
const human = { id: "user-1", name: "shiki", display_name: "学长" } as UserDto;
const directory = {
  agentsByName: new Map([[backend.name, backend]]),
  humansByName: new Map([[human.name, human]]),
};

describe("messagePreviewText", () => {
  it("preserves compacted and truncated code excerpts instead of rendering them blank", () => {
    const reply =
      "```ts\nconst recipient = '@agent-d50e8515';\n" + "const value = 123;\n".repeat(20) + "```";
    const excerpt = normalizeThreadPreviewExcerpt(reply);
    expect(excerpt).toHaveLength(160);
    expect(messagePreviewText(excerpt, directory)).toBe(plainTextFromMarkdown(excerpt));
    expect(messagePreviewText(excerpt, directory)).toContain("const recipient");
  });

  it("keeps existing formatting for excerpts without mentions and retains task status", () => {
    const checklist = "- [x] **completed**";
    expect(messagePreviewText(checklist, directory)).toBe(plainTextFromMarkdown(checklist));
    expect(messagePreviewText("- [x] @agent-d50e8515 已确认", directory)).toBe(
      "[x] @Be CRUD 专业户 已确认",
    );
  });

  it("uses the same names for short aliases and canonical references", () => {
    expect(messagePreviewText("@agent-d50e8515 已确认", directory)).toBe("@Be CRUD 专业户 已确认");
    expect(messagePreviewText(`<ateam://agent/${backend.name}> 已确认`, directory)).toBe(
      "@Be CRUD 专业户 已确认",
    );
    expect(messagePreviewText("<ateam://human/shiki> 已确认", directory)).toBe("@学长 已确认");
    expect(messagePreviewText("<silverhand://human/shiki> 已确认", directory)).toBe("@学长 已确认");
  });

  it("resolves quoted and escaped aliases as the body does", () => {
    expect(messagePreviewText("> @agent-d50e8515 请确认", directory)).toBe(
      "@Be CRUD 专业户 请确认",
    );
    expect(messagePreviewText("\\@agent-d50e8515 请确认", directory)).toBe(
      "@Be CRUD 专业户 请确认",
    );
  });

  it("leaves code, email addresses, and link labels literal", () => {
    const code = `<ateam://agent/${backend.name}>`;
    expect(messagePreviewText(`\`@agent-d50e8515\` \`${code}\``, directory)).toBe(
      `@agent-d50e8515 ${code}`,
    );
    expect(
      messagePreviewText("me@agent-d50e8515.com [@agent-d50e8515](https://example.com)", directory),
    ).toBe("me@agent-d50e8515.com @agent-d50e8515");
  });

  it("emits names literally instead of interpreting their Markdown or reference syntax", () => {
    const named = {
      ...backend,
      display_name: "QA__Bot **test** `literal` <ateam://human/shiki>",
    };
    const names = { ...directory, agentsByName: new Map([[named.name, named]]) };
    expect(messagePreviewText("**@agent-d50e8515** 已确认", names)).toBe(
      `@${named.display_name} 已确认`,
    );
    expect(messagePreviewText(`<ateam://agent/${named.name}> 已确认`, names)).toBe(
      `@${named.display_name} 已确认`,
    );
  });

  it("does not expand ambiguous short handles, custom handle prefixes, or canonical prefixes", () => {
    const other = {
      ...backend,
      id: "other-agent",
      name: "agent-d50e8515-aaaa-4a80-95a8-48fb5f6b70a6",
    };
    expect(
      messagePreviewText("@agent-d50e8515", {
        agentsByName: new Map([
          [backend.name, backend],
          [other.name, other],
        ]),
      }),
    ).toBe("@agent-d50e8515");
    const custom = { ...backend, name: "agent-d50e8515-helper" };
    expect(
      messagePreviewText("@agent-d50e8515", {
        agentsByName: new Map([[custom.name, custom]]),
      }),
    ).toBe("@agent-d50e8515");
    expect(messagePreviewText("<ateam://agent/agent-d50e8515>", directory)).toBe("@agent-d50e8515");
    expect(messagePreviewText(`<ateam://human/${backend.name}>`, directory)).toBe(
      `@${backend.name}`,
    );
  });
});
