import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { parse as yamlParse } from "yaml";
import type { PackageManager } from "@cutloose/core";

export interface Manifest {
  name?: string;
  version?: string;
  type?: string;
  main?: string;
  module?: string;
  license?: string;
  private?: boolean;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  deprecated?: string | boolean;
  gypfile?: boolean;
  bin?: string | Record<string, string>;
  workspaces?: unknown;
  engines?: Record<string, string>;
}

export interface RepoMeta {
  path: string;
  fullName: string;
  commitSha: string;
  packageManager: PackageManager;
  defaultBranch?: string;
  remoteUrl?: string;
  isGit: boolean;
}

export function readJson<T = unknown>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function readManifest(repoPath: string): Manifest | null {
  return readJson<Manifest>(join(repoPath, "package.json"));
}

export function detectPackageManager(repoPath: string): PackageManager {
  if (existsSync(join(repoPath, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(repoPath, "yarn.lock"))) return "yarn";
  return "npm";
}

function git(repoPath: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", repoPath, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function parseFullName(remoteUrl: string | null, fallbackPath: string): string {
  if (remoteUrl) {
    const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(remoteUrl.trim());
    if (m) return `${m[1]}/${m[2]}`;
  }
  return fallbackPath.replace(/\\/g, "/").split("/").filter(Boolean).slice(-2).join("/") || "local/repo";
}

export function inspectRepo(repoPath: string): RepoMeta {
  const abs = resolve(repoPath);
  const commitSha = git(abs, ["rev-parse", "HEAD"]);
  const remoteUrl = git(abs, ["remote", "get-url", "origin"]);
  const branch = git(abs, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]) ?? git(abs, ["branch", "--show-current"]);
  const isGit = commitSha !== null;
  // A project nested inside a larger git checkout (e.g. examples/demo-repo in a monorepo):
  // its own package name identifies it better than the enclosing repository's remote.
  const prefix = git(abs, ["rev-parse", "--show-prefix"]);
  const nested = Boolean(prefix && prefix.length > 0);
  let pkgName: string | null = null;
  if (nested) {
    const manifest = readManifest(abs);
    pkgName = manifest?.name ?? null;
  }
  return {
    path: abs,
    fullName: nested && pkgName ? pkgName : parseFullName(remoteUrl, abs),
    commitSha: commitSha ?? "uncommitted",
    packageManager: detectPackageManager(abs),
    defaultBranch: branch?.replace(/^origin\//, "") ?? undefined,
    remoteUrl: remoteUrl ?? undefined,
    isGit,
  };
}

// ---------------------------------------------------------------------------
// Dependency graph
// ---------------------------------------------------------------------------

export interface GraphNode {
  /** Lockfile-style path key (e.g. "node_modules/a/node_modules/b") or package name for node_modules fallback. */
  key: string;
  name: string;
  version: string;
  dependencies: string[];
  hasInstallScript: boolean;
  integrity?: string;
  license?: string;
  dev?: boolean;
}

export interface DepGraph {
  source: "npm-lock" | "node_modules" | "pnpm-lock" | "yarn-lock" | "none";
  nodes: Map<string, GraphNode>;
  rootDeps: Map<string, string>; // dep name -> direct type
  directTypes: Map<string, "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies">;
  /** Resolve a dependency name from a node key (Node resolution semantics). */
  resolve(fromKey: string, depName: string): string | null;
  /** All nodes reachable from a set of starting keys (inclusive). */
  closure(startKeys: string[]): Set<string>;
}

function lastSegmentName(key: string): string {
  const idx = key.lastIndexOf("node_modules/");
  return idx >= 0 ? key.slice(idx + "node_modules/".length) : key;
}

class NpmGraph implements DepGraph {
  source = "npm-lock" as const;
  nodes: Map<string, GraphNode>;
  rootDeps = new Map<string, string>();
  directTypes = new Map<string, "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies">();

  constructor(nodes: Map<string, GraphNode>, directTypes: Map<string, "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies">) {
    this.nodes = nodes;
    this.directTypes = directTypes;
    for (const [name, type] of directTypes) this.rootDeps.set(name, type);
  }

  resolve(fromKey: string, depName: string): string | null {
    let base = fromKey;
    for (;;) {
      const candidate = base ? `${base}/node_modules/${depName}` : `node_modules/${depName}`;
      if (this.nodes.has(candidate)) return candidate;
      if (!base) return null;
      const idx = base.lastIndexOf("/node_modules/");
      if (idx >= 0) base = base.slice(0, idx);
      else if (base.startsWith("node_modules/")) base = "";
      else base = "";
    }
  }

  closure(startKeys: string[]): Set<string> {
    const seen = new Set<string>();
    const queue = [...startKeys];
    while (queue.length) {
      const key = queue.shift()!;
      if (seen.has(key)) continue;
      const node = this.nodes.get(key);
      if (!node) continue;
      seen.add(key);
      for (const dep of node.dependencies) {
        const next = this.resolve(key, dep);
        if (next && !seen.has(next)) queue.push(next);
      }
    }
    return seen;
  }
}

interface NpmLockPackage {
  name?: string;
  link?: boolean;
  version?: string;
  resolved?: string;
  integrity?: string;
  dev?: boolean;
  optional?: boolean;
  license?: string;
  hasInstallScript?: boolean;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

export function readNpmLock(repoPath: string): DepGraph | null {
  const lockPath = join(repoPath, "package-lock.json");
  if (!existsSync(lockPath)) return null;
  const lock = readJson<{ lockfileVersion?: number; packages?: Record<string, NpmLockPackage>; dependencies?: Record<string, unknown> }>(lockPath);
  if (!lock || !lock.packages) return null;

  const root = lock.packages[""] ?? {};
  const directTypes = new Map<string, "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies">();
  for (const type of ["peerDependencies", "optionalDependencies", "devDependencies", "dependencies"] as const) {
    const map = (root as Record<string, unknown>)[type] as Record<string, string> | undefined;
    if (map) for (const name of Object.keys(map)) directTypes.set(name, type);
  }

  const nodes = new Map<string, GraphNode>();
  for (const [key, p] of Object.entries(lock.packages)) {
    if (!key || p.link) continue;
    const name = p.name ?? (key.includes("node_modules/") ? lastSegmentName(key) : key);
    const deps = [...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {})];
    nodes.set(key, {
      key,
      name,
      version: p.version ?? "0.0.0",
      dependencies: [...new Set(deps)],
      hasInstallScript: Boolean(p.hasInstallScript),
      integrity: p.integrity,
      license: p.license,
      dev: p.dev,
    });
  }
  return new NpmGraph(nodes, directTypes);
}

interface PnpmSnapshot {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function splitPnpmKey(key: string): { name: string; version: string } {
  // "ms@2.1.3" or "@scope/pkg@1.0.0(peer@2)"
  const at = key.lastIndexOf("@");
  if (at <= 0) return { name: key, version: "0.0.0" };
  return { name: key.slice(0, at), version: key.slice(at + 1) };
}

export function readPnpmLock(repoPath: string): DepGraph | null {
  const lockPath = join(repoPath, "pnpm-lock.yaml");
  if (!existsSync(lockPath)) return null;
  let lock: any;
  try {
    lock = yamlParse(readFileSync(lockPath, "utf8"));
  } catch {
    return null;
  }
  if (!lock || typeof lock !== "object") return null;

  const nodes = new Map<string, GraphNode>();
  const directTypes = new Map<string, "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies">();

  const importer = (lock.importers && (lock.importers["."] ?? lock.importers[""])) || {};
  for (const type of ["peerDependencies", "optionalDependencies", "devDependencies", "dependencies"] as const) {
    const map = importer[type];
    if (map && typeof map === "object") {
      for (const name of Object.keys(map)) directTypes.set(name, type);
    }
  }

  const snapshots: Record<string, PnpmSnapshot> = lock.snapshots ?? {};
  const packagesMeta: Record<string, any> = lock.packages ?? {};
  const dependencyKeys = Object.keys(snapshots).length ? Object.keys(snapshots) : Object.keys(packagesMeta);

  for (const key of dependencyKeys) {
    const { name, version } = splitPnpmKey(key);
    const snap = snapshots[key] ?? packagesMeta[key] ?? {};
    const deps: string[] = [];
    for (const depMap of [snap.dependencies, snap.optionalDependencies]) {
      if (depMap && typeof depMap === "object") {
        for (const [dName, dVer] of Object.entries(depMap)) deps.push(`${dName}@${dVer}`);
      }
    }
    const meta = packagesMeta[key] ?? {};
    nodes.set(key, {
      key,
      name,
      version,
      dependencies: deps,
      hasInstallScript: Boolean(meta.hasInstallScript || meta.requiresBuild),
      integrity: meta.resolution?.integrity,
      license: meta.license,
    });
  }

  const graph = new NpmGraph(nodes, directTypes);
  graph.source = "pnpm-lock" as never;
  // Resolution for pnpm keys: dependencies are full "name@version" keys already.
  graph.resolve = (fromKey: string, depName: string): string | null => {
    if (nodes.has(depName)) return depName;
    const node = nodes.get(fromKey);
    if (node) {
      for (const d of node.dependencies) {
        if (splitPnpmKey(d).name === depName) return nodes.has(d) ? d : null;
      }
    }
    for (const key of nodes.keys()) {
      if (splitPnpmKey(key).name === depName) return key;
    }
    return null;
  };
  return graph;
}

/** Universal fallback: walk node_modules package.json files (no lockfile needed). */
export function readNodeModulesGraph(repoPath: string): DepGraph | null {
  const nm = join(repoPath, "node_modules");
  if (!existsSync(nm)) return null;
  const nodes = new Map<string, GraphNode>();
  const maxNodes = 6000;

  function walk(dir: string, prefix: string, depth: number): void {
    if (nodes.size >= maxNodes || depth > 6) return;
    let entries: string[];
    try {
      entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => e.name);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      if (entry.startsWith("@")) {
        const scopeDir = join(dir, entry);
        let scoped: string[] = [];
        try {
          scoped = readdirSync(scopeDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
        } catch {
          continue;
        }
        for (const sub of scoped) inspectPackage(join(scopeDir, sub), `${prefix}${entry}/${sub}`, depth);
      } else {
        inspectPackage(join(dir, entry), `${prefix}${entry}`, depth);
      }
    }
  }

  function inspectPackage(pkgDir: string, key: string, depth: number): void {
    const manifest = readJson<Manifest>(join(pkgDir, "package.json"));
    if (!manifest || !manifest.name) return;
    const scripts = manifest.scripts ?? {};
    const deps = [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})];
    nodes.set(key, {
      key,
      name: manifest.name,
      version: manifest.version ?? "0.0.0",
      dependencies: [...new Set(deps)],
      hasInstallScript: Boolean(scripts.preinstall || scripts.install || scripts.postinstall),
      license: typeof manifest.license === "string" ? manifest.license : undefined,
    });
    const nested = join(pkgDir, "node_modules");
    if (existsSync(nested)) walk(nested, `${key}/node_modules/`, depth + 1);
  }

  walk(nm, "node_modules/", 0);
  if (nodes.size === 0) return null;

  const manifest = readManifest(repoPath) ?? {};
  const directTypes = new Map<string, "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies">();
  for (const type of ["peerDependencies", "optionalDependencies", "devDependencies", "dependencies"] as const) {
    const map = (manifest as Record<string, unknown>)[type] as Record<string, string> | undefined;
    if (map) for (const name of Object.keys(map)) directTypes.set(name, type);
  }
  return new NpmGraph(nodes, directTypes);
}

export function readDepGraph(repoPath: string): DepGraph {
  const lock = readNpmLock(repoPath);
  if (lock) return lock;
  const pnpm = readPnpmLock(repoPath);
  if (pnpm) return pnpm;
  const nm = readNodeModulesGraph(repoPath);
  if (nm) return nm;
  return new NpmGraph(new Map(), new Map());
}

/** Resolve the graph key for a direct dependency. */
export function directKey(graph: DepGraph, name: string): string | null {
  const candidates = [...graph.nodes.keys()].filter((k) => graph.nodes.get(k)!.name === name);
  if (!candidates.length) return null;
  return graph.resolve("", name) ?? candidates.find((k) => k === `node_modules/${name}`) ?? candidates[0];
}

/** Directory size in bytes (bounded walk). */
export function dirSize(dir: string, cap = 2000): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length && seen < cap) {
    const cur = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      seen++;
      const p = join(cur, e.name);
      try {
        if (e.isDirectory()) stack.push(p);
        else if (e.isFile()) total += statSync(p).size;
      } catch {
        /* ignore */
      }
    }
  }
  return total;
}

/** Locate the installed package directory for a direct dependency (Node resolution). */
export function findInstalledPackage(repoPath: string, name: string): string | null {
  const nm = join(repoPath, "node_modules", name);
  if (existsSync(join(nm, "package.json"))) return nm;
  return null;
}

/** List source files in the repository (bounded). */
export function listRepoSourceFiles(repoPath: string, opts: { maxFiles?: number; maxBytes?: number } = {}): string[] {
  const maxFiles = opts.maxFiles ?? 4000;
  const maxBytes = opts.maxBytes ?? 800_000;
  const skipDirs = new Set([
    "node_modules",
    ".git",
    "dist",
    "build",
    "coverage",
    "out",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    ".cutloose",
    ".cutloose-watch",
    ".vscode",
    ".idea",
    "vendor",
  ]);
  const exts = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
  const files: string[] = [];
  const stack = [repoPath];
  while (stack.length && files.length < maxFiles) {
    const cur = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (files.length >= maxFiles) break;
      const p = join(cur, e.name);
      if (e.isDirectory()) {
        if (skipDirs.has(e.name)) continue;
        stack.push(p);
      } else if (e.isFile() && exts.test(e.name)) {
        try {
          if (statSync(p).size > maxBytes) continue;
        } catch {
          continue;
        }
        files.push(p);
      }
    }
  }
  return files.map((f) => relative(repoPath, f).split(sep).join("/"));
}

export function isTestFile(relPath: string): boolean {
  return /(^|\/)(__tests__|tests?|spec)\//.test(relPath) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(relPath);
}
