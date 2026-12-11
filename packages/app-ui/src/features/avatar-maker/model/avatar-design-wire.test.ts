import { describe, expect, it } from "vitest";
import { RuntimeKindSchema } from "@silverhand/shared";
import { agentAvatarImage } from "@/components/agent-avatar";
import {
  AVATAR_PORTRAITS,
  AVATAR_PORTRAIT_NAMES,
  NEUTRAL_AVATAR_PORTRAIT,
  RUNTIME_PORTRAITS,
} from "@/lib/agent-portraits";
import { avatarDesignField, editorStartConfig } from "./avatar-design-wire";
import { defaultPortraitAvatar, type PortraitAvatarConfig } from "./avatar-portraits";

const portrait: PortraitAvatarConfig = { kind: "portrait", character: "claude" };

describe("avatar design persistence", () => {
  it("round-trips a portrait independently of the current runtime", () => {
    const wire = JSON.parse(avatarDesignField(portrait));

    expect(wire).toEqual({ parts_version: 3, config: portrait });
    expect(editorStartConfig(wire, "codex")).toEqual(
      AVATAR_PORTRAITS.claude ? portrait : defaultPortraitAvatar("codex"),
    );
  });

  it("keeps the legacy character when reopening or saving a portrait with overlays", () => {
    const config = { ...portrait, decoration: "flower", role: "qa" };
    const legacy = { parts_version: 2, config };

    expect(editorStartConfig(legacy, "codex")).toEqual(
      AVATAR_PORTRAITS.claude ? portrait : defaultPortraitAvatar("codex"),
    );
    expect(JSON.parse(avatarDesignField(config))).toEqual({ parts_version: 3, config: portrait });
  });

  it("keeps the selected Codex portrait as GPT on any runtime after the catalog change", () => {
    expect(
      editorStartConfig(
        {
          parts_version: 2,
          config: { kind: "portrait", character: "codex" },
        },
        "claude",
      ),
    ).toEqual(
      AVATAR_PORTRAITS.gpt
        ? { kind: "portrait", character: "gpt" }
        : defaultPortraitAvatar("claude"),
    );
  });

  it("keeps a selected TRAE portrait when reopening a V2 design on another runtime", () => {
    const config = { kind: "portrait", character: "trae" };
    expect(editorStartConfig({ parts_version: 2, config }, "claude")).toEqual(
      AVATAR_PORTRAITS.trae ? config : defaultPortraitAvatar("claude"),
    );
  });

  it("starts a new portrait at the Agent's runtime when editing an old design", () => {
    const old = { parts_version: 1, config: { parts: { hair: 3 }, bg: 2 } };
    expect(editorStartConfig(old, "trae")).toEqual(defaultPortraitAvatar("trae"));
    expect(editorStartConfig(old)).toEqual(defaultPortraitAvatar());
  });

  it.each(RuntimeKindSchema.options)(
    "uses the %s CLI's matching portrait when packaged",
    (runtime) => {
      const portraitId = runtime === "codex" ? "gpt" : runtime;
      expect(RUNTIME_PORTRAITS[runtime]).toBe(portraitId);
      const source = AVATAR_PORTRAITS[portraitId];
      expect(editorStartConfig(null, runtime)).toEqual({
        kind: "portrait",
        character: source ? portraitId : null,
      });
      expect(agentAvatarImage(runtime)).toBe(source ?? NEUTRAL_AVATAR_PORTRAIT);
      expect(
        editorStartConfig(
          { parts_version: 2, config: { kind: "portrait", character: runtime } },
          "claude",
        ),
      ).toEqual(
        source ? { kind: "portrait", character: portraitId } : defaultPortraitAvatar("claude"),
      );
    },
  );

  it("gives every runtime a distinct, named portrait in the 39-character catalog", () => {
    expect(Object.keys(AVATAR_PORTRAIT_NAMES)).toHaveLength(39);
    expect(Object.keys(RUNTIME_PORTRAITS).sort()).toEqual([...RuntimeKindSchema.options].sort());
    const names = Object.values(RUNTIME_PORTRAITS);
    expect(new Set(names).size).toBe(RuntimeKindSchema.options.length);
    expect(names.every((name) => Object.hasOwn(AVATAR_PORTRAIT_NAMES, name))).toBe(true);
  });

  it("opens the selected model portrait without rematching a changed CLI", () => {
    const design = { parts_version: 3, config: { kind: "portrait", character: "deepseek" } };
    expect(editorStartConfig(design, "codex")).toEqual(
      AVATAR_PORTRAITS.deepseek ? design.config : defaultPortraitAvatar("codex"),
    );
  });

  it("prefers a saved avatar image over the runtime portrait", () => {
    expect(agentAvatarImage("trae", "blob:custom")).toBe("blob:custom");
  });

  it.each(["removed", "__proto__", "constructor"])(
    "falls back for unknown portrait %s",
    (character) => {
      const design = {
        parts_version: 2,
        config: { kind: "portrait", character },
      };

      expect(editorStartConfig(design, "gemini")).toEqual(defaultPortraitAvatar("gemini"));
    },
  );
});
