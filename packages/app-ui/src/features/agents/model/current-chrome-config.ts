import { apiPaths, parseMcpConfig, setCurrentChromeMcpEnabled } from "@silverhand/shared";
import { api } from "@/lib/api";

export class CurrentChromeConfigError extends Error {
  readonly code = "unconfirmed";

  constructor() {
    super("The saved browser configuration could not be confirmed.");
    this.name = "CurrentChromeConfigError";
  }
}

function canonicalConfig(raw: string | null): string | null {
  const parsed = parseMcpConfig(raw ?? "");
  if (!parsed.ok) return null;
  return JSON.stringify(parsed.config, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, record[key]]),
      );
    }
    return value;
  });
}

/** Read the host again before merging; the pane's cached snapshot is never a write base. */
export async function updateCurrentChromeConfig(
  agentId: string,
  enabled: boolean,
): Promise<string> {
  const path = apiPaths.agentProfileMcp(agentId);
  const current = await api<{ raw: string | null }>(path);
  const next = setCurrentChromeMcpEnabled(current.raw, enabled);
  await api<{ ok: true; bytes_written: number }>(path, { method: "POST", body: next });
  const confirmed = await api<{ raw: string | null }>(path);
  if (canonicalConfig(confirmed.raw) !== canonicalConfig(next) || confirmed.raw === null) {
    throw new CurrentChromeConfigError();
  }
  return confirmed.raw;
}
