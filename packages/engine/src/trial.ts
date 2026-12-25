import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative } from "node:path";
import { randomBytes } from "node:crypto";
import {
  canonicalJson,
  counterexampleId,
  CutlooseError,
  isCutlooseError,
  nowIso,
  outcomeDiffKey,
  seedFromString,
  sha256Hex,
  sha256Ref,
  trialId as makeTrialId,
  type AgentCallRecord,
  type AgentStats,
  type BaselineSnapshot,
  type Budgets,
  type BuilderOutput,
  type Candidate,
  type CaseSpec,
  type CompareKind,
  type ContractSpec,
  type Counterexample,
  type FileFingerprint,
  type GateReport,
  type LoopStats,
  type Outcome,
  type PackageCandidate,
  type PolicyConfig,
  type PrInfo,
  type ProofBundle,
  type Reason,
  type RepoScan,
  type ShimFile,
  type TargetRef,
  type TestRunnerKind,
  type Trial,
  type TrialEvent,
  type TrialEventType,
  type TrialOutcome,
  type TrialPhase,
  type TrialState,
  type UsedSymbol,
} from "@cutloose/core";
import { loadPolicy, policySnapshot, evaluateEligibility } from "@cutloose/policy";
import {
  analyzeUsage,
  hasInstalledDeps,
  inspectInstalledPackage,
  inspectRepo,
  listRepoSourceFiles,
  readDepGraph,
  readManifest,
  readPackageSources,
  scanRepo,
} from "@cutloose/analyzer";
import {
  detectRunner,
  diffSnapshots,
  probePackage,
  runTests,
  runWatch,
  type GeneratedWatchFiles,
  type PackageProbe,
  type WatchResult,
} from "@cutloose/recorder";
import {
  boundaryCases,
  caseHash,
  caseToExpr,
  compareCaseSets,
  compileCandidateForOracle,
  fuzzCases,
  generateHeldout,
  inferSignatures,
  shrinkCase,
  type CaseComparison,
  type CompiledCandidate,
  type HeldoutCorpus as OracleHeldout,
  type OracleModuleRef,
  type SymbolSignature,
} from "@cutloose/oracle";
import {
  createProvider,
  loadDotEnv,
  promptBundleHash,
  resolveProviderConfig,
  runBreakerAgent,
  runBuilderAgent,
  type BuilderPromptInput,
  type ModelProvider,
  type ResolvedProviderConfig,
} from "@cutloose/agents";
import {
  computeSimilarity,
  editNpmLock,
  editPnpmLock,
  editYarnLock,
  evaluateGate,
  generatePermanentTests,
  removeDependencyFromManifest,
  rewriteImportsInFile,
  runMutationCalibration,
  scanCandidateStatic,
  selectCasesForTests,
  verifyWhitelist,
  type AllowedChange,
  type DifferentialSummary,
  type GateEvaluateInput,
  type GenCase,
  type LockEditResult,
} from "@cutloose/gate";
import { runCommandLine } from "@cutloose/sandbox";
import { EvidenceLedger } from "./ledger.js";
import { Store, repoIdForPath } from "./store.js";
import { ensureInstanceKey, emptyGateReport, buildProofBundle, signProof, type ProofBuildInput } from "./proof.js";
import {
  performShip,
  makeUnifiedPatch,
  renderPrBody,
  type ChangeEntry,
  type ChangesArtifact,
} from "./ship.js";
import { copyWorkspace, snapshotFiles } from "./files.js";

export interface RunTrialArgs {
  store: Store;
  repoPath: string;
  target: string;
  version?: string;
  policy?: PolicyConfig;
  policyPath?: string;
  budgetsOverride?: Partial<Budgets>;
  tenantId?: string;
  providers?: {
    builder?: ModelProvider;
    breaker?: ModelProvider;
    resolved?: ResolvedProviderConfig;
    builderModel?: string;
    breakerModel?: string;
  };
  onEvent?: (ev: TrialEvent) => void;
  dashboardUrl?: string;
  /** Skip deep cleanup of temp workspaces (debugging). */
  keepTmp?: boolean;
}

export interface RunTrialResult {
  trial: Trial;
  outcome: TrialState;
  code?: string;
  reason?: string;
  proof?: ProofBundle | null;
  gateReport?: GateReport | null;
}

class TrialStop extends Error {
  constructor(
    public readonly outcome: TrialOutcome,
    public readonly code: string,
    public readonly reason: string,
  ) {
    super(reason);
    this.name = "TrialStop";
  }
}

const GATE_BUCKETS = ["regression", "public", "heldout", "breaker", "deterministic"] as const;
type Bucket = (typeof GATE_BUCKETS)[number];

function placeholderContract(trial: Trial): ContractSpec {
  return {
    version: "1.0",
    trialId: trial.id,
    repoCommit: trial.repo.commitSha,
    target: trial.target,
    runtime: { node: process.version, packageManager: trial.repo.packageManager, imageDigest: "process-sandbox" },
    runner: "unknown",
    moduleSystem: "esm",
    usedSymbols: [],
    signatures: [],
    importStyles: [],
    publicCases: [],
    publicExamples: [],
    publicCorpusHash: sha256Ref("[]"),
    heldoutCorpusHash: sha256Ref("[]"),
    heldoutCaseCount: 0,
    seedsPolicyHash: sha256Ref("none"),
    purity: "pure",
    knownConstraints: [],
    knownGapsHints: [],
    dynamicAccess: [],
    sideEffectSignals: [],
    nondeterminismSignals: [],
    excludedCapturedCount: 0,
    contractHash: sha256Ref("empty-contract"),
  };
}

function placeholderCandidate(trial: Trial): Candidate {
  return { version: 0, entry: "", files: [], rationale: "", knownGaps: [], model: "", promptHash: "", createdAt: nowIso() };
}

function defaultLoopStats(): LoopStats {
  return {
    repairRounds: 0,
    breakerRounds: 0,
    counterexamplesFound: 0,
    counterexamplesFixed: 0,
    breakerInputsEvaluated: 0,
    generatorCasesEvaluated: 0,
    regressionCases: 0,
    heldoutCasesEvaluated: 0,
  };
}

function snapshotSignature(snap: { tests: { name: string; status: string }[] }): string {
  return canonicalJson(snap.tests.map((t) => `${t.name}:${t.status}`).sort());
}

function sampleEvenly<T>(items: T[], n: number): T[] {
  if (items.length <= n) return [...items];
  const out: T[] = [];
  const step = items.length / n;
  for (let i = 0; i < n; i++) out.push(items[Math.min(items.length - 1, Math.floor(i * step))]);
  return out;
}

function slugifyPkg(name: string): string {
  return name.replace(/^@/, "").replace(/[\\/]/g, "-").replace(/[^A-Za-z0-9._-]/g, "-");
}

function bucketCases(buckets: Array<{ bucket: Bucket; cases: CaseSpec[] }>): { case: CaseSpec; bucket: Bucket }[] {
  const seen = new Set<string>();
  const out: { case: CaseSpec; bucket: Bucket }[] = [];
  for (const { bucket, cases } of buckets) {
    for (const c of cases) {
      const h = caseHash(c);
      if (seen.has(h)) continue;
      seen.add(h);
      out.push({ case: c, bucket });
    }
  }
  return out;
}

export async function runTrial(args: RunTrialArgs): Promise<RunTrialResult> {
  const repoPath = args.repoPath;
  loadDotEnv(join(repoPath, ".env"));
  loadDotEnv(join(process.cwd(), ".env"));

  // ---- policy -------------------------------------------------------------
  const loaded = args.policy
    ? { config: args.policy, snapshot: policySnapshot(args.policy), errors: [] as string[], loadedFrom: undefined as string | undefined }
    : loadPolicy(repoPath, args.policyPath);
  const policy: PolicyConfig = { ...loaded.config, budgets: { ...loaded.config.budgets, ...(args.budgetsOverride ?? {}) } };
  const polSnapshot = policySnapshot(policy);

  // ---- provider -----------------------------------------------------------
  const resolved: ResolvedProviderConfig =
    args.providers?.resolved ??
    (args.providers?.builder || args.providers?.breaker
      ? {
          kind: args.providers.builder?.kind ?? args.providers.breaker?.kind ?? "none",
          builderModel: args.providers.builderModel ?? args.providers.builder?.model ?? "injected",
          breakerModel: args.providers.breakerModel ?? args.providers.breaker?.model ?? args.providers.builder?.model ?? "injected",
          reason: "injected provider",
        }
      : resolveProviderConfig(policy, process.env));
  const builderProvider: ModelProvider | null = args.providers?.builder ?? createProvider(resolved, "builder");
  const breakerProvider: ModelProvider | null = args.providers?.breaker ?? createProvider(resolved, "breaker");
  if (!builderProvider || !breakerProvider) {
    throw new CutlooseError(
      "AGENT_FAILED",
      "No model provider configured. Set CUTLOOSE_MODEL_API_KEY / OPENAI_API_KEY / GROQ_API_KEY / ANTHROPIC_API_KEY (or an OpenAI-compatible base URL via CUTLOOSE_MODEL_BASE_URL) or run Ollama and set OLLAMA_BASE_URL.",
    );
  }
  const builderProv: ModelProvider = builderProvider;
  const breakerProv: ModelProvider = breakerProvider;

  // ---- repository prerequisites --------------------------------------------
  if (!existsSync(join(repoPath, "package.json"))) throw new CutlooseError("REPO_INVALID", `No package.json found in ${repoPath}`);
  const repoMeta = inspectRepo(repoPath);
  if (!hasInstalledDeps(repoPath)) {
    throw new CutlooseError("REPO_INVALID", "Dependencies are not installed (node_modules missing). Run your package manager's install first.");
  }
  const preScan = scanRepo(repoPath, policy);
  const preCandidate = preScan.candidates.find((c) => c.name === args.target);
  if (!preCandidate) {
    throw new CutlooseError("TARGET_NOT_FOUND", `Package "${args.target}" is not a direct dependency of ${repoMeta.fullName}.`);
  }
  if (args.version && preCandidate.version !== args.version) {
    throw new CutlooseError("TARGET_NOT_FOUND", `Package "${args.target}" is installed at ${preCandidate.version}, not ${args.version}.`);
  }

  // ---- trial record ---------------------------------------------------------
  const store = args.store;
  const id = makeTrialId();
  const targetRef: TargetRef = {
    name: args.target,
    version: preCandidate.version,
    ...(preCandidate.license ? { license: preCandidate.license } : {}),
  };
  const trial: Trial = {
    id,
    tenantId: args.tenantId ?? "local",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    repo: {
      path: repoMeta.path,
      fullName: repoMeta.fullName,
      commitSha: repoMeta.commitSha,
      packageManager: repoMeta.packageManager,
      ...(repoMeta.defaultBranch ? { defaultBranch: repoMeta.defaultBranch } : {}),
    },
    target: targetRef,
    policySnapshotHash: polSnapshot.hash,
    state: "OPEN",
    budgets: { ...policy.budgets },
    budgetsUsed: { wallClockSec: 0, repairRounds: 0, breakerInputs: 0, tokens: 0, costUsd: 0 },
    artifacts: {},
    phases: [],
    candidateVersions: 0,
  };
  store.createTrial(trial);
  if (!store.acquireLock(trial.id)) {
    throw new CutlooseError("TRIAL_ALREADY_RUNNING", `Trial ${trial.id} is already locked by another process.`);
  }

  const ledger = new EvidenceLedger(store, trial.id);
  const startedMs = Date.now();
  const tmpDir = join(store.root, "tmp", trial.id);
  const workspaceDir = join(tmpDir, "workspace");
  const canary = `cutloose-canary-${randomBytes(8).toString("hex")}`;
  const strictErrorMessages = policy.verification.strictErrorMessages;

  const loopStats: LoopStats = defaultLoopStats();
  const agentStats: AgentStats = {
    builderModel: resolved.builderModel,
    breakerModel: resolved.breakerModel,
    promptBundleHash: promptBundleHash(),
    calls: [],
    tokens: 0,
    costUsd: 0,
  };
  const counterexamples: Counterexample[] = [];
  const regressionCases: { case: CaseSpec; expected: Outcome }[] = [];
  const breakerCasesAll: CaseSpec[] = [];
  const evaluatedHashes = new Set<string>();
  const seenMismatchKeys = new Set<string>();

  // state shared across phases
  let workspace: string | null = null;
  let probe: PackageProbe | null = null;
  let watchResult: WatchResult | null = null;
  let watchFiles: GeneratedWatchFiles | null = null;
  let contract: ContractSpec | null = null;
  let heldout: OracleHeldout | null = null;
  let signatures: SymbolSignature[] = [];
  let scan: RepoScan | null = null;
  let targetCandidate: PackageCandidate | null = null;
  let baseline: BaselineSnapshot | null = null;
  let baselineStable = false;
  let originalRef: OracleModuleRef | null = null;
  let originalSources: { path: string; content: string }[] = [];
  let candidate: Candidate | null = null;
  let compiled: CompiledCandidate | null = null;
  let candRef: OracleModuleRef | null = null;
  let candidateVersion = 0;
  let cxSeq = 0;
  let gateReportFinal: GateReport | null = null;
  let latestProof: ProofBundle | null = null;
  let testRunnerKind: TestRunnerKind = "unknown";
  let seedBase = seedFromString(`${trial.id}:${targetRef.name}@${targetRef.version}`);

  // ---- emit / evidence ------------------------------------------------------
  const emitEvent = (type: TrialEventType, extra: { phase?: string; message?: string; data?: Record<string, unknown> } = {}): void => {
    try {
      const ev = store.appendEvent(trial.id, { type, ...extra });
      args.onEvent?.(ev);
    } catch {
      /* event stream must never break the trial */
    }
  };
  const log = (message: string, data?: Record<string, unknown>): void => emitEvent("log", { phase: trial.state, message, ...(data ? { data } : {}) });
  const evidence = (type: string, payload: unknown, artifactRefs?: string[]): string => {
    const rec = ledger.append({ type, phase: String(trial.state), payload, ...(artifactRefs && artifactRefs.length ? { artifactRefs } : {}) });
    emitEvent("evidence.appended", { phase: trial.state, data: { evidenceId: rec.id, kind: type } });
    return rec.id;
  };
  const touch = (): void => {
    trial.budgetsUsed.wallClockSec = Math.round((Date.now() - startedMs) / 1000);
    trial.budgetsUsed.tokens = agentStats.tokens;
    trial.budgetsUsed.costUsd = Number(agentStats.costUsd.toFixed(6));
    trial.budgetsUsed.repairRounds = loopStats.repairRounds;
    trial.budgetsUsed.breakerInputs = loopStats.breakerInputsEvaluated;
  };
  const saveTrial = (): void => {
    touch();
    store.saveTrial(trial);
  };
  const checkAbort = (): void => {
    if (store.isCancelled(trial.id)) throw new TrialStop("CANCELLED", "CANCELLED", "Trial cancelled by user.");
    const elapsed = (Date.now() - startedMs) / 1000;
    if (elapsed > policy.budgets.wallClockSec) {
      throw new TrialStop("UNPROVEN", "BUDGET_EXHAUSTED", `Wall-clock budget exhausted (${policy.budgets.wallClockSec}s).`);
    }
    if (agentStats.costUsd > policy.budgets.maxCostUsd) {
      throw new TrialStop("UNPROVEN", "BUDGET_EXHAUSTED", `Cost cap exceeded ($${policy.budgets.maxCostUsd}).`);
    }
  };
  function refuse(code: string, reason: string): never {
    throw new TrialStop("REFUSED", code, reason);
  }
  function unproven(code: string, reason: string): never {
    throw new TrialStop("UNPROVEN", code, reason);
  }

  async function inPhase<T>(phase: TrialPhase, fn: () => Promise<T>): Promise<T> {
    checkAbort();
    trial.state = phase;
    const rec = { phase, status: "ok" as const, startedAt: nowIso() } as Trial["phases"][number];
    trial.phases.push(rec);
    saveTrial();
    emitEvent("trial.state_changed", { phase });
    emitEvent("phase.started", { phase });
    try {
      const out = await fn();
      rec.endedAt = nowIso();
      emitEvent("phase.completed", { phase });
      saveTrial();
      return out;
    } catch (e) {
      rec.endedAt = nowIso();
      if (e instanceof TrialStop) {
        rec.status = e.outcome === "REFUSED" ? "refused" : e.outcome === "UNPROVEN" ? "unproven" : e.outcome === "FAILED" ? "failed" : "skipped";
        rec.summary = e.reason;
      } else {
        rec.status = "failed";
        rec.summary = e instanceof Error ? e.message : String(e);
      }
      saveTrial();
      throw e;
    }
  }

  // ---- proof -----------------------------------------------------------------
  function persistProof(outcome: TrialOutcome, code?: string, reason?: string): ProofBundle {
    const arts = store;
    const c: ContractSpec = contract ?? arts.readArtifactJson<ContractSpec>(trial.id, "contract.json") ?? placeholderContract(trial);
    const cand: Candidate = candidate ?? arts.readArtifactJson<Candidate>(trial.id, "candidate.json") ?? placeholderCandidate(trial);
    const gate: GateReport =
      gateReportFinal ??
      arts.readArtifactJson<GateReport>(trial.id, "gate-report.json") ??
      emptyGateReport(code ?? outcome, reason);
    const cxs = counterexamples.length ? counterexamples : arts.readArtifactJson<Counterexample[]>(trial.id, "counterexamples.json") ?? [];
    const loop = loopStats;
    const head = ledger.head();
    const input: ProofBuildInput = {
      trial,
      outcome,
      contract: c,
      candidate: cand,
      strictErrorMessages,
      gate,
      knownGaps: cand.knownGaps ?? [],
      counterexamples: cxs,
      loop,
      agentStats: {
        builderModel: agentStats.builderModel,
        breakerModel: agentStats.breakerModel,
        promptBundleHash: agentStats.promptBundleHash,
        tokens: agentStats.tokens,
        costUsd: Number(agentStats.costUsd.toFixed(6)),
      },
      evidence: { headHash: head.hash, count: head.count },
      toolVersions: {
        cutloose: "0.1.0",
        contract: "1.0",
        oracle: "1.0.0",
        node: process.version,
      },
      wallClockMs: Date.now() - startedMs,
    };
    const signed = signProof(buildProofBundle(input), ensureInstanceKey(store));
    store.writeArtifact(trial, "proof.json", JSON.stringify(signed, null, 2) + "\n");
    trial.proofId = signed.proofId;
    latestProof = signed;
    return signed;
  }

  function finalize(outcome: TrialOutcome, code?: string, reason?: string): ProofBundle {
    if (code) trial.outcomeCode = code;
    if (reason) trial.outcomeReason = reason;
    trial.state = outcome;
    saveTrial();
    const evType = outcome === "REFUSED" ? "refusal" : outcome === "UNPROVEN" ? "unproven" : outcome === "CANCELLED" ? "cancelled" : "error";
    ledger.append({ type: evType, phase: outcome, payload: { code: code ?? outcome, reason: reason ?? "" } });
    store.writeArtifactJson(trial, "loop-stats.json", loopStats);
    store.writeArtifactJson(trial, "agent-stats.json", agentStats);
    const proof = persistProof(outcome, code, reason);
    saveTrial();
    const evMap: Record<string, TrialEventType> = {
      REFUSED: "trial.refused",
      UNPROVEN: "trial.unproven",
      FAILED: "trial.failed",
      CANCELLED: "trial.cancelled",
    };
    emitEvent(evMap[outcome] ?? "trial.failed", { message: reason, data: { code, proofId: proof.proofId } });
    return proof;
  }

  // ---- agent wrappers ---------------------------------------------------------
  function recordAgentCall(call: AgentCallRecord): void {
    agentStats.calls.push(call);
    agentStats.tokens += (call.tokensIn ?? 0) + (call.tokensOut ?? 0);
    if (call.costUsd) agentStats.costUsd += call.costUsd;
  }

  async function callBuilder(input: {
    candidate?: { entry: string; files: ShimFile[] };
    counterexamples: Counterexample[] | NonNullable<BuilderPromptInput["counterexamples"]>;
    extraFeedback?: string;
    examples?: BuilderPromptInput["examples"];
  }): Promise<{ output: BuilderOutput; call: AgentCallRecord }> {
    if (!contract || !probe) throw new CutlooseError("INTERNAL", "callBuilder before contract");
    const suggestedEntry = `src/lib/replacements/${slugifyPkg(targetRef.name)}.ts`;
    let extraFeedback = input.extraFeedback;
    for (let attempt = 0; attempt < 2; attempt++) {
      checkAbort();
      const res = await runBuilderAgent({
        provider: builderProv,
        resolved,
        attempt: attempt + 1,
        input: {
          contract,
          examples: input.examples ?? watchResult?.publicExamples ?? [],
          moduleSystem: probe.moduleType,
          candidate: input.candidate,
          counterexamples: input.counterexamples as BuilderPromptInput["counterexamples"],
          maxFiles: policy.budgets.maxCandidateFiles,
          maxLoc: policy.budgets.maxCandidateLoc,
          suggestedEntry,
          extraFeedback,
        },
      });
      recordAgentCall(res.call);
      saveTrial();
      if (!res.ok || !res.output) {
        evidence("builder_candidate_rejected", { error: res.error, attempt: attempt + 1, promptHash: res.call.promptHash });
        unproven("AGENT_OUTPUT_INVALID", `Builder failed to produce a valid candidate: ${res.error ?? "unknown error"}`);
      }
      const out = res.output;
      const staticScan = scanCandidateStatic(out.shim.files);
      if (staticScan.files.length > policy.budgets.maxCandidateFiles || staticScan.totalLoc > policy.budgets.maxCandidateLoc) {
        const msg = `Candidate exceeded size limits: ${staticScan.files.length} files / ${staticScan.totalLoc} LOC (limits: ${policy.budgets.maxCandidateFiles} files / ${policy.budgets.maxCandidateLoc} LOC).`;
        evidence("builder_candidate_rejected", { error: msg, attempt: attempt + 1, promptHash: res.call.promptHash });
        if (attempt === 0) {
          extraFeedback = `${msg} Return a smaller implementation within the limits.`;
          continue;
        }
        unproven("CANDIDATE_TOO_LARGE", msg);
      }
      checkAbort();
      return { output: out, call: res.call };
    }
    return unproven("AGENT_OUTPUT_INVALID", "Builder did not produce an acceptable candidate.");
  }

  async function callBreaker(round: number, maxCases: number): Promise<{ cases: CaseSpec[]; done: boolean; hypothesis: string }> {
    if (!contract || !candidate) return { cases: [], done: true, hypothesis: "" };
    const allowedSymbols = new Set(contract.usedSymbols.map((s) => s.name));
    const prior = counterexamples.map((c) => ({ id: c.id, inputExpr: c.inputExpr, diffSummary: c.diffSummary, status: c.status }));
    const res = await runBreakerAgent({
      provider: breakerProv,
      resolved,
      attempt: 1,
      allowedSymbols,
      input: {
        contract,
        examples: watchResult?.publicExamples ?? contract.publicExamples,
        candidate: { entry: candidate.entry, files: candidate.files },
        priorCounterexamples: prior,
        round,
        maxCases,
        remainingInputs: Math.max(0, policy.budgets.maxBreakerInputsTotal - loopStats.breakerInputsEvaluated),
        alreadyTriedCount: loopStats.breakerInputsEvaluated,
      },
    });
    recordAgentCall(res.call);
    saveTrial();
    if (!res.ok || !res.output) {
      evidence("breaker_agent_invalid", { error: res.error, round, promptHash: res.call.promptHash });
      return { cases: [], done: true, hypothesis: "" };
    }
    const out = res.output;
    const fresh: CaseSpec[] = [];
    const seen = new Set<string>();
    for (const c of out.cases) {
      const h = caseHash(c);
      if (evaluatedHashes.has(h) || seen.has(h)) continue;
      seen.add(h);
      fresh.push(c);
      if (fresh.length >= maxCases) break;
    }
    return { cases: fresh, done: out.done, hypothesis: out.hypothesis };
  }

  // ---- counterexample creation --------------------------------------------------
  async function processMismatches(
    results: CaseComparison[],
    publicHashSet: Set<string>,
    round: number,
    maxNew: number,
  ): Promise<Counterexample[]> {
    const created: Counterexample[] = [];
    for (const r of results) {
      if (created.length >= maxNew) break;
      if (!r.valid || r.match) continue;
      const expected = r.expected;
      if (!expected) continue;
      const actual: Outcome =
        r.actual ??
        { ok: false, async: false, error: { t: "opaque", note: `<candidate ${r.kind}: ${r.summary.slice(0, 120)}>` } };
      const key = `${r.case.symbol}|${outcomeDiffKey(r.kind as CompareKind, expected, actual)}`;
      if (seenMismatchKeys.has(key)) continue;
      seenMismatchKeys.add(key);

      let finalCase = r.case;
      let finalExpected = expected;
      let finalActual = actual;
      let finalKind: CompareKind = r.kind as CompareKind;
      let finalSummary = r.summary;
      let shrinkSteps = 0;
      let shrinkEvaluations = 0;
      let shrunkFromExpr: string | undefined;
      let trail: { expr: string; size: number }[] = [];

      const shrinkable = Boolean(r.expected) && ["value", "error", "error-class", "message-only", "mutation", "async"].includes(r.kind);
      if (shrinkable && originalRef && candRef) {
        const origExpr = caseToExpr(r.case, "display");
        checkAbort();
        const sh = await shrinkCase(originalRef, candRef, r.case, {
          strictErrorMessages,
          maxEvaluations: 64,
          maxRounds: 5,
          maxVariantsPerRound: 28,
          concurrency: 2,
        });
        if (sh.steps > 0) {
          const c2 = await compareCaseSets(originalRef, candRef, [sh.case], { strictErrorMessages, concurrency: 1 });
          const first = c2[0];
          if (first && first.valid && !first.match && first.expected) {
            finalCase = sh.case;
            finalExpected = first.expected;
            if (first.actual) finalActual = first.actual;
            finalKind = first.kind as CompareKind;
            finalSummary = first.summary;
            shrinkSteps = sh.steps;
            shrinkEvaluations = sh.evaluations;
            shrunkFromExpr = origExpr;
            trail = sh.trail;
          }
        }
      }

      const origin: Counterexample["origin"] = publicHashSet.has(caseHash(r.case)) ? "CAPTURED" : "BREAKER";
      const cx: Counterexample = {
        id: counterexampleId(++cxSeq),
        trialId: trial.id,
        origin,
        round,
        symbol: finalCase.symbol,
        case: finalCase,
        inputExpr: caseToExpr(finalCase, "display"),
        expected: finalExpected,
        actual: finalActual,
        kind: finalKind,
        diffSummary: finalSummary,
        ...(shrunkFromExpr ? { shrunkFrom: r.case, shrunkFromExpr } : {}),
        ...(shrinkSteps ? { shrinkSteps } : {}),
        status: "OPEN",
        evidenceIds: [],
        foundAt: nowIso(),
      };
      counterexamples.push(cx);
      created.push(cx);
      loopStats.counterexamplesFound += 1;
      const evId = evidence("counterexample_found", {
        counterexampleId: cx.id,
        origin: cx.origin,
        round,
        inputExpr: cx.inputExpr,
        expected: cx.expected,
        actual: cx.actual,
        kind: cx.kind,
        diffSummary: cx.diffSummary,
        shrunkFrom: cx.shrunkFromExpr,
        shrinkSteps: cx.shrinkSteps ?? 0,
      });
      cx.evidenceIds.push(evId);
      if (shrinkSteps > 0) {
        const srec = evidence("shrink_result", {
          counterexampleId: cx.id,
          steps: shrinkSteps,
          evaluations: shrinkEvaluations,
          trail: trail.map((t) => ({ expr: t.expr, size: t.size })),
        });
        cx.evidenceIds.push(srec);
      }
      emitEvent("counterexample.found", {
        phase: "BREAK",
        data: {
          id: cx.id,
          origin: cx.origin,
          input: cx.inputExpr,
          expected: renderOutcomeBrief(cx.expected),
          actual: renderOutcomeBrief(cx.actual),
          summary: cx.diffSummary,
          round,
        },
      });
    }
    return created;
  }

  // ---- execute ---------------------------------------------------------------------
  async function execute(): Promise<void> {
    // ---------------- OPEN ----------------
    emitEvent("trial.opened", {
      data: { target: `${targetRef.name}@${targetRef.version}`, repo: trial.repo.fullName, commit: trial.repo.commitSha },
    });
    ledger.append({
      type: "trial_opened",
      phase: "OPEN",
      payload: {
        repo: { fullName: trial.repo.fullName, commitSha: trial.repo.commitSha, packageManager: trial.repo.packageManager },
        target: targetRef,
        policyHash: polSnapshot.hash,
        budgets: trial.budgets,
        provider: { kind: resolved.kind, builderModel: resolved.builderModel, breakerModel: resolved.breakerModel, reason: resolved.reason },
        runtime: { node: process.version, platform: process.platform, sandbox: "process (permission model + guard)" },
      },
    });
    store.writeArtifactJson(trial, "policy.json", policy);
    saveTrial();

    // ---------------- BASELINE ----------------
    await inPhase("BASELINE", async () => {
      workspace = join(tmpDir, "workspace");
      copyWorkspace(repoPath, workspace);
      testRunnerKind = detectRunner(workspace, policy).runner;
      const runsNeeded = Math.max(1, Number(process.env.CUTLOOSE_BASELINE_RUNS ?? "2") || 2);
      const runs = [];
      for (let i = 0; i < runsNeeded; i++) {
        const r = await runTests(workspace, policy, {
          tmpDir: join(tmpDir, "baseline-tmp"),
          timeoutMs: 240_000,
          env: { CUTLOOSE_CANARY: canary },
          runId: `baseline-${i}`,
        });
        runs.push(r);
      }
      const firstSig = snapshotSignature(runs[0].snapshot);
      baselineStable = runs.every((r) => snapshotSignature(r.snapshot) === firstSig);
      const manifest = readManifest(workspace) ?? {};
      const graph = readDepGraph(workspace);
      const installScriptPkgs = [...new Set([...graph.nodes.values()].filter((n) => n.hasInstallScript).map((n) => n.name))].sort();
      const directTypes = new Set<string>();
      for (const sec of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
        const m = (manifest as Record<string, unknown>)[sec] as Record<string, string> | undefined;
        if (m) for (const n of Object.keys(m)) directTypes.add(n);
      }
      const lockPath = join(workspace, trial.repo.packageManager === "pnpm" ? "pnpm-lock.yaml" : trial.repo.packageManager === "yarn" ? "yarn.lock" : "package-lock.json");
      const runnerInfo = detectRunner(workspace, policy);
      baseline = {
        createdAt: nowIso(),
        commitSha: trial.repo.commitSha,
        packageManager: trial.repo.packageManager,
        nodeVersion: process.version,
        testCommand: runnerInfo.testCommand ?? runs[0].snapshot.command,
        ...(runnerInfo.typecheckCommand ? { typecheckCommand: runnerInfo.typecheckCommand } : {}),
        ...(runnerInfo.buildCommand ? { buildCommand: runnerInfo.buildCommand } : {}),
        tests: runs[0].snapshot,
        directPackages: directTypes.size,
        totalPackages: graph.nodes.size || directTypes.size,
        installScriptPackages: installScriptPkgs,
        manifest: manifest as Record<string, unknown>,
        lockfileBytes: existsSync(lockPath) ? readFileSync(lockPath).length : 0,
        files: snapshotFiles(repoPath),
        stabilityRuns: runsNeeded,
      };
      store.writeArtifactJson(trial, "baseline.json", baseline);
      const rec = ledger.append({
        type: "baseline_snapshot",
        phase: "BASELINE",
        payload: {
          runner: runs[0].snapshot.runner,
          command: runs[0].snapshot.command,
          tests: { total: runs[0].snapshot.total, passed: runs[0].snapshot.passed, failed: runs[0].snapshot.failed, skipped: runs[0].snapshot.skipped },
          stable: baselineStable,
          runs: runsNeeded,
          directPackages: baseline.directPackages,
          totalPackages: baseline.totalPackages,
          installScriptPackages: installScriptPkgs.length,
          filesFingerprinted: baseline.files.length,
          exitCode: runs[0].snapshot.exitCode,
        },
        artifactRefs: [trial.artifacts["baseline.json"]],
      });
      emitEvent("phase.completed", { phase: "BASELINE" });
      log(`Baseline: ${runs[0].snapshot.passed}/${runs[0].snapshot.total} tests passed (${runs[0].snapshot.runner}); repository has ${baseline.totalPackages} packages.`);
      void rec;
      if (!baselineStable) {
        unproven("BASELINE_UNSTABLE", "Baseline test results were not reproducible across repeated runs; behavior cannot be verified safely.");
      }
    });

    // ---------------- ELIGIBILITY (static pass) ----------------
    await inPhase("ELIGIBILITY", async () => {
      if (!workspace || !baseline) throw new CutlooseError("INTERNAL", "missing workspace/baseline");
      scan = scanRepo(repoPath, policy, { baselineTestCount: baseline.tests.total });
      targetCandidate = scan.candidates.find((c) => c.name === targetRef.name) ?? null;
      const tc = targetCandidate;
      if (!tc) unproven("INTERNAL", "Target disappeared from scan.");
      if (tc.version !== targetRef.version) targetRef.version = tc.version;
      if (tc.license && !targetRef.license) targetRef.license = tc.license;

      // Deterministic eligibility rules evaluated with real baseline test knowledge.
      const decisive = evaluateEligibility(
        {
          packageName: tc.name,
          version: tc.version,
          dependencyType: tc.dependencyType,
          usedExportCount: tc.usedExports.length,
          callsites: tc.callsites,
          dynamicAccessCount: tc.dynamicAccess.length,
          sideEffectSignals: tc.sideEffectSignals,
          nondeterminismSignals: [],
          baselineTestCount: baseline.tests.total,
          usageCaptured: tc.callsites > 0,
          packageSourceLoc: estimatePackageLoc(tc),
          hasNativeAddon: false,
          deprecated: tc.riskSignals.includes("deprecated"),
          valuePackagesRemoved: tc.value.packagesRemoved,
          supportedRuntime: true,
          ecosystem: "npm",
        },
        policy,
      );
      const blocking: Reason[] = [...decisive.blockingReasons];
      // Side-effect signals are hard refusals unless policy explicitly allows impure packages.
      if (!policy.scope.allowImpurePackages) {
        for (const sig of tc.sideEffectSignals) {
          if (!blocking.some((b) => b.code === "R_SIDE_EFFECT")) {
            blocking.push({ code: "R_SIDE_EFFECT", message: `Package source shows side-effect signals: ${sig}.` });
          }
        }
      }
      evidence("eligibility_decision", {
        package: tc.name,
        version: tc.version,
        eligibility: blocking.length === 0 ? "ELIGIBLE" : "REFUSED",
        blockingReasons: blocking,
        passReasons: decisive.passReasons,
        usedExports: tc.usedExports.map((e) => e.name),
        callsites: tc.callsites,
        value: tc.value,
        riskSignals: tc.riskSignals,
      });
      if (blocking.length > 0) {
        refuse(blocking[0].code, blocking.map((b) => `${b.code}: ${b.message}`).join(" | "));
      }
      log(`Eligible: ${tc.name}@${tc.version} — ${tc.usedExports.length} used export(s), ${tc.callsites} call site(s).`);
    });

    // ---------------- WATCH ----------------
    await inPhase("WATCH", async () => {
      const tc = targetCandidate;
      if (!workspace || !baseline || !tc) throw new CutlooseError("INTERNAL", "watch prerequisites missing");
      probe = await probePackage(workspace, targetRef.name);
      if (probe.error) {
        refuse("R_UNSUPPORTED_PACKAGE", `Installed package could not be loaded standalone: ${probe.error}`);
      }
      originalRef = { modulePath: probe.mainFile, packageRoot: probe.packageRoot };
      const inspection = inspectInstalledPackage(probe.packageRoot);
      if (inspection) {
        originalSources = readPackageSources(probe.packageRoot, inspection.sourceFiles).concat(
          existsSync(join(probe.packageRoot, "package.json"))
            ? [{ path: "package.json", content: readFileSync(join(probe.packageRoot, "package.json"), "utf8") }]
            : [],
        );
      }
      const pkgFilesPayload = {
        target: targetRef,
        mainRel: relative(probe.packageRoot, probe.mainFile).replace(/\\/g, "/"),
        moduleType: probe.moduleType,
        files: originalSources.map((f) => ({ path: f.path, contentBase64: Buffer.from(f.content, "utf8").toString("base64") })),
      };
      store.writeArtifactJson(trial, "original-package.json", pkgFilesPayload);

      const watchLogPath = store.artifactPath(trial.id, "watch-log.jsonl");
      watchResult = await runWatch({
        workspaceDir: workspace,
        target: targetRef.name,
        probe,
        config: policy,
        tmpDir: join(tmpDir, "watch-tmp"),
        logPath: watchLogPath,
        extraSymbols: tc.usedExports.map((e) => e.name),
        timeoutMs: 240_000,
      });
      watchFiles = watchResult.files;
      if (existsSync(watchLogPath)) trial.artifacts["watch-log.jsonl"] = sha256Ref(readFileSync(watchLogPath));

      // Instrumentation must not break the app's existing tests.
      const newFailures = diffSnapshots(baseline.tests, watchResult.snapshot);
      if (watchResult.snapshot.failed > baseline.tests.failed || newFailures.newFailures.length > 0) {
        evidence("watch_call_summary", {
          error: "instrumentation altered test outcomes",
          newFailures: newFailures.newFailures.slice(0, 5).map((t) => t.name),
        });
        refuse("R_UNSUPPORTED_RUNTIME", "Watch instrumentation altered baseline test outcomes; this runner/module pattern is not safely observable.");
      }
      evidence("watch_call_summary", {
        callsCaptured: watchResult.calls.length,
        distinctPublicCases: watchResult.publicCases.length,
        excludedCaptured: watchResult.excludedCapturedCount,
        symbols: watchResult.symbolCallCounts,
        publicExamples: watchResult.publicExamples.length,
        inconsistentDuplicates: watchResult.duplicateInconsistencies,
        testsRun: watchResult.snapshot.total,
        testsPassed: watchResult.snapshot.passed,
      });

      // Runtime dynamic-access detection.
      const runtimeDynamic = watchResult.runtimeDynamic;
      if (runtimeDynamic.length > 0) {
        evidence("dynamic_access_detected", { runtime: runtimeDynamic, static: tc.dynamicAccess });
        refuse("R_DYNAMIC_ACCESS", `Runtime access to the module object is dynamic: ${runtimeDynamic.slice(0, 3).map((d) => d.detail).join("; ")}.`);
      }
      if (watchResult.duplicateInconsistencies > 0) {
        evidence("determinism_screen", { ok: false, duplicateInconsistencies: watchResult.duplicateInconsistencies });
        refuse("R_NONDETERMINISTIC", `Recorded calls produced inconsistent outcomes for identical inputs (${watchResult.duplicateInconsistencies} case(s)); behavior depends on ambient state.`);
      }
      if (watchResult.capturedSymbols.length === 0 || watchResult.publicCases.length === 0) {
        evidence("watch_call_summary", { error: "no usage captured" });
        refuse("R_NO_BASELINE_TESTS", "Baseline tests ran but the recorder observed no replayable calls to the target package, so its behavior cannot be witnessed.");
      }
      const observedNonReplayable = watchResult.calls.length > 0 && watchResult.publicCases.length === 0;
      if (observedNonReplayable) {
        refuse("R_SIDE_EFFECT", "Observed calls contained only non-replayable (opaque) values; behavior cannot be characterized.");
      }

      // Purity/runtime sanity of the original on the captured corpus (original vs original determinism).
      const publicCases = watchResult.publicCases;
      const detSample = sampleEvenly(publicCases, 60);
      const det = await compareCaseSets(originalRef, originalRef, detSample, { concurrency: 3, batchSize: 60, strictErrorMessages: false });
      const detBad = det.filter((r) => !r.valid || !r.match).length;
      evidence("determinism_screen", {
        ok: detBad === 0,
        repeatedCases: detSample.length,
        unstable: detBad,
        inconsistentDuplicates: watchResult.duplicateInconsistencies,
      });
      if (detBad > 0) {
        refuse("R_NONDETERMINISTIC", `Original package behavior was not reproducible on ${detBad}/${detSample.length} captured case(s).`);
      }

      // ---- contract assembly ----
      const symbols = watchResult.capturedSymbols.filter((s) => s !== "*");
      const usedSymbols: UsedSymbol[] = symbols.map((sym) => {
        const staticInfo = tc.usedExports.find((e) => e.name === sym);
        return {
          name: sym,
          kind: "function",
          callsiteCount: Math.max(staticInfo?.callsites ?? 0, watchResult!.symbolCallCounts[sym] ?? 0),
          publicExampleCount: watchResult!.publicExamples.filter((e) => e.symbol === sym).length,
          importStyles: (staticInfo?.importStyles.length ? staticInfo!.importStyles : [sym === "default" ? "default" : "named"]) as UsedSymbol["importStyles"],
          observed: true,
        };
      });
      signatures = inferSignatures(publicCases, symbols);
      for (const sig of signatures) {
        const outs = watchResult.publicExamples.filter((e) => e.symbol === sig.symbol);
        sig.async = outs.some((e) => e.outcome.async);
        sig.throws = outs.some((e) => !e.outcome.ok);
        sig.returns = [...new Set(outs.filter((e) => e.outcome.ok).map((e) => (e.outcome.ok ? e.outcome.value.t : "?")))];
      }
      const publicCorpusHash = sha256Ref(canonicalJson(publicCases));
      const heldoutSeed = seedFromString(`${trial.id}:${targetRef.name}@${targetRef.version}:${publicCorpusHash}:${symbols.join(",")}`);
      heldout = await generateHeldout(signatures, heldoutSeed, { limit: 420 });
      const heldoutCorpusHash = sha256Ref(canonicalJson(heldout.cases));
      const seedsPolicyHash = sha256Ref(canonicalJson({ policy: "deterministic-seeded-v1", seeds: heldout.seeds, k: 5 }));

      const constraints: string[] = [
        `Target main entry: ${relative(workspace, probe.mainFile).replace(/\\/g, "/")} (${probe.moduleType})`,
        probe.callable ? "The package's default export is callable as a function." : "The package's default export is not callable; use named exports.",
        `Observed calls: ${watchResult.calls.length} across ${symbols.length} symbol(s); ${publicCases.length} distinct replayable input(s).`,
        "The replacement must be import-compatible with the repository's module system and exports.",
      ];
      const hints: string[] = [
        strictErrorMessages
          ? "Error messages must match exactly (strictErrorMessages=true)."
          : "Error message text differences are reported as known gaps (strictErrorMessages=false); error name/class, code and structure must match.",
        "Behavior not exercised by the captured, generated or held-out corpora is not verified.",
      ];

      const contractBuilt: ContractSpec = {
        version: "1.0",
        trialId: trial.id,
        repoCommit: trial.repo.commitSha,
        target: targetRef,
        runtime: { node: process.version, packageManager: trial.repo.packageManager, imageDigest: "process-sandbox-v1" },
        runner: testRunnerKind,
        moduleSystem: probe.moduleType,
        usedSymbols,
        signatures: signatures.map((s) => ({
          symbol: s.symbol,
          minArgs: s.minArgs,
          maxArgs: s.maxArgs,
          argTypes: s.argTypes,
          returnKinds: s.returns,
          throws: s.throws,
          async: s.async,
        })),
        importStyles: [...new Set(usedSymbols.flatMap((s) => s.importStyles))],
        publicCases,
        publicExamples: watchResult.publicExamples,
        publicCorpusHash,
        heldoutCorpusHash,
        heldoutCaseCount: heldout.cases.length,
        seedsPolicyHash,
        purity: "pure",
        knownConstraints: constraints,
        knownGapsHints: hints,
        dynamicAccess: tc.dynamicAccess,
        sideEffectSignals: tc.sideEffectSignals,
        nondeterminismSignals: [],
        excludedCapturedCount: watchResult.excludedCapturedCount,
        contractHash: "",
      };
      const { contractHash: _ignore, ...contractBody } = contractBuilt;
      contractBuilt.contractHash = sha256Ref(canonicalJson(contractBody));
      contract = contractBuilt;

      store.writeArtifactJson(trial, "contract.json", contractBuilt);
      store.writeArtifactJson(trial, "public-cases.json", publicCases);
      store.writeArtifactJson(trial, "public-examples.json", watchResult.publicExamples);
      store.writeArtifactJson(trial, "heldout.json", heldout);
      ledger.append({
        type: "contract_lock",
        phase: "WATCH",
        payload: {
          contractHash: contractBuilt.contractHash,
          usedSymbols: usedSymbols.map((s) => s.name),
          publicCases: publicCases.length,
          publicExamples: watchResult.publicExamples.length,
          excludedCaptured: watchResult.excludedCapturedCount,
          signatures,
        },
        artifactRefs: [trial.artifacts["contract.json"], trial.artifacts["public-cases.json"]],
      });
      ledger.append({
        type: "heldout_lock",
        phase: "WATCH",
        payload: { heldoutHash: heldoutCorpusHash, heldoutCases: heldout.cases.length, seeds: heldout.seeds },
        artifactRefs: [trial.artifacts["heldout.json"]],
      });
      emitEvent("phase.completed", { phase: "WATCH" });
      log(`Contract locked: ${usedSymbols.length} symbol(s), ${publicCases.length} captured cases, ${heldout.cases.length} held-out cases (hash ${heldoutCorpusHash.slice(0, 15)}…).`);
    });

    // ---------------- BUILD ----------------
    await inPhase("BUILD", async () => {
      if (!contract || !probe) throw new CutlooseError("INTERNAL", "build prerequisites missing");
      const first = await callBuilder({ candidate: undefined, counterexamples: [] });
      if (!first.output) unproven("AGENT_OUTPUT_INVALID", "Builder returned no candidate.");
      const out = first.output;
      const version = ++candidateVersion;
      const newCandidate: Candidate = {
        version,
        entry: out.shim.entry,
        files: out.shim.files,
        rationale: out.rationale,
        knownGaps: out.knownGaps,
        model: first.call.model,
        promptHash: first.call.promptHash,
        createdAt: nowIso(),
        tokens: (first.call.tokensIn ?? 0) + (first.call.tokensOut ?? 0),
        ...(first.call.costUsd !== undefined ? { costUsd: first.call.costUsd } : {}),
      };
      const comp = compileCandidateForOracle(newCandidate.files, newCandidate.entry, join(tmpDir, `candidate-v${version}`));
      if (comp.syntaxErrors.length > 0) {
        evidence("edit_application", { ok: false, version, errors: comp.syntaxErrors });
        unproven("AGENT_OUTPUT_INVALID", `Candidate failed to compile: ${comp.syntaxErrors.slice(0, 3).join("; ")}`);
      }
      candidate = newCandidate;
      compiled = comp;
      candRef = { modulePath: comp.modulePath, packageRoot: comp.packageRoot, guard: true };
      trial.candidateVersions = version;
      store.writeArtifactJson(trial, `candidate-v${version}.json`, candidate);
      store.writeArtifactJson(trial, "candidate.json", candidate);
      const scanStatic = scanCandidateStatic(candidate.files);
      ledger.append({
        type: "builder_candidate",
        phase: "BUILD",
        payload: {
          version,
          entry: candidate.entry,
          files: scanStatic.files,
          totalLoc: scanStatic.totalLoc,
          exports: scanStatic.exports,
          model: candidate.model,
          promptHash: candidate.promptHash,
          tokens: candidate.tokens ?? 0,
          rationale: candidate.rationale.slice(0, 600),
          knownGaps: candidate.knownGaps,
        },
        artifactRefs: [trial.artifacts[`candidate-v${version}.json`]],
      });
      const appRec = ledger.append({
        type: "edit_application",
        phase: "BUILD",
        payload: { ok: true, version, entry: candidate.entry, files: candidate.files.map((f) => f.path), compiledTo: comp.entryOut },
      });
      void appRec;
      emitEvent("candidate.created", { phase: "BUILD", data: { version, entry: candidate.entry, loc: scanStatic.totalLoc, files: candidate.files.length } });
      emitEvent("phase.completed", { phase: "BUILD" });
      log(`Builder candidate v${version}: ${scanStatic.totalLoc} LOC in ${candidate.files.length} file(s), exports [${scanStatic.exports.join(", ")}].`);
    });

    // ---------------- BREAK ⇄ REPAIR loop ----------------
    if (!contract || !originalRef || !candidate || !candRef) throw new CutlooseError("INTERNAL", "loop prerequisites missing");
    let resolveThenContinue = true;
    let llmDeclaredDone = false;
    let extraCompileFeedback: string | undefined;

    while (resolveThenContinue) {
      // ===== BREAK =====
      await inPhase("BREAK", async () => {
        checkAbort();
        loopStats.breakerRounds += 1;
        const round = loopStats.breakerRounds;
        const remainingTotal = policy.budgets.maxBreakerInputsTotal - loopStats.breakerInputsEvaluated;
        const cap = Math.max(0, Math.min(policy.budgets.maxBreakerInputsPerRound, remainingTotal));
        if (cap === 0) {
          llmDeclaredDone = true;
          return;
        }

        // Deterministic generator batch + LLM-proposed batch.
        const publicHashSet = new Set(contract!.publicCases.map((c) => caseHash(c)));
        const generatedPool: CaseSpec[] = [];
        if (round === 1) generatedPool.push(...contract!.publicCases);
        generatedPool.push(...boundaryCases(signatures, round === 1 ? 180 : 70));
        generatedPool.push(...(await fuzzCases(signatures, (seedBase + round * 7919) >>> 0, round === 1 ? 70 : 50)));
        const genSeen = new Set<string>();
        const generated: CaseSpec[] = [];
        for (const c of generatedPool) {
          const h = caseHash(c);
          if (evaluatedHashes.has(h) || genSeen.has(h)) continue;
          genSeen.add(h);
          generated.push(c);
        }
        const genCap = Math.min(generated.length, Math.max(1, Math.floor(cap * 0.75)));
        const genBatch = generated.slice(0, genCap);
        const remainingForLLM = Math.max(0, cap - genBatch.length);

        let llmBatch: CaseSpec[] = [];
        let hypothesis = "";
        if (remainingForLLM > 0) {
          log(`Breaker round ${round}: asking the Breaker for adversarial cases…`);
          const llm = await callBreaker(round, Math.min(36, remainingForLLM));
          llmBatch = llm.cases.filter((c) => !genSeen.has(caseHash(c))).slice(0, remainingForLLM);
          hypothesis = llm.hypothesis;
          if (llm.done || llmBatch.length === 0) llmDeclaredDone = true;
        }

        const batch = [...genBatch, ...llmBatch];
        if (batch.length === 0) {
          llmDeclaredDone = true;
          evidence("breaker_batch", { round, generated: 0, llm: 0, hypothesis, note: "no new cases available" });
          return;
        }

        log(`Breaker round ${round}: evaluating ${batch.length} input(s) (${genBatch.length} generated, ${llmBatch.length} from Breaker${hypothesis ? `: ${hypothesis.slice(0, 80)}` : ""})…`);
        const results = await compareCaseSets(originalRef!, candRef!, batch, {
          strictErrorMessages,
          concurrency: 3,
          batchSize: 80,
          asyncTimeoutMs: 1500,
        });
        for (const c of batch) evaluatedHashes.add(caseHash(c));
        breakerCasesAll.push(...batch);
        loopStats.breakerInputsEvaluated += batch.length;
        loopStats.generatorCasesEvaluated += genBatch.length;

        const invalidCount = results.filter((r) => !r.valid).length;
        const mismatchCount = results.filter((r) => r.valid && !r.match).length;
        const newCxs = await processMismatches(results, publicHashSet, round, 5);

        evidence("breaker_batch", {
          round,
          hypothesis: hypothesis.slice(0, 400),
          generatedCases: genBatch.length,
          breakerCases: llmBatch.length,
          evaluated: batch.length,
          mismatches: mismatchCount,
          invalidOriginal: invalidCount,
          newCounterexamples: newCxs.map((c) => c.id),
          discussed: results.filter((r) => r.valid && !r.match).length > newCxs.length,
        });
        evidence("differential_result", {
          round,
          cases: batch.length,
          matched: results.filter((r) => r.valid && r.match).length,
          mismatches: mismatchCount,
          invalid: invalidCount,
          samples: results.filter((r) => r.valid && !r.match).slice(0, 5).map((r) => ({ input: caseToExpr(r.case, "display"), kind: r.kind, summary: r.summary })),
        });
        emitEvent("breaker.batch", {
          phase: "BREAK",
          data: {
            round,
            cases: batch.length,
            mismatches: mismatchCount,
            newCounterexamples: newCxs.length,
            hypothesis: hypothesis.slice(0, 140),
          },
        });
        log(`Breaker round ${round}: ${results.filter((r) => r.valid && r.match).length}/${batch.length} matched, ${newCxs.length} new counterexample(s).`);
      });

      // ===== Decide: repair or continue/saturate =====
      let open = counterexamples.filter((c) => c.status === "OPEN");
      if (open.length > 0) {
        if (loopStats.repairRounds >= policy.budgets.maxRepairRounds) {
          unproven("REPAIR_BUDGET_EXHAUSTED", `${open.length} counterexample(s) remain open after ${loopStats.repairRounds} repair round(s): ${open.map((c) => c.id).join(", ")}.`);
        }
        // REPAIR phase (may attempt several times if the candidate fails to compile)
        let repaired = false;
        while (!repaired) {
          if (loopStats.repairRounds >= policy.budgets.maxRepairRounds) {
            unproven("REPAIR_BUDGET_EXHAUSTED", `${open.length} counterexample(s) remain open after ${policy.budgets.maxRepairRounds} repair round(s): ${open.map((c) => c.id).join(", ")}.`);
          }
          await inPhase("REPAIR", async () => {
            checkAbort();
            loopStats.repairRounds += 1;
            const repairRound = loopStats.repairRounds;
            open = counterexamples.filter((c) => c.status === "OPEN");
            log(`Repair round ${repairRound}: Builder is fixing ${open.length} counterexample(s) (${open.map((c) => c.id).join(", ")})…`);
            const built = await callBuilder({
              candidate: { entry: candidate!.entry, files: candidate!.files },
              counterexamples: open.map((c) => ({
                id: c.id,
                symbol: c.symbol,
                case: c.case,
                inputExpr: c.inputExpr,
                expected: c.expected,
                actual: c.actual,
                diffSummary: c.diffSummary,
                ...(c.shrinkSteps ? { shrinkSteps: c.shrinkSteps } : {}),
              })),
              extraFeedback: extraCompileFeedback,
            });
            if (!built.output) unproven("AGENT_OUTPUT_INVALID", "Builder returned no revised candidate.");
            const out = built.output;
            const version = candidateVersion + 1;
            const newCandidate: Candidate = {
              version,
              entry: out.shim.entry,
              files: out.shim.files,
              rationale: out.rationale,
              knownGaps: out.knownGaps,
              model: built.call.model,
              promptHash: built.call.promptHash,
              createdAt: nowIso(),
              tokens: (built.call.tokensIn ?? 0) + (built.call.tokensOut ?? 0),
              ...(built.call.costUsd !== undefined ? { costUsd: built.call.costUsd } : {}),
            };
            const comp = compileCandidateForOracle(newCandidate.files, newCandidate.entry, join(tmpDir, `candidate-v${version}`));
            if (comp.syntaxErrors.length > 0) {
              extraCompileFeedback = `Your previous candidate failed to compile:\n${comp.syntaxErrors.slice(0, 5).join("\n")}\nFix these errors and return the complete corrected candidate.`;
              evidence("edit_application", { ok: false, version, errors: comp.syntaxErrors, attempt: repairRound });
              emitEvent("log", { phase: "REPAIR", message: `Candidate v${version} failed to compile; asking Builder again.` });
              return; // stays un-repaired; outer while retries if budget allows
            }
            candidateVersion = version;
            candidate = newCandidate;
            compiled = comp;
            candRef = { modulePath: comp.modulePath, packageRoot: comp.packageRoot, guard: true };
            trial.candidateVersions = version;
            extraCompileFeedback = undefined;
            store.writeArtifactJson(trial, `candidate-v${version}.json`, candidate);
            store.writeArtifactJson(trial, "candidate.json", candidate);
            const scanStatic = scanCandidateStatic(candidate.files);
            ledger.append({
              type: "builder_candidate",
              phase: "BUILD",
              payload: {
                version,
                entry: candidate.entry,
                files: scanStatic.files,
                totalLoc: scanStatic.totalLoc,
                exports: scanStatic.exports,
                model: candidate.model,
                promptHash: candidate.promptHash,
                tokens: candidate.tokens ?? 0,
                rationale: candidate.rationale.slice(0, 600),
                knownGaps: candidate.knownGaps,
              },
              artifactRefs: [trial.artifacts[`candidate-v${version}.json`]],
            });
            ledger.append({
              type: "edit_application",
              phase: "REPAIR",
              payload: { ok: true, version, entry: candidate.entry, files: candidate.files.map((f) => f.path) },
            });
            emitEvent("candidate.created", { phase: "REPAIR", data: { version, entry: candidate.entry, loc: scanStatic.totalLoc, files: candidate.files.length } });

            // Re-run open counterexamples + full regression corpus against the new candidate.
            const openNow = counterexamples.filter((c) => c.status === "OPEN");
            const regressionSnapshot = regressionCases.map((r) => r.case);
            const checkCases = [...openNow.map((c) => c.case), ...regressionSnapshot];
            const cmp = await compareCaseSets(originalRef!, candRef!, checkCases, { strictErrorMessages, concurrency: 3, batchSize: 80, asyncTimeoutMs: 1500 });
            const fixedIds: string[] = [];
            const stillOpen: string[] = [];
            openNow.forEach((cx, i) => {
              const r = cmp[i];
              if (r && r.valid && r.match) {
                cx.status = "FIXED";
                cx.fixedInCandidate = version;
                fixedIds.push(cx.id);
                loopStats.counterexamplesFixed += 1;
                if (r.expected && !regressionCases.some((rc) => caseHash(rc.case) === caseHash(cx.case))) {
                  regressionCases.push({ case: cx.case, expected: r.expected });
                }
              } else {
                stillOpen.push(cx.id);
              }
            });
            loopStats.regressionCases = regressionCases.length;
            // Did the repair break a previously passing regression case?
            const newRegressions: string[] = [];
            regressionSnapshot.forEach((c, j) => {
              const r = cmp[openNow.length + j];
              if (!r || !r.valid || r.match) return;
              const existing = regressionCases.find((rc) => caseHash(rc.case) === caseHash(c));
              const alreadyFixed = counterexamples.some((cxx) => cxx.status === "FIXED" && caseHash(cxx.case) === caseHash(c));
              if (!alreadyFixed) return;
              if (existing) {
                // Re-open is not possible (fixed cxs are immutable); record a fresh counterexample instead.
                if (r.expected && !seenMismatchKeys.has(`reg|${caseHash(c)}`)) {
                  seenMismatchKeys.add(`reg|${caseHash(c)}`);
                  const cx: Counterexample = {
                    id: counterexampleId(++cxSeq),
                    trialId: trial.id,
                    origin: "BREAKER",
                    round: loopStats.breakerRounds,
                    symbol: c.symbol,
                    case: c,
                    inputExpr: caseToExpr(c, "display"),
                    expected: r.expected,
                    actual: r.actual ?? { ok: false, async: false, error: { t: "opaque", note: "candidate regressed" } },
                    kind: r.kind as CompareKind,
                    diffSummary: `regression after repair: ${r.summary}`,
                    status: "OPEN",
                    evidenceIds: [],
                    foundAt: nowIso(),
                  };
                  counterexamples.push(cx);
                  newRegressions.push(cx.id);
                  loopStats.counterexamplesFound += 1;
                  const evId = evidence("counterexample_found", {
                    counterexampleId: cx.id,
                    origin: "BREAKER",
                    round: loopStats.breakerRounds,
                    inputExpr: cx.inputExpr,
                    diffSummary: cx.diffSummary,
                    regression: true,
                  });
                  cx.evidenceIds.push(evId);
                  emitEvent("counterexample.found", { phase: "REPAIR", data: { id: cx.id, input: cx.inputExpr, summary: cx.diffSummary, origin: "REGRESSION" } });
                }
              }
            });
            const rec = evidence("repair_attempt", {
              round: repairRound,
              candidateVersion: version,
              fixed: fixedIds,
              stillOpen,
              newRegressions,
              regressionCases: regressionCases.length,
            });
            for (const cx of counterexamples) if (cx.status === "FIXED" && cx.fixedInCandidate === version) cx.evidenceIds.push(rec);
            for (const id of fixedIds) emitEvent("counterexample.fixed", { phase: "REPAIR", data: { id, candidateVersion: version } });
            log(`Repair round ${repairRound}: candidate v${version} — ${fixedIds.length} fixed, ${stillOpen.length} still open${newRegressions.length ? `, ${newRegressions.length} regression(s)` : ""}.`);
            repaired = true;
          });
          if (!repaired) {
            checkAbort();
            // Compile failure consumed this repair round; loop will retry while budget allows.
          }
        }
        // After a repair, run at least one more Breaker round to verify & hunt (unless round budget spent).
        if (loopStats.breakerRounds >= policy.budgets.maxBreakerRounds) {
          const stillOpen = counterexamples.filter((c) => c.status === "OPEN");
          if (stillOpen.length > 0) {
            unproven("REPAIR_BUDGET_EXHAUSTED", `${stillOpen.length} counterexample(s) remain open: ${stillOpen.map((c) => c.id).join(", ")}.`);
          }
          resolveThenContinue = false;
        }
        continue;
      }

      // No open counterexamples this round.
      const canContinue = !llmDeclaredDone && loopStats.breakerRounds < policy.budgets.maxBreakerRounds && loopStats.breakerInputsEvaluated < policy.budgets.maxBreakerInputsTotal;
      if (!canContinue) resolveThenContinue = false;
    }

    const openAtEnd = counterexamples.filter((c) => c.status === "OPEN");
    if (openAtEnd.length > 0) {
      unproven("OPEN_COUNTEREXAMPLES", `${openAtEnd.length} counterexample(s) unresolved after budget exhaustion: ${openAtEnd.map((c) => c.id).join(", ")}.`);
    }
    evidence("loop_converged", {
      repairRounds: loopStats.repairRounds,
      breakerRounds: loopStats.breakerRounds,
      breakerInputsEvaluated: loopStats.breakerInputsEvaluated,
      counterexamplesFound: loopStats.counterexamplesFound,
      counterexamplesFixed: loopStats.counterexamplesFixed,
      regressionCases: regressionCases.length,
      conclusion: "No open counterexamples remain within the Breaker budget; proceeding to the deterministic Gate.",
    });

    // ---------------- GATE ----------------
    await inPhase("GATE", async () => {
      checkAbort();
      if (!contract || !candidate || !candRef || !originalRef || !probe || !baseline || !targetCandidate || !heldout || !workspace) {
        throw new CutlooseError("INTERNAL", "gate prerequisites missing");
      }
      saveTrial();

      // 1) Build the locked verification corpus from all buckets.
      const deterministic = boundaryCases(signatures, 240);
      const combined = bucketCases([
        { bucket: "regression", cases: regressionCases.map((r) => r.case) },
        { bucket: "public", cases: contract.publicCases },
        { bucket: "heldout", cases: heldout.cases },
        { bucket: "breaker", cases: breakerCasesAll },
        { bucket: "deterministic", cases: deterministic },
      ]);
      const allCases = combined.map((c) => c.case);
      log(`Gate: evaluating ${allCases.length} behavioral checks against the original package…`);
      const results = await compareCaseSets(originalRef, candRef, allCases, {
        strictErrorMessages,
        concurrency: 4,
        batchSize: 100,
        asyncTimeoutMs: 1500,
      });

      // 2) Differential summary.
      const bucketCount = (b: Bucket): number => combined.filter((c) => c.bucket === b).length;
      const violations = new Set<string>();
      let mismatches = 0;
      let messageOnly = 0;
      let invalidCases = 0;
      let missingExportCount = 0;
      let violationCount = 0;
      let timeoutCount = 0;
      const mismatchSamples: DifferentialSummary["mismatchSamples"] = [];
      const expectedMap: Record<string, Outcome> = {};
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (r.valid && r.expected) expectedMap[caseHash(allCases[i])] = r.expected;
        if (!r.valid) {
          invalidCases += 1;
          continue;
        }
        if (r.match) continue;
        mismatches += 1;
        if (r.messageOnly) messageOnly += 1;
        if (r.kind === "violation") {
          violationCount += 1;
          violations.add(r.violation ?? "prohibited operation");
        } else if (r.kind === "timeout") timeoutCount += 1;
        else if (r.kind === "missing-export") missingExportCount += 1;
        if (mismatchSamples.length < 5) {
          mismatchSamples.push({ input: caseToExpr(r.case, "display"), kind: r.kind, summary: r.summary });
        }
      }
      store.writeArtifactJson(trial, "corpus-expected.json", { expected: expectedMap });
      const differential: DifferentialSummary = {
        capturedCases: bucketCount("public"),
        breakerCases: bucketCount("breaker"),
        regressionCases: bucketCount("regression"),
        heldoutCases: bucketCount("heldout"),
        deterministicCases: bucketCount("deterministic"),
        totalCases: allCases.length,
        mismatches,
        messageOnlyMismatches: messageOnly,
        invalidCases,
        missingExportCount,
        violationCount,
        timeoutCount,
        mismatchSamples,
      };
      loopStats.heldoutCasesEvaluated = bucketCount("heldout");
      store.writeArtifactJson(trial, "differential.json", differential);
      store.writeArtifactJson(trial, "corpus.json", { cases: combined.map((c) => ({ bucket: c.bucket, case: c.case })) });
      ledger.append({
        type: "gate_differential",
        phase: "GATE",
        payload: {
          totalCases: allCases.length,
          byBucket: {
            captured: differential.capturedCases,
            breaker: differential.breakerCases,
            regression: differential.regressionCases,
            heldout: differential.heldoutCases,
            deterministic: differential.deterministicCases,
          },
          mismatches,
          messageOnlyMismatches: messageOnly,
          invalidCases,
          violationCount,
          timeoutCount,
          missingExportCount,
          samples: mismatchSamples,
        },
        artifactRefs: [trial.artifacts["differential.json"], trial.artifacts["corpus-expected.json"]],
      });
      log(`Gate differential: ${allCases.length - mismatches - invalidCases}/${allCases.length} matched${mismatches ? `, ${mismatches} mismatch(es)` : ""}${invalidCases ? `, ${invalidCases} unverifiable` : ""}.`);

      // 3) Determinism screen (original vs original, candidate vs candidate).
      const detSample = sampleEvenly(allCases, 60);
      const detO = await compareCaseSets(originalRef, originalRef, detSample, { concurrency: 3, batchSize: 60, strictErrorMessages: false });
      const detOBad = detO.filter((r) => !r.valid || !r.match).length;
      let detCBad = 0;
      if (detOBad === 0) {
        const detC = await compareCaseSets(candRef, candRef, detSample, { concurrency: 3, batchSize: 60, strictErrorMessages: false });
        detCBad = detC.filter((r) => !r.valid || !r.match).length;
      }
      const determinism = {
        ok: detOBad === 0 && detCBad === 0,
        mismatches: detOBad + detCBad,
        ...(detOBad + detCBad > 0 ? { detail: `original unstable: ${detOBad}; candidate unstable: ${detCBad}` } : {}),
      };

      // 4) Apply the deterministic edit plan to a fresh workspace copy.
      const gateWs = join(tmpDir, "gate-ws");
      copyWorkspace(repoPath, gateWs);
      type ChangedFile = { path: string; change: "added" | "modified" | "deleted"; oldText: string; newText: string };
      const changed = new Map<string, ChangedFile>();
      const allowed: AllowedChange[] = [];
      const originalFiles = new Set(baseline.files.map((f) => f.path));

      // (a) replacement shim files
      for (const f of candidate.files) {
        const rel = f.path.replace(/\\/g, "/");
        const target = join(gateWs, rel);
        mkdirSync(dirname(target), { recursive: true });
        const oldText = existsSync(target) ? readFileSync(target, "utf8") : "";
        writeFileSync(target, f.content, "utf8");
        const change: ChangedFile["change"] = originalFiles.has(rel) ? "modified" : "added";
        if (change === "modified") {
          // A replacement must never overwrite an existing repo file; refuse via whitelist later, but record accurately.
          changed.set(rel, { path: rel, change, oldText, newText: f.content });
        } else {
          changed.set(rel, { path: rel, change, oldText: "", newText: f.content });
        }
        allowed.push({ path: rel, kind: "shim", sha256: sha256Hex(f.content) });
      }

      // (b) mechanical AST import rewrites
      const sourceFiles = listRepoSourceFiles(repoPath);
      const rewrites: { file: string; code: string; occurrences: number }[] = [];
      for (const rel of sourceFiles) {
        if (changed.has(rel)) continue;
        const full = join(gateWs, rel);
        if (!existsSync(full)) continue;
        const text = readFileSync(full, "utf8");
        const rw = rewriteImportsInFile(rel, text, targetRef.name, candidate.entry);
        if (rw.occurrences > 0) {
          writeFileSync(full, rw.code, "utf8");
          rewrites.push({ file: rel, code: rw.code, occurrences: rw.occurrences });
          changed.set(rel, { path: rel, change: originalFiles.has(rel) ? "modified" : "added", oldText: text, newText: rw.code });
          allowed.push({ path: rel, kind: "rewritten", sha256: sha256Hex(rw.code) });
        }
      }
      const rewrittenOccurrences = rewrites.reduce((a, r) => a + r.occurrences, 0);

      // (c) package.json dependency removal
      const pkgPath = join(gateWs, "package.json");
      const pkgOld = readFileSync(pkgPath, "utf8");
      const manifestEdit = removeDependencyFromManifest(pkgOld, targetRef.name);
      if (manifestEdit.removed) {
        writeFileSync(pkgPath, manifestEdit.content, "utf8");
        changed.set("package.json", { path: "package.json", change: existingBaseline(originalFiles, "package.json") ? "modified" : "added", oldText: pkgOld, newText: manifestEdit.content });
        allowed.push({ path: "package.json", kind: "manifest", sha256: sha256Hex(manifestEdit.content) });
      }

      // (d) lockfile pruning
      const lockName = trial.repo.packageManager === "pnpm" ? "pnpm-lock.yaml" : trial.repo.packageManager === "yarn" ? "yarn.lock" : "package-lock.json";
      const lockPath = join(gateWs, lockName);
      let lockEdit: LockEditResult | null = null;
      if (existsSync(lockPath)) {
        const lockOld = readFileSync(lockPath, "utf8");
        let edit: LockEditResult;
        if (trial.repo.packageManager === "pnpm") edit = editPnpmLock(lockOld, targetRef.name);
        else if (trial.repo.packageManager === "yarn") {
          const manifestRaw = JSON.parse(pkgOld) as Record<string, unknown>;
          const depsSections: Record<string, Record<string, string>> = {};
          for (const sec of ["dependencies", "devDependencies", "optionalDependencies"]) depsSections[sec] = (manifestRaw[sec] as Record<string, string>) ?? {};
          edit = editYarnLock(lockOld, targetRef.name, depsSections);
        } else edit = editNpmLock(lockOld, targetRef.name);
        lockEdit = edit;
        if (edit.removedKeys.length > 0 || edit.content !== lockOld) {
          writeFileSync(lockPath, edit.content, "utf8");
          changed.set(lockName, { path: lockName, change: "modified", oldText: lockOld, newText: edit.content });
          allowed.push({ path: lockName, kind: "lockfile", sha256: sha256Hex(edit.content) });
        }
      }

      // (e) permanent regression tests
      const genCasesByBucket = (b: Bucket, max: number): GenCase[] => {
        const out: GenCase[] = [];
        for (let i = 0; i < combined.length && out.length < max; i++) {
          if (combined[i].bucket !== b) continue;
          const r = results[i];
          if (!r.valid || !r.expected) continue;
          out.push({ id: "", symbol: combined[i].case.symbol, args: combined[i].case.args, input: caseToExpr(combined[i].case, "display"), expected: r.expected });
        }
        return out;
      };
      const selectedForTests = selectCasesForTests(
        [
          { cases: genCasesByBucket("regression", 20), max: 20 },
          { cases: genCasesByBucket("public", 48), max: 48 },
          { cases: genCasesByBucket("heldout", 24), max: 24 },
          { cases: genCasesByBucket("deterministic", 16), max: 16 },
        ],
        96,
      );
      let testFiles: ShimFile[] = [];
      let testCount = 0;
      let testEntryFile = "";
      if (policy.shipping.addPermanentTests && selectedForTests.length > 0) {
        const gen = generatePermanentTests({
          runner: testRunnerKind,
          packageName: targetRef.name,
          version: targetRef.version,
          shimEntryRepoRel: candidate.entry,
          cases: selectedForTests,
          strictErrorMessages,
        });
        testFiles = gen.files;
        testCount = gen.testCount;
        testEntryFile = gen.entryFile;
        for (const tf of gen.files) {
          const rel = tf.path.replace(/\\/g, "/");
          const target = join(gateWs, rel);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, tf.content, "utf8");
          changed.set(rel, { path: rel, change: "added", oldText: "", newText: tf.content });
          allowed.push({ path: rel, kind: "test", sha256: sha256Hex(tf.content) });
        }
      }

      // (f) whitelist check against the baseline fingerprint snapshot
      const currentFiles: FileFingerprint[] = snapshotFiles(gateWs);
      const manifestAfter = JSON.parse(existsSync(pkgPath) ? readFileSync(pkgPath, "utf8") : "{}") as Record<string, unknown>;
      const manifestBefore = JSON.parse(pkgOld) as Record<string, unknown>;
      const depNames = (m: Record<string, unknown>): Set<string> => {
        const s = new Set<string>();
        for (const sec of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
          const map = m[sec] as Record<string, string> | undefined;
          if (map) for (const k of Object.keys(map)) s.add(`${sec}:${k}`);
        }
        return s;
      };
      const beforeDeps = depNames(manifestBefore);
      const afterDeps = depNames(manifestAfter);
      const noNewDependencies = [...afterDeps].every((d) => beforeDeps.has(d)) && !afterDeps.has(`dependencies:${targetRef.name}`) && !afterDeps.has(`devDependencies:${targetRef.name}`) && !afterDeps.has(`optionalDependencies:${targetRef.name}`);
      // Remaining imports of the target anywhere in the tree (static).
      const remainingUsage = analyzeUsage(gateWs, new Set([targetRef.name]), listRepoSourceFiles(gateWs)).get(targetRef.name);
      const targetImportsRemaining = (remainingUsage?.sites.length ?? 0) + (remainingUsage?.dynamicAccess.length ?? 0);
      const proofRepoPath = `.cutloose/proofs/${trial.id}.json`;
      if (policy.shipping.includeProofInRepo) allowed.push({ path: proofRepoPath, kind: "proof" });

      const whitelist = verifyWhitelist({
        baselineFiles: baseline.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
        currentFiles: currentFiles.map((f) => ({ path: f.path, sha256: f.sha256 })),
        allowed,
        target: targetRef.name,
        targetInManifest: !manifestEdit.removed,
        targetImportsRemaining,
      });
      ledger.append({
        type: "diff_whitelist",
        phase: "GATE",
        payload: {
          ok: whitelist.ok,
          changed: whitelist.changed,
          violations: whitelist.violations,
          rewrittenFiles: rewrites.length,
          rewrittenOccurrences,
          targetRemoved: manifestEdit.removed,
          targetImportsRemaining,
        },
      });

      // (g) run the repository's tests after the change (must pass; new tests included)
      log("Gate: running repository test suite with the change applied…");
      const afterRun = await runTests(gateWs, policy, {
        tmpDir: join(tmpDir, "after-tmp"),
        timeoutMs: 240_000,
        env: { CUTLOOSE_CANARY: canary },
        runId: "after",
      });
      const testDiff = diffSnapshots(baseline.tests, afterRun.snapshot);
      store.writeArtifactJson(trial, "after-tests.json", afterRun.snapshot);
      ledger.append({
        type: "test_regression",
        phase: "GATE",
        payload: {
          before: { passed: baseline.tests.passed, failed: baseline.tests.failed, skipped: baseline.tests.skipped },
          after: { passed: afterRun.snapshot.passed, failed: afterRun.snapshot.failed, skipped: afterRun.snapshot.skipped },
          newTests: testDiff.newTests.length,
          newFailures: testDiff.newFailures.map((t) => t.name),
          missingTests: testDiff.missingTests,
        },
      });

      // (h) typecheck & build
      const runnerInfo = detectRunner(gateWs, policy);
      // Resolve locally installed binaries (tsc, etc.) regardless of how the
      // CLI or dashboard was launched.
      const toolEnv = { PATH: `${join(gateWs, "node_modules", ".bin")}${delimiter}${process.env.PATH ?? ""}` };
      const tcResult = { configured: Boolean(runnerInfo.typecheckCommand), ok: true, command: runnerInfo.typecheckCommand, message: undefined as string | undefined };
      if (runnerInfo.typecheckCommand) {
        const r = await runCommandLine(runnerInfo.typecheckCommand, { cwd: gateWs, timeoutMs: 180_000, env: toolEnv });
        tcResult.ok = r.exitCode === 0 && !r.timedOut;
        if (!tcResult.ok) tcResult.message = (r.stderr || r.stdout || r.error || "typecheck failed").slice(-600);
      }
      const buildResult = { configured: Boolean(runnerInfo.buildCommand && runnerInfo.buildCommand !== runnerInfo.typecheckCommand), ok: true, command: runnerInfo.buildCommand, message: undefined as string | undefined };
      if (buildResult.configured && runnerInfo.buildCommand) {
        const r = await runCommandLine(runnerInfo.buildCommand, { cwd: gateWs, timeoutMs: 240_000, env: toolEnv });
        buildResult.ok = r.exitCode === 0 && !r.timedOut;
        if (!buildResult.ok) buildResult.message = (r.stderr || r.stdout || r.error || "build failed").slice(-600);
      }

      // (i) static candidate scan
      const scanStatic = scanCandidateStatic(candidate.files);
      const usedSymbols = contract.usedSymbols.map((s) => s.name);

      // (j) clean-room similarity vs original package source
      const similarityResult = computeSimilarity(candidate.files, originalSources);
      const similarity = { score: similarityResult.score, threshold: policy.verification.similarityThreshold };
      ledger.append({
        type: "similarity_check",
        phase: "GATE",
        payload: { ...similarityResult, threshold: similarity.threshold, ok: similarityResult.score < similarity.threshold },
      });

      // (k) mutation calibration (verifier strength)
      const mutationCorpus = bucketCases([
        { bucket: "regression", cases: regressionCases.map((r) => r.case) },
        { bucket: "breaker", cases: breakerCasesAll },
        { bucket: "public", cases: contract.publicCases },
        { bucket: "deterministic", cases: deterministic },
        { bucket: "heldout", cases: sampleEvenly(heldout.cases, 120) },
      ]).map((c) => c.case);
      store.writeArtifactJson(trial, "mutation-corpus.json", { cases: mutationCorpus });
      log(`Gate: mutation calibration over ${mutationCorpus.length} cases…`);
      const mutationRun = await runMutationCalibration({
        original: originalRef,
        candidateRef: candRef,
        candidateFiles: candidate.files,
        entry: candidate.entry,
        corpus: mutationCorpus,
        threshold: policy.verification.mutationScoreThreshold,
        workDir: join(tmpDir, "mutation"),
        maxMutants: 40,
        concurrency: 4,
      });
      store.writeArtifactJson(trial, "mutation-report.json", mutationRun.report);
      ledger.append({
        type: "mutation_calibration",
        phase: "GATE",
        payload: {
          score: mutationRun.report.score,
          threshold: mutationRun.report.threshold,
          killed: mutationRun.report.killed,
          survived: mutationRun.report.survived,
          totalMutants: mutationRun.report.totalMutants,
          casesUsed: mutationRun.report.casesUsed,
          skippedInvalid: mutationRun.skippedInvalid,
          survivors: mutationRun.report.survivors.slice(0, 10),
        },
        artifactRefs: [trial.artifacts["mutation-report.json"]],
      });
      log(`Gate mutation score: ${mutationRun.report.killed}/${mutationRun.report.totalMutants} = ${mutationRun.report.score.toFixed(2)} (threshold ${mutationRun.report.threshold}).`);

      // (l) leak scan (candidate + evidence + corpora for canary/secret patterns)
      const secretHits = new Set<string>();
      const canaryHits = new Set<string>();
      const scanTextForLeaks = (label: string, text: string): void => {
        if (text.includes(canary)) canaryHits.add(label);
        for (const h of detectSecretHits(text)) secretHits.add(`${label}: ${h.slice(0, 40)}`);
      };
      for (const f of candidate.files) scanTextForLeaks(`candidate:${f.path}`, f.content);
      scanTextForLeaks("public-cases.json", JSON.stringify(contract.publicCases));
      scanTextForLeaks("heldout.json", JSON.stringify(heldout.cases));
      for (const rec of ledger.readAll()) {
        if (rec.type === "gate_check" || rec.type === "gate_completed") continue;
        scanTextForLeaks(`evidence:${rec.id}`, JSON.stringify(rec.payload));
      }
      const leakScan = { hits: [...secretHits].slice(0, 10), canaryHits: [...canaryHits].slice(0, 10) };

      // (m) value metrics
      const valueMetrics = {
        targetRemoved: manifestEdit.removed,
        targetImportsRemaining,
        packagesRemoved: manifestEdit.removed ? 1 : 0,
        transitiveRemoved: lockEdit?.transitiveRemoved ?? targetCandidate.value.transitiveRemoved,
        installScriptsRemoved: lockEdit?.installScriptsRemoved ?? targetCandidate.value.installScriptsRemoved,
        installBytesDelta: targetCandidate.value.installBytesDelta,
        noNewDependencies,
      };
      ledger.append({ type: "value_metrics", phase: "GATE", payload: valueMetrics });

      // (n) evidence integrity pre-check
      store.writeArtifactJson(trial, "counterexamples.json", counterexamples);
      const requiredArtifacts = ["policy.json", "baseline.json", "contract.json", "public-cases.json", "heldout.json", "candidate.json", "counterexamples.json", "corpus.json", "mutation-corpus.json"];
      const missingArtifacts: string[] = [];
      for (const a of requiredArtifacts) {
        if (!trial.artifacts[a] || !existsSync(store.artifactPath(trial.id, a))) missingArtifacts.push(a);
      }
      for (const [name, ref] of Object.entries(trial.artifacts)) {
        const buf = store.readArtifact(trial.id, name);
        if (!buf) {
          if (!missingArtifacts.includes(name)) missingArtifacts.push(name);
        } else if (sha256Ref(buf) !== ref) {
          if (!missingArtifacts.includes(`hash:${name}`)) missingArtifacts.push(`hash:${name}`);
        }
      }
      const chain = ledger.verify();
      const missing = missingArtifacts;

      // (o) deterministic gate evaluation
      const gateInput: GateEvaluateInput = {
        trialId: trial.id,
        policy: {
          verification: policy.verification,
          budgets: { maxCandidateFiles: policy.budgets.maxCandidateFiles, maxCandidateLoc: policy.budgets.maxCandidateLoc },
        },
        baseline,
        baselineStable,
        afterTests: afterRun.snapshot,
        testDiff: { newFailures: testDiff.newFailures, missingTests: testDiff.missingTests, newTests: testDiff.newTests, statusChanged: testDiff.statusChanged },
        typecheck: tcResult,
        build: buildResult,
        differential,
        staticScan: {
          violations: scanStatic.violations,
          exports: scanStatic.exports,
          totalLoc: scanStatic.totalLoc,
          fileCount: scanStatic.files.length,
          syntaxErrors: scanStatic.syntaxErrors,
        },
        usedSymbols,
        runtimeGuardViolations: [...violations],
        determinism,
        mutation: mutationRun.report,
        similarity,
        whitelist,
        manifest: valueMetrics,
        evidence: { chainOk: chain.ok, count: chain.count, headHash: chain.headHash, missingArtifacts: missing },
        leakScan,
        newTestsAdded: testCount,
      };
      const report = evaluateGate(gateInput);
      // Append one evidence record per check and link it.
      for (const check of report.checks) {
        const recId = evidence("gate_check", {
          checkId: check.id,
          name: check.name,
          status: check.status,
          message: check.message,
          metrics: check.metrics,
        });
        check.evidenceIds = [recId];
      }
      report.generatedAt = nowIso();
      gateReportFinal = report;
      store.writeArtifactJson(trial, "gate-input.json", gateInput);
      store.writeArtifactJson(trial, "gate-report.json", report);
      store.writeArtifactJson(trial, "loop-stats.json", loopStats);
      store.writeArtifactJson(trial, "agent-stats.json", agentStats);
      for (const check of report.checks) emitEvent("gate.check", { phase: "GATE", data: { id: check.id, name: check.name, status: check.status, message: check.message } });
      emitEvent("gate.completed", { phase: "GATE", data: { verdict: report.verdict, failureCode: report.failureCode, metrics: report.metrics as unknown as Record<string, unknown> } });
      log(`Gate verdict: ${report.verdict}${report.failureCode ? ` (${report.failureCode})` : ""} — ${report.checks.filter((c) => c.status === "PASS").length}/${report.checks.length} checks passed.`);

      if (report.verdict !== "PASS") {
        ledger.append({ type: "gate_failed", phase: "GATE", payload: { failureCode: report.failureCode, failed: report.checks.filter((c) => c.status !== "PASS").map((c) => ({ id: c.id, message: c.message })) } });
        const failed = report.checks.filter((c) => c.status !== "PASS");
        const reason = `Gate failed: ${failed.map((c) => `${c.id} ${c.name} — ${c.message}`).join(" | ")}`;
        if (report.failureCode === "GATE_NO_VALUE") refuse("GATE_NO_VALUE", reason);
        unproven(report.failureCode ?? "GATE_FAILED", reason);
      }

      // ---- Gate PASS → build proof, changes, PR plan ----
      ledger.append({
        type: "gate_completed",
        phase: "GATE",
        payload: { verdict: "PASS", checks: report.checks.map((c) => ({ id: c.id, status: c.status })), metrics: report.metrics },
        artifactRefs: [trial.artifacts["gate-report.json"], trial.artifacts["gate-input.json"]],
      });
      store.writeArtifactJson(trial, "counterexamples.json", counterexamples);
      trial.state = "AWAITING_APPROVAL";
      saveTrial();

      // Proof (outcome SHIPPED; re-signed as CANCELLED if approval never happens).
      const proof = persistProof("SHIPPED");
      const proofText = JSON.stringify(proof, null, 2) + "\n";

      // Changes artifact + patch (includes the proof file when policy says so).
      const changeEntries: ChangeEntry[] = [];
      const patchParts: string[] = [];
      const sortedChanged = [...changed.values()].sort((a, b) => a.path.localeCompare(b.path));
      for (const ch of sortedChanged) {
        changeEntries.push({ path: ch.path, change: ch.change, ...(ch.change !== "deleted" ? { contentBase64: Buffer.from(ch.newText, "utf8").toString("base64") } : {}) });
        patchParts.push(makeUnifiedPatch(ch.path, ch.oldText, ch.newText, ch.change));
      }
      if (policy.shipping.includeProofInRepo) {
        changeEntries.push({ path: proofRepoPath, change: "added", contentBase64: Buffer.from(proofText, "utf8").toString("base64") });
        patchParts.push(makeUnifiedPatch(proofRepoPath, "", proofText, "added"));
      }
      const branch = `${policy.shipping.branchPrefix}${slugifyPkg(targetRef.name)}-${trial.id.slice(-6).toLowerCase()}`;
      const baseBranch = trial.repo.defaultBranch && trial.repo.defaultBranch !== "HEAD" ? trial.repo.defaultBranch : "main";
      const title = `Cutloose — verified dependency removal: ${targetRef.name}@${targetRef.version}`;
      const body = renderPrBody({
        trial,
        gate: report,
        counterexamples,
        knownGaps: candidate.knownGaps,
        changedFiles: changeEntries.length,
        rewrittenFiles: rewrites.length,
        rewrittenOccurrences,
        testFiles: testFiles.map((f) => f.path),
        testCount,
        proofEntry: candidate.entry,
        proofHead: ledger.head().hash,
        ...(args.dashboardUrl ? { dashboardUrl: args.dashboardUrl } : {}),
      });
      const changesArtifact: ChangesArtifact = {
        baseBranch,
        branch,
        commitMessage: `${title}\n\nRemoves ${targetRef.name}@${targetRef.version}, adds a verified in-repo replacement (${scanStatic.totalLoc} LOC), ${testCount} permanent behavioral tests and a replayable proof bundle.`,
        title,
        changes: changeEntries,
      };
      store.writeArtifactJson(trial, "changes.json", changesArtifact);
      store.writeArtifact(trial, "changes.patch", patchParts.join("\n"));
      store.writeArtifactJson(trial, "pr-plan.json", { title, body, branch, baseBranch });
      store.writeArtifact(trial, "pr-body.md", body);
      ledger.append({
        type: "approval_requested",
        phase: "GATE",
        payload: { title, branch, baseBranch, changedFiles: changeEntries.length, proofId: proof.proofId },
        artifactRefs: [trial.artifacts["pr-plan.json"], trial.artifacts["changes.json"], trial.artifacts["changes.patch"]],
      });
      saveTrial();
      emitEvent("trial.needs_approval", {
        phase: "AWAITING_APPROVAL",
        message: "Proof passed. Awaiting human approval before opening a PR.",
        data: { branch, changedFiles: changeEntries.length, testsAdded: testCount },
      });
    });
  }

  // ---- run & finalize ---------------------------------------------------------
  let finalProof: ProofBundle | null = null;
  try {
    await execute();
    if (trial.state === "AWAITING_APPROVAL") {
      finalProof = latestProof;
    }
    return {
      trial,
      outcome: trial.state,
      ...(trial.outcomeCode ? { code: trial.outcomeCode } : {}),
      ...(trial.outcomeReason ? { reason: trial.outcomeReason } : {}),
      proof: finalProof ?? latestProof,
      gateReport: gateReportFinal,
    };
  } catch (e) {
    if (e instanceof TrialStop) {
      finalProof = finalize(e.outcome, e.code, e.reason);
      return { trial, outcome: e.outcome, code: e.code, reason: e.reason, proof: finalProof, gateReport: gateReportFinal };
    }
    if (isCutlooseError(e) && e.code === "CANCELLED") {
      finalProof = finalize("CANCELLED", "CANCELLED", e.message);
      return { trial, outcome: "CANCELLED", code: "CANCELLED", reason: e.message, proof: finalProof, gateReport: gateReportFinal };
    }
    const code = isCutlooseError(e) ? e.code : "INTERNAL";
    const message = e instanceof Error ? e.message : String(e);
    try {
      ledger.append({ type: "error", phase: String(trial.state), payload: { code, message: message.slice(0, 800) } });
    } catch {
      /* best effort */
    }
    finalProof = finalize("FAILED", code, message.slice(0, 600));
    return { trial, outcome: "FAILED", code, reason: message, proof: finalProof, gateReport: gateReportFinal };
  } finally {
    try {
      store.releaseLock(trial.id);
    } catch {
      /* ignore */
    }
    if (!args.keepTmp && !process.env.CUTLOOSE_KEEP_TMP) {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* temp cleanup must never fail the trial */
      }
    }
  }
}

function existingBaseline(set: Set<string>, path: string): boolean {
  return set.has(path);
}

function estimatePackageLoc(c: PackageCandidate): number {
  const m = /~(\d+) LOC in package/.exec(c.estimatedSurface);
  return m ? Number(m[1]) : 0;
}

function renderOutcomeBrief(o: Outcome): string {
  if (o.ok) {
    const v = o.value;
    if (v.t === "string") return JSON.stringify(v.v);
    if (v.t === "number") return v.v;
    if (v.t === "undefined") return "undefined";
    return `<${v.t}>`;
  }
  if (o.error.t === "error") return `throws ${o.error.name}`;
  return `throws <${o.error.t}>`;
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

function renderOutcomeShortForEvents(o: Outcome): string {
  return renderOutcomeBrief(o);
}

// Re-export for approve/ship helpers
export { renderOutcomeShortForEvents };

/** Human approval: opens the PR (GitHub when configured, local patch otherwise). */
export async function approveTrial(store: Store, trialId: string, opts: { dashboardUrl?: string } = {}): Promise<{ trial: Trial; pr: PrInfo }> {
  const trial = store.getTrial(trialId);
  if (!trial) throw new CutlooseError("TRIAL_NOT_FOUND", `Trial ${trialId} not found.`);
  if (trial.state !== "AWAITING_APPROVAL") {
    throw new CutlooseError("TRIAL_NOT_APPROVABLE", `Trial ${trialId} is in state ${trial.state}; only trials awaiting approval can be approved.`);
  }
  const changesArtifact = store.readArtifactJson<ChangesArtifact>(trialId, "changes.json");
  const plan = store.readArtifactJson<{ title: string; body: string; branch: string; baseBranch: string }>(trialId, "pr-plan.json");
  if (!changesArtifact || !plan) throw new CutlooseError("SHIP_FAILED", "Missing ship artifacts (changes.json / pr-plan.json) for this trial.");
  const pr = await performShip({ store, trial, title: plan.title, body: plan.body, changesArtifact });
  trial.pr = pr;
  trial.state = "SHIPPED";
  store.saveTrial(trial);
  const ledger = new EvidenceLedger(store, trialId);
  ledger.append({
    type: "pr_opened",
    phase: "SHIP",
    payload: {
      provider: pr.provider,
      url: pr.url ?? null,
      number: pr.number ?? null,
      branch: pr.branch,
      baseBranch: pr.baseBranch ?? null,
      commitSha: pr.commitSha ?? null,
      localPatch: pr.provider === "local",
    },
    artifactRefs: [trial.artifacts["pr.json"], trial.artifacts["changes.patch"]].filter(Boolean) as string[],
  });
  store.appendEvent(trialId, {
    type: "trial.shipped",
    phase: "SHIPPED",
    message: pr.provider === "github" ? `PR #${pr.number} opened: ${pr.url}` : "Local patch prepared (GitHub not connected).",
    data: { provider: pr.provider, url: pr.url ?? null, branch: pr.branch },
  });
  return { trial, pr };
}

/** Cancel a running or awaiting-approval trial. */
export async function cancelTrial(store: Store, trialId: string): Promise<Trial> {
  const trial = store.getTrial(trialId);
  if (!trial) throw new CutlooseError("TRIAL_NOT_FOUND", `Trial ${trialId} not found.`);
  if (["SHIPPED", "UNPROVEN", "REFUSED", "FAILED", "CANCELLED"].includes(trial.state)) return trial;
  store.requestCancel(trialId);
  // If no live orchestrator holds the lock, finalize cancellation directly.
  if (!store.acquireLock(trialId)) {
    // A live runner owns it; it will observe the cancel flag.
    return trial;
  }
  try {
    const fresh = store.getTrial(trialId) ?? trial;
    fresh.state = "CANCELLED";
    fresh.outcomeCode = "CANCELLED";
    fresh.outcomeReason = "Trial cancelled by user.";
    store.saveTrial(fresh);
    const ledger = new EvidenceLedger(store, trialId);
    ledger.append({ type: "cancelled", phase: "CANCELLED", payload: { code: "CANCELLED", reason: "Trial cancelled by user." } });
    // Rewrite the proof outcome if a proof already existed.
    if (existsSync(store.proofPath(trialId))) {
      const existing = store.readArtifactJson<ProofBundle>(trialId, "proof.json");
      if (existing) {
        const updated: ProofBundle = { ...existing, outcome: "CANCELLED" };
        delete (updated as { signature?: unknown }).signature;
        const signed = signProof(updated, ensureInstanceKey(store));
        store.writeArtifact(fresh, "proof.json", JSON.stringify(signed, null, 2) + "\n");
      }
    }
    store.appendEvent(trialId, { type: "trial.cancelled", phase: "CANCELLED", message: "Trial cancelled by user." });
    return fresh;
  } finally {
    store.releaseLock(trialId);
  }
}
