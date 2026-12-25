import { parse as yamlParse, stringify as yamlStringify } from "yaml";

export interface ManifestEditResult {
  content: string;
  removed: boolean;
  removedFrom: string[];
}

/** Remove a direct dependency from package.json (all dependency sections). */
export function removeDependencyFromManifest(raw: string, target: string): ManifestEditResult {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { content: raw, removed: false, removedFrom: [] };
  }
  const removedFrom: string[] = [];
  for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const map = manifest[section] as Record<string, string> | undefined;
    if (map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, target)) {
      delete map[target];
      removedFrom.push(section);
    }
  }
  const content = JSON.stringify(manifest, null, 2) + "\n";
  return { content, removed: removedFrom.length > 0, removedFrom };
}

interface LockNode {
  key: string;
  name: string;
  version: string;
  dependencies: string[];
  hasInstallScript: boolean;
}

function lastSegmentName(key: string): string {
  const idx = key.lastIndexOf("node_modules/");
  return idx >= 0 ? key.slice(idx + "node_modules/".length) : key;
}

function resolveInGraph(nodes: Map<string, LockNode>, fromKey: string, depName: string): string | null {
  let base = fromKey;
  for (;;) {
    const candidate = base ? `${base}/node_modules/${depName}` : `node_modules/${depName}`;
    if (nodes.has(candidate)) return candidate;
    if (!base) return null;
    const idx = base.lastIndexOf("/node_modules/");
    if (idx >= 0) base = base.slice(0, idx);
    else base = "";
  }
}

function closure(nodes: Map<string, LockNode>, start: string[], skipKey?: string): Set<string> {
  const seen = new Set<string>();
  const queue = [...start];
  while (queue.length) {
    const key = queue.shift()!;
    if (seen.has(key) || key === skipKey) continue;
    const node = nodes.get(key);
    if (!node) continue;
    seen.add(key);
    for (const dep of node.dependencies) {
      const next = resolveInGraph(nodes, key, dep);
      if (next && !seen.has(next) && next !== skipKey) queue.push(next);
    }
  }
  return seen;
}

export interface LockEditResult {
  format: "npm" | "pnpm" | "yarn" | "none";
  content: string;
  removedKeys: string[];
  transitiveRemoved: number;
  installScriptsRemoved: number;
  packagesRemoved: number;
}

/**
 * Remove the target package and its exclusively-owned transitive dependencies
 * from package-lock.json (v2/v3 format).
 */
export function editNpmLock(raw: string, target: string): LockEditResult {
  let lock: {
    packages?: Record<string, { version?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; hasInstallScript?: boolean }>;
    dependencies?: Record<string, unknown>;
  };
  try {
    lock = JSON.parse(raw);
  } catch {
    return { format: "npm", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };
  }
  if (!lock.packages) {
    // Lockfile v1: minimal support — remove the top-level entry only.
    if (lock.dependencies && lock.dependencies[target]) {
      delete lock.dependencies[target];
      return { format: "npm", content: JSON.stringify(lock, null, 2) + "\n", removedKeys: [target], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 1 };
    }
    return { format: "npm", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };
  }

  const nodes = new Map<string, LockNode>();
  for (const [key, p] of Object.entries(lock.packages)) {
    if (!key) continue;
    const deps = [...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {})];
    nodes.set(key, {
      key,
      name: lastSegmentName(key),
      version: p.version ?? "0.0.0",
      dependencies: [...new Set(deps)],
      hasInstallScript: Boolean(p.hasInstallScript),
    });
  }

  const root = lock.packages[""];
  const rootSections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

  // Root edges excluding the target.
  const rootKeysWithoutTarget: string[] = [];
  for (const section of rootSections) {
    const map = (root as Record<string, unknown> | undefined)?.[section] as Record<string, string> | undefined;
    if (!map) continue;
    for (const name of Object.keys(map)) {
      if (name === target) continue;
      const key = resolveInGraph(nodes, "", name);
      if (key) rootKeysWithoutTarget.push(key);
    }
  }
  const targetKey = resolveInGraph(nodes, "", target) ?? nodes.has(`node_modules/${target}`) ? resolveInGraph(nodes, "", target) ?? `node_modules/${target}` : null;
  if (!targetKey || !nodes.has(targetKey)) {
    return { format: "npm", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };
  }

  const reachableOthers = closure(nodes, rootKeysWithoutTarget);
  const targetClosure = closure(nodes, [targetKey]);
  const exclusive = [...targetClosure].filter((k) => k !== targetKey && !reachableOthers.has(k));
  const removeKeys = [targetKey, ...exclusive];

  for (const key of removeKeys) delete lock.packages[key];
  for (const section of rootSections) {
    const map = (root as Record<string, unknown> | undefined)?.[section] as Record<string, string> | undefined;
    if (map && Object.prototype.hasOwnProperty.call(map, target)) delete map[target];
  }
  // Legacy v2 top-level dependencies section (if present) mirrors packages.
  if (lock.dependencies) {
    for (const key of removeKeys) {
      const name = lastSegmentName(key);
      if (lock.dependencies[name]) delete lock.dependencies[name];
    }
  }

  let installScripts = 0;
  for (const key of removeKeys) if (nodes.get(key)?.hasInstallScript) installScripts++;

  return {
    format: "npm",
    content: JSON.stringify(lock, null, 2) + "\n",
    removedKeys: removeKeys,
    transitiveRemoved: exclusive.length,
    installScriptsRemoved: installScripts,
    packagesRemoved: 1,
  };
}

function splitPnpmKey(key: string): { name: string; version: string } {
  const at = key.lastIndexOf("@");
  if (at <= 0) return { name: key, version: "0.0.0" };
  return { name: key.slice(0, at), version: key.slice(at + 1) };
}

/** Remove the target and exclusively-owned transitives from pnpm-lock.yaml (v6/v9). */
export function editPnpmLock(raw: string, target: string): LockEditResult {
  let lock: Record<string, any>;
  try {
    lock = yamlParse(raw) as Record<string, any>;
  } catch {
    return { format: "pnpm", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };
  }
  if (!lock || typeof lock !== "object") {
    return { format: "pnpm", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };
  }
  const snapshots: Record<string, { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }> = lock.snapshots ?? {};
  const packages: Record<string, { hasInstallScript?: boolean; requiresBuild?: boolean }> = lock.packages ?? {};
  const keySet = new Set<string>([...Object.keys(snapshots), ...Object.keys(packages)]);
  if (keySet.size === 0) return { format: "pnpm", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };

  const importer = (lock.importers && (lock.importers["."] ?? lock.importers[""])) || {};
  const directEntries: { name: string; key: string; section: string }[] = [];
  const rootKeysWithoutTarget: string[] = [];
  let targetKey: string | null = null;
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const map = importer[section] as Record<string, { specifier?: string; version?: string } | string> | undefined;
    if (!map) continue;
    for (const [name, val] of Object.entries(map)) {
      const version = typeof val === "string" ? val : val.version ?? "";
      const key = `${name}@${version}`;
      const resolved = keySet.has(key) ? key : [...keySet].find((k) => splitPnpmKey(k).name === name) ?? null;
      if (!resolved) continue;
      if (name === target) targetKey = resolved;
      else rootKeysWithoutTarget.push(resolved);
    }
  }
  if (!targetKey) return { format: "pnpm", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };

  const depsOf = (key: string): string[] => {
    const snap = snapshots[key] ?? {};
    const out: string[] = [];
    for (const m of [snap.dependencies, snap.optionalDependencies]) {
      if (m) for (const [n, v] of Object.entries(m)) out.push(keySet.has(`${n}@${v}`) ? `${n}@${v}` : `${n}@${v}`);
    }
    return out;
  };
  const bfs = (starts: string[], skip: string): Set<string> => {
    const seen = new Set<string>();
    const q = [...starts];
    while (q.length) {
      const k = q.shift()!;
      if (seen.has(k) || k === skip || !keySet.has(k)) continue;
      seen.add(k);
      for (const d of depsOf(k)) if (!seen.has(d) && d !== skip) q.push(d);
    }
    return seen;
  };
  const others = bfs(rootKeysWithoutTarget, targetKey);
  const targetReach = bfs([targetKey], "");
  const exclusive = [...targetReach].filter((k) => k !== targetKey && !others.has(k));
  const removeKeys = [targetKey, ...exclusive];

  for (const k of removeKeys) {
    delete snapshots[k];
    delete packages[k];
  }
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const map = importer[section];
    if (map && typeof map === "object" && target in map) delete map[target];
  }
  let installScripts = 0;
  for (const k of removeKeys) if (packages[k]?.hasInstallScript || packages[k]?.requiresBuild) installScripts++;

  return {
    format: "pnpm",
    content: yamlStringify(lock),
    removedKeys: removeKeys,
    transitiveRemoved: exclusive.length,
    installScriptsRemoved: installScripts,
    packagesRemoved: 1,
  };
}

interface YarnBlock {
  header: string;
  names: string[];
  body: string;
  version?: string;
  dependencies: string[];
}

function parseYarnLock(raw: string): YarnBlock[] {
  const blocks: YarnBlock[] = [];
  const chunks = raw.split(/\r?\n\r?\n+/);
  for (const chunk of chunks) {
    const lines = chunk.split(/\r?\n/);
    const header = lines[0];
    if (!header || header.startsWith("#") || !header.trim().endsWith(":")) continue;
    const selectors = header
      .trim()
      .slice(0, -1)
      .split(",")
      .map((s) => s.trim().replace(/^"|"$/g, ""));
    const names = selectors.map((s) => {
      const at = s.lastIndexOf("@");
      return at > 0 ? s.slice(0, at) : s;
    });
    let version: string | undefined;
    const dependencies: string[] = [];
    let inDeps = false;
    for (const line of lines.slice(1)) {
      const vm = /^\s+version\s+"?([^"]+)"?/.exec(line);
      if (vm) version = vm[1];
      if (/^\s{2}(dependencies|optionalDependencies):/.test(line)) {
        inDeps = true;
        continue;
      }
      if (inDeps) {
        const dm = /^\s{4}"?(@?[^@\s"]+)@?[^"]*"?\s+"?[^"]*"?\s*$/.exec(line);
        if (dm) {
          dependencies.push(dm[1]);
          continue;
        }
        if (/^\s{0,3}\S/.test(line)) inDeps = false;
      }
    }
    blocks.push({ header: header.trim(), names, body: chunk, version, dependencies });
  }
  return blocks;
}

/** Best-effort pruning of yarn.lock v1 blocks for the target and its exclusive subtree. */
export function editYarnLock(raw: string, target: string, manifestDeps: Record<string, Record<string, string>>): LockEditResult {
  const blocks = parseYarnLock(raw);
  if (blocks.length === 0) return { format: "yarn", content: raw, removedKeys: [], transitiveRemoved: 0, installScriptsRemoved: 0, packagesRemoved: 0 };

  const byName = new Map<string, YarnBlock[]>();
  for (const b of blocks) for (const n of b.names) {
    if (!byName.has(n)) byName.set(n, []);
    byName.get(n)!.push(b);
  }

  const rootNames: string[] = [];
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const name of Object.keys(manifestDeps[section] ?? {})) if (name !== target) rootNames.push(name);
  }
  const reach = (starts: string[], skipTarget: boolean): Set<YarnBlock> => {
    const seen = new Set<YarnBlock>();
    const visitedNames = new Set<string>();
    const q = [...starts];
    while (q.length) {
      const name = q.shift()!;
      if (visitedNames.has(name)) continue;
      visitedNames.add(name);
      if (skipTarget && name === target) continue;
      for (const b of byName.get(name) ?? []) {
        if (seen.has(b)) continue;
        seen.add(b);
        for (const d of b.dependencies) if (!visitedNames.has(d)) q.push(d);
      }
    }
    return seen;
  };
  const others = reach(rootNames, true);
  const targetReach = reach([target], false);
  const exclusive = [...targetReach].filter((b) => !others.has(b));
  const remove = new Set(exclusive);
  const keptBlocks = blocks.filter((b) => !remove.has(b));
  const installScripts = exclusive.filter((b) => /hasInstallScript|install\s+"/.test(b.body)).length;

  return {
    format: "yarn",
    content: keptBlocks.map((b) => b.body.trimEnd()).join("\n\n") + "\n",
    removedKeys: exclusive.flatMap((b) => b.names),
    transitiveRemoved: Math.max(0, exclusive.filter((b) => !b.names.includes(target)).length),
    installScriptsRemoved: installScripts,
    packagesRemoved: remove.size > 0 ? 1 : 0,
  };
}
