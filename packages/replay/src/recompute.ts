import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  canonicalJson,
  compareOutcomes,
  nowIso,
  sha256Hex,
  sha256Ref,
  type BaselineSnapshot,
  type Candidate,
  type CaseSpec,
  type ContractSpec,
  type GateReport,
  type MutationReport,
  type Outcome,
  type PolicyConfig,
  type TestSnapshot,
} from "@cutloose/core";
import {
  caseHash,
  caseToExpr,
  compareCaseSets,
  compileCandidateForOracle,
  type CaseComparison,
  type OracleModuleRef,
} from "@cutloose/oracle";
import {
  computeSimilarity,
  evaluateGate,
  runMutationCalibration,
  scanCandidateStatic,
  verifyWhitelist,
  type AllowedChange,
  type DifferentialSummary as GateDifferentialSummary,
  type GateEvaluateInput,
} from "@cutloose/gate";
import { detectRunner, diffSnapshots, runTests } from "@cutloose/recorder";
import { analyzeUsage, listRepoSourceFiles } from "@cutloose/analyzer";
import { runCommandLine } from "@cutloose/sandbox";
import { copyWorkspace, snapshotFiles, type ChangesArtifact } from "@cutloose/engine";
import type { RecomputeSummary, ReplayCheck, ReplayReport, TrialBundle } from "./types.js";
import { allChecksOk } from "./types.js";
import { parseArtifact, verifyBundleIntegrity } from "./verify.js";

export interface ReplayOptions {
  /**
   * Repository checkout used for repository-level replay (tests, typecheck, whitelist).
   * - undefined: use the repo path recorded in the trial when it still exists
   * - null: bundle-only replay (no repository access)
   * - string: path to a checkout of the recorded repository
   */
  repoPath?: string | null;
  /** Re-run repository tests/typecheck and recompute the Gate (default true when a repo is available). */
  runTests?: boolean;
  /** Re-run mutation calibration (default true). */
  runMutation?: boolean;
  /** Require full repository-level replay; fail if no repository checkout is available. */
  requireFull?: boolean;
  workRoot?: string;
  timeoutMs?: number;
  keepWorkDir?: boolean;
  onProgress?: (line: string) => void;
}

interface OriginalPackageArtifact {
  target: { name: string; version: string };
  mainRel: string;
  moduleType: string;
  files: { path: string; contentBase64: string }[];
}

export type { OriginalPackageArtifact };

function sampleEvenly<T>(items: T[], n: number): T[] {
  if (items.length <= n) return [...items];
  const out: T[] = [];
  const step = items.length / n;
  for (let i = 0; i < n; i++) out.push(items[Math.min(items.length - 1, Math.floor(i * step))]);
  return out;
}

function detectSecretHits(text: string): string[] {
  const hits: string[] = [];
  const patterns = [
    /\bsk-[A-Za-z0-9_-]{16,}\b/g,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  ];
  for (const p of patterns) {
    let m: RegExpExecArray | null;
    while ((m = p.exec(text))) {
      hits.push(m[0]);
      if (hits.length > 10) return hits;
    }
  }
  return hits;
}

function depKeySet(manifest: Record<string, unknown>): Set<string> {
  const s = new Set<string>();
  for (const sec of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const map = manifest[sec] as Record<string, string> | undefined;
    if (map) for (const k of Object.keys(map)) s.add(`${sec}:${k}`);
  }
  return s;
}

/** Extract the recorded original package artifact into a package root directory. */
export function restoreOriginalPackage(originalPkg: OriginalPackageArtifact, destRoot: string): { modulePath: string; problems: string[] } {
  const problems: string[] = [];
  for (const f of originalPkg.files) {
    const rel = f.path.replace(/\\/g, "/");
    if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) {
      problems.push(`unsafe path in original-package artifact: ${rel}`);
      continue;
    }
    const dest = join(destRoot, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, Buffer.from(f.contentBase64, "base64"));
  }
  const modulePath = join(destRoot, originalPkg.mainRel.replace(/\\/g, "/"));
  if (!existsSync(modulePath)) problems.push(`main file missing after restore: ${originalPkg.mainRel}`);
  return { modulePath, problems };
}

/**
 * Offline replay of a recorded trial.
 *
 * Always runs (no API keys, no network, no LLM):
 *  - bundle integrity (signature, ledger chain, artifact/contract/corpus/candidate hashes, gate binding)
 *  - differential re-execution on the recorded corpus: recorded original package vs recorded candidate
 *  - determinism screen (repeat execution)
 *  - clean-room similarity recomputation
 *  - mutation calibration re-execution (optional, default on)
 *
 * When a repository checkout is available, additionally (full-replay):
 *  - re-run baseline tests on the pristine tree and compare to the recorded baseline
 *  - apply the recorded change set and re-run the repository test suite (per-test diff)
 *  - re-run typecheck/build
 *  - recompute the diff whitelist, value metrics and the Gate G0–G11 verdict
 *
 * Any divergence between recomputed and recorded results fails the corresponding check.
 */
export async function replayTrialBundle(bundle: TrialBundle, opts: ReplayOptions = {}): Promise<ReplayReport> {
  const t0 = Date.now();
  const startedAt = nowIso();
  const checks: ReplayCheck[] = [];
  const notes: string[] = [];
  const progress = (line: string): void => {
    opts.onProgress?.(line);
  };
  const add = (id: string, name: string, ok: boolean, message: string, details?: unknown): void => {
    checks.push({ id, name, ok, message, ...(details !== undefined ? { details } : {}) });
  };
  const skip = (id: string, name: string, message: string): void => {
    checks.push({ id, name, ok: true, skipped: true, message });
  };

  const integrity = verifyBundleIntegrity(bundle);
  checks.push(...integrity.checks);
  const proof = integrity.proof;
  const contract = integrity.contract;
  const candidate = integrity.artifacts.candidate;
  const gateRecorded = integrity.artifacts.gateReport;

  const corpusDoc = parseArtifact<{ cases: { bucket: string; case: CaseSpec }[] }>(bundle.artifacts, "corpus.json");
  const expectedDoc = parseArtifact<{ expected: Record<string, Outcome> }>(bundle.artifacts, "corpus-expected.json");
  const differentialRecorded = parseArtifact<GateDifferentialSummary>(bundle.artifacts, "differential.json");
  const gateInputRecorded = parseArtifact<GateEvaluateInput>(bundle.artifacts, "gate-input.json");
  const mutationRecorded = parseArtifact<MutationReport>(bundle.artifacts, "mutation-report.json");
  const mutationCorpusDoc = parseArtifact<{ cases: CaseSpec[] }>(bundle.artifacts, "mutation-corpus.json");
  const originalPkg = parseArtifact<OriginalPackageArtifact>(bundle.artifacts, "original-package.json");
  const baselineRecorded = parseArtifact<BaselineSnapshot>(bundle.artifacts, "baseline.json");
  const afterRecorded = parseArtifact<TestSnapshot>(bundle.artifacts, "after-tests.json");
  const policyCfg = parseArtifact<PolicyConfig>(bundle.artifacts, "policy.json");
  const changes = parseArtifact<ChangesArtifact>(bundle.artifacts, "changes.json");
  const loopRecorded = parseArtifact<Record<string, number>>(bundle.artifacts, "loop-stats.json");

  const summary: RecomputeSummary = {};
  const workRoot = opts.workRoot ?? join(process.cwd(), ".cutloose", "tmp", "replay");
  const workDir = join(workRoot, `replay-${bundle.trial.id}-${randomBytes(3).toString("hex")}`);
  mkdirSync(workDir, { recursive: true });
  let mode: ReplayReport["mode"] = "hashes-only";

  try {
    // Trials that stopped before a candidate existed (refused / unproven / failed / cancelled)
    // have no behavioral corpus to replay; bundle integrity is the complete check.
    const noGateOutcomes = ["REFUSED", "UNPROVEN", "FAILED", "CANCELLED"];
    if (!corpusDoc && noGateOutcomes.includes(bundle.trial.state)) {
      add(
        "R0",
        "Replay applicability",
        integrity.ok,
        `trial ended ${bundle.trial.state}${bundle.trial.outcomeCode ? ` (${bundle.trial.outcomeCode})` : ""} before a candidate existed — no behavioral corpus to replay; bundle integrity verified (${bundle.trial.outcomeReason ?? "no reason recorded"})`,
      );
      return {
        schemaVersion: "1.0",
        trialId: bundle.trial.id,
        ...(proof ? { proofId: proof.proofId, proofContentHash: proofContentHashSafe(proof), outcome: proof.outcome } : {}),
        ok: allChecksOk(checks),
        mode: "hashes-only",
        startedAt,
        durationMs: Date.now() - t0,
        checks,
        recomputed: summary,
        notes: ["Trial ended before verification; no behavioral replay is applicable. Refusal proof and evidence chain verified."],
      };
    }
    if (!contract || !candidate || !originalPkg || !corpusDoc || corpusDoc.cases.length === 0) {
      add(
        "R0",
        "Replay prerequisites present",
        false,
        `missing artifact(s): ${[
          !contract ? "contract.json" : "",
          !candidate ? "candidate.json" : "",
          !originalPkg ? "original-package.json" : "",
          !corpusDoc ? "corpus.json" : "",
        ]
          .filter(Boolean)
          .join(", ")}`,
      );
      return {
        schemaVersion: "1.0",
        trialId: bundle.trial.id,
        ...(proof ? { proofId: proof.proofId, outcome: proof.outcome } : {}),
        ok: false,
        mode,
        startedAt,
        durationMs: Date.now() - t0,
        checks,
        recomputed: summary,
        notes,
      };
    }

    mode = "bundle-replay";

    // ---- restore original package + compile candidate from artifacts --------------------
    progress("Restoring recorded original package and compiling candidate artifact…");
    const origRestore = restoreOriginalPackage(originalPkg, join(workDir, "original-pkg"));
    const originalRef: OracleModuleRef = { modulePath: origRestore.modulePath, packageRoot: join(workDir, "original-pkg") };
    add(
      "R1",
      "Original package restored from artifact",
      origRestore.problems.length === 0,
      origRestore.problems.length === 0
        ? `${originalPkg.files.length} recorded file(s) restored; main ${originalPkg.mainRel} (${originalPkg.moduleType})`
        : origRestore.problems.join("; "),
    );

    const comp = compileCandidateForOracle(candidate.files, candidate.entry, join(workDir, "candidate"));
    const candRef: OracleModuleRef | null = comp.syntaxErrors.length === 0 ? { modulePath: comp.modulePath, packageRoot: comp.packageRoot, guard: true } : null;
    add(
      "R2",
      "Candidate compiles from artifact",
      candRef !== null,
      candRef ? `${candidate.files.length} file(s) compiled to an isolated oracle module` : `syntax errors: ${comp.syntaxErrors.slice(0, 3).join("; ")}`,
    );

    // ---- differential replay -------------------------------------------------------------
    const strict = gateInputRecorded?.policy.verification.strictErrorMessages ?? false;
    const corpus = corpusDoc.cases;
    const corpusCases = corpus.map((c) => c.case);
    const bucketCounts: Record<string, number> = {};
    for (const c of corpus) bucketCounts[c.bucket] = (bucketCounts[c.bucket] ?? 0) + 1;

    let diffResults: CaseComparison[] = [];
    let mismatches = 0;
    let invalid = 0;
    let expectedDrift = 0;
    let messageOnly = 0;
    let missingExports = 0;
    let timeouts = 0;
    const violationSet = new Set<string>();
    if (candRef) {
      progress(`Re-executing differential corpus: ${corpus.length} cases (${Object.entries(bucketCounts).map(([k, v]) => `${k} ${v}`).join(", ")})…`);
      diffResults = await compareCaseSets(originalRef, candRef, corpusCases, {
        strictErrorMessages: strict,
        concurrency: 4,
        batchSize: 100,
        asyncTimeoutMs: 1500,
      });
      for (let i = 0; i < diffResults.length; i++) {
        const r = diffResults[i];
        if (!r.valid) {
          invalid += 1;
          continue;
        }
        const recordedExpected = expectedDoc?.expected?.[caseHash(corpusCases[i])];
        if (recordedExpected && r.expected) {
          const cmp = compareOutcomes(recordedExpected, r.expected, { strictErrorMessages: strict });
          if (!cmp.match && !cmp.messageOnly) expectedDrift += 1;
        }
        if (r.match) continue;
        mismatches += 1;
        if (r.messageOnly) messageOnly += 1;
        if (r.kind === "violation") violationSet.add(r.violation ?? "prohibited operation");
        else if (r.kind === "timeout") timeouts += 1;
        else if (r.kind === "missing-export") missingExports += 1;
      }
    }
    const matched = corpus.length - mismatches - invalid;
    summary.totalCases = corpus.length;
    summary.matched = matched;
    summary.mismatches = mismatches;
    summary.invalid = invalid;
    summary.expectedDrift = expectedDrift;
    const recMism = differentialRecorded?.mismatches;
    const recTotal = differentialRecorded?.totalCases;
    const diffOk =
      candRef !== null &&
      mismatches === 0 &&
      invalid === 0 &&
      expectedDrift === 0 &&
      (recMism === undefined || recMism === mismatches) &&
      (recTotal === undefined || recTotal === corpus.length);
    add(
      "R3",
      "Differential replay (recorded original vs recorded candidate)",
      diffOk,
      `${corpus.length} cases re-executed: ${matched} matched, ${mismatches} mismatch(es), ${invalid} unverifiable, ${expectedDrift} expected-outcome drift(s)` +
        (recTotal !== undefined ? `; recorded: ${recTotal} cases / ${recMism} mismatch(es)` : ""),
      {
        buckets: bucketCounts,
        messageOnlyMismatches: messageOnly,
        missingExports,
        timeouts,
        violations: violationSet.size,
        samples: diffResults.filter((r) => r.valid && !r.match).slice(0, 5).map((r) => ({ input: caseToExpr(r.case, "display"), kind: r.kind, summary: r.summary })),
      },
    );

    // ---- determinism screen -----------------------------------------------------------------
    progress("Determinism screen (repeat execution of a 60-case sample)…");
    const detSample = sampleEvenly(corpusCases, 60);
    const detO = await compareCaseSets(originalRef, originalRef, detSample, { concurrency: 3, batchSize: 60, strictErrorMessages: false });
    const detOBad = detO.filter((r) => !r.valid || !r.match).length;
    let detCBad = 0;
    if (candRef) {
      const detC = await compareCaseSets(candRef, candRef, detSample, { concurrency: 3, batchSize: 60, strictErrorMessages: false });
      detCBad = detC.filter((r) => !r.valid || !r.match).length;
    }
    add(
      "R4",
      "Determinism screen (repeat execution)",
      detOBad === 0 && detCBad === 0 && candRef !== null,
      `original unstable ${detOBad}/${detSample.length}; candidate unstable ${detCBad}/${detSample.length}`,
    );

    // ---- clean-room similarity ----------------------------------------------------------------
    const origSources = originalPkg.files.map((f) => ({ path: f.path, content: Buffer.from(f.contentBase64, "base64").toString("utf8") }));
    const sim = computeSimilarity(candidate.files, origSources);
    const simThreshold = gateInputRecorded?.similarity.threshold ?? 0.2;
    const recordedSim = gateRecorded?.metrics.similarityScore;
    summary.similarityScore = sim.score;
    add(
      "R5",
      "Clean-room similarity recomputed",
      (recordedSim === undefined || Math.abs(sim.score - recordedSim) < 1e-9) && sim.score < simThreshold,
      `score ${sim.score} (recorded ${recordedSim ?? "n/a"}); threshold ${simThreshold}; ${sim.sharedGrams}/${sim.candidateGrams} candidate 5-grams shared with original`,
      { candidateGrams: sim.candidateGrams, originalGrams: sim.originalGrams, sharedGrams: sim.sharedGrams },
    );

    // ---- mutation calibration -------------------------------------------------------------------
    let mutationRecomputed: MutationReport | null = null;
    if (opts.runMutation !== false && candRef) {
      const mtCorpus = mutationCorpusDoc?.cases ?? [];
      if (mtCorpus.length === 0) {
        skip("R6", "Mutation calibration recomputed", "skipped: mutation-corpus.json missing from bundle");
        summary.mutationRecomputed = false;
      } else {
        progress(`Re-running mutation calibration: ${mtCorpus.length} corpus cases…`);
        const m = await runMutationCalibration({
          original: originalRef,
          candidateRef: candRef,
          candidateFiles: candidate.files,
          entry: candidate.entry,
          corpus: mtCorpus,
          threshold: gateInputRecorded?.policy.verification.mutationScoreThreshold ?? mutationRecorded?.threshold ?? 0.8,
          workDir: join(workDir, "mutation"),
          maxMutants: 40,
          concurrency: 4,
        });
        mutationRecomputed = m.report;
        summary.mutationRecomputed = true;
        summary.mutationScore = m.report.score;
        summary.mutationKilled = m.report.killed;
        summary.mutationTotal = m.report.totalMutants;
        const rec = mutationRecorded;
        const same =
          Boolean(rec) &&
          rec!.totalMutants === m.report.totalMutants &&
          rec!.killed === m.report.killed &&
          rec!.survived === m.report.survived &&
          rec!.score === m.report.score &&
          rec!.casesUsed === m.report.casesUsed;
        add(
          "R6",
          "Mutation calibration recomputed",
          same,
          `recomputed ${m.report.killed}/${m.report.totalMutants} killed → score ${m.report.score} over ${m.report.casesUsed} cases; recorded ${rec ? `${rec.killed}/${rec.totalMutants} → ${rec.score}` : "n/a"}; threshold ${m.report.threshold}`,
          m.report.survivors.length ? { survivors: m.report.survivors.map((s) => `${s.id} ${s.description} (line ${s.line})`) } : undefined,
        );
      }
    } else {
      summary.mutationRecomputed = false;
      skip("R6", "Mutation calibration recomputed", `skipped: recorded score ${mutationRecorded?.score ?? "n/a"} (not recomputed in this mode)`);
    }

    // ---- full repository-level replay -----------------------------------------------------------
    const explicitRepo = opts.repoPath === null ? null : opts.repoPath !== undefined ? opts.repoPath : bundle.trial.repo.path;
    const repoPath = explicitRepo && existsSync(join(explicitRepo, "package.json")) ? explicitRepo : null;
    const canFull = Boolean(repoPath && policyCfg && baselineRecorded && changes && candRef);

    if (opts.requireFull && !canFull) {
      add("R7", "Repository-level replay", false, `full replay required but repository checkout is unavailable (${explicitRepo ?? "no repo path"}); bundle-only checks cannot verify tests, typecheck, whitelist or the Gate`);
    } else if (!canFull || opts.runTests === false) {
      notes.push(
        !repoPath
          ? "Repository checkout not available; repository-level checks (baseline/after tests, typecheck, whitelist, Gate recomputation) were skipped, not passed."
          : "runTests=false; repository-level checks were skipped, not passed.",
      );
      skip("R7", "Repository-level replay", `skipped: ${notes[notes.length - 1]}`);
    } else if (repoPath && policyCfg && baselineRecorded && changes && candRef) {
      mode = "full-replay";
      const timeoutMs = opts.timeoutMs ?? 240_000;
      const originalWs = join(workDir, "ws-original");
      const patchedWs = join(workDir, "ws-patched");

      // (a) pristine workspace + recorded original package overlaid into node_modules
      copyWorkspace(repoPath, originalWs);
      const nmTarget = join(originalWs, "node_modules", bundle.trial.target.name);
      const overlayProblems: string[] = [];
      for (const f of originalPkg.files) {
        const rel = f.path.replace(/\\/g, "/");
        if (rel.split("/").includes("..")) continue;
        const dest = join(nmTarget, rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, Buffer.from(f.contentBase64, "base64"));
      }
      overlayProblems.push(...origRestore.problems);
      add("R7", "Pristine workspace prepared", overlayProblems.length === 0, `checkout copied; ${originalPkg.files.length} recorded original package file(s) restored into node_modules/${bundle.trial.target.name}`);

      // (b) baseline tests
      progress("Re-running baseline tests on the pristine checkout…");
      const baseRun = await runTests(originalWs, policyCfg, { tmpDir: join(workDir, "tmp-baseline"), timeoutMs, runId: "replay-baseline" });
      const baseSnap = baseRun.snapshot;
      summary.baselineTests = { passed: baseSnap.passed, failed: baseSnap.failed, skipped: baseSnap.skipped, total: baseSnap.total };
      const baseDrift = diffSnapshots(baselineRecorded.tests, baseSnap);
      const baseDriftList = [
        ...baseDrift.newFailures.map((t) => `new failure ${t.name}`),
        ...baseDrift.statusChanged.map((c) => `${c.name}: ${c.from}→${c.to}`),
        ...baseDrift.missingTests.map((n) => `missing ${n}`),
      ];
      const baseOk =
        baseDriftList.length === 0 &&
        baseSnap.passed === baselineRecorded.tests.passed &&
        baseSnap.failed === baselineRecorded.tests.failed &&
        baseSnap.skipped === baselineRecorded.tests.skipped &&
        baseSnap.total === baselineRecorded.tests.total &&
        baseSnap.exitCode === 0;
      add(
        "R8",
        "Baseline tests reproduced",
        baseOk,
        `recomputed ${baseSnap.passed}/${baseSnap.total} passed, ${baseSnap.failed} failed, ${baseSnap.skipped} skipped; recorded ${baselineRecorded.tests.passed}/${baselineRecorded.tests.total} passed, ${baselineRecorded.tests.failed} failed, ${baselineRecorded.tests.skipped} skipped` +
          (baseDriftList.length ? `; drift: ${baseDriftList.slice(0, 5).join("; ")}` : ""),
        baseDriftList.length ? { drift: baseDriftList.slice(0, 10) } : undefined,
      );

      // (c) apply the recorded change set to a fresh copy
      copyWorkspace(originalWs, patchedWs);
      const applyProblems: string[] = [];
      for (const ch of changes.changes) {
        const rel = ch.path.replace(/\\/g, "/");
        if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) {
          applyProblems.push(`unsafe path ${rel}`);
          continue;
        }
        const dest = join(patchedWs, rel);
        if (ch.change === "deleted") {
          rmSync(dest, { force: true });
          continue;
        }
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, Buffer.from(ch.contentBase64 ?? "", "base64"));
      }
      add("R9", "Recorded change set applies cleanly", applyProblems.length === 0, applyProblems.length ? applyProblems.join("; ") : `${changes.changes.length} change(s) applied to the checkout`);

      // (d) repository tests after the change
      progress("Re-running repository tests with the recorded change applied…");
      const afterRun = await runTests(patchedWs, policyCfg, { tmpDir: join(workDir, "tmp-after"), timeoutMs, runId: "replay-after" });
      const afterSnap = afterRun.snapshot;
      summary.afterTests = { passed: afterSnap.passed, failed: afterSnap.failed, skipped: afterSnap.skipped, total: afterSnap.total };
      const testDiff = diffSnapshots(baseSnap, afterSnap);
      summary.newTests = testDiff.newTests.length;
      const afterCountsMatch =
        !afterRecorded ||
        (afterRecorded.passed === afterSnap.passed && afterRecorded.total === afterSnap.total && afterRecorded.failed === afterSnap.failed && afterRecorded.skipped === afterSnap.skipped);
      const afterOk = afterSnap.failed === 0 && testDiff.newFailures.length === 0 && testDiff.missingTests.length === 0 && testDiff.statusChanged.length === 0 && afterCountsMatch;
      add(
        "R10",
        "Repository test regression re-executed",
        afterOk,
        `${baseSnap.passed}/${baseSnap.total} → ${afterSnap.passed}/${afterSnap.total} passed; ${afterSnap.failed} failed; ${testDiff.newFailures.length} new failure(s), ${testDiff.missingTests.length} missing, ${testDiff.newTests.length} new test(s)` +
          (afterRecorded ? `; recorded after: ${afterRecorded.passed}/${afterRecorded.total}` : ""),
        {
          newFailures: testDiff.newFailures.slice(0, 10).map((t) => t.name),
          missingTests: testDiff.missingTests.slice(0, 10),
          statusChanged: testDiff.statusChanged.slice(0, 10),
        },
      );

      // (e) typecheck & build
      const runnerInfo = detectRunner(patchedWs, policyCfg);
      // Local node_modules/.bin must win over the caller's PATH: replay has to
      // behave identically whether launched by npm, a dashboard server, or CI
      // without a global tsc.
      const toolEnv = { PATH: `${join(patchedWs, "node_modules", ".bin")}${delimiter}${process.env.PATH ?? ""}` };
      const tc: { configured: boolean; ok: boolean; command?: string; message?: string } = {
        configured: Boolean(runnerInfo.typecheckCommand),
        ok: true,
        ...(runnerInfo.typecheckCommand ? { command: runnerInfo.typecheckCommand } : {}),
      };
      if (runnerInfo.typecheckCommand) {
        progress(`Re-running typecheck: ${runnerInfo.typecheckCommand}`);
        const r = await runCommandLine(runnerInfo.typecheckCommand, { cwd: patchedWs, timeoutMs: 180_000, env: toolEnv });
        tc.ok = r.exitCode === 0 && !r.timedOut;
        if (!tc.ok) tc.message = (r.stderr || r.stdout || r.error || "typecheck failed").slice(-400);
      }
      const build: { configured: boolean; ok: boolean; command?: string; message?: string } = {
        configured: Boolean(runnerInfo.buildCommand && runnerInfo.buildCommand !== runnerInfo.typecheckCommand),
        ok: true,
        ...(runnerInfo.buildCommand ? { command: runnerInfo.buildCommand } : {}),
      };
      if (build.configured && runnerInfo.buildCommand) {
        progress(`Re-running build: ${runnerInfo.buildCommand}`);
        const r = await runCommandLine(runnerInfo.buildCommand, { cwd: patchedWs, timeoutMs: timeoutMs, env: toolEnv });
        build.ok = r.exitCode === 0 && !r.timedOut;
        if (!build.ok) build.message = (r.stderr || r.stdout || r.error || "build failed").slice(-400);
      }
      summary.typecheckOk = tc.ok;
      const recordedG6 = gateRecorded?.checks.find((c) => c.id === "G6")?.status;
      add(
        "R11",
        "Typecheck & build re-executed",
        (tc.configured ? tc.ok && (!recordedG6 || recordedG6 === "PASS") : true) && (build.configured ? build.ok : true),
        `${tc.configured ? `typecheck ${tc.ok ? "passed" : `failed${tc.message ? `: ${tc.message.slice(0, 160)}` : ""}`}` : "typecheck not configured"}; ${build.configured ? `build ${build.ok ? "passed" : "failed"}` : "build not configured"}`,
      );

      // (f) whitelist & manifest recomputation
      const currentFp = snapshotFiles(patchedWs);
      const allowed: AllowedChange[] = [];
      const proofRepoPath = `.cutloose/proofs/${bundle.trial.id}.json`;
      const basePaths = new Set(baselineRecorded.files.map((f) => f.path));
      for (const ch of changes.changes) {
        const rel = ch.path.replace(/\\/g, "/");
        const contentBuf = ch.change === "deleted" ? null : Buffer.from(ch.contentBase64 ?? "", "base64");
        let kind: AllowedChange["kind"];
        if (rel === proofRepoPath) kind = "proof";
        else if (rel === "package.json") kind = "manifest";
        else if (/^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(rel)) kind = "lockfile";
        else if (/(\.test\.|\.spec\.)/.test(rel) || rel.startsWith("tests/cutloose/")) kind = "test";
        else if (basePaths.has(rel)) kind = "rewritten";
        else kind = "shim";
        allowed.push({ path: rel, kind, ...(contentBuf ? { sha256: sha256Hex(contentBuf) } : {}) });
      }
      const targetName = bundle.trial.target.name;
      const manifestAfter = JSON.parse(readFileSync(join(patchedWs, "package.json"), "utf8")) as Record<string, unknown>;
      const manifestBefore = baselineRecorded.manifest as Record<string, unknown>;
      const beforeDeps = depKeySet(manifestBefore);
      const afterDeps = depKeySet(manifestAfter);
      const targetInManifest = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((sec) =>
        Boolean((manifestAfter[sec] as Record<string, string> | undefined)?.[targetName]),
      );
      const noNewDependencies = [...afterDeps].every((d) => beforeDeps.has(d)) && !targetInManifest;
      const usage = analyzeUsage(patchedWs, new Set([targetName]), listRepoSourceFiles(patchedWs)).get(targetName);
      const targetImportsRemaining = (usage?.sites.length ?? 0) + (usage?.dynamicAccess.length ?? 0);
      const wl = verifyWhitelist({
        baselineFiles: baselineRecorded.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
        currentFiles: currentFp.map((f) => ({ path: f.path, sha256: f.sha256 })),
        allowed,
        target: targetName,
        targetInManifest,
        targetImportsRemaining,
      });
      add(
        "R12",
        "Diff whitelist & manifest recomputed",
        wl.ok && noNewDependencies && !targetInManifest && targetImportsRemaining === 0,
        wl.ok
          ? `only whitelisted changes: ${wl.changed.length} changed file(s); target removed from manifest; ${targetImportsRemaining} target import(s) remaining`
          : `violations: ${wl.violations.slice(0, 4).join("; ")}${targetInManifest ? "; target still in manifest" : ""}${targetImportsRemaining ? `; ${targetImportsRemaining} imports remain` : ""}`,
        wl.ok ? { changed: wl.changed } : { violations: wl.violations, unexpected: wl.unexpected },
      );

      // (g) recompute the Gate from re-executed evidence
      progress("Recomputing Gate G0–G11 from re-executed evidence…");
      const scanStatic = scanCandidateStatic(candidate.files);
      const recomputedDiff: GateDifferentialSummary = {
        capturedCases: bucketCounts["public"] ?? 0,
        breakerCases: bucketCounts["breaker"] ?? 0,
        regressionCases: bucketCounts["regression"] ?? 0,
        heldoutCases: bucketCounts["heldout"] ?? 0,
        deterministicCases: bucketCounts["deterministic"] ?? 0,
        totalCases: corpus.length,
        mismatches,
        messageOnlyMismatches: messageOnly,
        invalidCases: invalid,
        missingExportCount: missingExports,
        violationCount: violationSet.size,
        timeoutCount: timeouts,
        mismatchSamples: diffResults
          .filter((r) => r.valid && !r.match)
          .slice(0, 5)
          .map((r) => ({ input: caseToExpr(r.case, "display"), kind: r.kind, summary: r.summary })),
      };
      const mutationForGate: MutationReport =
        mutationRecomputed ??
        mutationRecorded ?? {
          totalMutants: 0,
          killed: 0,
          survived: 0,
          score: 0,
          threshold: gateInputRecorded?.policy.verification.mutationScoreThreshold ?? 0.8,
          survivors: [],
          casesUsed: 0,
        };
      const leakTexts: string[] = [...candidate.files.map((f) => f.content), JSON.stringify(contract.publicCases), JSON.stringify(corpusCases)];
      const secretHits = new Set<string>();
      for (const text of leakTexts) for (const h of detectSecretHits(text)) secretHits.add(h);
      const gateInput: GateEvaluateInput = {
        trialId: bundle.trial.id,
        policy: {
          verification: gateInputRecorded?.policy.verification ?? {
            mutationScoreThreshold: mutationForGate.threshold,
            similarityThreshold: simThreshold,
            strictErrorMessages: strict,
          },
          budgets: gateInputRecorded?.policy.budgets ?? {
            maxCandidateFiles: policyCfg.budgets.maxCandidateFiles,
            maxCandidateLoc: policyCfg.budgets.maxCandidateLoc,
          },
        },
        baseline: { ...baselineRecorded, tests: baseSnap },
        baselineStable: baseOk,
        afterTests: afterSnap,
        testDiff: {
          newFailures: testDiff.newFailures,
          missingTests: testDiff.missingTests,
          newTests: testDiff.newTests,
          statusChanged: testDiff.statusChanged,
        },
        typecheck: tc,
        build,
        differential: recomputedDiff,
        staticScan: {
          violations: scanStatic.violations,
          exports: scanStatic.exports,
          totalLoc: scanStatic.totalLoc,
          fileCount: scanStatic.files.length,
          syntaxErrors: scanStatic.syntaxErrors,
        },
        usedSymbols: contract.usedSymbols.map((s) => s.name),
        runtimeGuardViolations: [...violationSet],
        determinism: { ok: detOBad === 0 && detCBad === 0, mismatches: detOBad + detCBad },
        mutation: mutationForGate,
        similarity: { score: sim.score, threshold: simThreshold },
        whitelist: wl,
        manifest: {
          targetRemoved: !targetInManifest,
          targetImportsRemaining,
          packagesRemoved: targetInManifest ? 0 : 1,
          transitiveRemoved: gateInputRecorded?.manifest.transitiveRemoved ?? 0,
          installScriptsRemoved: gateInputRecorded?.manifest.installScriptsRemoved ?? 0,
          installBytesDelta: gateInputRecorded?.manifest.installBytesDelta ?? 0,
          noNewDependencies,
        },
        evidence: { chainOk: integrity.evidence.ok, count: integrity.evidence.count, headHash: integrity.evidence.headHash, missingArtifacts: [] },
        leakScan: { hits: [...secretHits].slice(0, 10), canaryHits: [] },
        newTestsAdded: testDiff.newTests.length,
      };
      const gateRe = evaluateGate(gateInput);
      const drift: string[] = [];
      const recChecks = new Map((gateRecorded?.checks ?? []).map((c) => [c.id, c.status]));
      for (const c of gateRe.checks) {
        const rs = recChecks.get(c.id);
        if (rs !== c.status) drift.push(`${c.id}: recorded ${rs ?? "—"} → recomputed ${c.status}`);
      }
      const recM = gateRecorded?.metrics;
      const newM = gateRe.metrics;
      if (recM) {
        const keys: (keyof typeof newM)[] = [
          "capturedCases",
          "breakerCases",
          "heldoutCases",
          "regressionCases",
          "deterministicCases",
          "differentialCases",
          "mismatches",
          "newTestsAdded",
          "mutationScore",
          "similarityScore",
          "packagesRemoved",
          "transitiveRemoved",
          "installScriptsRemoved",
          "installBytesDelta",
          "candidateFiles",
          "candidateLoc",
        ];
        for (const k of keys) {
          const a = recM[k];
          const b = newM[k];
          if (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) > 1e-9 : a !== b) drift.push(`metric ${String(k)}: recorded ${String(a)} → recomputed ${String(b)}`);
        }
        for (const k of ["baselineTestsBefore", "baselineTestsAfter"] as const) {
          const a = recM[k];
          const b = newM[k];
          if (a.passed !== b.passed || a.failed !== b.failed || a.skipped !== b.skipped) drift.push(`metric ${k}: recorded ${JSON.stringify(a)} → recomputed ${JSON.stringify(b)}`);
        }
      }
      if (proof) {
        const proofChecks = new Map(proof.gate.checks.map((c) => [c.id, c.status]));
        for (const c of gateRe.checks) {
          const ps = proofChecks.get(c.id);
          if (ps !== c.status) drift.push(`${c.id}: proof ${ps ?? "—"} → recomputed ${c.status}`);
        }
        if (proof.gate.verdict !== gateRe.verdict) drift.push(`verdict: proof ${proof.gate.verdict} → recomputed ${gateRe.verdict}`);
      }
      if (loopRecorded) {
        // Loop counters are recorded facts; sanity-check the gate's use of them.
        summary.gateVerdict = gateRe.verdict;
      }
      summary.gateVerdict = gateRe.verdict;
      summary.gateChecks = gateRe.checks.map((c) => ({ id: c.id, status: c.status }));
      summary.gateMetricDrift = drift;
      add(
        "R13",
        "Gate G0–G11 recomputed from re-executed evidence",
        gateRe.verdict === gateRecorded?.verdict && (proof ? gateRe.verdict === proof.gate.verdict : true) && drift.length === 0,
        drift.length === 0
          ? `verdict ${gateRe.verdict}; ${gateRe.checks.filter((c) => c.status === "PASS").length}/${gateRe.checks.length} checks and all recorded gate metrics reproduce`
          : `${drift.length} divergence(s): ${drift.slice(0, 6).join(" | ")}`,
        drift.length ? { drift } : undefined,
      );
    }

  } finally {
    if (!opts.keepWorkDir) {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* cleanup must not fail replay */
      }
    }
  }

  const ok = allChecksOk(checks);
  for (const c of checks) if (c.skipped) notes.push(`${c.id} skipped: ${c.message}`);
  if (notes.length === 0) notes.push("All replay checks executed and passed.");
  return {
    schemaVersion: "1.0",
    trialId: bundle.trial.id,
    ...(proof ? { proofId: proof.proofId, proofContentHash: proofContentHashSafe(proof), outcome: proof.outcome } : {}),
    ok,
    mode,
    startedAt,
    durationMs: Date.now() - t0,
    checks,
    recomputed: summary,
    notes,
  };
}

function proofContentHashSafe(proof: NonNullable<TrialBundle["proof"]>): string {
  try {
    const { signature: _sig, ...rest } = proof;
    return sha256Ref(canonicalJson(rest));
  } catch {
    return "";
  }
}
