import { describe, expect, it } from "vitest";
import { MAX_AGENT_ENV_VARS, UpdateAgentEnvInputSchema } from "@silverhand/shared";
import {
  envDraftFromVars,
  envDraftIsDirty,
  normalizeEnvDraft,
  parseEnvPasteLine,
  validateEnvDraft,
} from "./agent-env-editor";

describe("agent-env-editor helpers", () => {
  it("drops completely blank rows when normalizing and comparing dirty state", () => {
    const saved = [{ name: "ATEAM_ACP_AUTO_COMPACT", value: "200000" }];
    const rows = [...envDraftFromVars(saved), { id: "blank-1", name: "   ", value: "" }];
    expect(normalizeEnvDraft(rows)).toEqual(saved);
    expect(envDraftIsDirty(saved, rows)).toBe(false);
    expect(envDraftIsDirty(saved, [...rows, { id: "new-1", name: "FOO", value: "bar" }])).toBe(
      true,
    );
  });

  it("validates names, duplicates, required names, NUL values, and entry caps", () => {
    const valid = validateEnvDraft([
      { id: "1", name: "ATEAM_ACP_AUTO_COMPACT", value: "800K" },
      { id: "2", name: "_EMPTY_VAL", value: "" },
    ]);
    expect(valid.ok).toBe(true);
    expect(valid.rowErrors.size).toBe(0);

    const invalid = validateEnvDraft([
      { id: "missing", name: "", value: "only-value" },
      { id: "bad", name: "1INVALID", value: "x" },
      { id: "dup1", name: "FOO", value: "1" },
      { id: "dup2", name: "FOO", value: "2" },
      { id: "nul", name: "BAR", value: "a\0b" },
    ]);
    expect(invalid.ok).toBe(false);
    expect(invalid.rowErrors.get("missing")).toBe("required");
    expect(invalid.rowErrors.get("bad")).toBe("invalid_name");
    expect(invalid.rowErrors.get("dup2")).toBe("duplicate");
    expect(invalid.rowErrors.get("nul")).toBe("invalid_value");

    const overflow = Array.from({ length: MAX_AGENT_ENV_VARS + 1 }, (_, i) => ({
      id: `r-${i}`,
      name: `VAR_${i}`,
      value: "1",
    }));
    const overflowResult = validateEnvDraft(overflow);
    expect(overflowResult.ok).toBe(false);
    expect(overflowResult.tooMany).toBe(true);
  });

  it("splits pasted NAME=VALUE single-line pairs cleanly", () => {
    expect(parseEnvPasteLine("ATEAM_ACP_AUTO_COMPACT=200000")).toEqual({
      name: "ATEAM_ACP_AUTO_COMPACT",
      value: "200000",
    });
    expect(parseEnvPasteLine("TOKEN=a=b=c")).toEqual({ name: "TOKEN", value: "a=b=c" });
    expect(parseEnvPasteLine("not-an-assignment")).toBeNull();
    expect(parseEnvPasteLine("1BAD=val")).toBeNull();
    expect(parseEnvPasteLine("A=1\nB=2")).toBeNull();
  });

  it("matches the API limit at 65536 UTF-8 bytes of compact JSON including escaped values", () => {
    const vars = Array.from({ length: 3 }, (_, i) => ({
      name: `V${i}`,
      value: "界".repeat(7000),
    }));
    vars.push({ name: "V3", value: '"\\\n' + "a".repeat(2429) });
    expect(new TextEncoder().encode(JSON.stringify(vars))).toHaveLength(65536);
    expect(UpdateAgentEnvInputSchema.safeParse({ env_vars: vars }).success).toBe(true);
    expect(validateEnvDraft(envDraftFromVars(vars)).ok).toBe(true);
    vars[3]!.value += "a";
    expect(UpdateAgentEnvInputSchema.safeParse({ env_vars: vars }).success).toBe(false);
    expect(validateEnvDraft(envDraftFromVars(vars))).toMatchObject({ ok: false, tooLarge: true });
  });
});
