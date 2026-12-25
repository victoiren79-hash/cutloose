import { nowIso, type BaselineSnapshot, type GateCheck, type GateMetrics, type GateReport, type MutationReport, type TestSnapshot } from "@cutloose/core";
import { caseToExpr } from "@cutloose/oracle";
import type { WhitelistResult } from "./whitelist.js";

export interface TestDiffLike {
  newFailures: { name: string; status: string }[];
  missingTests: string[];
  newTests: string[];
  statusChanged: { name: string; from: string; to: string }[];
}

export interface DifferentialSummary {
  capturedCases: number;
  breakerCases: number;
  regressionCases: number;
  heldoutCases: number;
  deterministicCases: number;
  totalCases: number;
  mismatches: number;
  messageOnlyMismatches: number;
  invalidCases: number;
  missingExportCount: number;
  violationCount: number;
  timeoutCount: number;
  mismatchSamples: { input: string; kind: string; summary: string }[];
}

export interface GateEvaluateInput {
  trialId: string;
  policy: {
    verification: { mutationScoreThreshold: number; similarityThreshold: number; strictErrorMessages: boolean };
    budgets: { maxCandidateFiles: number; maxCandidateLoc: number };
  };
  baseline: BaselineSnapshot;
  baselineStable: boolean;
  afterTests: TestSnapshot;
  testDiff: TestDiffLike;
  typecheck: { configured: boolean; ok: boolean; command?: string; message?: string };
  build: { configured: boolean; ok: boolean; command?: string; message?: string };
  differential: DifferentialSummary;
  staticScan: { violations: string[]; exports: string[]; totalLoc: number; fileCount: number; syntaxErrors: string[] };
  usedSymbols: string[];
  runtimeGuardViolations: string[];
  determinism: { ok: boolean; mismatches: number; detail?: string };
  mutation: MutationReport;
  similarity: { score: number; threshold: number };
  whitelist: WhitelistResult;
  manifest: {
    targetRemoved: boolean;
    targetImportsRemaining: number;
    packagesRemoved: number;
    transitiveRemoved: number;
    installScriptsRemoved: number;
    installBytesDelta: number;
    noNewDependencies: boolean;
  };
  evidence: { chainOk: boolean; count: number; headHash: string; missingArtifacts: string[] };
  leakScan: { hits: string[]; canaryHits: string[] };
  newTestsAdded: number;
}

const CHECK_NAMES: Record<string, string> = {
  G0: "Baseline integrity",
  G1: "Surface completeness",
  G2: "Differential corpus",
  G3: "Purity & constraints",
  G4: "Repo test regression",
  G5: "Diff whitelist",
  G6: "Typecheck & build",
  G7: "Verifier calibration",
  G8: "Clean-room similarity",
  G9: "Value & metrics",
  G10: "Evidence integrity",
  G11: "Secret/leak scan",
};

const FAILURE_CODES: Record<string, string> = {
  G0: "GATE_BASELINE_UNSTABLE",
  G1: "GATE_SURFACE_INCOMPLETE",
  G2: "GATE_DIFFERENTIAL_MISMATCH",
  G3: "GATE_PURITY_VIOLATION",
  G4: "GATE_TEST_REGRESSION",
  G5: "GATE_DIFF_WHITELIST",
  G6: "GATE_TYPECHECK_FAILED",
  G7: "GATE_WEAK_VERIFIER",
  G8: "GATE_SIMILARITY",
  G9: "GATE_NO_VALUE",
  G10: "GATE_EVIDENCE_INVALID",
  G11: "GATE_LEAK_DETECTED",
};

/** Deterministic Gate evaluation (G0–G11). No LLM calls; every verdict is rule-based. */
export function evaluateGate(input: GateEvaluateInput): GateReport {
  const checks: GateCheck[] = [];
  const add = (
    id: GateCheck["id"],
    status: GateCheck["status"],
    message: string,
    metrics?: Record<string, number | string | boolean>,
    details?: unknown,
  ): void => {
    const c: GateCheck = { id, name: CHECK_NAMES[id], status, evidenceIds: [] };
    if (metrics) c.metrics = metrics;
    if (message) c.message = message;
    if (details !== undefined) c.details = details;
    checks.push(c);
  };

  const { baseline, afterTests, testDiff, differential, manifest, similarity, mutation } = input;

  // G0 — baseline integrity
  {
    const ok = input.baselineStable && baseline.tests.total > 0;
    add(
      "G0",
      ok ? "PASS" : "FAIL",
      ok
        ? `Baseline captured and reproducible: ${baseline.tests.passed} passed, ${baseline.tests.failed} failed, ${baseline.tests.skipped} skipped.`
        : input.baselineStable
          ? "Baseline contains no tests."
          : "Baseline results were not reproducible across runs.",
      { baselineTests: baseline.tests.total, baselineFailed: baseline.tests.failed, stable: input.baselineStable },
    );
  }

  // G1 — surface completeness
  {
    const missingExports = input.usedSymbols.filter((s) => s !== "*" && !input.staticScan.exports.includes(s));
    const ok = missingExports.length === 0 && differential.missingExportCount === 0 && input.staticScan.syntaxErrors.length === 0;
    add(
      "G1",
      ok ? "PASS" : "FAIL",
      ok
        ? `All ${input.usedSymbols.length} used export(s) exist in the replacement and are callable.`
        : `Missing/invalid exports: ${missingExports.join(", ") || "(none)"}${differential.missingExportCount ? `; ${differential.missingExportCount} case(s) hit a missing export` : ""}${input.staticScan.syntaxErrors.length ? `; syntax errors: ${input.staticScan.syntaxErrors.slice(0, 2).join(" | ")}` : ""}`,
      { usedExports: input.usedSymbols.length, missingExports: missingExports.length, missingExportCases: differential.missingExportCount },
      missingExports.length ? { missingExports } : undefined,
    );
  }

  // G2 — differential corpus
  {
    const ok = differential.mismatches === 0 && differential.violationCount === 0 && differential.timeoutCount === 0 && differential.invalidCases === 0;
    add(
      "G2",
      ok ? "PASS" : "FAIL",
      ok
        ? `${differential.totalCases} behavioral checks matched (captured ${differential.capturedCases}, breaker ${differential.breakerCases}, regression ${differential.regressionCases}, held-out ${differential.heldoutCases}, edge ${differential.deterministicCases}).`
        : `${differential.mismatches} mismatch(es), ${differential.violationCount} guard violation(s), ${differential.timeoutCount} timeout(s), ${differential.invalidCases} unverifiable case(s).`,
      {
        totalCases: differential.totalCases,
        capturedCases: differential.capturedCases,
        breakerCases: differential.breakerCases,
        regressionCases: differential.regressionCases,
        heldoutCases: differential.heldoutCases,
        deterministicCases: differential.deterministicCases,
        mismatches: differential.mismatches,
        messageOnlyMismatches: differential.messageOnlyMismatches,
        invalidCases: differential.invalidCases,
      },
      differential.mismatchSamples.length ? { mismatchSamples: differential.mismatchSamples } : undefined,
    );
  }

  // G3 — purity & constraints
  {
    const withinFiles = input.staticScan.fileCount <= input.policy.budgets.maxCandidateFiles;
    const withinLoc = input.staticScan.totalLoc <= input.policy.budgets.maxCandidateLoc;
    const ok =
      input.staticScan.violations.length === 0 &&
      input.staticScan.syntaxErrors.length === 0 &&
      input.runtimeGuardViolations.length === 0 &&
      input.determinism.ok &&
      withinFiles &&
      withinLoc;
    const reasons: string[] = [];
    if (input.staticScan.violations.length) reasons.push(`${input.staticScan.violations.length} static violation(s): ${input.staticScan.violations.slice(0, 3).join("; ")}`);
    if (input.runtimeGuardViolations.length) reasons.push(`runtime guard: ${input.runtimeGuardViolations.slice(0, 3).join(", ")}`);
    if (!input.determinism.ok) reasons.push(`nondeterministic behavior (${input.determinism.mismatches} unstable case(s))`);
    if (!withinFiles) reasons.push(`${input.staticScan.fileCount} files > cap ${input.policy.budgets.maxCandidateFiles}`);
    if (!withinLoc) reasons.push(`${input.staticScan.totalLoc} LOC > cap ${input.policy.budgets.maxCandidateLoc}`);
    add(
      "G3",
      ok ? "PASS" : "FAIL",
      ok
        ? `Pure & deterministic: ${input.staticScan.totalLoc} LOC in ${input.staticScan.fileCount} file(s), no forbidden APIs, deterministic across repeat runs.`
        : reasons.join("; "),
      {
        violations: input.staticScan.violations.length,
        runtimeViolations: input.runtimeGuardViolations.length,
        deterministic: input.determinism.ok,
        loc: input.staticScan.totalLoc,
        files: input.staticScan.fileCount,
      },
      input.staticScan.violations.length || input.runtimeGuardViolations.length ? { violations: input.staticScan.violations.slice(0, 10), runtimeGuardViolations: input.runtimeGuardViolations.slice(0, 10) } : undefined,
    );
  }

  // G4 — repo test regression
  {
    const regressed = testDiff.statusChanged.filter((c) => c.from === "passed" && c.to !== "passed");
    const ok =
      testDiff.newFailures.length === 0 &&
      testDiff.missingTests.length === 0 &&
      regressed.length === 0 &&
      afterTests.failed <= baseline.tests.failed &&
      (baseline.tests.failed > 0 || afterTests.failed === 0) &&
      afterTests.total > 0;
    add(
      "G4",
      ok ? "PASS" : "FAIL",
      ok
        ? `Tests: ${baseline.tests.passed} passed → ${afterTests.passed} passed, 0 new failures, ${input.newTestsAdded} test(s) added.`
        : `${testDiff.newFailures.length} new failure(s), ${testDiff.missingTests.length} missing test(s), ${regressed.length} regression(s).`,
      {
        beforePassed: baseline.tests.passed,
        beforeFailed: baseline.tests.failed,
        afterPassed: afterTests.passed,
        afterFailed: afterTests.failed,
        newTests: testDiff.newTests.length,
        newFailures: testDiff.newFailures.length,
        missingTests: testDiff.missingTests.length,
      },
      testDiff.newFailures.length ? { newFailures: testDiff.newFailures.slice(0, 10).map((t) => t.name) } : undefined,
    );
  }

  // G5 — diff whitelist
  {
    const ok = input.whitelist.ok && manifest.targetRemoved && manifest.targetImportsRemaining === 0 && manifest.noNewDependencies;
    const reasons: string[] = [];
    if (!input.whitelist.ok) reasons.push(...input.whitelist.violations.slice(0, 5));
    if (!manifest.targetRemoved) reasons.push("target still in package.json");
    if (manifest.targetImportsRemaining > 0) reasons.push(`${manifest.targetImportsRemaining} imports of target remain`);
    if (!manifest.noNewDependencies) reasons.push("new dependency detected in manifest");
    add(
      "G5",
      ok ? "PASS" : "FAIL",
      ok ? `Only whitelisted changes: ${input.whitelist.changed.length} file(s) changed; existing tests untouched.` : reasons.join("; "),
      { changedFiles: input.whitelist.changed.length, targetRemoved: manifest.targetRemoved, targetImportsRemaining: manifest.targetImportsRemaining },
      input.whitelist.changed.length ? { changed: input.whitelist.changed } : undefined,
    );
  }

  // G6 — typecheck & build
  {
    const ok = (!input.typecheck.configured || input.typecheck.ok) && (!input.build.configured || input.build.ok);
    const parts: string[] = [];
    if (input.typecheck.configured) parts.push(`typecheck ${input.typecheck.ok ? "passed" : `failed${input.typecheck.message ? `: ${input.typecheck.message.slice(0, 200)}` : ""}`}`);
    else parts.push("no typecheck command configured");
    if (input.build.configured) parts.push(`build ${input.build.ok ? "passed" : `failed${input.build.message ? `: ${input.build.message.slice(0, 200)}` : ""}`}`);
    add("G6", ok ? "PASS" : "FAIL", parts.join("; "), { typecheckConfigured: input.typecheck.configured, typecheckOk: input.typecheck.ok, buildConfigured: input.build.configured, buildOk: input.build.ok });
  }

  // G7 — verifier calibration (mutation)
  {
    const ok = mutation.totalMutants > 0 && mutation.score >= mutation.threshold;
    add(
      "G7",
      ok ? "PASS" : "FAIL",
      mutation.totalMutants === 0
        ? "No mutants could be evaluated; verifier strength is unmeasured."
        : ok
          ? `Mutation score ${mutation.score.toFixed(2)} ≥ ${mutation.threshold.toFixed(2)} (${mutation.killed}/${mutation.totalMutants} mutants killed over ${mutation.casesUsed} cases).`
          : `Mutation score ${mutation.score.toFixed(2)} is below the ${mutation.threshold.toFixed(2)} threshold — the verification corpus is too weak.`,
      { mutationScore: mutation.score, threshold: mutation.threshold, killed: mutation.killed, survived: mutation.survived, cases: mutation.casesUsed },
      mutation.survivors.length ? { survivors: mutation.survivors } : undefined,
    );
  }

  // G8 — clean-room similarity
  {
    const ok = similarity.score < similarity.threshold;
    add("G8", ok ? "PASS" : "FAIL", `Clean-room similarity ${similarity.score.toFixed(3)} ${ok ? "<" : "≥"} threshold ${similarity.threshold.toFixed(2)}.`, {
      similarityScore: similarity.score,
      threshold: similarity.threshold,
    });
  }

  // G9 — value & metrics
  {
    const ok = manifest.packagesRemoved >= 1 && manifest.targetRemoved && manifest.noNewDependencies;
    add(
      "G9",
      ok ? "PASS" : "FAIL",
      ok
        ? `Removes ${manifest.packagesRemoved} package(s), ${manifest.transitiveRemoved} transitive package(s), ${manifest.installScriptsRemoved} install script(s); install bytes delta ${manifest.installBytesDelta}.`
        : "Removal delivers no measurable reduction in third-party code.",
      {
        packagesRemoved: manifest.packagesRemoved,
        transitiveRemoved: manifest.transitiveRemoved,
        installScriptsRemoved: manifest.installScriptsRemoved,
        installBytesDelta: manifest.installBytesDelta,
      },
    );
  }

  // G10 — evidence integrity
  {
    const ok = input.evidence.chainOk && input.evidence.missingArtifacts.length === 0 && differential.mismatches === 0 && input.evidence.count > 0;
    add(
      "G10",
      ok ? "PASS" : "FAIL",
      ok
        ? `Evidence chain verified: ${input.evidence.count} records, head ${input.evidence.headHash.slice(0, 23)}…`
        : `Evidence integrity failed: ${!input.evidence.chainOk ? "hash chain mismatch" : `${input.evidence.missingArtifacts.length} missing artifact(s)`}.`,
      { records: input.evidence.count, chainOk: input.evidence.chainOk, missingArtifacts: input.evidence.missingArtifacts.length },
    );
  }

  // G11 — secret/leak scan
  {
    const ok = input.leakScan.hits.length === 0 && input.leakScan.canaryHits.length === 0;
    add(
      "G11",
      ok ? "PASS" : "FAIL",
      ok ? "No credentials, canary values or secrets found in candidate or artifacts." : `Leak scan found ${input.leakScan.hits.length} secret pattern(s) and ${input.leakScan.canaryHits.length} canary hit(s).`,
      { secretHits: input.leakScan.hits.length, canaryHits: input.leakScan.canaryHits.length },
      input.leakScan.hits.length || input.leakScan.canaryHits.length ? { hits: input.leakScan.hits.slice(0, 5) } : undefined,
    );
  }

  const verdict: GateReport["verdict"] = checks.every((c) => c.status === "PASS") ? "PASS" : "FAIL";
  const firstFailure = checks.find((c) => c.status !== "PASS");

  const metrics: GateMetrics = {
    capturedCases: differential.capturedCases,
    breakerCases: differential.breakerCases,
    heldoutCases: differential.heldoutCases,
    regressionCases: differential.regressionCases,
    deterministicCases: differential.deterministicCases,
    differentialCases: differential.totalCases,
    mismatches: differential.mismatches,
    baselineTestsBefore: { passed: baseline.tests.passed, failed: baseline.tests.failed, skipped: baseline.tests.skipped },
    baselineTestsAfter: { passed: afterTests.passed, failed: afterTests.failed, skipped: afterTests.skipped },
    newTestsAdded: input.newTestsAdded,
    mutationScore: mutation.score,
    similarityScore: similarity.score,
    packagesRemoved: manifest.packagesRemoved,
    transitiveRemoved: manifest.transitiveRemoved,
    installScriptsRemoved: manifest.installScriptsRemoved,
    installBytesDelta: manifest.installBytesDelta,
    candidateFiles: input.staticScan.fileCount,
    candidateLoc: input.staticScan.totalLoc,
  };

  const report: GateReport = {
    verdict,
    checks,
    metrics,
    mutationReport: mutation,
    generatedAt: nowIso(),
  };
  if (firstFailure) report.failureCode = FAILURE_CODES[firstFailure.id] ?? "GATE_FAILED";
  return report;
}

/** Helper used by tests/UI to format a check summary line. */
export function summarizeGateCheck(c: GateCheck): string {
  return `${c.id} ${c.name}: ${c.status}${c.message ? ` — ${c.message}` : ""}`;
}

/** Render a mismatch sample for evidence/UI. */
export function describeCaseForLog(c: Parameters<typeof caseToExpr>[0]): string {
  return caseToExpr(c, "display");
}
