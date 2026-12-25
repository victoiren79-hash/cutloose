import type { Canon, CompareKind, Outcome } from "./canonical.js";

// ---------------------------------------------------------------------------
// Trials & state machine
// ---------------------------------------------------------------------------

export const TRIAL_PHASES = [
  "OPEN",
  "BASELINE",
  "ELIGIBILITY",
  "WATCH",
  "BUILD",
  "BREAK",
  "REPAIR",
  "GATE",
  "SHIP",
] as const;
export type TrialPhase = (typeof TRIAL_PHASES)[number];

export const TRIAL_OUTCOMES = ["SHIPPED", "UNPROVEN", "REFUSED", "FAILED", "CANCELLED"] as const;
export type TrialOutcome = (typeof TRIAL_OUTCOMES)[number];

/**
 * `AWAITING_APPROVAL` is the state after Gate PASS and before a human opens the PR.
 * It is deliberately distinct from `SHIPPED`: nothing is shipped without approval.
 */
export const TRIAL_STATES = [...TRIAL_PHASES, "AWAITING_APPROVAL", ...TRIAL_OUTCOMES] as const;
export type TrialState = (typeof TRIAL_STATES)[number];

export const TERMINAL_STATES: readonly TrialState[] = TRIAL_OUTCOMES;
export const RUNNING_STATES: readonly TrialState[] = [
  "OPEN",
  "BASELINE",
  "ELIGIBILITY",
  "WATCH",
  "BUILD",
  "BREAK",
  "REPAIR",
  "GATE",
  "SHIP",
];

export function isTerminal(state: TrialState): boolean {
  return (TERMINAL_STATES as readonly string[]).includes(state);
}

export type PackageManager = "npm" | "pnpm" | "yarn";

export interface RepoRef {
  /** Local path on the machine running the trial. Never sent to model providers. */
  path: string;
  fullName: string;
  commitSha: string;
  packageManager: PackageManager;
  defaultBranch?: string;
}

export interface TargetRef {
  name: string;
  version: string;
  integrity?: string;
  license?: string;
}

export interface Budgets {
  wallClockSec: number;
  maxRepairRounds: number;
  maxBreakerInputsPerRound: number;
  maxBreakerInputsTotal: number;
  maxCostUsd: number;
  maxCandidateFiles: number;
  maxCandidateLoc: number;
  /** Hard cap on BREAK probe rounds without a mismatch (saturation protection). */
  maxBreakerRounds: number;
}

export interface BudgetsUsed {
  wallClockSec: number;
  repairRounds: number;
  breakerInputs: number;
  tokens: number;
  costUsd: number;
}

export interface PhaseRecord {
  phase: TrialPhase;
  status: "ok" | "failed" | "refused" | "unproven" | "skipped";
  startedAt: string;
  endedAt?: string;
  summary?: string;
}

export interface PrInfo {
  provider: "github" | "local";
  url?: string;
  number?: number;
  branch: string;
  title: string;
  body: string;
  baseBranch?: string;
  commitSha?: string;
  patchArtifact?: string;
  bodyArtifact?: string;
  openedAt: string;
}

export interface Trial {
  id: string;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  repo: RepoRef;
  target: TargetRef;
  policySnapshotHash: string;
  state: TrialState;
  outcomeReason?: string;
  /** Stable machine-readable reason code for terminal outcomes. */
  outcomeCode?: string;
  budgets: Budgets;
  budgetsUsed: BudgetsUsed;
  /** Named artifacts stored under the trial directory, mapped to sha256. */
  artifacts: Record<string, string>;
  proofId?: string;
  pr?: PrInfo;
  phases: PhaseRecord[];
  candidateVersions: number;
  error?: string;
}

// ---------------------------------------------------------------------------
// Value specs (the oracle's input AST; never contains arbitrary code)
// ---------------------------------------------------------------------------

export interface GetterSpec {
  key: string;
  throwMessage?: string;
  value?: ValueSpec;
}

export type ValueSpec =
  | { k: "undefined" }
  | { k: "null" }
  | { k: "boolean"; v: boolean }
  | { k: "number"; v: string }
  | { k: "string"; v: string }
  | { k: "bigint"; v: string }
  | { k: "array"; items: (ValueSpec | { k: "hole" })[] }
  | {
      k: "object";
      entries: [string, ValueSpec][];
      proto?: "plain" | "null";
      coerceValueOf?: ValueSpec;
      coerceToString?: ValueSpec;
      getters?: GetterSpec[];
      frozen?: boolean;
    }
  | { k: "date"; v: string /* ISO or "invalid" */ }
  | { k: "regexp"; source: string; flags: string }
  | { k: "map"; entries: [ValueSpec, ValueSpec][] }
  | { k: "set"; values: ValueSpec[] }
  | { k: "typedarray"; kind: string; values: number[] }
  | { k: "buffer"; base64: string }
  | { k: "symbol"; description?: string }
  | { k: "function"; name?: string; returns?: ValueSpec; throws?: boolean }
  | { k: "error"; name: string; message: string };

export interface CaseSpec {
  /** Export symbol on the package: "default" or the named export. */
  symbol: string;
  args: ValueSpec[];
  /** Optional note (used by Breaker/deterministic generators; ignored by the oracle). */
  note?: string;
}

// ---------------------------------------------------------------------------
// Watch & contract
// ---------------------------------------------------------------------------

export interface CapturedCall {
  seq: number;
  symbol: string;
  args: Canon[];
  outcome: Outcome;
  durationMs?: number;
  pid?: number;
}

export interface AccessEvent {
  kind: "get" | "ownKeys" | "set" | "delete" | "spread" | "call-as-this";
  symbol: string;
}

export interface WatchLogLine {
  t: "call" | "access" | "meta";
  pid?: number;
  seq?: number;
  symbol?: string;
  args?: Canon[];
  outcome?: Outcome;
  kind?: AccessEvent["kind"];
  prop?: string;
  note?: string;
}

export interface UsedSymbol {
  name: string;
  kind: "function" | "constant" | "class" | "object" | "unknown";
  callsiteCount: number;
  publicExampleCount: number;
  importStyles: ("named" | "default" | "namespace" | "require")[];
  observed: boolean;
}

export interface SignatureHint {
  symbol: string;
  minArgs: number;
  maxArgs: number;
  argTypes: string[][];
  returnKinds: string[];
  throws: boolean;
  async: boolean;
}

export interface ContractSpec {
  version: "1.0";
  trialId: string;
  repoCommit: string;
  target: TargetRef;
  runtime: { node: string; packageManager: PackageManager; imageDigest: string };
  runner: TestRunnerKind;
  moduleSystem: "esm" | "cjs" | "dual";
  usedSymbols: UsedSymbol[];
  signatures: SignatureHint[];
  importStyles: ("named" | "default" | "namespace" | "require")[];
  /** Replayable captured calls (public corpus). */
  publicCases: CaseSpec[];
  publicExamples: { symbol: string; args: Canon[]; outcome: Outcome }[];
  publicCorpusHash: string;
  heldoutCorpusHash: string;
  heldoutCaseCount: number;
  seedsPolicyHash: string;
  purity: "pure" | "controlled";
  knownConstraints: string[];
  knownGapsHints: string[];
  dynamicAccess: { file: string; line: number; detail: string }[];
  sideEffectSignals: string[];
  nondeterminismSignals: string[];
  /** Non-replayable captured calls excluded from differential comparison (opaque args etc.). */
  excludedCapturedCount: number;
  contractHash: string;
}

export type TestRunnerKind = "vitest" | "jest" | "node-test" | "unknown";

export interface TestCaseResult {
  name: string;
  status: "passed" | "failed" | "skipped" | "todo";
  file?: string;
  durationMs?: number;
}

export interface TestSnapshot {
  runner: TestRunnerKind;
  command: string;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  tests: TestCaseResult[];
  exitCode: number;
  durationMs: number;
  capturedAt: string;
}

export interface FileFingerprint {
  path: string;
  sha256: string;
  bytes: number;
}

export interface BaselineSnapshot {
  createdAt: string;
  commitSha: string;
  packageManager: PackageManager;
  nodeVersion: string;
  testCommand: string;
  typecheckCommand?: string;
  buildCommand?: string;
  tests: TestSnapshot;
  directPackages: number;
  totalPackages: number;
  installScriptPackages: string[];
  manifest: Record<string, unknown>;
  lockfileBytes: number;
  files: FileFingerprint[];
  stabilityRuns?: number;
}

// ---------------------------------------------------------------------------
// Candidates & scanning
// ---------------------------------------------------------------------------

export interface UsageSite {
  file: string;
  line: number;
  column: number;
  importStyle: "default" | "named" | "namespace" | "require";
  importedSymbols: string[];
  dynamic: boolean;
  detail?: string;
}

export interface Reason {
  code: string;
  message: string;
}

export interface UsedExport {
  name: string;
  kind: "function" | "constant" | "class" | "unknown";
  importStyles: string[];
  callsites: number;
}

export interface CandidateValue {
  packagesRemoved: number;
  transitiveRemoved: number;
  installScriptsRemoved: number;
  installBytesDelta: number;
  /** Approximate installed size of the package subtree in bytes (positive number). */
  packageTreeBytes: number;
}

export interface PackageCandidate {
  name: string;
  version: string;
  dependencyType: "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies";
  eligibility: "ELIGIBLE" | "REFUSED";
  reasons: Reason[];
  usedExports: UsedExport[];
  callsites: number;
  usageSites: UsageSite[];
  dynamicAccess: { file: string; line: number; detail: string }[];
  sideEffectSignals: string[];
  value: CandidateValue;
  riskSignals: string[];
  confidence: "high" | "medium" | "low";
  score: number;
  rankingReasons: string[];
  estimatedSurface: string;
  mainFile?: string;
  sourceFiles?: string[];
  license?: string;
}

export interface RepoScan {
  repo: {
    path: string;
    fullName: string;
    commitSha: string;
    packageManager: PackageManager;
    defaultBranch?: string;
  };
  scannedAt: string;
  directPackages: number;
  totalPackages: number;
  eligible: number;
  refused: number;
  installScriptPackages: string[];
  candidates: PackageCandidate[];
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

export interface ShimFile {
  path: string;
  content: string;
}

export interface BuilderOutput {
  shim: { entry: string; files: ShimFile[] };
  edits?: {
    kind: "rewrite-import";
    file: string;
    from: string;
    to: string;
    symbols?: string[];
  }[];
  rationale: string;
  knownGaps: string[];
}

export interface BreakerBatchOutput {
  hypothesis: string;
  cases: CaseSpec[];
  done: boolean;
}

export interface Candidate {
  version: number;
  entry: string;
  files: ShimFile[];
  rationale: string;
  knownGaps: string[];
  model: string;
  promptHash: string;
  createdAt: string;
  tokens?: number;
  costUsd?: number;
}

export interface AgentCallRecord {
  agent: "builder" | "breaker";
  model: string;
  promptHash: string;
  schemaVersion: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  durationMs: number;
  attempt: number;
  ok: boolean;
  error?: string;
}

export interface AgentStats {
  builderModel: string;
  breakerModel: string;
  promptBundleHash: string;
  calls: AgentCallRecord[];
  tokens: number;
  costUsd: number;
}

// ---------------------------------------------------------------------------
// Counterexamples & loop
// ---------------------------------------------------------------------------

export interface Counterexample {
  id: string;
  trialId: string;
  origin: "BREAKER" | "CAPTURED" | "HELD_OUT" | "GATE";
  round: number;
  symbol: string;
  case: CaseSpec;
  inputExpr: string;
  expected: Outcome;
  actual: Outcome;
  kind: CompareKind;
  diffSummary: string;
  shrunkFrom?: CaseSpec;
  shrunkFromExpr?: string;
  shrinkSteps?: number;
  status: "OPEN" | "FIXED" | "WONT_FIX";
  evidenceIds: string[];
  foundAt: string;
  fixedInCandidate?: number;
}

export interface LoopStats {
  repairRounds: number;
  breakerRounds: number;
  counterexamplesFound: number;
  counterexamplesFixed: number;
  breakerInputsEvaluated: number;
  generatorCasesEvaluated: number;
  regressionCases: number;
  heldoutCasesEvaluated: number;
}

// ---------------------------------------------------------------------------
// Gate
// ---------------------------------------------------------------------------

export type GateCheckId = "G0" | "G1" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G8" | "G9" | "G10" | "G11";

export interface GateCheck {
  id: GateCheckId;
  name: string;
  status: "PASS" | "FAIL" | "SKIPPED" | "ERROR";
  metrics?: Record<string, number | string | boolean>;
  evidenceIds: string[];
  message?: string;
  details?: unknown;
}

export interface MutationSurvivor {
  id: string;
  file: string;
  line: number;
  operator: string;
  description: string;
  before: string;
  after: string;
}

export interface MutationReport {
  totalMutants: number;
  killed: number;
  survived: number;
  score: number;
  threshold: number;
  survivors: MutationSurvivor[];
  casesUsed: number;
}

export interface GateMetrics {
  capturedCases: number;
  breakerCases: number;
  heldoutCases: number;
  regressionCases: number;
  deterministicCases: number;
  differentialCases: number;
  mismatches: number;
  baselineTestsBefore: { passed: number; failed: number; skipped: number };
  baselineTestsAfter: { passed: number; failed: number; skipped: number };
  newTestsAdded: number;
  mutationScore: number;
  similarityScore: number;
  packagesRemoved: number;
  transitiveRemoved: number;
  installScriptsRemoved: number;
  installBytesDelta: number;
  candidateFiles: number;
  candidateLoc: number;
}

export interface GateReport {
  verdict: "PASS" | "FAIL";
  checks: GateCheck[];
  metrics: GateMetrics;
  failureCode?: string;
  mutationReport?: MutationReport;
  generatedAt: string;
}

// ---------------------------------------------------------------------------
// Evidence & proof
// ---------------------------------------------------------------------------

export interface EvidenceRecord {
  id: string;
  trialId: string;
  type: string;
  phase: string;
  timestamp: string;
  payload: unknown;
  artifactRefs?: string[];
  prevHash: string;
  hash: string;
}

export interface ProofBundle {
  schemaVersion: "1.0";
  proofId: string;
  trialId: string;
  outcome: TrialOutcome;
  repo: { fullName: string; commitSha: string };
  target: { name: string; version: string; integrity?: string; license?: string };
  runtime: {
    node: string;
    packageManager: string;
    platform: string;
    toolVersions: Record<string, string>;
  };
  contractHash: string;
  corpora: {
    publicHash: string;
    heldoutHash: string;
    capturedCases: number;
    breakerInputsEvaluated: number;
    heldoutCases: number;
  };
  candidate: {
    entry: string;
    files: { path: string; sha256: string; loc: number }[];
    model: string;
    rationale: string;
  };
  agents: {
    builderModel: string;
    breakerModel: string;
    promptBundleHash: string;
    tokens: number;
    costUsd: number;
  };
  loop: LoopStats & { wallClockMs: number; tokens: number; costUsd: number };
  gate: GateReport;
  knownGaps: string[];
  counterexamples: Counterexample[];
  evidence: { headHash: string; count: number };
  replayCommand: string;
  createdAt: string;
  signature?: { algorithm: "ed25519"; publicKey: string; signature: string };
}

// ---------------------------------------------------------------------------
// Events (live stream)
// ---------------------------------------------------------------------------

export type TrialEventType =
  | "trial.opened"
  | "phase.started"
  | "phase.completed"
  | "trial.state_changed"
  | "evidence.appended"
  | "counterexample.found"
  | "counterexample.fixed"
  | "candidate.created"
  | "breaker.batch"
  | "gate.check"
  | "gate.completed"
  | "trial.needs_approval"
  | "trial.shipped"
  | "trial.unproven"
  | "trial.refused"
  | "trial.failed"
  | "trial.cancelled"
  | "log";

export interface TrialEvent {
  seq: number;
  trialId: string;
  type: TrialEventType;
  timestamp: string;
  phase?: string;
  message?: string;
  data?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Config & policy (parsed shape; raw YAML is validated in @cutloose/policy)
// ---------------------------------------------------------------------------

export interface PolicyConfig {
  version: 1;
  scope: {
    ecosystems: string[];
    languages: string[];
    maxUsedExports: number;
    requireBaselineTests: boolean;
    allowImpurePackages: boolean;
  };
  eligibility: {
    allow: string[];
    deny: string[];
    minBaselineTests: number;
  };
  budgets: Budgets;
  verification: {
    mutationScoreThreshold: number;
    similarityThreshold: number;
    strictErrorMessages: boolean;
  };
  approval: {
    requireHuman: true;
    autoMerge: false;
  };
  shipping: {
    branchPrefix: string;
    includeProofInRepo: boolean;
    addPermanentTests: boolean;
  };
  commands: {
    test?: string;
    typecheck?: string;
    build?: string;
  };
  models: {
    provider?: string;
    builder?: string;
    breaker?: string;
    baseUrl?: string;
    /** Optional env var names holding credentials (never literal keys in config). */
    apiKeyEnv?: string;
  };
}

export interface PolicySnapshot {
  config: PolicyConfig;
  hash: string;
  loadedFrom?: string;
}

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

export interface ReplayCheck {
  id: string;
  name: string;
  status: "PASS" | "FAIL" | "SKIPPED";
  message?: string;
  recomputed?: unknown;
  recorded?: unknown;
}

export interface ReplayResult {
  trialId: string;
  ok: boolean;
  checks: ReplayCheck[];
  startedAt: string;
  endedAt: string;
  durationMs: number;
  mode: "full" | "artifacts-only";
}
