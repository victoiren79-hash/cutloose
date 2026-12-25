import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  AgentStats,
  Candidate,
  ChangesArtifact,
  ContractSpec,
  Counterexample,
  EvidenceRecord,
  GateReport,
  LoopStats,
  MutationReport,
  PolicyConfig,
  PrInfo,
  ProofBundle,
  RepoView,
  ScanLite,
  Trial,
  TrialEvent,
  TrialSummary,
  TrialView,
} from "./types";
import { checkBundleIntegrity } from "./crypto";

const CWD = process.cwd();

function findUp(rel: string): string | null {
  const candidates = [CWD, resolve(CWD, ".."), resolve(CWD, "../.."), resolve(CWD, "../../..")];
  for (const c of candidates) {
    if (existsSync(join(c, rel))) return c;
  }
  return null;
}

export const REPO_ROOT = findUp("evals/fixtures") ?? findUp("examples/demo-repo") ?? CWD;
export const FIXTURES_ROOT = join(REPO_ROOT, "evals", "fixtures");
export const DEMO_REPO_PATH = join(REPO_ROOT, "examples", "demo-repo");
export const DEMO_REPO_ID = "demo-pulse-deploy";

export function storeRoot(): string {
  if (process.env.CUTLOOSE_STORE_DIR) return resolve(process.env.CUTLOOSE_STORE_DIR);
  const candidates = [join(CWD, ".cutloose", "store"), join(REPO_ROOT, ".cutloose", "store"), resolve(CWD, "../..", ".cutloose", "store")];
  for (const c of candidates) if (existsSync(c)) return c;
  return join(REPO_ROOT, ".cutloose", "store");
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJson<T>(file: string): T | null {
  const text = readText(file);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function parseLines<T>(text: string | null): T[] {
  if (!text) return [];
  const out: T[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* skip malformed line */
    }
  }
  return out;
}

interface RawBundle {
  source: "store" | "fixture";
  dir: string;
  trial: Trial;
  artifacts: Record<string, Buffer>;
  evidence: EvidenceRecord[];
  events: TrialEvent[];
  fixtureMeta: Record<string, unknown> | null;
  artifactFiles: { name: string; bytes: number }[];
}

function loadBundleAt(dir: string, source: "store" | "fixture"): RawBundle | null {
  const trial = readJson<Trial>(join(dir, "trial.json"));
  if (!trial) return null;
  const artifacts: Record<string, Buffer> = {};
  const artifactFiles: { name: string; bytes: number }[] = [];
  const artDir = join(dir, "artifacts");
  if (existsSync(artDir)) {
    for (const name of readdirSync(artDir).sort()) {
      const full = join(artDir, name);
      try {
        if (!statSync(full).isFile()) continue;
        const buf = readFileSync(full);
        artifacts[name] = buf;
        artifactFiles.push({ name, bytes: buf.length });
      } catch {
        /* skip */
      }
    }
  }
  const evidence = parseLines<EvidenceRecord>(readText(join(dir, "evidence.jsonl")));
  const events = parseLines<TrialEvent>(readText(join(dir, "events.jsonl")));
  const fixtureMeta = readJson<Record<string, unknown>>(join(dir, "fixture.json"));
  return { source, dir, trial, artifacts, evidence, events, fixtureMeta, artifactFiles };
}

function fixtureDirs(): { name: string; dir: string }[] {
  if (!existsSync(FIXTURES_ROOT)) return [];
  const out: { name: string; dir: string }[] = [];
  for (const name of readdirSync(FIXTURES_ROOT).sort()) {
    const dir = join(FIXTURES_ROOT, name);
    try {
      if (statSync(dir).isDirectory() && existsSync(join(dir, "trial.json"))) out.push({ name, dir });
    } catch {
      /* skip */
    }
  }
  return out;
}

function storeTrialDirs(): { id: string; dir: string }[] {
  const root = storeRoot();
  const trialsDir = join(root, "trials");
  if (!existsSync(trialsDir)) return [];
  const out: { id: string; dir: string }[] = [];
  for (const id of readdirSync(trialsDir)) {
    const dir = join(trialsDir, id);
    if (existsSync(join(dir, "trial.json"))) out.push({ id, dir });
  }
  return out;
}

function j<T>(artifacts: Record<string, Buffer>, name: string): T | null {
  const buf = artifacts[name];
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString("utf8")) as T;
  } catch {
    return null;
  }
}

function str(artifacts: Record<string, Buffer>, name: string): string {
  const buf = artifacts[name];
  return buf ? buf.toString("utf8") : "";
}

function toTrialView(raw: RawBundle): TrialView {
  const { trial, artifacts } = raw;
  const proof = j<ProofBundle>(artifacts, "proof.json");
  const gate = j<GateReport>(artifacts, "gate-report.json");
  const contract = j<ContractSpec>(artifacts, "contract.json");
  const candidate = j<Candidate>(artifacts, "candidate.json");
  const counterexamples = j<Counterexample[]>(artifacts, "counterexamples.json") ?? [];
  const mutation = j<MutationReport>(artifacts, "mutation-report.json") ?? gate?.mutationReport ?? null;
  const loopStats = j<LoopStats>(artifacts, "loop-stats.json");
  const agentStats = j<AgentStats>(artifacts, "agent-stats.json");
  const policy = j<PolicyConfig>(artifacts, "policy.json");
  const changes = j<ChangesArtifact>(artifacts, "changes.json");
  const prPlan = j<{ title: string; body: string; branch: string; baseBranch: string }>(artifacts, "pr-plan.json");
  const publicCases = j<unknown[]>(artifacts, "public-cases.json");
  const heldout = j<{ cases: unknown[] }>(artifacts, "heldout.json");
  const integrity = checkBundleIntegrity({
    trial,
    proof,
    gate,
    evidence: raw.evidence,
    artifacts,
    contract: contract as unknown as Record<string, unknown> | null,
    publicCases,
    heldout,
    candidate: candidate ? { entry: candidate.entry, files: candidate.files } : null,
    counterexamples: j<Counterexample[]>(artifacts, "counterexamples.json"),
  });
  return {
    source: raw.source,
    dir: raw.dir,
    trial,
    proof,
    gate,
    contract,
    candidate,
    counterexamples,
    mutation,
    loopStats,
    agentStats,
    policy,
    changes,
    patchText: str(artifacts, "changes.patch"),
    prBody: str(artifacts, "pr-body.md"),
    prPlan,
    evidence: raw.evidence,
    events: raw.events,
    fixtureMeta: raw.fixtureMeta,
    integrity,
    artifactFiles: raw.artifactFiles,
  };
}

export type WorkspaceMode = "live" | "demo";

function sortTrials(views: TrialView[]): TrialView[] {
  return views.sort((a, b) => (a.trial.createdAt < b.trial.createdAt ? 1 : a.trial.createdAt > b.trial.createdAt ? -1 : a.trial.id.localeCompare(b.trial.id)));
}

/**
 * Trials for the active workspace mode:
 *   - live (default): only trials in the local store — no demo data.
 *   - demo: only the committed fixture trials — safe to explore without a checkout.
 * Direct lookups (getTrialView, proof pages) still find either source by id.
 */
export function listTrialViews(mode: WorkspaceMode = "live"): TrialView[] {
  const views: TrialView[] = [];
  if (mode === "demo") {
    for (const { dir } of fixtureDirs()) {
      const raw = loadBundleAt(dir, "fixture");
      if (raw) views.push(toTrialView(raw));
    }
  } else {
    for (const { dir } of storeTrialDirs()) {
      const raw = loadBundleAt(dir, "store");
      if (raw) views.push(toTrialView(raw));
    }
  }
  return sortTrials(views);
}

/** Every trial across the local store and committed fixtures, newest first (lookups only). */
export function listAllTrialViews(): TrialView[] {
  const storeIds = new Set<string>();
  const views: TrialView[] = [];
  for (const { dir } of storeTrialDirs()) {
    const raw = loadBundleAt(dir, "store");
    if (raw) {
      storeIds.add(raw.trial.id);
      views.push(toTrialView(raw));
    }
  }
  for (const { dir } of fixtureDirs()) {
    const raw = loadBundleAt(dir, "fixture");
    if (raw && !storeIds.has(raw.trial.id)) views.push(toTrialView(raw));
  }
  return sortTrials(views);
}

export function summarizeTrial(v: TrialView): TrialSummary {
  return {
    id: v.trial.id,
    source: v.source,
    target: v.trial.target.name,
    version: v.trial.target.version,
    repo: v.trial.repo.fullName,
    state: v.trial.state,
    ...(v.trial.outcomeCode ? { outcomeCode: v.trial.outcomeCode } : {}),
    ...(v.trial.outcomeReason ? { outcomeReason: v.trial.outcomeReason } : {}),
    createdAt: v.trial.createdAt,
    updatedAt: v.trial.updatedAt,
    ...(v.gate?.verdict ? { gateVerdict: v.gate.verdict } : {}),
    ...(v.trial.proofId ? { proofId: v.trial.proofId } : {}),
    ...(v.trial.pr ? { prProvider: v.trial.pr.provider, ...(v.trial.pr.url ? { prUrl: v.trial.pr.url } : {}) } : {}),
  };
}

export function getTrialView(trialId: string): TrialView | null {
  const storeDir = join(storeRoot(), "trials", trialId);
  if (existsSync(join(storeDir, "trial.json"))) {
    const raw = loadBundleAt(storeDir, "store");
    if (raw) return toTrialView(raw);
  }
  for (const { dir } of fixtureDirs()) {
    const trial = readJson<Trial>(join(dir, "trial.json"));
    if (trial?.id === trialId) {
      const raw = loadBundleAt(dir, "fixture");
      if (raw) return toTrialView(raw);
    }
  }
  return null;
}

export function getTrialViewByProofId(proofId: string): TrialView | null {
  return listAllTrialViews().find((v) => v.proof?.proofId === proofId || v.trial.proofId === proofId || v.trial.id === proofId) ?? null;
}

function loadDemoScan(): ScanLite | null {
  const raw = readJson<ScanLite>(join(FIXTURES_ROOT, "demo-scan.json"));
  if (!raw) return null;
  // The committed scan was produced on a developer machine; present stable
  // repository-relative paths in the UI and keep candidate fields untouched.
  const candidates = raw.candidates.map((c) => {
    const { mainFile: _mainFile, ...rest } = c as typeof c & { mainFile?: string };
    return rest;
  });
  return { ...raw, repo: { ...raw.repo, path: "examples/demo-repo" }, candidates };
}

interface StoreRepoEntry {
  id: string;
  path: string;
  fullName: string;
  addedAt: string;
}

function listStoreRepos(): { entry: StoreRepoEntry; scan: ScanLite | null }[] {
  const entries = readJson<StoreRepoEntry[]>(join(storeRoot(), "repos.json")) ?? [];
  return entries.map((entry) => ({ entry, scan: readJson<ScanLite>(join(storeRoot(), "repos", entry.id, "scan.json")) }));
}

function buildDemoRepoView(trials: TrialView[]): RepoView {
  const scan = loadDemoScan();
  return {
    id: DEMO_REPO_ID,
    source: "fixture",
    name: "pulse-deploy",
    path: DEMO_REPO_PATH,
    fullName: scan?.repo.fullName ?? "pulse-deploy",
    commitSha: scan?.repo.commitSha ?? "uncommitted",
    packageManager: scan?.repo.packageManager ?? "npm",
    defaultBranch: scan?.repo.defaultBranch ?? "main",
    scan,
    trials: trials.filter((t) => t.source === "fixture" && t.trial.repo.fullName === "pulse-deploy"),
  };
}

function buildStoreRepoViews(trials: TrialView[]): RepoView[] {
  return listStoreRepos().map(({ entry, scan }) => ({
    id: entry.id,
    source: "store",
    name: entry.fullName,
    path: entry.path,
    fullName: entry.fullName,
    commitSha: scan?.repo.commitSha ?? "uncommitted",
    packageManager: scan?.repo.packageManager ?? "npm",
    ...(scan?.repo.defaultBranch ? { defaultBranch: scan.repo.defaultBranch } : {}),
    addedAt: entry.addedAt,
    scan,
    trials: trials.filter((t) => t.source === "store" && (t.trial.repo.fullName === entry.fullName || resolve(t.trial.repo.path) === resolve(entry.path))),
  }));
}

/**
 * Repositories for the active workspace mode:
 *   - live: only repositories connected into the local store (no fixture/demo repo).
 *   - demo: only the committed fixture-backed demo repository.
 */
export function listRepoViews(mode: WorkspaceMode = "live"): RepoView[] {
  if (mode === "demo") return [buildDemoRepoView(listTrialViews("demo"))];
  return buildStoreRepoViews(listTrialViews("live"));
}

export function getRepoView(repoId: string): RepoView | null {
  const storeRepos = buildStoreRepoViews(listTrialViews("live"));
  const found = storeRepos.find((r) => r.id === repoId);
  if (found) return found;
  if (repoId === "demo" || repoId === "pulse-deploy" || repoId === DEMO_REPO_ID) {
    return buildDemoRepoView(listTrialViews("demo"));
  }
  return null;
}

export interface RuntimeInfo {
  storeRoot: string;
  storeTrialCount: number;
  fixtureNames: string[];
  usingFixtures: boolean;
  repoRoot: string;
  demoRepoPresent: boolean;
  demoHasDeps: boolean;
  hasGithubToken: boolean;
  modelProviderEnv: string[];
  nodeVersion: string;
  /** True when served as the read-only hosted showcase (CUTLOOSE_HOSTED=1). */
  hosted: boolean;
}

const PROVIDER_ENV_NAMES = ["CUTLOOSE_MODEL_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "OLLAMA_BASE_URL", "CUTLOOSE_MODEL_BASE_URL"];

export function getRuntimeInfo(): RuntimeInfo {
  const storeTrials = storeTrialDirs().length;
  const fixtures = fixtureDirs().map((f) => f.name);
  return {
    storeRoot: storeRoot(),
    storeTrialCount: storeTrials,
    fixtureNames: fixtures,
    usingFixtures: storeTrials === 0,
    repoRoot: REPO_ROOT,
    demoRepoPresent: existsSync(join(DEMO_REPO_PATH, "package.json")),
    demoHasDeps: existsSync(join(DEMO_REPO_PATH, "node_modules", "vitest")),
    hasGithubToken: Boolean(process.env.GITHUB_TOKEN || process.env.GH_TOKEN),
    modelProviderEnv: PROVIDER_ENV_NAMES.filter((n) => Boolean(process.env[n])),
    nodeVersion: process.version,
    hosted: process.env.CUTLOOSE_HOSTED === "1",
  };
}

/** True for the pre-connected demo repo (fixture id or a store repo pointing at examples/demo-repo). */
export function isDemoRepo(repoPath: string): boolean {
  try {
    return resolve(repoPath) === resolve(DEMO_REPO_PATH);
  } catch {
    return false;
  }
}

export interface PolicyPageData {
  policy: PolicyConfig | null;
  rawYaml: string | null;
  policyHash: string | null;
  sourceNote: string;
}

export function getPolicyPageData(): PolicyPageData {
  const ms = fixtureDirs().find((f) => f.name.startsWith("trial-ms"));
  let policy: PolicyConfig | null = null;
  let policyHash: string | null = null;
  if (ms) {
    const raw = loadBundleAt(ms.dir, "fixture");
    if (raw) {
      policy = j<PolicyConfig>(raw.artifacts, "policy.json");
      const trial = raw.trial;
      policyHash = trial.policySnapshotHash ?? null;
    }
  }
  const rawYaml = readText(join(DEMO_REPO_PATH, ".cutloose.yml"));
  return {
    policy,
    rawYaml,
    policyHash,
    sourceNote: "Effective policy from examples/demo-repo/.cutloose.yml (snapshot recorded in the committed proof fixture).",
  };
}

export function readArtifact(trialId: string, name: string): Buffer | null {
  const view = getTrialView(trialId);
  if (!view?.dir) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
  try {
    return readFileSync(join(view.dir, "artifacts", name));
  } catch {
    return null;
  }
}

export function isFixtureTrial(trialId: string): boolean {
  return getTrialView(trialId)?.source === "fixture";
}
