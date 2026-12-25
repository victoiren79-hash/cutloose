import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  CutlooseError,
  nowIso,
  sha256Hex,
  sha256Ref,
  type RepoScan,
  type Trial,
  type TrialEvent,
  type TrialEventType,
} from "@cutloose/core";
import { inspectRepo } from "@cutloose/analyzer";

export interface RepoEntry {
  id: string;
  path: string;
  fullName: string;
  addedAt: string;
}

export interface TrialSummary {
  id: string;
  repo: string;
  target: string;
  version: string;
  state: Trial["state"];
  outcomeCode?: string;
  createdAt: string;
  updatedAt: string;
  prUrl?: string;
}

let tmpSeq = 0;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Atomic file replace with retries for transient Windows sharing violations
 * (antivirus/OneDrive/indexers briefly locking freshly written files).
 */
function atomicWrite(file: string, content: string | Buffer): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  writeFileSync(tmp, content);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      lastErr = e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") break;
      sleepSync(15 * (attempt + 1));
    }
  }
  // Last resort: replace contents in place so the caller still sees a complete write.
  try {
    writeFileSync(file, content);
    rmSync(tmp, { force: true });
    return;
  } catch {
    /* fall through to the original error */
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export function repoIdForPath(repoPath: string): string {
  return `repo_${sha256Hex(resolve(repoPath).toLowerCase()).slice(0, 12)}`;
}

/** File-backed store for repos, scans, trials, events and artifacts. */
export class Store {
  readonly root: string;
  private seqCache = new Map<string, number>();
  private locks = new Set<string>();

  constructor(root: string) {
    this.root = resolve(root);
    mkdirSync(this.root, { recursive: true });
  }

  /** Default store: CUTLOOSE_STORE_DIR, or <base>/.cutloose/store. */
  static default(baseDir?: string, explicit?: string): Store {
    const envDir = process.env.CUTLOOSE_STORE_DIR;
    const base = baseDir ?? process.cwd();
    const root = explicit ?? envDir ?? join(base, ".cutloose", "store");
    return new Store(root);
  }

  // ---- generic files ----
  private repoIndexPath = () => join(this.root, "repos.json");
  private repoDir = (repoId: string) => join(this.root, "repos", repoId);
  repoScanPath(repoId: string): string {
    return join(this.repoDir(repoId), "scan.json");
  }

  trialDir(trialId: string): string {
    return join(this.root, "trials", trialId);
  }
  trialPath(trialId: string): string {
    return join(this.trialDir(trialId), "trial.json");
  }
  eventsPath(trialId: string): string {
    return join(this.trialDir(trialId), "events.jsonl");
  }
  evidencePath(trialId: string): string {
    return join(this.trialDir(trialId), "evidence.jsonl");
  }
  proofPath(trialId: string): string {
    return join(this.trialDir(trialId), "proof.json");
  }
  artifactsDir(trialId: string): string {
    return join(this.trialDir(trialId), "artifacts");
  }
  artifactPath(trialId: string, name: string): string {
    if (name.includes("..") || name.includes("/") || name.includes("\\")) {
      throw new CutlooseError("INTERNAL", `invalid artifact name: ${name}`);
    }
    return join(this.artifactsDir(trialId), name);
  }

  readRawJson<T>(file: string): T | null {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch {
      return null;
    }
  }
  writeRawJson(file: string, value: unknown): void {
    mkdirSync(join(file, ".."), { recursive: true });
    atomicWrite(file, JSON.stringify(value, null, 2) + "\n");
  }

  // ---- repos ----
  listRepos(): RepoEntry[] {
    const list = this.readRawJson<RepoEntry[]>(this.repoIndexPath()) ?? [];
    return list;
  }

  addRepo(repoPath: string): RepoEntry {
    const abs = resolve(repoPath);
    if (!existsSync(join(abs, "package.json"))) {
      throw new CutlooseError("REPO_INVALID", `No package.json found in ${abs}`);
    }
    const meta = inspectRepo(abs);
    const id = repoIdForPath(abs);
    const entries = this.listRepos();
    const existing = entries.find((r) => r.id === id);
    if (existing) {
      existing.path = abs;
      existing.fullName = meta.fullName;
      this.writeRawJson(this.repoIndexPath(), entries);
      return existing;
    }
    const entry: RepoEntry = { id, path: abs, fullName: meta.fullName, addedAt: nowIso() };
    entries.push(entry);
    this.writeRawJson(this.repoIndexPath(), entries);
    return entry;
  }

  getRepo(id: string): RepoEntry | null {
    return this.listRepos().find((r) => r.id === id) ?? null;
  }

  saveScan(repoId: string, scan: RepoScan): void {
    this.writeRawJson(this.repoScanPath(repoId), scan);
  }

  getScan(repoId: string): RepoScan | null {
    return this.readRawJson<RepoScan>(this.repoScanPath(repoId));
  }

  // ---- trials ----
  private indexEntry(t: Trial): TrialSummary {
    return {
      id: t.id,
      repo: t.repo.fullName,
      target: t.target.name,
      version: t.target.version,
      state: t.state,
      ...(t.outcomeCode ? { outcomeCode: t.outcomeCode } : {}),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      ...(t.pr?.url ? { prUrl: t.pr.url } : {}),
    };
  }

  private updateIndex(trial: Trial): void {
    const file = join(this.root, "trial-index.json");
    const list = this.readRawJson<TrialSummary[]>(file) ?? [];
    const entry = this.indexEntry(trial);
    const idx = list.findIndex((x) => x.id === trial.id);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    this.writeRawJson(file, list);
  }

  createTrial(trial: Trial): void {
    mkdirSync(this.artifactsDir(trial.id), { recursive: true });
    this.writeRawJson(this.trialPath(trial.id), trial);
    this.updateIndex(trial);
  }

  saveTrial(trial: Trial): void {
    trial.updatedAt = nowIso();
    mkdirSync(this.trialDir(trial.id), { recursive: true });
    this.writeRawJson(this.trialPath(trial.id), trial);
    this.updateIndex(trial);
  }

  getTrial(id: string): Trial | null {
    return this.readRawJson<Trial>(this.trialPath(id));
  }

  listTrialSummaries(): TrialSummary[] {
    const list = this.readRawJson<TrialSummary[]>(join(this.root, "trial-index.json")) ?? [];
    return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  listTrials(): Trial[] {
    return this.listTrialSummaries()
      .map((s) => this.getTrial(s.id))
      .filter((t): t is Trial => t !== null);
  }

  // ---- events ----
  appendEvent(
    trialId: string,
    ev: { type: TrialEventType; phase?: string; message?: string; data?: Record<string, unknown>; timestamp?: string },
  ): TrialEvent {
    mkdirSync(this.trialDir(trialId), { recursive: true });
    const file = this.eventsPath(trialId);
    let seq = this.seqCache.get(trialId);
    if (seq === undefined) {
      seq = 0;
      if (existsSync(file)) {
        try {
          const lines = readFileSync(file, "utf8").trim().split(/\r?\n/).filter(Boolean);
          const last = lines[lines.length - 1];
          if (last) seq = (JSON.parse(last) as TrialEvent).seq ?? lines.length;
        } catch {
          seq = 0;
        }
      }
    }
    const event: TrialEvent = {
      seq: seq + 1,
      trialId,
      type: ev.type,
      timestamp: ev.timestamp ?? nowIso(),
      ...(ev.phase ? { phase: ev.phase } : {}),
      ...(ev.message ? { message: ev.message } : {}),
      ...(ev.data ? { data: ev.data } : {}),
    };
    this.seqCache.set(trialId, event.seq);
    appendFileSync(file, JSON.stringify(event) + "\n", "utf8");
    return event;
  }

  readEvents(trialId: string, sinceSeq = 0): TrialEvent[] {
    const file = this.eventsPath(trialId);
    if (!existsSync(file)) return [];
    const out: TrialEvent[] = [];
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as TrialEvent;
        if (ev.seq > sinceSeq) out.push(ev);
      } catch {
        /* skip malformed line */
      }
    }
    return out;
  }

  // ---- artifacts ----
  writeArtifact(trial: Trial, name: string, content: string | Buffer): string {
    const p = this.artifactPath(trial.id, name);
    mkdirSync(this.artifactsDir(trial.id), { recursive: true });
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    atomicWrite(p, buf);
    const ref = sha256Ref(buf);
    trial.artifacts[name] = ref;
    return ref;
  }

  writeArtifactJson(trial: Trial, name: string, value: unknown): string {
    return this.writeArtifact(trial, name, JSON.stringify(value, null, 2) + "\n");
  }

  readArtifact(trialId: string, name: string): Buffer | null {
    try {
      return readFileSync(this.artifactPath(trialId, name));
    } catch {
      return null;
    }
  }

  readArtifactJson<T = unknown>(trialId: string, name: string): T | null {
    const buf = this.readArtifact(trialId, name);
    if (!buf) return null;
    try {
      return JSON.parse(buf.toString("utf8")) as T;
    } catch {
      return null;
    }
  }

  listArtifacts(trialId: string): { name: string; bytes: number; sha256: string }[] {
    const dir = this.artifactsDir(trialId);
    if (!existsSync(dir)) return [];
    const out: { name: string; bytes: number; sha256: string }[] = [];
    for (const name of readdirSync(dir)) {
      // include nested artifacts (mutation reports, etc.) via simple walk
      const full = join(dir, name);
      try {
        const st = statSync(full);
        if (st.isFile()) out.push({ name, bytes: st.size, sha256: sha256Ref(readFileSync(full)) });
      } catch {
        /* skip */
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---- cancellation ----
  requestCancel(trialId: string): void {
    mkdirSync(this.trialDir(trialId), { recursive: true });
    writeFileSync(join(this.trialDir(trialId), "cancel"), nowIso(), "utf8");
  }
  isCancelled(trialId: string): boolean {
    return existsSync(join(this.trialDir(trialId), "cancel"));
  }
  clearCancel(trialId: string): void {
    const p = join(this.trialDir(trialId), "cancel");
    if (existsSync(p)) rmSync(p, { force: true });
  }

  // ---- advisory lock ----
  acquireLock(trialId: string): boolean {
    if (this.locks.has(trialId)) return false;
    const lockFile = join(this.trialDir(trialId), ".lock");
    if (existsSync(lockFile)) {
      try {
        const info = JSON.parse(readFileSync(lockFile, "utf8")) as { pid?: number; at?: number };
        const age = Date.now() - (info.at ?? 0);
        let alive = false;
        if (info.pid) {
          try {
            process.kill(info.pid, 0);
            alive = true;
          } catch {
            alive = false;
          }
        }
        if (alive && age < 30 * 60_000 && info.pid !== process.pid) return false;
      } catch {
        /* stale/corrupt lock: take over */
      }
    }
    mkdirSync(this.trialDir(trialId), { recursive: true });
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), "utf8");
    this.locks.add(trialId);
    return true;
  }

  releaseLock(trialId: string): void {
    this.locks.delete(trialId);
    const lockFile = join(this.trialDir(trialId), ".lock");
    if (existsSync(lockFile)) rmSync(lockFile, { force: true });
  }
}
