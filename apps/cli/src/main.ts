#!/usr/bin/env node
/**
 * Cutloose CLI — Keep the behavior. Cut the dependency.
 *
 * Exit codes: 0 ok · 1 error · 2 usage/config · 10 UNPROVEN · 11 REFUSED · 12 replay/verify mismatch · 13 cancelled
 */
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, CommanderError, Option } from "commander";
import { exitCodeForOutcome, parseBudget, parseTargetSpec, stripAnsi } from "./lib.js";
import {
  CutlooseError,
  isCutlooseError,
  type GateReport,
  type RepoScan,
  type Trial,
  type TrialEvent,
} from "@cutloose/core";
import {
  detectRunner,
  runTests,
} from "@cutloose/recorder";
import {
  defaultPolicy,
  loadPolicy,
  parsePolicyYaml,
  policySnapshot,
  policyToYaml,
} from "@cutloose/policy";
import { hasInstalledDeps, inspectRepo } from "@cutloose/analyzer";
import {
  approveTrial,
  cancelTrial,
  connectAndScan,
  rescanRepo,
  runTrial,
  Store,
} from "@cutloose/engine";
import {
  loadBundleFromDir,
  loadBundleFromStore,
  replayFromDir,
  replayFromStore,
  verifyBundleIntegrity,
  verifyProofStandalone,
  writeBundleToDir,
  type ReplayCheck,
  type ReplayReport,
} from "@cutloose/replay";
import type { ProofBundle } from "@cutloose/core";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

interface GlobalOpts {
  repo?: string;
  config?: string;
  json?: boolean;
  color: boolean;
  verbose?: boolean;
  quiet?: boolean;
  store?: string;
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

function makeStyle(color: boolean) {
  const wrap = (code: string) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  return {
    bold: wrap("1"),
    dim: wrap("2"),
    red: wrap("31"),
    green: wrap("32"),
    yellow: wrap("33"),
    blue: wrap("34"),
    magenta: wrap("35"),
    cyan: wrap("36"),
    gray: wrap("90"),
  };
}

let OUT = makeStyle(false);

function configureOutput(opts: GlobalOpts): void {
  const color = opts.color !== false && !process.env.NO_COLOR && Boolean(process.stdout.isTTY);
  OUT = makeStyle(color);
}

function println(s = ""): void {
  process.stdout.write(s + "\n");
}

function jsonOut(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function fail(code: number, message: string, opts: GlobalOpts, extra?: Record<string, unknown>): never {
  if (opts.json) {
    process.stdout.write(JSON.stringify({ ok: false, error: { message, ...(extra ?? {}) } }, null, 2) + "\n");
  } else {
    process.stderr.write(`${OUT.red("✖")} ${message}\n`);
  }
  process.exit(code);
}

function resolveStore(opts: GlobalOpts): Store {
  const root = opts.store ?? process.env.CUTLOOSE_STORE_DIR ?? join(process.cwd(), ".cutloose", "store");
  return new Store(root);
}

function repoPathOf(opts: GlobalOpts): string {
  return resolve(opts.repo ?? process.cwd());
}

function humanBytes(n: number): string {
  const sign = n < 0 ? "−" : "";
  const a = Math.abs(n);
  if (a < 1024) return `${sign}${a} B`;
  if (a < 1024 * 1024) return `${sign}${(a / 1024).toFixed(1)} KB`;
  return `${sign}${(a / (1024 * 1024)).toFixed(1)} MB`;
}

function stateColor(state: string): (s: string) => string {
  switch (state) {
    case "SHIPPED":
    case "AWAITING_APPROVAL":
      return OUT.green;
    case "REFUSED":
    case "UNPROVEN":
    case "FAILED":
      return OUT.yellow;
    case "CANCELLED":
      return OUT.gray;
    default:
      return OUT.cyan;
  }
}

function handleError(e: unknown, opts: GlobalOpts): never {
  if (isCutlooseError(e)) {
    const usage = ["CONFIG_INVALID", "TARGET_NOT_FOUND", "REPO_INVALID", "USAGE"].includes(e.code);
    fail(usage ? 2 : 1, `${e.code}: ${e.message}`, opts, { code: e.code });
  }
  const message = e instanceof Error ? e.message : String(e);
  fail(1, message, opts);
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

interface InitOptions extends GlobalOpts {
  yes?: boolean;
}

async function cmdInit(opts: InitOptions): Promise<void> {
  configureOutput(opts);
  try {
    await cmdInitInner(opts);
  } catch (e) {
    handleError(e, opts);
  }
}

async function cmdInitInner(opts: InitOptions): Promise<void> {
  const repo = repoPathOf(opts);
  if (!existsSync(join(repo, "package.json"))) fail(2, `No package.json found in ${repo}`, opts);
  const meta = inspectRepo(repo);
  if (!hasInstalledDeps(repo)) {
    fail(2, `Dependencies are not installed in ${repo}. Run your package manager's install first.`, opts);
  }
  const configPath = opts.config ? resolve(opts.config) : join(repo, ".cutloose.yml");
  let wroteConfig = false;
  let loaded = loadPolicy(repo, configPath);
  if (loaded.errors.length > 0) {
    fail(2, `Invalid .cutloose.yml: ${loaded.errors.join("; ")}`, opts);
  }
  if (!loaded.loadedFrom) {
    const base = defaultPolicy();
    const runner = detectRunner(repo, base);
    const cfg = {
      ...base,
      commands: {
        ...(runner.testCommand ? { test: runner.testCommand } : {}),
        ...(runner.typecheckCommand ? { typecheck: runner.typecheckCommand } : {}),
        ...(runner.buildCommand && runner.buildCommand !== runner.typecheckCommand ? { build: runner.buildCommand } : {}),
      },
    };
    writeFileSync(configPath, policyToYaml(cfg), "utf8");
    wroteConfig = true;
    loaded = loadPolicy(repo, configPath);
    if (loaded.errors.length > 0) fail(2, `Generated config failed validation: ${loaded.errors.join("; ")}`, opts);
  }

  const store = resolveStore(opts);
  const { repo: entry, scan } = connectAndScan(store, repo);

  // Baseline test run (quick sanity check).
  const runner = detectRunner(repo, loaded.config);
  const tmpDir = join(store.root, "tmp", `init-${entry.id}`);
  let baseline: { passed: number; failed: number; skipped: number; total: number; runner: string; durationMs: number } | null = null;
  if (loaded.config.commands.test || runner.testCommand) {
    const run = await runTests(repo, loaded.config, { tmpDir, timeoutMs: 240_000, runId: "init-baseline" });
    baseline = {
      passed: run.snapshot.passed,
      failed: run.snapshot.failed,
      skipped: run.snapshot.skipped,
      total: run.snapshot.total,
      runner: run.snapshot.runner,
      durationMs: run.snapshot.durationMs,
    };
  }

  if (opts.json) {
    jsonOut({
      ok: true,
      repo: { path: meta.path, fullName: meta.fullName, packageManager: meta.packageManager, commitSha: meta.commitSha },
      configPath,
      configWritten: wroteConfig,
      policyHash: policySnapshot(loaded.config).hash,
      baseline,
      scan: summarizeScan(scan),
      repoId: entry.id,
      next: ["npx cutloose scan --eligible-only", "npx cutloose trial <package>"],
    });
    return;
  }

  println(`${OUT.green("✔")} Repository: ${OUT.bold(meta.fullName)} ${OUT.dim(`(${meta.packageManager}, ${process.version})`)}`);
  if (baseline) {
    const ok = baseline.failed === 0 && baseline.passed > 0;
    println(
      `${ok ? OUT.green("✔") : OUT.yellow("⚠")} Baseline: ${baseline.passed}/${baseline.total} tests passed, ${baseline.failed} failed — ${baseline.runner} in ${(baseline.durationMs / 1000).toFixed(1)}s`,
    );
  } else {
    println(`${OUT.yellow("⚠")} Baseline: no test command detected; set commands.test in .cutloose.yml`);
  }
  const eligible = scan.candidates.filter((c) => c.eligibility === "ELIGIBLE");
  const refused = scan.candidates.filter((c) => c.eligibility !== "ELIGIBLE");
  println(`${OUT.cyan("◆")} Scanned ${scan.totalPackages} packages — ${eligible.length} eligible candidate${eligible.length === 1 ? "" : "s"}, ${refused.length} refused`);
  println(`${wroteConfig ? OUT.green("✔") : OUT.cyan("•")} ${wroteConfig ? "Wrote" : "Using existing"} ${configPath} ${OUT.dim("(human approval required, auto-merge off)")}`);
  if (eligible.length) {
    println("");
    println("Top candidates:");
    for (const c of eligible.slice(0, 5)) {
      println(`  ${OUT.bold(c.name.padEnd(18))} ${c.version.padEnd(10)} ${c.usedExports.length} export(s) · ${c.callsites} call site(s) · ${c.value.packagesRemoved} pkg removed`);
    }
  }
  println("");
  println(`Next: ${OUT.cyan("npx cutloose scan --eligible-only")}  ·  ${OUT.cyan("npx cutloose trial <package>")}`);
}

// ---------------------------------------------------------------------------
// scan / candidates
// ---------------------------------------------------------------------------

function summarizeScan(scan: RepoScan) {
  const eligible = scan.candidates.filter((c) => c.eligibility === "ELIGIBLE");
  const refused = scan.candidates.filter((c) => c.eligibility !== "ELIGIBLE");
  return {
    scannedAt: scan.scannedAt,
    totalPackages: scan.totalPackages,
    directPackages: scan.directPackages,
    eligibleCount: eligible.length,
    refusedCount: refused.length,
    candidates: scan.candidates,
  };
}

interface ScanOptions extends GlobalOpts {
  eligibleOnly?: boolean;
}

function cmdScan(opts: ScanOptions, aliasJson = false): void {
  configureOutput(opts);
  const json = opts.json || aliasJson;
  try {
    const repo = repoPathOf(opts);
    const store = resolveStore(opts);
    const { repo: entry, scan } = connectAndScan(store, repo);
    const all = opts.eligibleOnly ? scan.candidates.filter((c) => c.eligibility === "ELIGIBLE") : scan.candidates;
    if (json) {
      jsonOut({
        ok: true,
        repo: { id: entry.id, path: entry.path, fullName: entry.fullName },
        ...summarizeScan(scan),
        eligibleCount: scan.candidates.filter((c) => c.eligibility === "ELIGIBLE").length,
        refusedCount: scan.candidates.filter((c) => c.eligibility !== "ELIGIBLE").length,
        candidates: all,
        ...(opts.eligibleOnly ? { filtered: "eligible-only" } : {}),
      });
      return;
    }
    printCandidatesTable(scan, all);
  } catch (e) {
    handleError(e, opts);
  }
}

function printCandidatesTable(scan: RepoScan, rows: RepoScan["candidates"]): void {
  println(`${OUT.bold(scan.repo.fullName ?? "repository")} ${OUT.dim(`· ${scan.totalPackages} packages · ${scan.directPackages} direct`)}`);
  if (rows.length === 0) {
    println(OUT.yellow("No candidates."));
    return;
  }
  const header = ["STATUS", "PACKAGE", "VERSION", "SURFACE", "VALUE", "NOTES"];
  const lines = rows.map((c) => [
    c.eligibility === "ELIGIBLE" ? OUT.green("ELIGIBLE") : OUT.yellow("REFUSED"),
    OUT.bold(c.name),
    c.version,
    `${c.usedExports.length} export·${c.callsites}c`,
    `−${c.value.packagesRemoved} pkg · ${c.value.transitiveRemoved} transitive`,
    c.eligibility === "ELIGIBLE" ? c.riskSignals.join(", ") || "—" : c.reasons.map((r) => r.code).join(", "),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...lines.map((l) => stripAnsi(l[i]).length)) + (i === lines.length ? 0 : 0));
  println(OUT.dim(header.map((h, i) => (i === header.length - 1 ? h : h.padEnd(widths[i] + 2))).join("")));
  for (const l of lines) {
    println(l.map((cell, i) => (i === l.length - 1 ? cell : cell + " ".repeat(Math.max(1, widths[i] + 2 - stripAnsi(cell).length)))).join(""));
  }
  const eligible = scan.candidates.filter((c) => c.eligibility === "ELIGIBLE");
  const refused = scan.candidates.filter((c) => c.eligibility !== "ELIGIBLE");
  println("");
  println(`${OUT.green(String(eligible.length))} eligible · ${OUT.yellow(String(refused.length))} refused` + (eligible[0] ? ` · run: ${OUT.cyan(`npx cutloose trial ${eligible[0].name}@${eligible[0].version}`)}` : ""));
  const topRefusals = new Map<string, number>();
  for (const c of refused) for (const r of c.reasons) topRefusals.set(r.code, (topRefusals.get(r.code) ?? 0) + 1);
  if (topRefusals.size) {
    println(OUT.dim("Refusal reasons: " + [...topRefusals.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join(" · ")));
  }
}

// ---------------------------------------------------------------------------
// trial
// ---------------------------------------------------------------------------

interface TrialOptions extends GlobalOpts {
  budget?: string;
  maxRounds?: string;
  maxCostUsd?: string;
  wallClockSec?: string;
  maxBreakerInputs?: string;
  wait?: boolean;
  dashboardUrl?: string;
}

function printTrialEvent(ev: TrialEvent): void {
  switch (ev.type) {
    case "trial.state_changed":
      println(`\n${OUT.bold(OUT.cyan(`[${ev.phase ?? "?"}]`))}`);
      break;
    case "log":
      if (ev.message) println(`  ${OUT.dim("·")} ${ev.message}`);
      break;
    case "candidate.created":
      println(`  ${OUT.green("✔")} candidate v${(ev.data as { version?: number })?.version ?? "?"} · ${(ev.data as { loc?: number })?.loc ?? "?"} LOC · ${(ev.data as { files?: number })?.files ?? "?"} file(s)`);
      break;
    case "counterexample.found": {
      const d = ev.data as { id?: string; input?: string; summary?: string; origin?: string };
      println(`  ${OUT.yellow("⚠")} ${OUT.bold(d.id ?? "CX")} ${OUT.dim(`[${d.origin ?? "BREAK"}]`)} ${d.input ?? ""} — ${d.summary ?? ""}`);
      break;
    }
    case "counterexample.fixed":
      println(`  ${OUT.green("✔")} ${(ev.data as { id?: string })?.id ?? "CX"} fixed in candidate v${(ev.data as { candidateVersion?: number })?.candidateVersion ?? "?"}`);
      break;
    case "breaker.batch": {
      const d = ev.data as { round?: number; cases?: number; mismatches?: number; newCounterexamples?: number };
      println(`  ${OUT.cyan("↻")} breaker round ${d.round}: ${d.cases} input(s) · ${d.mismatches} mismatch(es) · ${d.newCounterexamples} new counterexample(s)`);
      break;
    }
    case "gate.check": {
      const d = ev.data as { id?: string; name?: string; status?: string; message?: string };
      const glyph = d.status === "PASS" ? OUT.green("✔") : d.status === "SKIP" || d.status === "SKIPPED" ? OUT.gray("○") : OUT.red("✖");
      println(`  ${glyph} ${d.id} ${d.name}: ${d.status}${d.message ? ` — ${OUT.dim(d.message)}` : ""}`);
      break;
    }
    case "gate.completed":
      println(`  ${OUT.bold("Gate:")} ${(ev.data as { verdict?: string })?.verdict ?? ""}`);
      break;
    case "trial.needs_approval":
      println(`\n${OUT.green("✔")} ${ev.message ?? "Awaiting approval."}`);
      break;
    case "trial.unproven":
      println(`\n${OUT.yellow("⚠")} UNPROVEN: ${ev.message ?? ""}`);
      break;
    case "trial.refused":
      println(`\n${OUT.yellow("✖")} REFUSED: ${ev.message ?? ""}`);
      break;
    case "trial.failed":
      println(`\n${OUT.red("✖")} FAILED: ${ev.message ?? ""}`);
      break;
    case "trial.cancelled":
      println(`\n${OUT.gray("■")} CANCELLED: ${ev.message ?? ""}`);
      break;
    default:
      break;
  }
}

async function cmdTrial(targetSpec: string, opts: TrialOptions): Promise<void> {
  configureOutput(opts);
  const json = Boolean(opts.json);
  try {
    const { name, version } = parseTargetSpec(targetSpec);
    const repo = repoPathOf(opts);
    const store = resolveStore(opts);
    const budget = parseBudget(opts.budget);
    const rounds = opts.maxRounds ? Number(opts.maxRounds) : undefined;
    if (opts.maxRounds && (!Number.isFinite(rounds) || (rounds as number) <= 0)) fail(2, `Invalid --max-rounds "${opts.maxRounds}"`, opts);
    const wallClockFlag = opts.wallClockSec !== undefined ? Number(opts.wallClockSec) : undefined;
    if (opts.wallClockSec !== undefined && (!Number.isFinite(wallClockFlag) || (wallClockFlag as number) <= 0)) fail(2, `Invalid --wall-clock "${opts.wallClockSec}"`, opts);
    const maxCostFlag = opts.maxCostUsd !== undefined ? Number(opts.maxCostUsd) : undefined;
    if (opts.maxCostUsd !== undefined && (!Number.isFinite(maxCostFlag) || (maxCostFlag as number) < 0)) fail(2, `Invalid --max-cost "${opts.maxCostUsd}"`, opts);
    const maxInputsFlag = opts.maxBreakerInputs !== undefined ? Number(opts.maxBreakerInputs) : undefined;
    if (opts.maxBreakerInputs !== undefined && (!Number.isFinite(maxInputsFlag) || (maxInputsFlag as number) <= 0)) fail(2, `Invalid --max-breaker-inputs "${opts.maxBreakerInputs}"`, opts);
    const budgetsOverride = {
      ...(budget.maxCostUsd !== undefined ? { maxCostUsd: budget.maxCostUsd } : {}),
      ...(budget.wallClockSec !== undefined ? { wallClockSec: budget.wallClockSec } : {}),
      ...(wallClockFlag !== undefined ? { wallClockSec: Math.round(wallClockFlag as number) } : {}),
      ...(maxCostFlag !== undefined ? { maxCostUsd: maxCostFlag as number } : {}),
      ...(maxInputsFlag !== undefined ? { maxBreakerInputsTotal: Math.round(maxInputsFlag as number) } : {}),
      ...(rounds !== undefined ? { maxBreakerRounds: rounds as number, maxRepairRounds: rounds as number } : {}),
    };
    if (!json) {
      const brief = { name, version: version ?? "installed" };
      println(`${OUT.bold("Cutloose trial")} · ${brief.name}@${brief.version} · ${OUT.dim(repo)}`);
    }
    const res = await runTrial({
      store,
      repoPath: repo,
      target: name,
      ...(version ? { version } : {}),
      ...(opts.config ? { policyPath: resolve(opts.config) } : {}),
      ...(Object.keys(budgetsOverride).length ? { budgetsOverride } : {}),
      ...(opts.dashboardUrl ? { dashboardUrl: opts.dashboardUrl } : {}),
      onEvent: (ev) => {
        if (json) process.stdout.write(JSON.stringify(ev) + "\n");
        else if (!opts.quiet) printTrialEvent(ev);
      },
    });
    const code = exitCodeForOutcome(res.trial.state);
    if (json) {
      process.stdout.write(
        JSON.stringify({
          type: "trial.result",
          ok: res.trial.state === "AWAITING_APPROVAL" || res.trial.state === "SHIPPED",
          outcome: res.trial.state,
          code: res.code ?? null,
          reason: res.reason ?? null,
          trialId: res.trial.id,
          exitCode: code,
          gateVerdict: res.gateReport?.verdict ?? null,
          proofId: res.proof?.proofId ?? null,
          trial: res.trial,
        }) + "\n",
      );
    } else {
      const color = stateColor(res.trial.state);
      println("");
      println(`${color("■")} ${OUT.bold(res.trial.state)}${res.code ? ` ${OUT.dim(`(${res.code})`)}` : ""}${res.reason ? ` — ${res.reason}` : ""}`);
      println(`  trial ${OUT.cyan(res.trial.id)}${res.proof ? ` · proof ${res.proof.proofId}` : ""}`);
      if (res.trial.state === "AWAITING_APPROVAL") {
        println(`  ${OUT.green("Next:")} review the proof, then run ${OUT.cyan(`npx cutloose approve ${res.trial.id}`)}`);
      } else if (res.trial.state === "SHIPPED") {
        println(`  PR: ${res.trial.pr?.url ?? "(local patch)"}`);
      } else if (res.trial.state === "UNPROVEN" || res.trial.state === "REFUSED") {
        println(`  ${OUT.dim("No PR was opened. Inspect the evidence: npx cutloose status " + res.trial.id)}`);
      }
    }
    process.exitCode = code;
  } catch (e) {
    handleError(e, opts);
  }
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

interface StatusOptions extends GlobalOpts {
  watch?: boolean;
  watchInterval?: string;
}

function printTrialSummary(trial: Trial, gate: GateReport | null): void {
  const color = stateColor(trial.state);
  println(`${OUT.bold(trial.target.name + "@" + trial.target.version)} · ${OUT.dim(trial.repo.fullName)}${trial.repo.commitSha ? OUT.dim(`@${trial.repo.commitSha.slice(0, 8)}`) : ""}`);
  println(`State: ${color(OUT.bold(trial.state))}${trial.outcomeCode ? ` ${OUT.dim(`(${trial.outcomeCode})`)}` : ""}${trial.outcomeReason ? ` — ${trial.outcomeReason}` : ""}`);
  println(`Trial: ${OUT.cyan(trial.id)} · created ${trial.createdAt} · updated ${trial.updatedAt}`);
  if (trial.phases.length) {
    println("Phases:");
    for (const p of trial.phases) {
      const glyph = p.status === "ok" ? OUT.green("✔") : p.status === "refused" || p.status === "unproven" ? OUT.yellow("⚠") : OUT.red("✖");
      println(`  ${glyph} ${p.phase.padEnd(10)} ${p.status}${p.summary ? ` — ${OUT.dim(p.summary.slice(0, 160))}` : ""}`);
    }
  }
  if (gate) {
    println(`Gate: ${gate.verdict === "PASS" ? OUT.green("PASS") : OUT.red(gate.verdict)}`);
    for (const c of gate.checks) {
      const glyph = c.status === "PASS" ? OUT.green("✔") : c.status === "SKIPPED" ? OUT.gray("○") : OUT.red("✖");
      println(`  ${glyph} ${c.id} ${c.name}: ${c.status}${c.message ? ` ${OUT.dim("— " + c.message)}` : ""}`);
    }
  }
  if (trial.pr) {
    println(`PR: ${trial.pr.provider === "github" ? trial.pr.url : `local patch (provider: local) · branch ${trial.pr.branch}`}`);
  } else if (trial.proofId) {
    println(`Proof: ${trial.proofId}`);
  }
}

async function cmdStatus(trialId: string, opts: StatusOptions): Promise<void> {
  configureOutput(opts);
  const store = resolveStore(opts);
  const trial = store.getTrial(trialId);
  if (!trial) fail(1, `Trial ${trialId} not found in ${store.root}`, opts);
  const gate = store.readArtifactJson<GateReport>(trialId, "gate-report.json");
  if (opts.json && !opts.watch) {
    jsonOut({ ok: true, trial, gateReport: gate ?? null, proof: store.readArtifactJson<ProofBundle>(trialId, "proof.json") });
    return;
  }
  if (!opts.json) printTrialSummary(trial, gate);
  else process.stdout.write(JSON.stringify({ type: "trial.snapshot", trial }) + "\n");

  if (opts.watch) {
    let lastSeq = 0;
    const existing = store.readEvents(trialId);
    for (const ev of existing) {
      lastSeq = Math.max(lastSeq, ev.seq);
      if (opts.json) process.stdout.write(JSON.stringify(ev) + "\n");
      else if (!["trial.state_changed", "evidence.appended", "log"].includes(ev.type)) printTrialEvent(ev);
    }
    const intervalMs = Math.max(200, Number(opts.watchInterval ?? "1000") || 1000);
    const terminal = new Set(["SHIPPED", "UNPROVEN", "REFUSED", "FAILED", "CANCELLED", "AWAITING_APPROVAL"]);
    for (;;) {
      const fresh = store.readEvents(trialId, lastSeq);
      for (const ev of fresh) {
        lastSeq = Math.max(lastSeq, ev.seq);
        if (opts.json) process.stdout.write(JSON.stringify(ev) + "\n");
        else printTrialEvent(ev);
      }
      const cur = store.getTrial(trialId);
      if (!cur) break;
      if (terminal.has(cur.state) && fresh.length === 0) {
        if (!opts.json) {
          const color = stateColor(cur.state);
          println(`\n${color("■")} ${OUT.bold(cur.state)}${cur.outcomeCode ? ` ${OUT.dim(`(${cur.outcomeCode})`)}` : ""}${cur.outcomeReason ? ` — ${cur.outcomeReason}` : ""}`);
        } else {
          process.stdout.write(JSON.stringify({ type: "status.final", state: cur.state, outcomeCode: cur.outcomeCode ?? null, outcomeReason: cur.outcomeReason ?? null }) + "\n");
        }
        break;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
}

// ---------------------------------------------------------------------------
// approve / cancel
// ---------------------------------------------------------------------------

interface ApproveOptions extends GlobalOpts {
  yes?: boolean;
  openPr?: boolean;
  dashboardUrl?: string;
}

async function askYes(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const ans = await rl.question(question);
    return /^y(es)?$/i.test(ans.trim());
  } finally {
    rl.close();
  }
}

async function cmdApprove(trialId: string, opts: ApproveOptions): Promise<void> {
  configureOutput(opts);
  try {
    const store = resolveStore(opts);
    const trial = store.getTrial(trialId);
    if (!trial) fail(1, `Trial ${trialId} not found in ${store.root}`, opts);
    if (trial.state !== "AWAITING_APPROVAL") {
      fail(1, `Trial ${trialId} is ${trial.state}; only trials in AWAITING_APPROVAL can be approved.`, opts, { state: trial.state });
    }
    const gate = store.readArtifactJson<GateReport>(trialId, "gate-report.json");
    const plan = store.readArtifactJson<{ title: string; body: string; branch: string; baseBranch: string }>(trialId, "pr-plan.json");
    const changes = store.readArtifactJson<{ changes: { path: string; change: string }[] }>(trialId, "changes.json");
    if (!opts.json) {
      println(`${OUT.bold("Human approval required")} — Cutloose never opens a PR or merges automatically.`);
      println(`  Trial:   ${OUT.cyan(trialId)} · ${trial.target.name}@${trial.target.version} · gate ${gate?.verdict ?? "?"}`);
      println(`  Branch:  ${plan?.branch ?? "?"} → ${plan?.baseBranch ?? "main"}`);
      println(`  Changes: ${changes?.changes.length ?? 0} file(s)${changes ? ` (${changes.changes.map((c) => c.path).slice(0, 4).join(", ")}${changes.changes.length > 4 ? ", …" : ""})` : ""}`);
      if (!process.env.GITHUB_TOKEN && !process.env.GH_TOKEN) {
        println(OUT.dim("  GitHub token not set: approval will prepare a local reviewable patch (provider: local)."));
      }
    }
    if (!opts.yes) {
      if (!process.stdin.isTTY) fail(2, "Approval requires a human confirmation. Re-run with --yes in non-interactive sessions.", opts);
      const ok = await askYes(`Approve and ${process.env.GITHUB_TOKEN || process.env.GH_TOKEN ? "open a PR" : "prepare the local patch"}? [y/N] `);
      if (!ok) fail(13, "Approval declined; trial remains awaiting approval.", opts);
    }
    const res = await approveTrial(store, trialId, opts.dashboardUrl ? { dashboardUrl: opts.dashboardUrl } : {});
    const exit = 0;
    if (opts.json) {
      jsonOut({ ok: true, trialId, state: res.trial.state, pr: res.pr, exitCode: exit });
    } else {
      println("");
      if (res.pr.provider === "github") {
        println(`${OUT.green("✔")} PR #${res.pr.number} opened: ${res.pr.url}`);
      } else {
        println(`${OUT.green("✔")} Local reviewable patch prepared ${OUT.dim("(provider: local — no GitHub remote/token)")}`);
        println(`  branch: ${res.pr.branch} · patch: ${store.artifactPath(trialId, "changes.patch")}`);
        println(`  changes: ${store.artifactPath(trialId, "changes.json")} · PR body: ${store.artifactPath(trialId, "pr-body.md")}`);
      }
      println(`  trial state: ${OUT.green(res.trial.state)}`);
    }
    process.exitCode = exit;
  } catch (e) {
    handleError(e, opts);
  }
}

async function cmdCancel(trialId: string, opts: GlobalOpts): Promise<void> {
  configureOutput(opts);
  try {
    const store = resolveStore(opts);
    const trial = await cancelTrial(store, trialId);
    if (opts.json) jsonOut({ ok: true, trialId, state: trial.state, exitCode: trial.state === "CANCELLED" ? 13 : 0 });
    else println(`${trial.state === "CANCELLED" ? OUT.gray("■") : OUT.yellow("⚠")} Trial ${trialId}: ${trial.state}`);
    if (trial.state === "CANCELLED") process.exitCode = 0;
  } catch (e) {
    handleError(e, opts);
  }
}

// ---------------------------------------------------------------------------
// replay / verify-proof / export
// ---------------------------------------------------------------------------

interface ReplayOptionsCli extends GlobalOpts {
  offline?: boolean;
  bundle?: string;
  requireFull?: boolean;
  mutation?: boolean;
  bundleOnly?: boolean;
  fast?: boolean;
  keepWorkDir?: boolean;
  timeout?: string;
}

function printReplayReport(report: ReplayReport, json: boolean): void {
  if (json) {
    jsonOut(report);
    return;
  }
  for (const c of report.checks) {
    const badge = c.skipped ? OUT.gray("SKIP") : c.ok ? OUT.green(" OK ") : OUT.red("FAIL");
    println(`[${badge}] ${OUT.bold(c.id)} ${c.name} — ${c.message}`);
  }
  println("");
  const verdict = report.ok ? OUT.green(OUT.bold("REPLAY PASSED")) : OUT.red(OUT.bold("REPLAY FAILED"));
  println(`${verdict} · mode ${report.mode} · ${report.checks.filter((c) => c.ok && !c.skipped).length}/${report.checks.filter((c) => !c.skipped).length} checks · ${(report.durationMs / 1000).toFixed(1)}s`);
  if (report.proofId) println(OUT.dim(`proof ${report.proofId}${report.proofContentHash ? ` · content ${report.proofContentHash.slice(0, 30)}…` : ""}`));
  for (const n of report.notes) if (n.startsWith("Repository checkout") || n.includes("skipped")) println(OUT.dim(`note: ${n}`));
}

async function cmdReplay(trialId: string | undefined, opts: ReplayOptionsCli): Promise<void> {
  configureOutput(opts);
  try {
    const common = {
      requireFull: Boolean(opts.requireFull),
      runMutation: opts.mutation === false || opts.fast ? false : true,
      ...(opts.bundleOnly ? { repoPath: null } : opts.repo !== undefined ? { repoPath: resolve(opts.repo) } : {}),
      ...(opts.timeout ? { timeoutMs: Number(opts.timeout) * 1000 } : {}),
      ...(opts.keepWorkDir ? { keepWorkDir: true } : {}),
      onProgress: opts.json || opts.quiet ? undefined : (line: string) => println(OUT.dim(`  … ${line}`)),
    };
    let report: ReplayReport;
    if (opts.bundle) {
      const dir = resolve(opts.bundle);
      if (!existsSync(dir)) fail(2, `Bundle directory not found: ${dir}`, opts);
      report = await replayFromDir(dir, common);
    } else {
      if (!trialId) fail(2, "Provide a trial id or --bundle <dir>.", opts);
      const store = resolveStore(opts);
      if (!store.getTrial(trialId)) fail(1, `Trial ${trialId} not found in ${store.root}`, opts);
      report = await replayFromStore(store, trialId, common);
    }
    printReplayReport(report, Boolean(opts.json));
    process.exitCode = report.ok ? 0 : 12;
  } catch (e) {
    handleError(e, opts);
  }
}

interface VerifyOptions extends GlobalOpts {
  bundle?: string;
}

function cmdVerifyProof(proofFile: string, opts: VerifyOptions): void {
  configureOutput(opts);
  try {
    const file = resolve(proofFile);
    if (!existsSync(file)) fail(2, `Proof file not found: ${file}`, opts);
    let proof: ProofBundle;
    try {
      proof = JSON.parse(readFileSync(file, "utf8")) as ProofBundle;
    } catch (e) {
      fail(12, `Proof is not valid JSON: ${e instanceof Error ? e.message : String(e)}`, opts);
    }
    const checks: ReplayCheck[] = [];
    const standalone = verifyProofStandalone(proof);
    checks.push(...standalone.checks);

    // If the proof belongs to a trial in the local store, verify the full bundle too.
    const store = resolveStore(opts);
    const inStore = proof.trialId ? store.getTrial(proof.trialId) : null;
    if (inStore) {
      const recorded = store.readArtifactJson<ProofBundle>(proof.trialId, "proof.json");
      const sameProof = recorded && recorded.proofId === proof.proofId;
      checks.push({
        id: "S6",
        name: "Store trial match",
        ok: Boolean(sameProof),
        message: sameProof ? `matches recorded proof ${proof.proofId} of trial ${proof.trialId}` : `store trial ${proof.trialId} has a different proof id`,
      });
      const bundle = loadBundleFromStore(store, proof.trialId);
      for (const c of verifyBundleIntegrity(bundle).checks) checks.push({ ...c, id: `B-${c.id}`, name: `[bundle] ${c.name}` });
    } else if (opts.bundle) {
      const bundle = loadBundleFromDir(resolve(opts.bundle));
      if (bundle.trial.id !== proof.trialId) {
        checks.push({ id: "S6", name: "Bundle trial match", ok: false, message: `bundle trial ${bundle.trial.id} ≠ proof trial ${proof.trialId}` });
      } else {
        for (const c of verifyBundleIntegrity(bundle).checks) checks.push({ ...c, id: `B-${c.id}`, name: `[bundle] ${c.name}` });
      }
    } else {
      checks.push({ id: "S6", name: "Store/bundle context", ok: true, skipped: true, message: "no local trial or --bundle supplied; standalone proof checks only" });
    }
    const ok = checks.filter((c) => !c.skipped).every((c) => c.ok);
    if (opts.json) {
      jsonOut({ ok, proofId: proof.proofId, trialId: proof.trialId, contentHash: standalone.contentHash, checks });
    } else {
      for (const c of checks) {
        const badge = c.skipped ? OUT.gray("SKIP") : c.ok ? OUT.green(" OK ") : OUT.red("FAIL");
        println(`[${badge}] ${OUT.bold(c.id)} ${c.name} — ${c.message}`);
      }
      println("");
      println(ok ? OUT.green(OUT.bold("PROOF VALID")) : OUT.red(OUT.bold("PROOF INVALID")));
      println(OUT.dim(`content ${standalone.contentHash}`));
    }
    process.exitCode = ok ? 0 : 12;
  } catch (e) {
    handleError(e, opts);
  }
}

async function cmdExport(trialId: string, dest: string | undefined, opts: GlobalOpts): Promise<void> {
  configureOutput(opts);
  try {
    const store = resolveStore(opts);
    if (!store.getTrial(trialId)) fail(1, `Trial ${trialId} not found in ${store.root}`, opts);
    const dir = resolve(dest ?? join(".cutloose", "bundles", trialId));
    const res = writeBundleToDir(store, trialId, dir);
    if (opts.json) jsonOut({ ok: true, trialId, ...res });
    else println(`${OUT.green("✔")} Exported trial ${trialId} → ${res.dir} (${res.files.length} files)`);
  } catch (e) {
    handleError(e, opts);
  }
}

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

interface ConfigOptions extends GlobalOpts {
  validate?: boolean;
  explain?: boolean;
}

function cmdConfig(opts: ConfigOptions): void {
  configureOutput(opts);
  try {
    const repo = repoPathOf(opts);
    const path = opts.config ? resolve(opts.config) : join(repo, ".cutloose.yml");
    const loaded = loadPolicy(repo, opts.config);
    if (opts.validate) {
      const ok = loaded.errors.length === 0;
      if (opts.json) jsonOut({ ok, errors: loaded.errors, path: loaded.loadedFrom ?? path, policyHash: policySnapshot(loaded.config).hash });
      else if (ok) println(`${OUT.green("✔")} Policy valid ${OUT.dim(`(${loaded.loadedFrom ?? "defaults"})`)} · hash ${policySnapshot(loaded.config).hash.slice(0, 24)}…`);
      else println(`${OUT.red("✖")} Policy invalid: ${loaded.errors.join("; ")}`);
      process.exitCode = ok ? 0 : 2;
      return;
    }
    const snap = policySnapshot(loaded.config, loaded.loadedFrom);
    if (opts.json) {
      jsonOut({ ok: loaded.errors.length === 0, path: loaded.loadedFrom ?? null, hash: snap.hash, config: loaded.config, errors: loaded.errors });
      return;
    }
    if (opts.explain) {
      const c = loaded.config;
      println(`${OUT.bold("Effective policy")} ${OUT.dim(loaded.loadedFrom ?? "(defaults)")} · hash ${snap.hash.slice(0, 24)}…`);
      println(`  Scope:        ${c.scope.ecosystems.join(", ")} · max ${c.scope.maxUsedExports} used exports · baseline tests ${c.scope.requireBaselineTests ? "required" : "optional"} · impure packages ${c.scope.allowImpurePackages ? "allowed" : "refused"}`);
      println(`  Eligibility:  allow=[${c.eligibility.allow.join(", ")}] deny=[${c.eligibility.deny.join(", ")}]`);
      println(`  Budgets:      ${c.budgets.wallClockSec}s wall clock · $${c.budgets.maxCostUsd} cost cap · ${c.budgets.maxBreakerRounds} breaker rounds · ${c.budgets.maxRepairRounds} repair rounds · ${c.budgets.maxBreakerInputsTotal} breaker inputs · ${c.budgets.maxCandidateFiles} files / ${c.budgets.maxCandidateLoc} LOC`);
      println(`  Verification: mutation ≥ ${c.verification.mutationScoreThreshold} · similarity < ${c.verification.similarityThreshold} · strict errors ${c.verification.strictErrorMessages}`);
      println(`  Approval:     human approval ${c.approval.requireHuman ? "required" : "?"} · auto-merge ${c.approval.autoMerge ? "ON (never supported)" : "off"}`);
      println(`  Shipping:     branch prefix ${c.shipping.branchPrefix} · proof in repo ${c.shipping.includeProofInRepo} · permanent tests ${c.shipping.addPermanentTests}`);
      println(`  Commands:     test=${c.commands.test ?? "—"} · typecheck=${c.commands.typecheck ?? "—"} · build=${c.commands.build ?? "—"}`);
      println(`  Models:       provider=${c.models.provider ?? "auto"} · builder=${c.models.builder ?? "default"} · breaker=${c.models.breaker ?? "default"}`);
      return;
    }
    if (loaded.errors.length) {
      println(`${OUT.red("✖")} Policy errors: ${loaded.errors.join("; ")}`);
      process.exitCode = 2;
      return;
    }
    process.stdout.write(policyToYaml(loaded.config));
  } catch (e) {
    handleError(e, opts);
  }
}

// ---------------------------------------------------------------------------
// judge-check (delegates to scripts/judge-check.ts)
// ---------------------------------------------------------------------------

function cmdJudgeCheck(opts: GlobalOpts & { allowNoSandbox?: boolean }): void {
  configureOutput(opts);
  const script = join(REPO_ROOT, "scripts", "judge-check.ts");
  if (!existsSync(script)) fail(1, `judge-check script not found at ${script} (run from the Cutloose repository).`, opts);
  const tsxCli = join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const args = [tsxCli, script, ...(opts.json ? ["--json"] : []), ...(opts.allowNoSandbox ? ["--allow-no-sandbox"] : [])];
  const res = spawnSync(process.execPath, args, { stdio: "inherit", cwd: process.cwd(), env: process.env });
  process.exitCode = res.status ?? 1;
}

// ---------------------------------------------------------------------------
// program
// ---------------------------------------------------------------------------

function buildProgram(): Command {
  const program = new Command();
  program
    .name("cutloose")
    .description("Cutloose — autonomous dependency removal, verified by an adversarial Builder/Breaker loop.\nKeep the behavior. Cut the dependency.")
    .version("0.1.0", "-v, --version", "print version")
    .option("-C, --repo <path>", "repository path (default: current directory)")
    .option("--config <file>", "path to .cutloose.yml")
    .option("--store <dir>", "store directory (default: <cwd>/.cutloose/store, or CUTLOOSE_STORE_DIR)")
    .option("--json", "machine-readable output")
    .option("--no-color", "disable ANSI colors (also honors NO_COLOR)")
    .option("--verbose", "verbose diagnostics")
    .option("--quiet", "suppress progress lines")
    .showHelpAfterError();

  const g = (cmd: Command): GlobalOpts => cmd.optsWithGlobals() as GlobalOpts;

  program
    .command("init")
    .description("detect the repository, write .cutloose.yml, run a baseline check and scan candidates")
    .option("-y, --yes", "accept defaults without prompting")
    .action(async (_opts, cmd) => {
      await cmdInit({ ...g(cmd), ...(cmd.opts() as { yes?: boolean }) });
    });

  program
    .command("scan")
    .description("analyze the dependency surface and list eligibility + ranked candidates")
    .option("--eligible-only", "show only eligible candidates")
    .action((_opts, cmd) => {
      const o = g(cmd) as ScanOptions;
      o.eligibleOnly = Boolean((cmd.opts() as { eligibleOnly?: boolean }).eligibleOnly);
      cmdScan(o);
    });

  program
    .command("candidates")
    .description("alias for scan --eligible-only")
    .option("--eligible-only", "show only eligible candidates (default)")
    .action((_opts, cmd) => {
      const o = g(cmd) as ScanOptions;
      cmdScan({ ...o, eligibleOnly: true }, false);
    });

  program
    .command("trial <pkg>")
    .description("start a removal trial for <pkg>[@version] and stream it until it stops")
    .option("--budget <value>", "budget: USD (e.g. 5), seconds (300s) or minutes (20m)")
    .option("--max-rounds <n>", "maximum Breaker/Repair rounds")
    .option("--wall-clock <seconds>", "wall-clock budget in seconds")
    .option("--max-cost <usd>", "cost cap in USD")
    .option("--max-breaker-inputs <n>", "maximum total Breaker inputs across rounds")
    .option("--wait", "wait for completion (default)", true)
    .option("--dashboard-url <url>", "base URL included in the PR body")
    .action(async (pkg: string, _opts, cmd) => {
      await cmdTrial(pkg, { ...g(cmd), ...(cmd.opts() as Partial<TrialOptions>) });
    });

  program
    .command("status <trial-id>")
    .description("show current state, phases, gate checks and proof for a trial")
    .option("--watch", "stream events until the trial stops")
    .option("--watch-interval <ms>", "poll interval for --watch (default 1000)")
    .action(async (trialId: string, _opts, cmd) => {
      await cmdStatus(trialId, { ...g(cmd), ...(cmd.opts() as Partial<StatusOptions>) });
    });

  program
    .command("approve <trial-id>")
    .description("human approval: open a PR (GitHub) or prepare a local reviewable patch after Gate PASS")
    .option("-y, --yes", "confirm approval non-interactively")
    .option("--open-pr", "open a PR if a GitHub remote and token are configured (default when available)")
    .option("--dashboard-url <url>", "base URL included in the PR body")
    .action(async (trialId: string, _opts, cmd) => {
      await cmdApprove(trialId, { ...g(cmd), ...(cmd.opts() as Partial<ApproveOptions>) });
    });

  program
    .command("cancel <trial-id>")
    .description("cancel a running or awaiting-approval trial")
    .action(async (trialId: string, _opts, cmd) => {
      await cmdCancel(trialId, g(cmd));
    });

  program
    .command("replay [trial-id]")
    .description("offline deterministic re-verification from stored artifacts (no API keys, no network)")
    .option("--offline", "offline mode (default; kept for compatibility)")
    .option("--bundle <dir>", "replay a self-contained bundle directory instead of a store trial")
    .option("--require-full", "fail unless repository-level replay (tests, typecheck, gate) runs")
    .option("--bundle-only", "replay only from the bundle (no repository checkout; repo-level checks are marked skipped)")
    .option("--no-mutation", "skip mutation calibration re-execution")
    .option("--fast", "skip mutation calibration re-execution")
    .option("--keep-work-dir", "keep temporary replay workspaces for inspection")
    .option("--timeout <seconds>", "timeout for repository test commands")
    .action(async (trialId: string | undefined, _opts, cmd) => {
      await cmdReplay(trialId, { ...g(cmd), ...(cmd.opts() as Partial<ReplayOptionsCli>) });
    });

  program
    .command("verify-proof <proof-json>")
    .description("verify proof signature, hashes and evidence chain (and the full bundle when available)")
    .option("--bundle <dir>", "verify against a bundle directory")
    .action((file: string, _opts, cmd) => {
      cmdVerifyProof(file, { ...g(cmd), ...(cmd.opts() as Partial<VerifyOptions>) });
    });

  program
    .command("export <trial-id> [dest]")
    .description("export a trial (record, artifacts, ledger, events) into a self-contained bundle directory")
    .action(async (trialId: string, dest: string | undefined, _opts, cmd) => {
      await cmdExport(trialId, dest, g(cmd));
    });

  program
    .command("config")
    .description("show, validate or explain the effective policy")
    .option("--validate", "validate .cutloose.yml and exit 2 on errors")
    .option("--explain", "human-readable summary of the effective policy")
    .action((_opts, cmd) => {
      cmdConfig({ ...g(cmd), ...(cmd.opts() as Partial<ConfigOptions>) });
    });

  program
    .command("judge-check")
    .description("offline judge path: tests, proofs, replay, planted bug, claims (no API keys, no network)")
    .option("--allow-no-sandbox", "continue with explicit skips when sandbox tooling is unavailable")
    .action((_opts, cmd) => {
      cmdJudgeCheck({ ...g(cmd), ...(cmd.opts() as { allowNoSandbox?: boolean }) });
    });

  return program;
}

const isMain = (() => {
  try {
    return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return true;
  }
})();
void isMain;

const program = buildProgram();
program.exitOverride();
try {
  await program.parseAsync(process.argv);
} catch (e) {
  if (e instanceof CommanderError) {
    // Usage errors exit 2; --help/--version exit 0.
    process.exit(e.exitCode === 0 ? 0 : 2);
  }
  throw e;
}
