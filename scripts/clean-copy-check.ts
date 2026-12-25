/**
 * E10 — clean-copy verification.
 *
 * Copies the repository (excluding node_modules, .git, .cutloose, .next,
 * dist, coverage and build caches) into a fresh directory, installs from the
 * lockfile with `npm ci`, installs the demo repository, then runs:
 *   - npm test
 *   - npm run judge-check   (unit tests, proofs, full offline replay, planted
 *                            bug calibration, tamper suite, claims check)
 *   - npm run build:web     (Next.js production build of the dashboard)
 *
 * Writes evals/results/e10-clean-clone.json in the source repository. The
 * result is read by `npm run eval` (E10). Never counted as passed unless every
 * step exits 0.
 *
 * Usage: npm run clean-copy-check [-- --keep] [--dir <path>]
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const args = process.argv.slice(2);
const keep = args.includes("--keep");
const dirFlagIdx = args.indexOf("--dir");
const CLEAN = dirFlagIdx >= 0 && args[dirFlagIdx + 1] ? resolve(args[dirFlagIdx + 1]) : join(tmpdir(), "cutloose-clean-copy");
const OUT = join(ROOT, "evals", "results", "e10-clean-clone.json");

const SKIP_DIRS = new Set(["node_modules", ".git", ".cutloose", ".next", "dist", "out", "coverage", ".zcode-site"]);

interface StepResult {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  tail: string;
}

function copyFilter(src: string): boolean {
  const rel = relative(ROOT, src);
  if (!rel) return true;
  const parts = rel.split(/[\\/]/);
  if (parts.some((p) => SKIP_DIRS.has(p))) return false;
  if (rel.endsWith(".tsbuildinfo")) return false;
  if (rel === "judge-report.json") return false;
  return true;
}

function npmInvocation(npmArgs: string[]): { cmd: string; argv: string[]; shell: boolean } {
  const execPath = process.env.npm_execpath;
  if (execPath && existsSync(execPath) && /\.(c|m)?js$/i.test(execPath)) {
    return { cmd: process.execPath, argv: [execPath, ...npmArgs], shell: false };
  }
  const candidate = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (existsSync(candidate)) {
    return { cmd: process.execPath, argv: [candidate, ...npmArgs], shell: false };
  }
  return { cmd: process.platform === "win32" ? "npm.cmd" : "npm", argv: npmArgs, shell: process.platform === "win32" };
}

function runStep(name: string, npmArgs: string[], cwd: string, timeoutMs: number): StepResult {
  const inv = npmInvocation(npmArgs);
  const t0 = Date.now();
  const res = spawnSync(inv.cmd, inv.argv, {
    cwd,
    env: { ...process.env, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" },
    encoding: "utf8",
    timeout: timeoutMs,
    shell: inv.shell,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  const timedOut = Boolean((res.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT");
  const step: StepResult = {
    name,
    command: `npm ${npmArgs.join(" ")}`,
    ok: res.status === 0 && !res.error,
    exitCode: res.status,
    durationMs: Date.now() - t0,
    timedOut,
    tail: out.length > 1500 ? out.slice(-1500) : out,
  };
  const badge = step.ok ? "OK  " : "FAIL";
  console.log(`[${badge}] ${name} (${(step.durationMs / 1000).toFixed(1)}s)`);
  if (!step.ok) console.log(out.slice(-1500));
  return step;
}

function main(): void {
  console.log(`Clean-copy verification`);
  console.log(`  source: ${ROOT}`);
  console.log(`  dest:   ${CLEAN}`);
  if (existsSync(CLEAN)) rmSync(CLEAN, { recursive: true, force: true });
  mkdirSync(CLEAN, { recursive: true });
  const t0 = Date.now();
  cpSync(ROOT, CLEAN, { recursive: true, filter: copyFilter });
  console.log(`Copied repository (excluding ${[...SKIP_DIRS].join(", ")}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const steps: StepResult[] = [];
  steps.push(runStep("Install workspace dependencies from lockfile (npm ci)", ["ci", "--no-audit", "--no-fund", "--prefer-offline"], CLEAN, 900_000));
  if (steps[0].ok) {
    steps.push(runStep("Install demo repository dependencies", ["run", "prepare:demo"], CLEAN, 600_000));
  }
  if (steps.every((s) => s.ok)) {
    steps.push(runStep("Unit tests (npm test)", ["test"], CLEAN, 300_000));
  }
  if (steps.every((s) => s.ok)) {
    steps.push(runStep("Offline judge path (npm run judge-check)", ["run", "judge-check"], CLEAN, 900_000));
  }
  if (steps.every((s) => s.ok)) {
    steps.push(runStep("Dashboard production build (npm run build:web)", ["run", "build:web"], CLEAN, 600_000));
  }

  const ok = steps.length > 0 && steps.every((s) => s.ok);
  const durationMs = Date.now() - t0;
  const failed = steps.find((s) => !s.ok);
  let judgeSummary: unknown = null;
  const judgeReportPath = join(CLEAN, "judge-report.json");
  if (existsSync(judgeReportPath)) {
    try {
      const jr = JSON.parse(readFileSync(judgeReportPath, "utf8")) as { summary?: unknown };
      judgeSummary = jr.summary ?? null;
    } catch {
      /* ignore */
    }
  }
  const summary = ok
    ? `Clean copy verified: ${steps.length}/${steps.length} steps passed (npm ci, prepare:demo, npm test, judge-check, build:web) in ${(durationMs / 1000).toFixed(0)}s.`
    : `Clean-copy verification failed at "${failed?.name ?? "copy"}"${failed ? ` (exit ${failed.exitCode ?? "?"})` : ""}.`;
  const result = {
    schemaVersion: "1.0",
    ok,
    summary,
    generatedAt: new Date().toISOString(),
    durationMs,
    node: process.version,
    platform: process.platform,
    cleanCopyDir: CLEAN,
    kept: keep || !ok,
    excluded: [...SKIP_DIRS, "*.tsbuildinfo", "judge-report.json"],
    steps,
    judgeSummary,
    notes: [
      "The copy excludes node_modules, .git, .cutloose, .next, dist, coverage and build caches.",
      "Verification runs entirely offline after dependency installation; no API keys are used.",
      "Skipped checks in judge-check are never counted as passed.",
    ],
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n", "utf8");

  if (ok && !keep) {
    try {
      rmSync(CLEAN, { recursive: true, force: true });
    } catch {
      /* temp cleanup is best-effort */
    }
  }
  console.log("");
  console.log(`${ok ? "CLEAN-COPY PASSED" : "CLEAN-COPY FAILED"} · ${steps.filter((s) => s.ok).length}/${steps.length} steps · ${(durationMs / 1000).toFixed(1)}s`);
  console.log(`Wrote ${relative(ROOT, OUT)}`);
  if (!ok && existsSync(CLEAN)) console.log(`Clean copy kept for inspection at ${CLEAN}`);
  process.exitCode = ok ? 0 : 1;
}

main();
