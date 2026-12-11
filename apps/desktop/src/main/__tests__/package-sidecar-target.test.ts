import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sourceScript = fileURLToPath(new URL("../../../../../scripts/package.sh", import.meta.url));
let fixture: string;
let packageScript: string;

// Exercise production validation without ever running an exporter or signing tool.
// If a bad argument passes the boundary this sentinel fails immediately.
beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), "ateam-package-arguments-"));
  const scripts = join(fixture, "scripts");
  mkdirSync(scripts);
  packageScript = join(scripts, "package.sh");
  copyFileSync(sourceScript, packageScript);
  writeFileSync(join(scripts, "export-community.py"), "");
  writeFileSync(
    join(scripts, "build-community.sh"),
    "#!/bin/sh\necho 'unexpected build after invalid arguments' >&2\nexit 86\n",
    { mode: 0o755 },
  );
});
afterAll(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
});

// Artifact identity/signature and module graph are checked by the executable
// package.sh release gate, for both profiles (see docs/testing.md).
describe("release package CLI admission, before any build", () => {
  it.each(["../release", "/tmp", ".", ""])("rejects unsafe output name %j", (name) => {
    const result = spawnSync("bash", [packageScript, "--output-dir", name], { encoding: "utf8" });
    expect(result.status, result.stdout).toBe(2);
    expect(result.stderr).toContain("simple directory name");
  });

  it("rejects a remote address for the default local package", () => {
    const result = spawnSync("bash", [packageScript, "--server-url", "https://example.invalid"], {
      encoding: "utf8",
    });
    expect(result.status, result.stdout).toBe(2);
    expect(result.stderr).toContain("--server-url requires --remote-only");
  });

  it.each([
    [],
    ["--server-url", "http://localhost:18080"],
    ["--server-url", "https://example.com/path"],
    ["--server-url", "https://example.com/?query=1"],
    ["--server-url", "http://example.com"],
  ])("refuses invalid remote-only destination %j", (...args) => {
    const result = spawnSync("bash", [packageScript, "--remote-only", ...args], {
      encoding: "utf8",
      env: { ...process.env, SILVERHAND_ALLOW_INSECURE_REMOTE: "0" },
    });
    expect(result.status, result.stdout).toBe(2);
    expect(result.stderr).toMatch(/requires --server-url|invalid --server-url/);
  });
});
