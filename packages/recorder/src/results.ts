import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { nowIso, type PolicyConfig, type TestCaseResult, type TestRunnerKind, type TestSnapshot } from "@cutloose/core";
import { runProcess, type RunResult } from "@cutloose/sandbox";
import { buildTestInvocation } from "./detect.js";

export interface TestRunOutcome {
  snapshot: TestSnapshot;
  run: RunResult;
}

export interface RunTestsOptions {
  tmpDir: string;
  timeoutMs?: number;
  watchConfigPath?: string;
  nodeHookPath?: string;
  env?: Record<string, string | undefined>;
  runId?: string;
}

function relFile(file: string | undefined, workspaceDir: string): string {
  if (!file) return "(unknown)";
  const norm = file.replace(/\\/g, "/");
  const ws = workspaceDir.replace(/\\/g, "/");
  if (norm.toLowerCase().startsWith(ws.toLowerCase() + "/")) return norm.slice(ws.length + 1);
  try {
    return relative(workspaceDir, file).split(sep).join("/");
  } catch {
    return basename(norm);
  }
}

function toSnapshot(
  runner: TestRunnerKind,
  command: string,
  tests: TestCaseResult[],
  exitCode: number,
  durationMs: number,
): TestSnapshot {
  return {
    runner,
    command,
    total: tests.length,
    passed: tests.filter((t) => t.status === "passed").length,
    failed: tests.filter((t) => t.status === "failed").length,
    skipped: tests.filter((t) => t.status === "skipped" || t.status === "todo").length,
    tests,
    exitCode,
    durationMs,
    capturedAt: nowIso(),
  };
}

interface VitestJson {
  numTotalTests?: number;
  numPassedTests?: number;
  numFailedTests?: number;
  success?: boolean;
  testResults?: Array<{
    name?: string;
    status?: string;
    message?: string;
    assertionResults?: Array<{
      fullName?: string;
      title?: string;
      ancestorTitles?: string[];
      status?: string;
      duration?: number;
    }>;
  }>;
}

function parseStructuredReport(
  runner: "vitest" | "jest",
  report: unknown,
  workspaceDir: string,
  command: string,
  exitCode: number,
  durationMs: number,
): TestSnapshot {
  const tests: TestCaseResult[] = [];
  const data = (report ?? {}) as VitestJson;
  for (const suite of data.testResults ?? []) {
    const file = relFile(suite.name, workspaceDir);
    const assertions = suite.assertionResults ?? [];
    if (assertions.length === 0 && suite.status === "failed") {
      tests.push({ name: `${file} › (suite failed to run)`, status: "failed", file });
      continue;
    }
    for (const a of assertions) {
      const title = a.title ?? a.fullName ?? "(unnamed)";
      const ancestors = a.ancestorTitles && a.ancestorTitles.length ? a.ancestorTitles.join(" › ") + " › " : "";
      const full = runner === "jest" && a.fullName && !a.ancestorTitles?.length ? a.fullName : `${ancestors}${title}`;
      const st = a.status ?? "failed";
      const status: TestCaseResult["status"] =
        st === "passed" ? "passed" : st === "failed" ? "failed" : st === "todo" ? "todo" : "skipped";
      const entry: TestCaseResult = { name: `${file} › ${full}`, status, file };
      if (typeof a.duration === "number") entry.durationMs = a.duration;
      tests.push(entry);
    }
  }
  return toSnapshot(runner, command, tests, exitCode, durationMs);
}

export function parseNodeTestStdout(stdout: string, command: string, exitCode: number, durationMs: number): TestSnapshot {
  const tests: TestCaseResult[] = [];
  const marker = "@@CLTEST@@";
  for (const line of stdout.split(/\r?\n/)) {
    const idx = line.indexOf(marker);
    if (idx < 0) continue;
    try {
      const rec = JSON.parse(line.slice(idx + marker.length)) as { event?: string; name?: string; file?: string; status?: string; nesting?: number };
      if (!rec.name) continue;
      const status: TestCaseResult["status"] =
        rec.event === "passed" ? "passed" : rec.event === "failed" ? "failed" : rec.event === "todo" ? "todo" : "skipped";
      const file = rec.file ? rec.file.replace(/\\/g, "/") : undefined;
      tests.push({ name: `${file ?? "(test)"} › ${rec.name}`, status, ...(file ? { file } : {}) });
    } catch {
      /* ignore malformed reporter line */
    }
  }
  return toSnapshot("node-test", command, tests, exitCode, durationMs);
}

/** Run the repository's test suite once and return a per-test snapshot. */
export async function runTests(workspaceDir: string, config: PolicyConfig, opts: RunTestsOptions): Promise<TestRunOutcome> {
  mkdirSync(opts.tmpDir, { recursive: true });
  const runId = opts.runId ?? `run-${Date.now()}`;
  const reportFile = join(opts.tmpDir, `report-${runId}.json`);
  if (existsSync(reportFile)) rmSync(reportFile, { force: true });
  const inv = buildTestInvocation(workspaceDir, config, {
    reportFile: invNeedsReport(inv_runner(workspaceDir, config)) ? reportFile : undefined,
    watchConfigPath: opts.watchConfigPath,
    nodeHookPath: opts.nodeHookPath,
  });
  const run = await runProcess({
    cwd: workspaceDir,
    command: process.execPath,
    argv: inv.argv,
    env: { ...inv.env, ...(opts.env ?? {}) },
    timeoutMs: opts.timeoutMs ?? 240_000,
    maxOutputBytes: 8_000_000,
  });
  const exitCode = run.timedOut ? 124 : run.exitCode ?? 1;
  let snapshot: TestSnapshot;
  if (inv.runner === "vitest" || inv.runner === "jest") {
    let report: unknown = null;
    try {
      if (existsSync(reportFile)) report = JSON.parse(readFileSync(reportFile, "utf8"));
    } catch {
      report = null;
    }
    if (report) {
      snapshot = parseStructuredReport(inv.runner, report, workspaceDir, inv.displayCommand, exitCode, run.durationMs);
    } else {
      snapshot = toSnapshot(inv.runner, inv.displayCommand, [
        { name: `(${inv.runner} produced no report)`, status: exitCode === 0 ? "passed" : "failed" },
      ], exitCode, run.durationMs);
    }
  } else {
    snapshot = parseNodeTestStdout(run.stdout, inv.displayCommand, exitCode, run.durationMs);
  }
  return { snapshot, run };
}

// Small indirection so the reporter flag is only set for structured runners.
import { detectRunner } from "./detect.js";
function inv_runner(workspaceDir: string, config: PolicyConfig): TestRunnerKind {
  return detectRunner(workspaceDir, config).runner;
}
function invNeedsReport(runner: TestRunnerKind): boolean {
  return runner === "vitest" || runner === "jest";
}

/** Compare two snapshots per-test: new failures, vanished tests, changed statuses. */
export interface SnapshotDiff {
  newFailures: TestCaseResult[];
  fixedFailures: TestCaseResult[];
  missingTests: string[]; // existed in baseline, absent after
  newTests: string[];
  statusChanged: { name: string; from: string; to: string }[];
}

export function diffSnapshots(before: TestSnapshot, after: TestSnapshot): SnapshotDiff {
  const b = new Map(before.tests.map((t) => [t.name, t.status]));
  const a = new Map(after.tests.map((t) => [t.name, t.status]));
  const newFailures: TestCaseResult[] = [];
  const fixedFailures: TestCaseResult[] = [];
  const missingTests: string[] = [];
  const newTests: string[] = [];
  const statusChanged: SnapshotDiff["statusChanged"] = [];

  for (const t of after.tests) {
    const prev = b.get(t.name);
    if (prev === undefined) {
      newTests.push(t.name);
      if (t.status === "failed") newFailures.push(t);
    } else if (prev !== t.status) {
      statusChanged.push({ name: t.name, from: prev, to: t.status });
      if (t.status === "failed" && prev !== "failed") newFailures.push(t);
      if (prev === "failed" && t.status === "passed") fixedFailures.push(t);
    }
  }
  for (const t of before.tests) {
    if (!a.has(t.name) && (t.status === "passed" || t.status === "failed")) missingTests.push(t.name);
  }
  return { newFailures, fixedFailures, missingTests, newTests, statusChanged };
}
