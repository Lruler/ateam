import { describe, expect, it, vi } from "vitest";
import {
  CreateAgentInputSchema,
  ParticipantNameSchema,
  RUNTIME_CATALOG,
  type CreateAgentInput,
} from "@ateam/shared";
import {
  agentAvatarContentType,
  agentCreateNameCheck,
  createAgentInputFromDraft,
  prepareAgentCreateRequest,
} from "./create-agent-dialog";
import type { NameCheck } from "@/features/identity/use-name-availability";

describe("new Agent avatar content", () => {
  it.each([
    [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), "image/png"],
    [new Uint8Array([255, 216, 255]), "image/jpeg"],
    [new TextEncoder().encode("GIF87a"), "image/gif"],
    [new TextEncoder().encode("GIF89a"), "image/gif"],
    [new TextEncoder().encode("RIFF....WEBP"), "image/webp"],
    [new TextEncoder().encode("RIFF....WAVE"), null],
    [new TextEncoder().encode("<svg></svg>"), null],
    [new Uint8Array([137, 80, 78]), null],
  ])("recognizes a supported image from its bytes rather than the filename", (bytes, type) => {
    expect(agentAvatarContentType(bytes)).toBe(type);
  });
});

async function submit(sessionScope: "conversation" | "agent"): Promise<CreateAgentInput> {
  const mutateAsync = vi.fn(async (input: CreateAgentInput) => input);
  const input = createAgentInputFromDraft({
    name: " alice ",
    runtime: "claude",
    model: "",
    hostId: "host-1",
    sessionScope,
  });
  await mutateAsync(input);
  expect(mutateAsync).toHaveBeenCalledOnce();
  return mutateAsync.mock.calls[0]![0];
}

describe("CreateAgentDialog submit contract", () => {
  it("can replay an ASCII create even after its own committed handle is reported taken", () => {
    const draft = {
      name: "alice",
      runtime: "claude" as const,
      model: null,
      hostId: "host-1",
      sessionScope: "agent" as const,
    };
    const request = prepareAgentCreateRequest(draft, null);
    const taken: NameCheck = {
      status: "taken",
      message: "taken",
      blocking: true,
      formatValid: true,
      markTouched: vi.fn(),
    };
    expect(agentCreateNameCheck(taken, draft, request)).toMatchObject({
      status: "idle",
      blocking: false,
      message: null,
    });
    expect(agentCreateNameCheck(taken, draft, null)).toBe(taken);
    expect(agentCreateNameCheck(taken, { ...draft, name: "another-agent" }, request)).toBe(taken);
    expect(agentCreateNameCheck(taken, { ...draft, model: "another-model" }, request)).toBe(taken);
  });

  it("replays an unchanged creation after a lost response, and renews an edited intent", () => {
    const draft = {
      name: "Fe 前",
      runtime: "claude" as const,
      model: null,
      hostId: "host-1",
      sessionScope: "agent" as const,
    };
    const first = prepareAgentCreateRequest(draft, null);
    expect(prepareAgentCreateRequest({ ...draft, name: "  Fe 前  " }, first)).toBe(first);
    for (const edit of [{ name: "后端助手" }, { model: "another-model" }, { hostId: "host-2" }]) {
      const changed = prepareAgentCreateRequest({ ...draft, ...edit }, first);
      expect(changed.idempotencyKey).not.toBe(first.idempotencyKey);
      expect(changed.input.name).not.toBe(first.input.name);
      expect(ParticipantNameSchema.safeParse(changed.input.name).success).toBe(true);
    }
  });

  it.each(["前端助手", "Fe 前", "FE Assistant", "2号助手"])(
    "creates %s with its display name and a stable address",
    (name) => {
      const draft = {
        name: `  ${name}  `,
        generatedHandle: "agent-generated",
        runtime: "claude" as const,
        model: null,
        hostId: "host-1",
        sessionScope: "agent" as const,
      };
      const input = createAgentInputFromDraft(draft);
      expect(input).toEqual({
        name: "agent-generated",
        display_name: name,
        runtime: "claude",
        host_id: "host-1",
        session_scope: "agent",
      });
      expect(CreateAgentInputSchema.parse(input).display_name).toBe(name);
      expect(ParticipantNameSchema.safeParse(input.name).success).toBe(true);
      expect(createAgentInputFromDraft(draft)).toEqual(input);
    },
  );

  it.each(["   ", "前".repeat(65), "前\u0000端", "前\u2028端"])(
    "refuses an invalid display name before requesting creation: %j",
    (name) => {
      expect(() =>
        createAgentInputFromDraft({
          name,
          generatedHandle: "agent-generated",
          runtime: "claude",
          model: null,
          hostId: "host-1",
          sessionScope: "agent",
        }),
      ).toThrow();
    },
  );

  it.each(RUNTIME_CATALOG.filter((entry) => entry.selectable))(
    "$kind: sends default and model IDs without UI option sentinels",
    ({ kind, modelSuggestions }) => {
      const draft = {
        name: "alice",
        runtime: kind,
        model: null,
        hostId: "host-1",
        sessionScope: "conversation" as const,
      };
      expect(createAgentInputFromDraft(draft)).toEqual({
        name: "alice",
        runtime: kind,
        host_id: "host-1",
      });
      for (const model of [...modelSuggestions, "  provider/custom-model  ", "manual"]) {
        expect(createAgentInputFromDraft({ ...draft, model }).model).toBe(model.trim());
      }
    },
  );

  it("keeps the default Conversation scope on the compatibility default", async () => {
    await expect(submit("conversation")).resolves.toEqual({
      name: "alice",
      runtime: "claude",
      host_id: "host-1",
    });
  });

  it("sends the explicit Agent scope through the real form payload builder", async () => {
    await expect(submit("agent")).resolves.toEqual({
      name: "alice",
      runtime: "claude",
      host_id: "host-1",
      session_scope: "agent",
    });
  });
});

describe("Pi create payload", () => {
  it.each(["", "  ", "provider/model-id"])("preserves the optional free-text model %j", (model) => {
    const input = createAgentInputFromDraft({
      name: " pi-agent ",
      runtime: "pi",
      model,
      hostId: "host-pi",
      sessionScope: "agent",
    });
    expect(input).toEqual({
      name: "pi-agent",
      runtime: "pi",
      host_id: "host-pi",
      session_scope: "agent",
      ...(model.trim() ? { model: model.trim() } : {}),
    });
  });
});

describe("TRAE create model payload", () => {
  it.each(["", "Seed-Evolving", "  my-custom-model  "])(
    "preserves default, selected and manual models: %j",
    (model) => {
      const input = createAgentInputFromDraft({
        name: "trae-agent",
        runtime: "trae",
        model,
        hostId: "remote-host",
        sessionScope: "conversation",
      });
      expect(input).toEqual({
        name: "trae-agent",
        runtime: "trae",
        host_id: "remote-host",
        ...(model.trim() ? { model: model.trim() } : {}),
      });
    },
  );
});

it("creates a neutral Agent even when a previous draft or request carried a role", () => {
  const draft = {
    name: "小满",
    runtime: "codex" as const,
    model: "custom-model",
    hostId: "my-computer",
    sessionScope: "agent" as const,
    generatedHandle: "my-agent",
  };
  const oldDraft = { ...draft, capability: "frontend" };
  const oldRequest = {
    input: { ...createAgentInputFromDraft(draft), template_choice: "frontend" as const },
    idempotencyKey: "old-request",
  };
  const request = prepareAgentCreateRequest(oldDraft, oldRequest);
  expect(request.input).toEqual({
    name: "my-agent",
    display_name: "小满",
    runtime: "codex",
    model: "custom-model",
    host_id: "my-computer",
    session_scope: "agent",
  });
  expect(request.idempotencyKey).not.toBe(oldRequest.idempotencyKey);
  expect(prepareAgentCreateRequest(draft, request)).toBe(request);
});
