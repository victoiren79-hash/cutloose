import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DEMO_REPO_PATH, REPO_ROOT, storeRoot } from "./data";

/** Hosted showcase deployments set CUTLOOSE_HOSTED=1: read-only fixture views, no subprocess actions. */
export const HOSTED = process.env.CUTLOOSE_HOSTED === "1";
export const HOSTED_READONLY_ERROR =
  "This hosted showcase is read-only: live trials, repository scans, approvals and replay spawn real processes and are disabled here. Run Cutloose locally (npm ci && npm run prepare:demo && npm run dev) to exercise them.";

/** Path to the local tsx CLI so we can launch TypeScript scripts with plain `node`. */
export function tsxCliPath(): string {
  return join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
}

/** Run a repository script with tsx and capture its output. */
export function runScript(scriptRelPath: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number; cwd?: string } = {}): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const cli = tsxCliPath();
    const script = join(REPO_ROOT, scriptRelPath);
    if (!existsSync(cli) || !existsSync(script)) {
      resolvePromise({ code: null, stdout: "", stderr: `tsx CLI or script not found (${cli} / ${script})`, timedOut: false, spawnError: "missing" });
      return;
    }
    let child;
    try {
      child = spawn(process.execPath, [cli, script, ...args], {
        cwd: opts.cwd ?? REPO_ROOT,
        env: { ...process.env, CUTLOOSE_STORE_DIR: storeRoot(), ...(opts.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (e) {
      resolvePromise({ code: null, stdout: "", stderr: e instanceof Error ? e.message : String(e), timedOut: false, spawnError: String(e) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }, opts.timeoutMs ?? 120_000);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      stdout += d;
    });
    child.stderr?.on("data", (d: string) => {
      stderr += d;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolvePromise({ code: null, stdout, stderr: `${stderr}${String(e)}`, timedOut, spawnError: String(e) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr, timedOut });
    });
  });
}

/** Extract the last well-formed JSON value from stdout (tolerates stray log lines). */
export function extractJson<T>(stdout: string): T | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    /* try line by line below */
  }
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (!l.startsWith("{") && !l.startsWith("[")) continue;
    try {
      return JSON.parse(l) as T;
    } catch {
      /* keep searching */
    }
  }
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(trimmed.slice(first, last + 1)) as T;
    } catch {
      /* fall through */
    }
  }
  return null;
}

export function tail(text: string, max = 600): string {
  const clean = text.replace(/\x1b\[[0-9;]*m/g, "").trim();
  if (clean.length <= max) return clean;
  return clean.slice(clean.length - max);
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

export function repoHasTestDeps(repoPath: string): boolean {
  try {
    return existsSync(join(repoPath, "node_modules", "vitest")) || existsSync(join(DEMO_REPO_PATH, "node_modules", "vitest"));
  } catch {
    return false;
  }
}

export function hasModelProviderEnv(): boolean {
  return Boolean(
    process.env.CUTLOOSE_MODEL_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.GROQ_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.OLLAMA_BASE_URL ||
      process.env.CUTLOOSE_MODEL_BASE_URL,
  );
}

export interface StartTrialLimits {
  maxRounds?: number;
  maxInputs?: number;
  wallClockSec?: number;
  maxCostUsd?: number;
}

export function validateLimits(input: unknown): { ok: true; limits: StartTrialLimits } | { ok: false; error: string } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const out: StartTrialLimits = {};
  if (raw.maxRounds !== undefined) {
    const n = Number(raw.maxRounds);
    if (!Number.isInteger(n) || n < 1 || n > 10) return { ok: false, error: "maxRounds must be a whole number from 1 to 10." };
    out.maxRounds = n;
  }
  if (raw.maxInputs !== undefined) {
    const n = Number(raw.maxInputs);
    if (!Number.isFinite(n) || n < 10 || n > 5000) return { ok: false, error: "maxInputs must be between 10 and 5,000." };
    out.maxInputs = Math.round(n);
  }
  if (raw.wallClockSec !== undefined) {
    const n = Number(raw.wallClockSec);
    if (!Number.isFinite(n) || n < 30 || n > 7200) return { ok: false, error: "wallClockSec must be between 30 and 7,200 seconds." };
    out.wallClockSec = Math.round(n);
  }
  if (raw.maxCostUsd !== undefined) {
    const n = Number(raw.maxCostUsd);
    if (!Number.isFinite(n) || n < 0 || n > 100) return { ok: false, error: "maxCostUsd must be between 0 and 100." };
    out.maxCostUsd = n;
  }
  return { ok: true, limits: out };
}

export interface SpawnTrialResult {
  trialId: string;
}

/**
 * Launch a trial process and resolve as soon as the first event carrying a
 * trialId arrives (the process keeps running in the background). Output is
 * drained to a log file under <store>/logs/<trialId>.log for debugging.
 */
export function spawnTrialProcess(scriptRelPath: string, args: string[], timeoutMs = 30_000): Promise<{ ok: true; trialId: string } | { ok: false; error: string }> {
  return new Promise((resolvePromise) => {
    const cli = tsxCliPath();
    const script = join(REPO_ROOT, scriptRelPath);
    if (!existsSync(cli) || !existsSync(script)) {
      resolvePromise({ ok: false, error: `Cannot start trial: tsx CLI or script missing (${cli} / ${script}).` });
      return;
    }
    let settled = false;
    let trialId: string | null = null;
    let stdoutBuf = "";
    let stderrBuf = "";
    let pendingOut = "";
    const child = spawn(process.execPath, [cli, script, ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, CUTLOOSE_STORE_DIR: storeRoot() },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const logsDir = join(storeRoot(), "logs");
    let logReady = false;
    const logPath = () => {
      if (!trialId) return null;
      try {
        if (!existsSync(logsDir)) mkdirSync(logsDir, { recursive: true });
        logReady = true;
      } catch {
        /* ignore */
      }
      return logReady && trialId ? join(logsDir, `${trialId}.log`) : null;
    };
    const appendLog = (chunk: string) => {
      const p = logPath();
      if (!p) return;
      try {
        // Lazy import to avoid keeping a file handle open in the promise closure.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        appendFile(p, chunk);
      } catch {
        /* logging must never break trials */
      }
    };

    const finish = (res: { ok: true; trialId: string } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(res);
    };

    const timer = setTimeout(() => {
      if (!settled) {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish({ ok: false, error: `Timed out waiting for the trial to start. ${tail(stderrBuf || stdoutBuf) || ""}`.trim() });
      }
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      stdoutBuf += d;
      pendingOut += d;
      const lines = pendingOut.split(/\r?\n/);
      pendingOut = lines.pop() ?? "";
      if (trialId) {
        appendLog(d);
        return;
      }
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
          const obj = JSON.parse(trimmed) as { trialId?: string; ok?: boolean; error?: { message?: string; code?: string } | string; type?: string };
          if (obj.trialId) {
            trialId = obj.trialId;
            appendLog(lines.join("\n") + "\n");
            finish({ ok: true, trialId });
            return;
          }
          if (obj.ok === false && obj.error) {
            const msg = typeof obj.error === "string" ? obj.error : obj.error.message ?? JSON.stringify(obj.error);
            try {
              child.kill();
            } catch {
              /* ignore */
            }
            finish({ ok: false, error: msg });
            return;
          }
        } catch {
          /* not JSON */
        }
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (d: string) => {
      stderrBuf += d;
      if (trialId) appendLog(d);
    });
    child.on("error", (e) => {
      finish({ ok: false, error: `Could not start trial process: ${String(e)}` });
    });
    child.on("close", (code) => {
      if (!settled) {
        finish({ ok: false, error: `Trial process exited (code ${code ?? "?"}) before creating a trial. ${tail(stderrBuf || stdoutBuf)}`.trim() });
      }
    });
  });
}

// Imported lazily to keep the module side-effect free for edge bundlers.
import { appendFileSync } from "node:fs";
function appendFile(path: string, chunk: string): void {
  appendFileSync(path, chunk, "utf8");
}
