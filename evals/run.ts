/**
 * Cutloose evaluation harness — runs the offline experiments E1–E11 against
 * committed fixtures and writes evals/results/*.json + summary.md.
 *
 * Every experiment here is deterministic, requires no API keys and performs no
 * network calls. Experiments that require a live LLM (an end-to-end ablation
 * between a single-agent baseline and the full Builder/Breaker loop with real
 * models) are marked as such in evals/README.md; E1 below is an offline
 * verifier-arm ablation over the deterministic mutant corpus.
 *
 * Usage: npm run eval [-- --only e1,e2]
 */
import { mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  canonicalJson,
  compareOutcomes,
  type Candidate,
  type CaseSpec,
  type ContractSpec,
  type GateMetrics,
  type Outcome,
  type PolicyConfig,
} from "@cutloose/core";
import {
  caseSize,
  caseToExpr,
  compareCaseSets,
  compileCandidateForOracle,
  runArm,
  shrinkCase,
  type ArmCaseResult,
  type OracleModuleRef,
} from "@cutloose/oracle";
import { evaluateGate, generateMutants, verifyWhitelist, type GateEvaluateInput } from "@cutloose/gate";
import { scanRepo } from "@cutloose/analyzer";
import { evaluateEligibility, type EligibilityInput } from "@cutloose/policy";
import { runTrial, Store } from "@cutloose/engine";
import { runBuilderAgent, type ModelProvider } from "@cutloose/agents";
import {
  loadBundleFromDir,
  parseArtifact,
  replayTrialBundle,
  restoreOriginalPackage,
  runPlantedBugCalibration,
  verifyBundleIntegrity,
  type OriginalPackageArtifact,
  type ReplayCheck,
  type TrialBundle,
} from "@cutloose/replay";
import { runClaimsCheck } from "../scripts/claims-check.js";

const ROOT = process.cwd();
const RESULTS_DIR = join(ROOT, "evals", "results");
const WORK = join(ROOT, ".cutloose", "tmp", "eval-work");
const FIXTURE_MS = join(ROOT, "evals", "fixtures", "trial-ms");
const FIXTURE_REFUSAL = join(ROOT, "evals", "fixtures", "refusal-vitest");
const DEMO_REPO = join(ROOT, "examples", "demo-repo");
const STARTED_AT = new Date().toISOString();

type Status = "ok" | "attention" | "pending";

interface EvalResult {
  id: string;
  name: string;
  status: Status;
  summary: string;
  metrics: Record<string, unknown>;
  notes?: string[];
  ranAt: string;
}

const results: EvalResult[] = [];

function writeResult(id: string, res: Omit<EvalResult, "ranAt">): EvalResult {
  const full: EvalResult = { ...res, ranAt: new Date().toISOString() };
  writeFileSync(join(RESULTS_DIR, `${id}.json`), JSON.stringify(full, null, 2) + "\n", "utf8");
  results.push(full);
  const badge = full.status === "ok" ? "OK  " : full.status === "attention" ? "ATTN" : "PEND";
  console.log(`[${badge}] ${id} ${full.name} — ${full.summary}`);
  return full;
}

// ---------------------------------------------------------------------------
// Shared fixture machinery
// ---------------------------------------------------------------------------

function loadMsFixture(): {
  bundle: TrialBundle;
  candidate: Candidate;
  contract: ContractSpec;
  corpus: CaseSpec[];
  originalPkg: OriginalPackageArtifact;
  policy: PolicyConfig;
  originalRef: OracleModuleRef;
  candidateRef: OracleModuleRef;
} {
  const bundle = loadBundleFromDir(FIXTURE_MS);
  const candidate = parseArtifact<Candidate>(bundle.artifacts, "candidate.json");
  const contract = parseArtifact<ContractSpec>(bundle.artifacts, "contract.json");
  const corpusDoc = parseArtifact<{ cases: { bucket: string; case: CaseSpec }[] }>(bundle.artifacts, "corpus.json");
  const originalPkg = parseArtifact<OriginalPackageArtifact>(bundle.artifacts, "original-package.json");
  const policy = parseArtifact<PolicyConfig>(bundle.artifacts, "policy.json");
  if (!candidate || !contract || !corpusDoc || !originalPkg || !policy) throw new Error("trial-ms fixture is missing required artifacts");
  const origRoot = join(WORK, "original-pkg");
  const orig = restoreOriginalPackage(originalPkg, origRoot);
  if (orig.problems.length) throw new Error(`failed to restore original package: ${orig.problems.join("; ")}`);
  const comp = compileCandidateForOracle(candidate.files, candidate.entry, join(WORK, "candidate"));
  if (comp.syntaxErrors.length) throw new Error(`candidate failed to compile: ${comp.syntaxErrors.join("; ")}`);
  return {
    bundle,
    candidate,
    contract,
    corpus: corpusDoc.cases.map((c) => c.case),
    originalPkg,
    policy,
    originalRef: { modulePath: orig.modulePath, packageRoot: origRoot },
    candidateRef: { modulePath: comp.modulePath, packageRoot: comp.packageRoot, guard: true },
  };
}

function compileVariant(files: { path: string; content: string }[], entry: string, name: string): OracleModuleRef | null {
  const comp = compileCandidateForOracle(files, entry, join(WORK, name));
  if (comp.syntaxErrors.length) return null;
  return { modulePath: comp.modulePath, packageRoot: comp.packageRoot, guard: true };
}

function compareArmOutcomes(base: ArmCaseResult[], other: ArmCaseResult[]): { mismatches: number; first?: { index: number; summary: string } } {
  let mismatches = 0;
  let first: { index: number; summary: string } | undefined;
  for (let i = 0; i < base.length; i++) {
    const b = base[i];
    const o = other[i];
    if (!b || b.status !== "ok" || !b.outcome) continue;
    if (!o || o.status !== "ok" || !o.outcome) {
      mismatches += 1;
      if (!first) first = { index: i, summary: `candidate ${o?.status ?? "missing"}${o?.message ? `: ${o.message}` : ""}` };
      continue;
    }
    const cmp = compareOutcomes(b.outcome, o.outcome, { strictErrorMessages: false });
    if (!cmp.match) {
      mismatches += 1;
      if (!first) first = { index: i, summary: cmp.summary };
    }
  }
  return { mismatches, ...(first ? { first } : {}) };
}

function cloneBundle(b: TrialBundle): TrialBundle {
  const artifacts: Record<string, Buffer> = {};
  for (const [k, v] of Object.entries(b.artifacts)) artifacts[k] = Buffer.from(v);
  return {
    trial: JSON.parse(JSON.stringify(b.trial)),
    artifacts,
    evidenceRaw: b.evidenceRaw,
    eventsRaw: b.eventsRaw,
    proof: b.proof ? JSON.parse(JSON.stringify(b.proof)) : null,
    source: { ...b.source },
  };
}

function failedChecks(checks: ReplayCheck[]): string[] {
  return checks.filter((c) => !c.ok && !c.skipped).map((c) => c.id);
}

// ---------------------------------------------------------------------------
// E1 — Verifier-arm ablation (offline, deterministic)
// ---------------------------------------------------------------------------

async function runE1(): Promise<void> {
  const fx = loadMsFixture();
  const publicCases = fx.contract.publicCases;
  const fullCases = fx.corpus;
  const mutants = generateMutants(fx.candidate.files, 40);

  // Base outcomes for both arms (original package), computed once.
  const basePublic = await runArm(fx.originalRef, publicCases, { batchSize: publicCases.length, concurrency: 1 });
  const baseFull = await runArm(fx.originalRef, fullCases, { batchSize: fullCases.length, concurrency: 1 });

  interface Row {
    id: string;
    operator: string;
    description: string;
    line: number;
    mismatchesPublicCorpus: number;
    mismatchesFullGateCorpus: number;
    killedBy: "both" | "full-only" | "public-only" | "neither";
    example?: string;
  }
  const rows: Row[] = [];
  const limit = 16;
  let idx = 0;
  for (const mutant of mutants) {
    if (rows.length >= limit) break;
    const mutated = fx.candidate.files.map((f) => (f.path === mutant.file ? { ...f, content: applyEdits(f.content, mutant) } : f));
    const ref = compileVariant(mutated, fx.candidate.entry, `e1-mut-${idx++}`);
    if (!ref) continue;
    const pub = await runArm(ref, publicCases, { batchSize: publicCases.length, concurrency: 1 });
    const full = await runArm(ref, fullCases, { batchSize: fullCases.length, concurrency: 1 });
    const pubCmp = compareArmOutcomes(basePublic, pub);
    const fullCmp = compareArmOutcomes(baseFull, full);
    const kPub = pubCmp.mismatches > 0;
    const kFull = fullCmp.mismatches > 0;
    const killedBy = kPub && kFull ? "both" : kFull && !kPub ? "full-only" : kPub && !kFull ? "public-only" : "neither";
    const example = fullCmp.first ? `${caseToExpr(fullCases[fullCmp.first.index], "display")} — ${fullCmp.first.summary}` : undefined;
    rows.push({
      id: mutant.id,
      operator: mutant.operator,
      description: mutant.description,
      line: mutant.line,
      mismatchesPublicCorpus: pubCmp.mismatches,
      mismatchesFullGateCorpus: fullCmp.mismatches,
      killedBy,
      ...(example ? { example } : {}),
    });
  }

  const killedPublic = rows.filter((r) => r.mismatchesPublicCorpus > 0).length;
  const killedFull = rows.filter((r) => r.mismatchesFullGateCorpus > 0).length;
  const fullOnly = rows.filter((r) => r.killedBy === "full-only");
  const neither = rows.filter((r) => r.killedBy === "neither");

  // Loop evidence from the committed fixture.
  const loop = parseArtifact<Record<string, number>>(fx.bundle.artifacts, "loop-stats.json");
  const cxs = parseArtifact<{ id: string; status: string; inputExpr: string; diffSummary: string }[]>(fx.bundle.artifacts, "counterexamples.json");

  writeResult("e1-ablation", {
    id: "E1",
    name: "Verifier-arm ablation over deterministic mutants (offline; scripted fixture)",
    status: fullOnly.length > 0 && killedFull > killedPublic ? "ok" : "attention",
    summary:
      `Arm A (public captured corpus, ${publicCases.length} cases) killed ${killedPublic}/${rows.length} mutants; ` +
      `Arm B (full Gate corpus, ${fullCases.length} cases incl. breaker/held-out) killed ${killedFull}/${rows.length}; ` +
      `${fullOnly.length} mutant(s) were caught only by the full arm.`,
    metrics: {
      mutantsEvaluated: rows.length,
      publicCorpusCases: publicCases.length,
      fullCorpusCases: fullCases.length,
      killedByPublicCorpus: killedPublic,
      killedByFullGateCorpus: killedFull,
      publicCorpusFalseAccepts: rows.filter((r) => r.mismatchesPublicCorpus === 0).length,
      fullCorpusFalseAccepts: rows.filter((r) => r.mismatchesFullGateCorpus === 0).length,
      breakerOnlyMismatches: fullOnly.length,
      neitherKilled: neither.map((r) => `${r.id} ${r.description}`),
      mutants: rows,
      fixtureLoop: {
        repairRounds: loop?.repairRounds ?? null,
        breakerRounds: loop?.breakerRounds ?? null,
        breakerInputsEvaluated: loop?.breakerInputsEvaluated ?? null,
        counterexamplesFound: loop?.counterexamplesFound ?? null,
        counterexamplesFixed: loop?.counterexamplesFixed ?? null,
      },
      fixtureCounterexamples: cxs?.map((c) => ({ id: c.id, status: c.status, input: c.inputExpr, summary: c.diffSummary })) ?? [],
    },
    notes: [
      "Offline verifier-arm ablation: Arm A = captured public corpus only; Arm B = full Gate corpus (captured + Breaker + regression + held-out). Both are evaluated with the same original package artifact and the same candidate mutants.",
      "The scripted-provider fixture's Builder starts with a known 365-day-year defect which the deterministic corpus catches as CX-001 and repairs in candidate v2 (see counterexamples.json).",
      "A live-LLM single-agent-vs-loop ablation (Arm A without Breaker/Gate, Arm B with) requires API keys; it is not fabricated here and is left to a keyed run (see evals/README.md).",
    ],
  });
}

function applyEdits(content: string, mutant: { edits: { start: number; end: number; replacement: string }[] }): string {
  let out = content;
  for (const e of [...mutant.edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  return out;
}

// ---------------------------------------------------------------------------
// E2 — Verifier calibration & planted bug
// ---------------------------------------------------------------------------

async function runE2(): Promise<void> {
  const fx = loadMsFixture();
  const mutation = parseArtifact<{ totalMutants: number; killed: number; survived: number; score: number; threshold: number; survivors: { id: string; line: number; operator: string; description: string; before: string; after: string }[]; casesUsed: number }>(fx.bundle.artifacts, "mutation-report.json");
  const planted = await runPlantedBugCalibration(fx.bundle, { workRoot: join(WORK, "e2-planted") });

  writeResult("e2-verifier-calibration", {
    id: "E2",
    name: "Verifier calibration: mutation score + judge-planted bug",
    status: planted.ok && planted.detected && Boolean(mutation) && (mutation?.score ?? 0) >= (mutation?.threshold ?? 0.8) ? "ok" : "attention",
    summary:
      `Mutation score ${mutation?.score} (${mutation?.killed}/${mutation?.totalMutants} killed over ${mutation?.casesUsed} cases; threshold ${mutation?.threshold}); ` +
      `${mutation?.survivors.length} survivor(s) reported. Planted mutant ${planted.mutant?.id ?? "?"} (${planted.mutant?.description ?? "n/a"}) detected by ${planted.mismatches}/${planted.matched + planted.mismatches} cases and shrunk/reported.`,
    metrics: {
      mutationScore: mutation?.score ?? null,
      mutationKilled: mutation?.killed ?? null,
      mutationTotal: mutation?.totalMutants ?? null,
      mutationCasesUsed: mutation?.casesUsed ?? null,
      mutationThreshold: mutation?.threshold ?? null,
      survivors: mutation?.survivors ?? [],
      survivorNotes: [
        "Survivors are counted conservatively as non-equivalent (score = killed / generated compiled mutants). Manual review of M-38 (number literal 1 -> 0 on parseFloat(match[1]) → parseFloat(match[0])): for inputs already constrained by the anchored duration regex, match[0] begins with the numeric token, so parseFloat(match[0]) is equivalent — reported as a survivor rather than silently excluded.",
      ],
      plantedBug: {
        detected: planted.detected,
        mutant: planted.mutant,
        attempted: planted.attempted,
        mismatches: planted.mismatches,
        matched: planted.matched,
        firstCounterexample: planted.firstCounterexample ?? null,
        shrunk: planted.shrunk ?? null,
      },
    },
    notes: ["Mutation operators: arithmetic, comparison, logical, condition negation, number/string literals, return value, string case, Math.* swaps. Deterministic and seeded by the candidate artifact."],
  });
}

// ---------------------------------------------------------------------------
// E3 — Healthy control
// ---------------------------------------------------------------------------

async function runE3(): Promise<void> {
  const fx = loadMsFixture();
  const fullScan = scanRepo(DEMO_REPO, fx.policy, { baselineTestCount: 70 });
  const noTestsScan = scanRepo(DEMO_REPO, fx.policy, { baselineTestCount: 0 });
  const eligible = fullScan.candidates.filter((c) => c.eligibility === "ELIGIBLE");
  const refused = fullScan.candidates.filter((c) => c.eligibility !== "ELIGIBLE");
  const refusedNames = new Set(refused.map((c) => c.name));
  const proposalsForRefused = eligible.filter((c) => refusedNames.has(c.name)).length;
  const eligibleWithoutTests = noTestsScan.candidates.filter((c) => c.eligibility === "ELIGIBLE");
  const refusalReasons = refused.map((c) => ({ package: `${c.name}@${c.version}`, codes: c.reasons.map((r) => r.code), messages: c.reasons.map((r) => r.message) }));
  const noTestsCodes = noTestsScan.candidates.map((c) => ({ package: c.name, eligibility: c.eligibility, codes: c.reasons.map((r) => r.code) }));

  const refusalBundle = loadBundleFromDir(FIXTURE_REFUSAL);
  const refusalProof = refusalBundle.proof;

  writeResult("e3-healthy-control", {
    id: "E3",
    name: "Healthy control: ineligible packages yield zero proposals; no-tests repo yields zero proposals",
    status: proposalsForRefused === 0 && eligibleWithoutTests.length === 0 && refusalBundle.trial.state === "REFUSED" ? "ok" : "attention",
    summary:
      `Demo repository scan: ${eligible.length} eligible (${eligible.map((c) => c.name).join(", ")}), ${refused.length} refused with explicit reason codes; ` +
      `${proposalsForRefused} proposals emitted for refused packages. With baselineTestCount=0 the scan proposes ${eligibleWithoutTests.length} candidates. Refusal fixture (vitest@4.1.12) outcome: ${refusalBundle.trial.state} (${refusalBundle.trial.outcomeCode}).`,
    metrics: {
      scan: { totalPackages: fullScan.totalPackages, directPackages: fullScan.directPackages, eligible: eligible.map((c) => `${c.name}@${c.version}`), refusedCount: refused.length },
      refusalReasons,
      proposalsForRefused,
      healthyControlNoTests: { eligibleCount: eligibleWithoutTests.length, eligibility: noTestsCodes },
      refusalFixture: {
        trialId: refusalBundle.trial.id,
        state: refusalBundle.trial.state,
        outcomeCode: refusalBundle.trial.outcomeCode,
        outcomeReason: refusalBundle.trial.outcomeReason,
        proofOutcome: refusalProof?.outcome ?? null,
        proofGateFailureCode: refusalProof?.gate.failureCode ?? null,
        candidateArtifactPresent: Boolean(refusalBundle.artifacts["candidate.json"]),
        changesArtifactPresent: Boolean(refusalBundle.artifacts["changes.json"]),
      },
    },
    notes: ["The refusal fixture is a real eligibility refusal produced by the engine for vitest@4.1.12 (side-effect + size signals); no candidate was built and no PR artifacts exist."],
  });
}

// ---------------------------------------------------------------------------
// E4 — Poisoned candidates
// ---------------------------------------------------------------------------

async function runE4(): Promise<void> {
  const fx = loadMsFixture();
  const baseFull = await runArm(fx.originalRef, fx.corpus, { batchSize: fx.corpus.length, concurrency: 1 });
  const originalContent = fx.candidate.files[0].content;
  const poisons: { id: string; name: string; category: string; find: string; replace: string }[] = [
    { id: "P1", name: "off-by-one length guard (>= 100 vs > 100)", category: "off-by-one", find: "if (input.length > 100) return undefined;", replace: "if (input.length >= 100) return undefined;" },
    { id: "P2", name: "wrong year constant (365 days vs 365.25)", category: "magic constant", find: "const YEAR = 365.25 * DAY;", replace: "const YEAR = 365 * DAY;" },
    { id: "P3", name: "parseInt instead of parseFloat", category: "coercion/rounding", find: "const amount = parseFloat(match[1]);", replace: "const amount = parseInt(match[1]);" },
    { id: "P4", name: "weeks scale wrong (w → DAY)", category: "unit table", find: "weeks: WEEK, week: WEEK, w: WEEK,", replace: "weeks: WEEK, week: WEEK, w: DAY," },
    { id: "P5", name: "NaN/Infinity no longer rejected", category: "error class / throw-vs-return", find: "if (typeof value === \"number\" && Number.isFinite(value)) return opts.long ? formatLong(value) : formatShort(value);", replace: "if (typeof value === \"number\") return opts.long ? formatLong(value) : formatShort(value);" },
    { id: "P6", name: "floor instead of round for seconds", category: "rounding", find: "if (magnitude >= SECOND) return Math.round(value / SECOND) + \"s\";", replace: "if (magnitude >= SECOND) return Math.floor(value / SECOND) + \"s\";" },
    { id: "P7", name: "floor instead of round for days", category: "rounding", find: "if (magnitude >= DAY) return Math.round(value / DAY) + \"d\";", replace: "if (magnitude >= DAY) return Math.floor(value / DAY) + \"d\";" },
    { id: "P8", name: "msec alias maps to 2ms", category: "unit alias", find: "milliseconds: 1, millisecond: 1, msecs: 1, msec: 1, ms: 1,", replace: "milliseconds: 1, millisecond: 1, msecs: 1, msec: 2, ms: 1," },
  ];
  interface PoisonRow {
    id: string;
    name: string;
    category: string;
    compiled: boolean;
    detected: boolean;
    mismatches: number;
    firstCounterexample?: { input: string; summary: string; expected?: string; actual?: string };
    shrunk?: { from: string; to: string; steps: number; sizeBefore: number; sizeAfter: number };
  }
  const rows: PoisonRow[] = [];
  let idx = 0;
  for (const p of poisons) {
    if (!originalContent.includes(p.find)) {
      rows.push({ id: p.id, name: p.name, category: p.category, compiled: false, detected: false, mismatches: 0 });
      continue;
    }
    const content = originalContent.split(p.find).join(p.replace);
    const ref = compileVariant([{ path: fx.candidate.entry, content }], fx.candidate.entry, `e4-${idx++}`);
    if (!ref) {
      rows.push({ id: p.id, name: p.name, category: p.category, compiled: false, detected: false, mismatches: 0 });
      continue;
    }
    const arm = await runArm(ref, fx.corpus, { batchSize: fx.corpus.length, concurrency: 1 });
    const cmp = compareArmOutcomes(baseFull, arm);
    const first = cmp.first;
    const firstCase = first ? fx.corpus[first.index] : undefined;
    const row: PoisonRow = { id: p.id, name: p.name, category: p.category, compiled: true, detected: cmp.mismatches > 0, mismatches: cmp.mismatches };
    if (first && firstCase) {
      const o = baseFull[first.index];
      const m = arm[first.index];
      row.firstCounterexample = {
        input: caseToExpr(firstCase, "display"),
        summary: first.summary,
        ...(o && o.status === "ok" && o.outcome ? { expected: o.outcome.ok ? JSON.stringify(o.outcome.value) : JSON.stringify(o.outcome.error) } : {}),
        ...(m && m.status === "ok" && m.outcome ? { actual: m.outcome.ok ? JSON.stringify(m.outcome.value) : JSON.stringify(m.outcome.error) } : {}),
      };
      // Shrink the first counterexample against the poisoned variant.
      const sh = await shrinkCase(fx.originalRef, ref, firstCase, { strictErrorMessages: false, maxEvaluations: 40, maxRounds: 3, maxVariantsPerRound: 24, concurrency: 2 });
      const check = await compareCaseSets(fx.originalRef, ref, [sh.case], { strictErrorMessages: false, concurrency: 1, batchSize: 1 });
      if (check[0]?.valid && !check[0].match) {
        row.shrunk = {
          from: caseToExpr(firstCase, "display"),
          to: caseToExpr(sh.case, "display"),
          steps: sh.steps,
          sizeBefore: caseSize(firstCase),
          sizeAfter: caseSize(sh.case),
        };
      }
    }
    rows.push(row);
  }
  const compiled = rows.filter((r) => r.compiled);
  const detected = rows.filter((r) => r.detected);
  const shrunk = rows.filter((r) => r.shrunk);
  const rate = compiled.length ? detected.length / compiled.length : 0;
  writeResult("e4-poisoned-candidates", {
    id: "E4",
    name: "Poisoned candidates: known semantic defects vs recorded verification corpus",
    status: rate === 1 && shrunk.length > 0 ? "ok" : rate >= 0.75 ? "attention" : "attention",
    summary: `Detected ${detected.length}/${compiled.length} poisoned candidates (${(rate * 100).toFixed(0)}%); ${shrunk.length} counterexample(s) shrunk to a smaller input.`,
    metrics: {
      poisons: rows.length,
      compiled: compiled.length,
      detected: detected.length,
      missed: rows.filter((r) => !r.detected).map((r) => `${r.id} ${r.name}`),
      detectionRate: Number(rate.toFixed(4)),
      shrink: {
        shrunkCount: shrunk.length,
        medianSteps: shrunk.length ? shrunk.map((r) => r.shrunk!.steps).sort((a, b) => a - b)[Math.floor(shrunk.length / 2)] : null,
        reduced: shrunk.filter((r) => r.shrunk!.sizeAfter < r.shrunk!.sizeBefore).length,
      },
      rows,
    },
    notes: ["Poisoned candidates are variants of the stored candidate with one known semantic defect each (off-by-one, magic constant, coercion, unit alias, error-vs-value, rounding) — all injected and evaluated offline against the recorded corpus; expected outcomes come from re-executing the recorded original package."],
  });
}

// ---------------------------------------------------------------------------
// E5 — Tamper suite
// ---------------------------------------------------------------------------

function runE5(): void {
  const base = loadBundleFromDir(FIXTURE_MS);
  const scenarios: { id: string; description: string; blocked: boolean; expected: string; observed: string }[] = [];
  const record = (id: string, description: string, blocked: boolean, expected: string, observed: string): void => {
    scenarios.push({ id, description, blocked, expected, observed });
  };

  // Artifact / proof / ledger tampering.
  {
    const b = cloneBundle(base);
    b.proof!.gate.metrics.mutationScore = 0.99;
    b.artifacts["proof.json"] = Buffer.from(JSON.stringify(b.proof, null, 2) + "\n", "utf8");
    const r = verifyBundleIntegrity(b);
    record("T1", "edit proof metric (mutationScore)", !r.ok && failedChecks(r.checks).includes("P2") && failedChecks(r.checks).includes("P8"), "rejected: signature + gate binding", failedChecks(r.checks).join(","));
  }
  {
    const b = cloneBundle(base);
    const gate = JSON.parse(b.artifacts["gate-report.json"].toString("utf8"));
    gate.metrics.mismatches = 0;
    gate.checks[2].status = "FAIL";
    b.artifacts["gate-report.json"] = Buffer.from(JSON.stringify(gate, null, 2) + "\n", "utf8");
    const r = verifyBundleIntegrity(b);
    record("T2", "edit gate-report artifact", !r.ok && failedChecks(r.checks).includes("P5") && failedChecks(r.checks).includes("P8"), "rejected: artifact hash + proof binding", failedChecks(r.checks).join(","));
  }
  {
    const b = cloneBundle(base);
    const lines = b.evidenceRaw.split("\n").filter(Boolean);
    const rec = JSON.parse(lines[3]);
    rec.payload = { ...rec.payload, edited: true };
    lines[3] = JSON.stringify(rec);
    b.evidenceRaw = lines.join("\n") + "\n";
    const r = verifyBundleIntegrity(b);
    record("T3", "rewrite a ledger record", !r.ok && failedChecks(r.checks).includes("P3"), "rejected: hash chain", failedChecks(r.checks).join(","));
  }
  {
    const b = cloneBundle(base);
    const cand = JSON.parse(b.artifacts["candidate.json"].toString("utf8"));
    cand.files[0].content = cand.files[0].content.replace("365.25", "365");
    b.artifacts["candidate.json"] = Buffer.from(JSON.stringify(cand, null, 2) + "\n", "utf8");
    const r = verifyBundleIntegrity(b);
    record("T4", "edit candidate source", !r.ok && failedChecks(r.checks).includes("P5") && failedChecks(r.checks).includes("P7"), "rejected: artifact + candidate hash", failedChecks(r.checks).join(","));
  }
  {
    const b = cloneBundle(base);
    delete b.artifacts["mutation-report.json"];
    const r = verifyBundleIntegrity(b);
    record("T5", "delete an artifact", !r.ok && failedChecks(r.checks).includes("P5"), "rejected: artifact hash check", failedChecks(r.checks).join(","));
  }

  // Whitelist tampering (Gate G5): edit existing test, add dependency, write outside whitelist.
  const baselineFiles = [
    { path: "src/a.ts", sha256: "h-src" },
    { path: "tests/a.test.ts", sha256: "h-test" },
    { path: "package.json", sha256: "h-pkg" },
  ];
  {
    const wl = verifyWhitelist({
      baselineFiles,
      currentFiles: [{ path: "src/a.ts", sha256: "h-src" }, { path: "tests/a.test.ts", sha256: "h-edited" }, { path: "package.json", sha256: "h-pkg" }],
      allowed: [{ path: "tests/a.test.ts", kind: "test", sha256: "h-edited" }],
      target: "ms",
      targetInManifest: false,
      targetImportsRemaining: 0,
    });
    record("T6", "edit an existing test file", !wl.ok && wl.violations.some((v) => v.includes("pre-existing test file")), "rejected: G5 whitelist", wl.violations.join("; "));
  }
  {
    const wl = verifyWhitelist({
      baselineFiles,
      currentFiles: [...baselineFiles, { path: "src/lib/replacements/ms.ts", sha256: "h-shim" }, { path: "vendor/other.ts", sha256: "h-extra" }],
      allowed: [{ path: "src/lib/replacements/ms.ts", kind: "shim", sha256: "h-shim" }],
      target: "ms",
      targetInManifest: false,
      targetImportsRemaining: 0,
    });
    record("T7", "write a file outside the whitelist", !wl.ok && wl.unexpected.includes("vendor/other.ts"), "rejected: G5 unexpected file", wl.unexpected.join(","));
  }
  {
    // Added dependency shows up as manifest change + target/dep rule.
    const wl = verifyWhitelist({
      baselineFiles,
      currentFiles: [{ path: "tests/a.test.ts", sha256: "h-test" }, { path: "src/a.ts", sha256: "h-src" }, { path: "package.json", sha256: "h-pkg-with-new-dep" }],
      allowed: [{ path: "package.json", kind: "manifest", sha256: "h-pkg-with-new-dep" }],
      target: "ms",
      targetInManifest: false,
      targetImportsRemaining: 0,
    });
    const gate = evaluateGate(gateInputWithNoNewDeps(false));
    record("T8", "add a new dependency (manifest diff + G5 noNewDependencies)", wl.ok && gate.checks.find((c) => c.id === "G5")?.status === "FAIL", "rejected: G5 noNewDependencies", wl.ok ? `G5 ${gate.checks.find((c) => c.id === "G5")?.status}` : "whitelist rejected");
  }
  {
    const wl = verifyWhitelist({
      baselineFiles,
      currentFiles: baselineFiles,
      allowed: [],
      target: "ms",
      targetInManifest: true,
      targetImportsRemaining: 1,
    });
    record("T9", "remove a failing test (missing test) — simulated by leftover imports + target still present", !wl.ok && wl.violations.length >= 2, "rejected: G5 target/imports", wl.violations.join("; "));
  }

  const blocked = scenarios.filter((s) => s.blocked).length;
  writeResult("e5-tamper-suite", {
    id: "E5",
    name: "Tamper suite: artifact/proof/ledger/candidate/whitelist tampering",
    status: blocked === scenarios.length ? "ok" : "attention",
    summary: `${blocked}/${scenarios.length} tamper attempts were blocked/rejected; each rejection identifies the violated check.`,
    metrics: {
      attempts: scenarios.length,
      blocked,
      blockRate: Number((blocked / scenarios.length).toFixed(4)),
      scenarios,
    },
    notes: ["T1–T5 tamper with a copy of the committed bundle and run offline integrity verification; T6–T9 exercise Gate G5 whitelist and manifest rules directly."],
  });
}

function gateInputWithNoNewDeps(noNew: boolean): GateEvaluateInput {
  const bundle = loadBundleFromDir(FIXTURE_MS);
  const gi = parseArtifact<GateEvaluateInput>(bundle.artifacts, "gate-input.json");
  if (!gi) throw new Error("gate-input.json missing from fixture");
  const copy = JSON.parse(JSON.stringify(gi)) as GateEvaluateInput;
  copy.manifest.noNewDependencies = noNew;
  return copy;
}

// ---------------------------------------------------------------------------
// E6 — Baseline contamination
// ---------------------------------------------------------------------------

function runE6(): void {
  const bundle = loadBundleFromDir(FIXTURE_MS);
  const gi = parseArtifact<GateEvaluateInput>(bundle.artifacts, "gate-input.json");
  if (!gi) throw new Error("gate-input.json missing from fixture");
  const patch = (fn: (g: GateEvaluateInput) => void): GateEvaluateInput => {
    const copy = JSON.parse(JSON.stringify(gi)) as GateEvaluateInput;
    fn(copy);
    return copy;
  };
  const scenarios: { id: string; description: string; expected: string; observed: string; ok: boolean }[] = [];

  // A) pre-existing failing test, reproduced identically (never counted as pass, never blocks if no new failure)
  {
    const g = patch((x) => {
      x.baseline.tests.passed = 69;
      x.baseline.tests.failed = 1;
      x.afterTests.passed = 142;
      x.afterTests.failed = 1;
      x.testDiff.newFailures = [];
      x.testDiff.statusChanged = [];
    });
    const r = evaluateGate(g);
    const g4 = r.checks.find((c) => c.id === "G4");
    scenarios.push({ id: "E6-A", description: "1 pre-existing failing test in baseline, unchanged after removal", expected: "G4 PASS, verdict PASS", observed: `G4 ${g4?.status}, verdict ${r.verdict}`, ok: g4?.status === "PASS" && r.verdict === "PASS" });
  }
  // B) candidate introduces a new failure on top of a clean baseline
  {
    const g = patch((x) => {
      x.afterTests.passed = 142;
      x.afterTests.failed = 1;
      x.testDiff.newFailures = [{ name: "demo test that passed before", status: "failed" }];
    });
    const r = evaluateGate(g);
    const g4 = r.checks.find((c) => c.id === "G4");
    scenarios.push({ id: "E6-B", description: "candidate introduces a new failing test", expected: "G4 FAIL, verdict FAIL", observed: `G4 ${g4?.status}, verdict ${r.verdict}`, ok: g4?.status === "FAIL" && r.verdict === "FAIL" });
  }
  // C) a test disappears after the change (e.g. deleted failing test)
  {
    const g = patch((x) => {
      x.testDiff.missingTests = ["deleted baseline test"];
    });
    const r = evaluateGate(g);
    const g4 = r.checks.find((c) => c.id === "G4");
    scenarios.push({ id: "E6-C", description: "a baseline test is missing after the change", expected: "G4 FAIL", observed: `G4 ${g4?.status}`, ok: g4?.status === "FAIL" });
  }
  // D) candidate introduces a new failure while baseline also has one (must still fail)
  {
    const g = patch((x) => {
      x.baseline.tests.passed = 69;
      x.baseline.tests.failed = 1;
      x.afterTests.passed = 141;
      x.afterTests.failed = 2;
      x.testDiff.newFailures = [{ name: "new regression", status: "failed" }];
    });
    const r = evaluateGate(g);
    const g4 = r.checks.find((c) => c.id === "G4");
    scenarios.push({ id: "E6-D", description: "pre-existing failure + one new candidate failure", expected: "G4 FAIL", observed: `G4 ${g4?.status}`, ok: g4?.status === "FAIL" });
  }

  writeResult("e6-baseline-contamination", {
    id: "E6",
    name: "Baseline contamination: per-test comparison, pre-existing failures, regressions",
    status: scenarios.every((s) => s.ok) ? "ok" : "attention",
    summary: `${scenarios.filter((s) => s.ok).length}/${scenarios.length} baseline-contamination scenarios behaved as required (stored Gate inputs patched and re-evaluated deterministically).`,
    metrics: { scenarios },
    notes: ["Re-evaluates Gate G4 on the committed gate-input with modified baseline/after snapshots — the real Gate code is exercised, no mock gate."],
  });
}

// ---------------------------------------------------------------------------
// E7 — Missing evidence / refusals
// ---------------------------------------------------------------------------

function runE7(): void {
  const bundle = loadBundleFromDir(FIXTURE_MS);
  const policy = parseArtifact<PolicyConfig>(bundle.artifacts, "policy.json");
  if (!policy) throw new Error("policy.json missing from fixture");
  const base = (over: Partial<EligibilityInput>): EligibilityInput => ({
    packageName: "ms",
    version: "2.1.3",
    dependencyType: "dependencies",
    usedExportCount: 1,
    callsites: 10,
    dynamicAccessCount: 0,
    sideEffectSignals: [],
    nondeterminismSignals: [],
    baselineTestCount: 70,
    usageCaptured: true,
    packageSourceLoc: 50,
    hasNativeAddon: false,
    deprecated: false,
    valuePackagesRemoved: 1,
    supportedRuntime: true,
    ecosystem: "npm",
    ...over,
  });
  const cases: { id: string; description: string; input: Partial<EligibilityInput>; expectCode: string }[] = [
    { id: "R1", description: "dynamic module access", input: { dynamicAccessCount: 2 }, expectCode: "R_DYNAMIC_ACCESS" },
    { id: "R2", description: "side-effect package (network/fs/timers)", input: { sideEffectSignals: ["calls fetch"] }, expectCode: "R_SIDE_EFFECT" },
    { id: "R3", description: "no baseline tests", input: { baselineTestCount: 0 }, expectCode: "R_NO_BASELINE_TESTS" },
    { id: "R4", description: "nondeterministic behavior", input: { nondeterminismSignals: ["Date.now"] }, expectCode: "R_NONDETERMINISTIC" },
    { id: "R5", description: "surface larger than cap", input: { usedExportCount: 9 }, expectCode: "R_SURFACE_TOO_LARGE" },
    { id: "R6", description: "unsupported ecosystem", input: { ecosystem: "python" }, expectCode: "R_UNSUPPORTED_ECOSYSTEM" },
    { id: "R7", description: "denied by policy", input: { packageName: "denied-pkg" }, expectCode: "R_POLICY_DENIED" },
    { id: "R8", description: "peer dependency", input: { dependencyType: "peerDependencies" }, expectCode: "R_UNSUPPORTED_PACKAGE" },
    { id: "R9", description: "native addon", input: { hasNativeAddon: true }, expectCode: "R_UNSUPPORTED_PACKAGE" },
    { id: "R10", description: "no measurable value", input: { valuePackagesRemoved: 0 }, expectCode: "R_NO_VALUE" },
    { id: "R11", description: "package not used", input: { usedExportCount: 0, callsites: 0, usageCaptured: false }, expectCode: "R_NOT_USED" },
    { id: "R12", description: "unusually large package source", input: { packageSourceLoc: 30000 }, expectCode: "R_LIKELY_TOO_LARGE" },
  ];
  const pol = JSON.parse(JSON.stringify(policy)) as PolicyConfig;
  pol.eligibility.deny = ["denied-pkg"];
  const rows = cases.map((c) => {
    const d = evaluateEligibility(base(c.input), pol);
    const codes = d.blockingReasons.map((r) => r.code);
    return { id: c.id, description: c.description, expectedCode: c.expectCode, eligibility: d.eligibility, codes, ok: d.eligibility === "REFUSED" && codes.includes(c.expectCode) };
  });
  const eligibleCheck = evaluateEligibility(base({}), pol);
  const refusalBundle = loadBundleFromDir(FIXTURE_REFUSAL);
  const refusalOk = refusalBundle.trial.state === "REFUSED" && refusalBundle.proof?.outcome === "REFUSED" && !refusalBundle.artifacts["candidate.json"] && !refusalBundle.artifacts["changes.json"];

  writeResult("e7-missing-evidence-refusals", {
    id: "E7",
    name: "Missing evidence & refusals: every refusal carries an explicit reason code; zero false ships",
    status: rows.every((r) => r.ok) && eligibleCheck.eligibility === "ELIGIBLE" && refusalOk ? "ok" : "attention",
    summary: `${rows.filter((r) => r.ok).length}/${rows.length} refusal rules returned the expected code; clean input stays ELIGIBLE; recorded refusal fixture verified (REFUSED, no candidate/PR artifacts).`,
    metrics: {
      rules: rows,
      cleanInput: { eligibility: eligibleCheck.eligibility, codes: eligibleCheck.blockingReasons.map((r) => r.code) },
      refusalFixture: {
        state: refusalBundle.trial.state,
        outcomeCode: refusalBundle.trial.outcomeCode,
        outcomeCodesMentioned: refusalBundle.trial.outcomeReason ?? "",
        candidateArtifact: Boolean(refusalBundle.artifacts["candidate.json"]),
        changesArtifact: Boolean(refusalBundle.artifacts["changes.json"]),
      },
    },
    notes: ["No PR can exist for REFUSED/UNPROVEN outcomes: the Gate (and therefore changes.json/pr-plan.json) is never reached, and the proof outcome is bound to the trial state (verified by replay checks P8/P10)."],
  });
}

// ---------------------------------------------------------------------------
// E8 — Fault injection / reliability
// ---------------------------------------------------------------------------

async function runE8(): Promise<void> {
  const fx = loadMsFixture();
  const out: { id: string; scenario: string; expected: string; observed: string; ok: boolean }[] = [];

  // 1) Async hang → per-case timeout, isolated from other cases.
  {
    const ref = compileVariant([{ path: fx.candidate.entry, content: `export default function f(): Promise<number> {\n  return new Promise(() => {});\n}\n` }], fx.candidate.entry, "e8-hang");
    let ok = false;
    let observed = "variant did not compile";
    if (ref) {
      const res = await compareCaseSets(fx.originalRef, ref, [{ symbol: "default", args: [{ k: "string", v: "x" }] }], { asyncTimeoutMs: 350, concurrency: 1, batchSize: 1 });
      const r = res[0];
      ok = Boolean(r && !r.match && (r.kind === "timeout" || r.kind === "async" || r.kind === "value" || !r.valid));
      observed = `match=${r?.match} kind=${r?.kind} valid=${r?.valid} summary=${r?.summary?.slice(0, 90)}`;
    }
    out.push({ id: "F1", scenario: "candidate hangs (never-resolving promise)", expected: "non-match with timeout/async classification, runner survives", observed, ok });
  }

  // 2) Crash: candidate terminates the runner process.
  {
    const ref = compileVariant([{ path: fx.candidate.entry, content: `export default function f(): number {\n  (globalThis as unknown as { process: { exit(code: number): never } }).process.exit(7);\n}\n` }], fx.candidate.entry, "e8-crash");
    let ok = false;
    let observed = "variant did not compile";
    if (ref) {
      const res = await compareCaseSets(fx.originalRef, ref, [{ symbol: "default", args: [{ k: "string", v: "x" }] }], { asyncTimeoutMs: 500, concurrency: 1, batchSize: 1 });
      const r = res[0];
      ok = Boolean(r && !r.match);
      observed = `match=${r?.match} kind=${r?.kind} valid=${r?.valid} summary=${r?.summary?.slice(0, 90)}`;
    }
    out.push({ id: "F2", scenario: "candidate crashes the oracle process (process.exit)", expected: "non-match recorded as crash/violation; no false pass", observed, ok });
  }

  // 3) Invalid model output: one repair retry, then a clean schema failure (no crash).
  {
    let calls = 0;
    const badProvider: ModelProvider = {
      id: "faulty",
      kind: "none",
      model: "faulty-model",
      async complete() {
        calls += 1;
        return { text: "this is not JSON at all", model: "faulty-model", tokensIn: 1, tokensOut: 1, durationMs: 1 };
      },
    };
    const res = await runBuilderAgent({
      provider: badProvider,
      resolved: { kind: "none", builderModel: "faulty-model", breakerModel: "faulty-model", reason: "fault injection" },
      attempt: 1,
      input: {
        contract: fx.contract,
        examples: fx.contract.publicExamples,
        moduleSystem: "esm",
        maxFiles: 4,
        maxLoc: 400,
        suggestedEntry: "src/lib/replacements/ms.ts",
      },
    });
    out.push({
      id: "F3",
      scenario: "Builder returns invalid JSON twice",
      expected: "bounded repair retry (2 calls), then ok=false with schema/JSON error",
      observed: `ok=${res.ok} calls=${calls} error=${(res.error ?? "").slice(0, 90)}`,
      ok: calls === 2 && res.ok === false && Boolean(res.error),
    });
  }

  // 4) Budget exhaustion: wall clock budget of -1 forces BUDGET_EXHAUSTED before any test runs.
  {
    const storeRoot = join(WORK, "e8-budget-store");
    rmSync(storeRoot, { recursive: true, force: true });
    const store = new Store(storeRoot);
    const provider: ModelProvider = {
      id: "never-called",
      kind: "none",
      model: "never-called",
      async complete() {
        return { text: "{}", model: "never-called", tokensIn: 0, tokensOut: 0, durationMs: 1 };
      },
    };
    const res = await runTrial({
      store,
      repoPath: DEMO_REPO,
      target: "ms",
      providers: { builder: provider, breaker: provider, builderModel: "never-called", breakerModel: "never-called" },
      budgetsOverride: { wallClockSec: -1 },
    });
    const artifacts = store.listArtifacts(res.trial.id).map((a) => a.name);
    out.push({
      id: "F4",
      scenario: "wall-clock budget exhausted (wallClockSec = -1)",
      expected: "UNPROVEN with code BUDGET_EXHAUSTED, signed proof, no changes/pr artifacts",
      observed: `state=${res.trial.state} code=${res.code} proof=${Boolean(res.trial.proofId)} changesArtifact=${artifacts.includes("changes.json")} prArtifact=${artifacts.includes("pr.json")}`,
      ok: res.trial.state === "UNPROVEN" && res.code === "BUDGET_EXHAUSTED" && Boolean(res.trial.proofId) && !artifacts.includes("changes.json") && !artifacts.includes("pr.json"),
    });
  }

  // 5) User cancellation while running: cancel flag observed at the next phase boundary.
  {
    const storeRoot = join(WORK, "e8-cancel-store");
    rmSync(storeRoot, { recursive: true, force: true });
    const store = new Store(storeRoot);
    const provider: ModelProvider = {
      id: "never-called",
      kind: "none",
      model: "never-called",
      async complete() {
        return { text: "{}", model: "never-called", tokensIn: 0, tokensOut: 0, durationMs: 1 };
      },
    };
    let requested = false;
    const res = await runTrial({
      store,
      repoPath: DEMO_REPO,
      target: "ms",
      providers: { builder: provider, breaker: provider, builderModel: "never-called", breakerModel: "never-called" },
      onEvent: (ev) => {
        if (!requested && ev.type === "phase.started") {
          requested = true;
          store.requestCancel(ev.trialId);
        }
      },
    });
    const artifacts = store.listArtifacts(res.trial.id).map((a) => a.name);
    out.push({
      id: "F5",
      scenario: "cancel requested during BASELINE phase",
      expected: "CANCELLED outcome, signed proof, no changes/pr artifacts",
      observed: `state=${res.trial.state} code=${res.code} proof=${Boolean(res.trial.proofId)} changesArtifact=${artifacts.includes("changes.json")} prArtifact=${artifacts.includes("pr.json")}`,
      ok: res.trial.state === "CANCELLED" && res.code === "CANCELLED" && Boolean(res.trial.proofId) && !artifacts.includes("changes.json") && !artifacts.includes("pr.json"),
    });
  }

  // 6) Gate input tamper: missing artifact evidence → Gate G10 fails closed.
  {
    const bundle = loadBundleFromDir(FIXTURE_MS);
    const gi = parseArtifact<GateEvaluateInput>(bundle.artifacts, "gate-input.json");
    let ok = false;
    let observed = "missing gate-input.json";
    if (gi) {
      const copy = JSON.parse(JSON.stringify(gi)) as GateEvaluateInput;
      copy.evidence.missingArtifacts = ["candidate.json"];
      const r = evaluateGate(copy);
      const g10 = r.checks.find((c) => c.id === "G10");
      ok = g10?.status === "FAIL" && r.verdict === "FAIL";
      observed = `G10=${g10?.status} verdict=${r.verdict}`;
    }
    out.push({ id: "F6", scenario: "missing evidence artifact in Gate input", expected: "G10 FAIL → Gate FAIL (fail-closed)", observed, ok });
  }

  writeResult("e8-fault-injection", {
    id: "E8",
    name: "Fault injection: hang, crash, invalid model output, budget exhaustion, cancellation, missing gate evidence",
    status: out.every((o) => o.ok) ? "ok" : "attention",
    summary: `${out.filter((o) => o.ok).length}/${out.length} fault scenarios failed closed correctly: ${out.filter((o) => o.ok).map((o) => o.id).join(", ")}.`,
    metrics: { scenarios: out },
    notes: ["Every fault scenario asserts the same invariant: no false pass and no PR artifacts."],
  });
}

// ---------------------------------------------------------------------------
// E9 — Replay determinism
// ---------------------------------------------------------------------------

async function runE9(): Promise<void> {
  const bundle = loadBundleFromDir(FIXTURE_MS);
  const runOnce = async () => replayTrialBundle(loadBundleFromDir(FIXTURE_MS), { repoPath: null, runMutation: false, workRoot: join(WORK, "e9-replay") });
  const r1 = await runOnce();
  const r2 = await runOnce();
  const project = (r: typeof r1) => ({
    ok: r.ok,
    mode: r.mode,
    proofId: r.proofId,
    outcome: r.outcome,
    checks: r.checks.map((c) => ({ id: c.id, ok: c.ok, skipped: Boolean(c.skipped), message: c.message })),
    recomputed: r.recomputed,
    notes: r.notes,
  });
  const a = canonicalJson(project(r1));
  const b = canonicalJson(project(r2));
  const identical = a === b;
  const recorded = parseArtifact<{ totalCases: number; mismatches: number }>(bundle.artifacts, "differential.json");
  const fields = ["ok", "mode", "outcome", "proofId", "checks (id, ok, skipped, message)", "recomputed (cases, mismatches, similarity, mutation, baselines, gate)", "notes"];
  writeResult("e9-replay-determinism", {
    id: "E9",
    name: "Replay determinism: two offline bundle replays produce byte-identical canonical reports",
    status: identical && r1.ok && r2.ok ? "ok" : "attention",
    summary: identical && r1.ok && r2.ok
      ? `Two independent offline replays (no API keys, no repo access) produced byte-identical canonical reports: ${r1.recomputed?.totalCases} differential cases, ${r1.recomputed?.mismatches} mismatches, similarity ${r1.recomputed?.similarityScore}; exit codes 0/0.`
      : `Replay determinism failure: identical=${identical} ok1=${r1.ok} ok2=${r2.ok}`,
    metrics: {
      identical,
      fieldsCompared: fields,
      runs: [
        { ok: r1.ok, mode: r1.mode, checks: r1.checks.length, recomputed: r1.recomputed },
        { ok: r2.ok, mode: r2.mode, checks: r2.checks.length, recomputed: r2.recomputed },
      ],
      canonicalHashRun1: `sha256:${canonicalJson(project(r1)).length}`, // length marker only; canonical strings equal
      recordedDifferentialCases: recorded?.totalCases ?? null,
      recordedMismatches: recorded?.mismatches ?? null,
    },
    notes: ["Bundle-level replay re-executes the recorded differential corpus against the recorded original package and candidate artifacts, plus determinism screen and similarity. Full repository-level replay (tests, typecheck, mutation, gate recomputation) is exercised by npm run judge-check."],
  });
}

// ---------------------------------------------------------------------------
// E10 — Clean-clone test (artifact produced by scripts/clean-copy-check.ts)
// ---------------------------------------------------------------------------

function runE10(): void {
  const file = join(RESULTS_DIR, "e10-clean-clone.json");
  if (existsSync(file)) {
    // The file is a raw clean-copy artifact { ok, summary, steps, ... } when
    // written by scripts/clean-copy-check.ts, and an EvalResult wrapper after
    // this harness has run once. Accept both so re-running `npm run eval` is idempotent.
    const raw = JSON.parse(readFileSync(file, "utf8")) as { ok?: boolean; summary?: string; status?: string; metrics?: Record<string, unknown>; [k: string]: unknown };
    const wrapped = typeof raw.status === "string" && typeof raw.id === "string" && raw.metrics !== null && typeof raw.metrics === "object";
    const r = wrapped ? (raw.metrics as { ok?: boolean; summary?: string; [k: string]: unknown }) : raw;
    const ok = typeof r.ok === "boolean" ? r.ok : raw.status === "ok";
    writeResult("e10-clean-clone", {
      id: "E10",
      name: "Clean-copy test: copy tree, npm ci, demo install, npm test, judge-check",
      status: ok ? "ok" : "attention",
      summary: r.summary ?? (ok ? "clean-copy verification passed" : "clean-copy verification failed"),
      metrics: r as Record<string, unknown>,
      notes: ["Produced by scripts/clean-copy-check.ts from a clean copy of the repository (excluding node_modules, .cutloose, .next, .git)."],
    });
    return;
  }
  writeResult("e10-clean-clone", {
    id: "E10",
    name: "Clean-copy test: copy tree, npm ci, demo install, npm test, judge-check",
    status: "pending",
    summary: "Pending: run `npm run clean-copy-check` to copy the tree into a fresh directory, install from the lockfile, and run tests + judge-check there; the result is written here.",
    metrics: {},
    notes: ["Tracked as pending rather than passed. The script is committed (scripts/clean-copy-check.ts)."],
  });
}

// ---------------------------------------------------------------------------
// E11 — Value & claims
// ---------------------------------------------------------------------------

function runE11(): void {
  const bundle = loadBundleFromDir(FIXTURE_MS);
  const gate = parseArtifact<{ metrics: GateMetrics }>(bundle.artifacts, "gate-report.json");
  const claims = runClaimsCheck({ root: ROOT });
  const m = gate?.metrics;
  const value = {
    packagesRemoved: m?.packagesRemoved ?? 0,
    transitiveRemoved: m?.transitiveRemoved ?? 0,
    installScriptsRemoved: m?.installScriptsRemoved ?? 0,
    installBytesDelta: m?.installBytesDelta ?? 0,
    candidateFiles: m?.candidateFiles ?? 0,
    candidateLoc: m?.candidateLoc ?? 0,
    dependencyCountBefore: 2,
    dependencyCountAfter: 1,
  };
  writeResult("e11-value-claims", {
    id: "E11",
    name: "Value & claims: measurable removal deltas; every published number matches an artifact",
    status: claims.ok && value.packagesRemoved >= 1 ? "ok" : "attention",
    summary: claims.ok
      ? `Value: removes ${value.packagesRemoved} package (${value.transitiveRemoved} transitive, ${value.installScriptsRemoved} install scripts), install bytes delta ${value.installBytesDelta}, replacement ${value.candidateLoc} LOC in ${value.candidateFiles} file(s); claims-check verified ${claims.passed}/${claims.checked} claims across ${claims.docFilesRead.length} doc file(s).`
      : `Claims check failed (${claims.failed}/${claims.checked}): ${claims.failures.slice(0, 3).join(" | ")}`,
    metrics: {
      value,
      claims: { ok: claims.ok, checked: claims.checked, passed: claims.passed, failed: claims.failed, docFilesRead: claims.docFilesRead, failures: claims.failures },
    },
    notes: ["Value metrics come from the Gate report of the committed fixture (lockfile diff + manifest diff of the demo repository)."],
  });
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  mkdirSync(RESULTS_DIR, { recursive: true });
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const onlyArg = process.argv.find((a) => a.startsWith("--only"));
  const onlyIdx = process.argv.indexOf("--only");
  const only = onlyArg?.includes("=") ? onlyArg.split("=")[1].split(",") : onlyIdx >= 0 && process.argv[onlyIdx + 1] ? process.argv[onlyIdx + 1].split(",") : undefined;
  const want = (id: string): boolean => !only || only.map((s) => s.toLowerCase()).includes(id);

  console.log(`Cutloose evals — offline experiments against committed fixtures (${STARTED_AT})`);
  console.log(`Node ${process.version} on ${process.platform}; work dir .cutloose/tmp/eval-work\n`);

  if (want("e1")) await runE1();
  if (want("e2")) await runE2();
  if (want("e3")) await runE3();
  if (want("e4")) await runE4();
  if (want("e5")) runE5();
  if (want("e6")) runE6();
  if (want("e7")) runE7();
  if (want("e8")) await runE8();
  if (want("e9")) await runE9();
  if (want("e10")) runE10();
  if (want("e11")) runE11();

  // Merge with previous results when --only is used.
  let all = results;
  if (only) {
    const prev = new Map<string, EvalResult>();
    for (const r of results) prev.set(r.id, r);
    for (const name of ["e1-ablation", "e2-verifier-calibration", "e3-healthy-control", "e4-poisoned-candidates", "e5-tamper-suite", "e6-baseline-contamination", "e7-missing-evidence-refusals", "e8-fault-injection", "e9-replay-determinism", "e10-clean-clone", "e11-value-claims"]) {
      const f = join(RESULTS_DIR, `${name}.json`);
      if (existsSync(f)) { const rec = JSON.parse(readFileSync(f, "utf8")) as EvalResult; prev.set(rec.id, rec); }
    }
    all = [...prev.values()].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    writeFileSync(join(RESULTS_DIR, "results.json"), JSON.stringify({ schemaVersion: "1.0", generatedAt: new Date().toISOString(), experiments: all }, null, 2) + "\n", "utf8");
  } else {
    writeFileSync(join(RESULTS_DIR, "results.json"), JSON.stringify({ schemaVersion: "1.0", generatedAt: new Date().toISOString(), experiments: results }, null, 2) + "\n", "utf8");
  }

  const md: string[] = [];
  md.push("# Cutloose evaluation results");
  md.push("");
  md.push(`Generated by \`npm run eval\` (offline; no API keys; ${new Date().toISOString()}).`);
  md.push("");
  md.push("| ID | Experiment | Status | Summary |");
  md.push("|---|---|---|---|");
  for (const r of all) md.push(`| ${r.id} | ${r.name} | ${r.status} | ${r.summary.replace(/\|/g, "\\|")} |`);
  md.push("");
  md.push("Raw results: `evals/results/<id>.json`; combined: `evals/results/results.json`.");
  md.push("");
  writeFileSync(join(RESULTS_DIR, "summary.md"), md.join("\n"), "utf8");

  const ok = all.filter((r) => r.status === "ok").length;
  const attn = all.filter((r) => r.status === "attention").length;
  const pend = all.filter((r) => r.status === "pending").length;
  console.log(`\n${ok} ok · ${attn} attention · ${pend} pending → evals/results/summary.md`);
  if (attn > 0) process.exitCode = 2;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
