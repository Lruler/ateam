import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);

export class GitCommandError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message);
  }
}

function gitEnvironment() {
  const env = {
    ...process.env,
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
  };
  // An inherited worktree/index selector must never override the chosen directory.
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ])
    delete (env as NodeJS.ProcessEnv)[key];
  return env;
}

function gitArguments(root: string, args: string[]) {
  return [
    "--no-pager",
    "--literal-pathspecs",
    "-c",
    "core.quotePath=false",
    "-c",
    "core.fsmonitor=false",
    "-C",
    root,
    ...args,
  ];
}

export async function gitBytes(
  root: string,
  args: string[],
  maxBuffer = 4 * 1024 * 1024,
  diffExit = false,
): Promise<Buffer> {
  try {
    const r = await exec("git", gitArguments(root, args), {
      env: gitEnvironment(),
      encoding: "buffer",
      timeout: 15000,
      maxBuffer,
    });
    return r.stdout;
  } catch (err) {
    const failure = err as { code?: string | number; stdout?: Buffer; stderr?: Buffer };
    const code = failure.code;
    if (diffExit && code === 1 && Buffer.isBuffer(failure.stdout)) return failure.stdout;
    throw new GitCommandError(
      code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        ? "git_too_large"
        : code === "ENOENT"
          ? "git_missing"
          : "git_read_failed",
      failure.stderr?.toString("utf8") ?? "",
    );
  }
}

// A checkout can run slow filters or hooks. Killing it mid-write can leave a
// partially updated worktree, so neither time nor output limits may kill it.
export function gitWrite(root: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", gitArguments(root, args), {
      env: gitEnvironment(),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = Buffer.alloc(0);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-64 * 1024);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        new GitCommandError(
          error.code === "ENOENT" ? "git_missing" : "git_write_failed",
          stderr.toString("utf8"),
        ),
      );
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new GitCommandError("git_write_failed", stderr.toString("utf8")));
    });
  });
}

export function utf8(bytes: Buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("git_encoding");
  }
}
export async function git(root: string, args: string[], maxBuffer?: number, diffExit = false) {
  return utf8(await gitBytes(root, args, maxBuffer, diffExit));
}
