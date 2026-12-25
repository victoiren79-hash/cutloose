import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

export interface RunOptions {
  /** Absolute working directory. */
  cwd: string;
  /** Absolute executable path or bare command name resolved against the scrubbed PATH. */
  command: string;
  argv: string[];
  /** Extra environment entries merged over the scrubbed base env. */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** Cap for combined stdout/stderr capture. */
  maxOutputBytes?: number;
  stdin?: string;
  /** Invoke through a shell. Only use for trusted, configured commands. */
  shell?: boolean;
  /** Windows: pass argv to CreateProcess without extra quoting (needed for cmd.exe /c lines). */
  windowsVerbatimArguments?: boolean;
}

export interface RunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  killed: boolean;
  truncated: boolean;
  error?: string;
}

/**
 * Build a scrubbed environment for untrusted code.
 * Nothing from the parent environment is inherited except the minimum needed to
 * start processes on this OS. Secrets, tokens and keys are never passed.
 */
export function sanitizedEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const base: Record<string, string> = {
    TZ: "UTC",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
    HOME: join(tmpdir(), "cutloose-home"),
    USERPROFILE: join(tmpdir(), "cutloose-home"),
    // Windows process boot essentials
    PATH: process.env.PATH ?? "",
    PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
    SystemRoot: process.env.SystemRoot ?? "",
    SYSTEMROOT: process.env.SystemRoot ?? "",
    ComSpec: process.env.ComSpec ?? "",
    TEMP: process.env.TEMP ?? tmpdir(),
    TMP: process.env.TMP ?? tmpdir(),
    NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS ?? "1",
  };
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base;
}

/** Resolve a bare command name against PATH/PATHEXT without invoking a shell. */
export function resolveExecutable(command: string, env: Record<string, string> = sanitizedEnv()): string | null {
  if (command.includes("/") || command.includes("\\")) {
    const abs = resolve(command);
    if (existsSync(abs)) return abs;
    for (const ext of [".cmd", ".exe", ".bat"]) if (existsSync(abs + ext)) return abs + ext;
    return null;
  }
  const pathDirs = (env.PATH ?? process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const candidate = join(dir, command + ext);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") {
      // Kill the whole tree (Vitest and friends spawn workers).
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/**
 * Run a process with sanitized env, wall-clock timeout, output caps and process-tree kill.
 * Never uses a shell interpolation; argv is passed as an array.
 */
export function runProcess(opts: RunOptions): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const maxBytes = opts.maxOutputBytes ?? 2_000_000;
  const env = sanitizedEnv(opts.env);
  const started = Date.now();

  return new Promise<RunResult>((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    let killed = false;
    let settled = false;
    let error: string | undefined;

    let child: ChildProcess;
    try {
      child = spawn(opts.command, opts.argv, {
        cwd: opts.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: opts.shell ?? false,
        windowsVerbatimArguments: opts.windowsVerbatimArguments ?? false,
        detached: process.platform !== "win32",
      });
    } catch (e) {
      resolvePromise({
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        durationMs: Date.now() - started,
        timedOut: false,
        killed: false,
        truncated: false,
        error: e instanceof Error ? e.message : String(e),
      });
      return;
    }

    const append = (chunk: Buffer, which: "out" | "err") => {
      const room = maxBytes - (stdout.length + stderr.length);
      if (room <= 0) {
        truncated = true;
        return;
      }
      const text = chunk.length > room ? chunk.subarray(0, room).toString("utf8") : chunk.toString("utf8");
      if (chunk.length > room) truncated = true;
      if (which === "out") stdout += text;
      else stderr += text;
    };

    child.stdout?.on("data", (c: Buffer) => append(c, "out"));
    child.stderr?.on("data", (c: Buffer) => append(c, "err"));

    const timer = setTimeout(() => {
      timedOut = true;
      killed = true;
      killTree(child);
      // Hard-settle if the process ignores kill.
      setTimeout(() => {
        if (!settled) finish(null, "SIGKILL");
      }, 3000).unref?.();
    }, timeoutMs);
    timer.unref?.();

    let killedBySignal: NodeJS.Signals | null = null;
    function finish(code: number | null, signal: NodeJS.Signals | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        exitCode: code,
        signal: killedBySignal ?? signal,
        stdout,
        stderr,
        durationMs: Date.now() - started,
        timedOut,
        killed,
        truncated,
        error,
      });
    }

    child.on("error", (e) => {
      error = e.message;
      finish(null, null);
    });
    child.on("close", (code, signal) => {
      killedBySignal = signal;
      finish(code, signal);
    });

    if (opts.stdin !== undefined) {
      child.stdin?.end(opts.stdin);
    } else {
      child.stdin?.end();
    }
  });
}

/** Read a JSON result file written by a test runner. */
export function readJsonFile<T = unknown>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Split a simple command line into argv tokens (supports single/double quotes). */
export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        cur += command[++i];
      } else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has) {
        tokens.push(cur);
        cur = "";
        has = false;
      }
      continue;
    }
    cur += ch;
    has = true;
  }
  if (has) tokens.push(cur);
  return tokens;
}

/**
 * Run a configured command line. The command is split into argv and the
 * executable resolved directly; on Windows `.cmd` shims are still executed via
 * cmd.exe because Node cannot spawn them directly, with argv escaped.
 */
export async function runCommandLine(
  commandLine: string,
  opts: Omit<RunOptions, "command" | "argv">,
): Promise<RunResult> {
  const tokens = tokenizeCommand(commandLine);
  if (tokens.length === 0) {
    return { exitCode: null, signal: null, stdout: "", stderr: "", durationMs: 0, timedOut: false, killed: false, truncated: false, error: "empty command" };
  }
  const [cmd, ...args] = tokens;
  const envObj = sanitizedEnv(opts.env);
  const resolved = resolveExecutable(cmd, envObj);
  if (!resolved) {
    return { exitCode: null, signal: null, stdout: "", stderr: "", durationMs: 0, timedOut: false, killed: false, truncated: false, error: `executable not found: ${cmd}` };
  }
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(extname(resolved))) {
    // Node cannot spawn .cmd files directly; route through cmd.exe with explicit
    // quoting and verbatim argv so Node does not re-escape our command line.
    const comspec = envObj.ComSpec || process.env.ComSpec || "cmd.exe";
    const quoteWin = (s: string) => (/[\s"&|<>^]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const line = [quoteWin(resolved), ...args.map(quoteWin)].join(" ");
    // cmd /s strips the first and last quote of the /c payload; wrap the whole line.
    return runProcess({ ...opts, command: comspec, argv: ["/d", "/s", "/c", `"${line}"`], shell: false, windowsVerbatimArguments: true });
  }
  return runProcess({ ...opts, command: resolved, argv: args });
}

/** True when a docker CLI is present (used by the optional container sandbox). */
export function isDockerAvailable(): boolean {
  return resolveExecutable("docker") !== null;
}

export interface DockerRunOptions {
  image: string;
  /** Host directory mounted read-only at /repo. */
  repoDir: string;
  command: string[];
  timeoutMs?: number;
  network?: "none";
}

/**
 * Optional container sandbox. Used when CUTLOOSE_SANDBOX=docker and Docker is installed.
 * Mounts the workspace read-only, drops all capabilities, no network, no secrets.
 */
export async function runInDocker(opts: DockerRunOptions): Promise<RunResult> {
  const docker = resolveExecutable("docker");
  if (!docker) throw new Error("docker is not available");
  return runProcess({
    cwd: opts.repoDir,
    command: docker,
    argv: [
      "run",
      "--rm",
      "--network",
      opts.network ?? "none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=256",
      "--memory=1g",
      "--tmpfs=/tmp:rw,noexec,nosuid,size=128m",
      "-v",
      `${resolve(opts.repoDir)}:/repo:ro`,
      "-w",
      "/repo",
      opts.image,
      ...opts.command,
    ],
    timeoutMs: opts.timeoutMs ?? 180_000,
  });
}
