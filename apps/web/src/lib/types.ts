// Minimal view-model types for the Cutloose dashboard. These mirror the
// artifacts written by the engine/replay packages; the dashboard reads JSON
// artifacts directly so it stays independent of the Node-only workspace packages.

export type TrialState =
  | "OPEN"
  | "BASELINE"
  | "ELIGIBILITY"
  | "WATCH"
  | "BUILD"
  | "BREAK"
  | "REPAIR"
  | "GATE"
  | "AWAITING_APPROVAL"
  | "SHIPPED"
  | "UNPROVEN"
  | "REFUSED"
  | "FAILED"
  | "CANCELLED";

export type TrialOutcome = "SHIPPED" | "UNPROVEN" | "REFUSED" | "FAILED" | "CANCELLED";

export interface Budgets {
  wallClockSec: number;
  maxRepairRounds: number;
  maxBreakerInputsPerRound: number;
  maxBreakerInputsTotal: number;
  maxCostUsd: number;
  maxCandidateFiles: number;
  maxCandidateLoc: number;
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
  phase: string;
  status: string;
  startedAt: string;
  endedAt?: string;
  summary?: string;
}

export interface PrInfo {
  provider: "local" | "github";
  url?: string;
  number?: number;
  branch: string;
  title: string;
  body?: string;
  baseBranch?: string;
  commitSha?: string;
  openedAt: string;
  bodyArtifact?: string;
  patchArtifact?: string;
}

export interface Trial {
  id: string;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  repo: { path: string; fullName: string; commitSha: string; packageManager: string; defaultBranch?: string };
  target: { name: string; version: string; license?: string };
  policySnapshotHash: string;
  state: TrialState;
  outcomeCode?: string;
  outcomeReason?: string;
  budgets: Budgets;
  budgetsUsed: BudgetsUsed;
  artifacts: Record<string, string>;
  phases: PhaseRecord[];
  candidateVersions: number;
  proofId?: string;
  pr?: PrInfo;
}

export interface UsedSymbol {
  name: string;
  kind: string;
  callsiteCount: number;
  publicExampleCount: number;
  importStyles: string[];
  observed: boolean;
}

export interface ContractSpec {
  version: string;
  trialId: string;
  repoCommit: string;
  target: { name: string; version: string; license?: string };
  runtime: { node: string; packageManager: string; imageDigest: string };
  runner: string;
  moduleSystem: string;
  usedSymbols: UsedSymbol[];
  signatures: { symbol: string; minArgs: number; maxArgs: number; argTypes: string[][]; returnKinds: string[]; throws: boolean; async: boolean }[];
  importStyles: string[];
  publicCases: unknown[];
  publicExamples: unknown[];
  publicCorpusHash: string;
  heldoutCorpusHash: string;
  heldoutCaseCount: number;
  seedsPolicyHash: string;
  purity: string;
  knownConstraints: string[];
  knownGapsHints: string[];
  dynamicAccess: { file: string; line: number; detail: string }[];
  sideEffectSignals: string[];
  nondeterminismSignals: string[];
  excludedCapturedCount: number;
  contractHash: string;
}

export interface ShimFile {
  path: string;
  content: string;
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

export interface Counterexample {
  id: string;
  trialId: string;
  origin: string;
  round: number;
  symbol: string;
  case: unknown;
  inputExpr: string;
  expected: unknown;
  actual: unknown;
  kind: string;
  diffSummary: string;
  status: "OPEN" | "FIXED";
  fixedInCandidate?: number;
  shrunkFromExpr?: string;
  shrinkSteps?: number;
  evidenceIds: string[];
  foundAt: string;
}

export interface GateCheck {
  id: string;
  name: string;
  status: "PASS" | "FAIL" | "SKIPPED" | "ERROR" | "PENDING";
  message?: string;
  metrics?: Record<string, number | string | boolean>;
  details?: unknown;
  evidenceIds: string[];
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

export interface MutationSurvivor {
  id: string;
  file: string;
  line: number;
  operator?: string;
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

export interface GateReport {
  verdict: "PASS" | "FAIL";
  checks: GateCheck[];
  metrics: GateMetrics;
  failureCode?: string;
  mutationReport?: MutationReport;
  generatedAt: string;
}

export interface Signature {
  algorithm: string;
  publicKey: string;
  signature: string;
}

export interface ProofBundle {
  schemaVersion: string;
  proofId: string;
  trialId: string;
  outcome: TrialOutcome;
  repo: { fullName: string; commitSha: string };
  target: { name: string; version: string; integrity?: string; license?: string };
  runtime: { node: string; packageManager: string; platform: string; toolVersions: Record<string, string> };
  contractHash: string;
  corpora: { publicHash: string; heldoutHash: string; capturedCases: number; breakerInputsEvaluated: number; heldoutCases: number };
  candidate: { entry: string; files: { path: string; sha256: string; loc: number }[]; model: string; rationale: string };
  agents: { builderModel: string; breakerModel: string; promptBundleHash: string; tokens: number; costUsd: number };
  loop: {
    repairRounds: number;
    breakerRounds: number;
    counterexamplesFound: number;
    counterexamplesFixed: number;
    breakerInputsEvaluated: number;
    generatorCasesEvaluated: number;
    regressionCases: number;
    heldoutCasesEvaluated: number;
    wallClockMs: number;
    tokens: number;
    costUsd: number;
  };
  gate: GateReport;
  knownGaps: string[];
  counterexamples: Counterexample[];
  evidence: { headHash: string; count: number };
  replayCommand: string;
  createdAt: string;
  signature?: Signature;
}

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

export interface TrialEvent {
  seq: number;
  trialId: string;
  type: string;
  timestamp: string;
  phase?: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface ChangeEntry {
  path: string;
  change: "added" | "modified" | "deleted";
  contentBase64?: string;
}

export interface ChangesArtifact {
  baseBranch: string;
  branch: string;
  commitMessage: string;
  title: string;
  changes: ChangeEntry[];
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

export interface AgentStats {
  builderModel: string;
  breakerModel: string;
  promptBundleHash: string;
  calls: { agent: string; model: string; promptHash: string; tokensIn?: number; tokensOut?: number; costUsd?: number; durationMs: number; attempt: number; ok: boolean; error?: string; schemaVersion?: string }[];
  tokens: number;
  costUsd: number;
}

export interface PolicyConfig {
  version: number;
  scope: { ecosystems: string[]; languages: string[]; maxUsedExports: number; requireBaselineTests: boolean; allowImpurePackages: boolean };
  eligibility: { allow: string[]; deny: string[]; minBaselineTests: number };
  budgets: Budgets;
  verification: { mutationScoreThreshold: number; similarityThreshold: number; strictErrorMessages: boolean };
  approval: { requireHuman: boolean; autoMerge: boolean };
  shipping: { branchPrefix: string; includeProofInRepo: boolean; addPermanentTests: boolean };
  commands: { test?: string; typecheck?: string; build?: string };
  models: { provider?: string; builder?: string; breaker?: string; baseUrl?: string; apiKeyEnv?: string };
}

export interface IntegrationResult {
  chainOk: boolean;
  chainCount: number;
  chainHead: string;
  chainError?: string;
  signatureOk: boolean;
  signatureError?: string;
  proofArtifactHashOk: boolean;
  artifactsChecked: number;
  artifactsOk: boolean;
  artifactProblems: string[];
  contractHashOk: boolean;
  corpusHashOk: boolean;
  candidateHashOk: boolean;
  gateBindingOk: boolean;
  counterexamplesClosed: boolean;
  outcomeBindingOk: boolean;
}

export interface TrialView {
  source: "store" | "fixture";
  dir?: string;
  trial: Trial;
  proof: ProofBundle | null;
  gate: GateReport | null;
  contract: ContractSpec | null;
  candidate: Candidate | null;
  counterexamples: Counterexample[];
  mutation: MutationReport | null;
  loopStats: LoopStats | null;
  agentStats: AgentStats | null;
  policy: PolicyConfig | null;
  changes: ChangesArtifact | null;
  patchText: string;
  prBody: string;
  prPlan: { title: string; body: string; branch: string; baseBranch: string } | null;
  evidence: EvidenceRecord[];
  events: TrialEvent[];
  fixtureMeta: Record<string, unknown> | null;
  integrity: IntegrationResult;
  artifactFiles: { name: string; bytes: number }[];
}

export interface EligibleCandidateLite {
  name: string;
  version: string;
  dependencyType: string;
  eligibility: "ELIGIBLE" | "REFUSED";
  reasons: { code: string; message: string }[];
  usedExports: { name: string; kind: string; importStyles: string[]; callsites: number }[];
  callsites: number;
  usageSites: { file: string; line: number; column: number; importStyle: string; importedSymbols: string[]; dynamic: boolean; detail?: string }[];
  dynamicAccess: { file: string; line: number; detail: string }[];
  sideEffectSignals: string[];
  value: { packagesRemoved: number; transitiveRemoved: number; installScriptsRemoved: number; installBytesDelta: number };
  riskSignals: string[];
  confidence: string;
  score: number;
  rankingReasons: string[];
  estimatedSurface: string;
  license?: string;
}

export interface ScanLite {
  repo: { path: string; fullName: string; commitSha: string; packageManager: string; defaultBranch?: string };
  scannedAt: string;
  directPackages: number;
  totalPackages: number;
  eligible: number;
  refused: number;
  installScriptPackages: string[];
  candidates: EligibleCandidateLite[];
}

export interface RepoView {
  id: string;
  source: "store" | "fixture";
  name: string;
  path: string;
  fullName: string;
  commitSha: string;
  packageManager: string;
  defaultBranch?: string;
  addedAt?: string;
  scan: ScanLite | null;
  trials: TrialView[];
}

export interface TrialSummary {
  id: string;
  source: "store" | "fixture";
  target: string;
  version: string;
  repo: string;
  state: TrialState;
  outcomeCode?: string;
  outcomeReason?: string;
  createdAt: string;
  updatedAt: string;
  gateVerdict?: string;
  proofId?: string;
  prProvider?: string;
  prUrl?: string;
}
