import { existsSync } from "node:fs";
import { join } from "node:path";
import { CutlooseError, nowIso, type PackageCandidate, type PolicyConfig, type RepoScan, type UsedExport } from "@cutloose/core";
import { evaluateEligibility, rankCandidate, sortCandidates } from "@cutloose/policy";
import {
  dirSize,
  directKey,
  findInstalledPackage,
  inspectRepo,
  listRepoSourceFiles,
  readDepGraph,
  readManifest,
  type DepGraph,
} from "./repo.js";
import { analyzeUsage, type PackageUsage } from "./usage.js";
import { inspectInstalledPackage } from "./package-info.js";

export interface ScanOptions {
  /** Number of baseline tests that exist (static scans use 1 if a test script is configured). */
  baselineTestCount?: number;
  /** Symbols actually observed during a Watch run (trial eligibility uses this). */
  capturedSymbols?: string[];
  /** Whether Watch captured at least one call for the target. */
  usageCaptured?: boolean;
}

function unreachableExcludingTarget(graph: DepGraph, targetKey: string): Set<string> {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const [name, type] of graph.directTypes) {
    if (type === "peerDependencies") continue;
    const key = graph.resolve("", name);
    if (key && key !== targetKey) queue.push(key);
  }
  // root keys that don't resolve via resolve("") (e.g. pnpm names)
  for (const key of graph.nodes.keys()) {
    if (key === targetKey) continue;
    const node = graph.nodes.get(key)!;
    if (graph.directTypes.has(node.name) && graph.resolve("", node.name) === null) queue.push(key);
  }
  while (queue.length) {
    const key = queue.shift()!;
    if (seen.has(key) || key === targetKey) continue;
    const node = graph.nodes.get(key);
    if (!node) continue;
    seen.add(key);
    for (const dep of node.dependencies) {
      const next = graph.resolve(key, dep);
      if (next && !seen.has(next) && next !== targetKey) queue.push(next);
    }
  }
  return seen;
}

function packagePathForKey(repoPath: string, key: string, name: string): string {
  if (key.startsWith("node_modules/") || key.includes("/node_modules/")) return join(repoPath, key);
  return join(repoPath, "node_modules", name);
}

export function scanRepo(repoPath: string, config: PolicyConfig, opts: ScanOptions = {}): RepoScan {
  const meta = inspectRepo(repoPath);
  const manifest = readManifest(repoPath);
  if (!manifest) throw new CutlooseError("REPO_INVALID", `No package.json found in ${repoPath}`);

  const graph = readDepGraph(repoPath);
  const files = listRepoSourceFiles(repoPath);
  const hasTestScript = Boolean(manifest.scripts && typeof manifest.scripts.test === "string" && !/no test specified/i.test(manifest.scripts.test));

  const directTypes = new Map<string, PackageCandidate["dependencyType"]>();
  for (const type of ["peerDependencies", "optionalDependencies", "devDependencies", "dependencies"] as const) {
    const deps = (manifest as Record<string, unknown>)[type] as Record<string, string> | undefined;
    if (deps) for (const name of Object.keys(deps)) directTypes.set(name, type);
  }
  const targetNames = new Set(directTypes.keys());
  const usageMap = analyzeUsage(repoPath, targetNames, files);

  const baselineTestCount = opts.baselineTestCount ?? (hasTestScript ? 1 : 0);

  const candidates: PackageCandidate[] = [];
  for (const [name, dependencyType] of directTypes) {
    const usage = usageMap.get(name) ?? { pkg: name, sites: [], symbols: new Map(), callsites: 0, dynamicAccess: [] };
    const candidate = analyzeOne({
      repoPath,
      meta,
      manifest,
      graph,
      usage,
      name,
      dependencyType,
      config,
      baselineTestCount,
      hasTestScript,
      options: opts,
    });
    candidates.push(candidate);
  }

  const sorted = sortCandidates(candidates);
  const installScripts = new Set<string>();
  for (const node of graph.nodes.values()) if (node.hasInstallScript) installScripts.add(node.name);

  return {
    repo: { path: meta.path, fullName: meta.fullName, commitSha: meta.commitSha, packageManager: meta.packageManager, defaultBranch: meta.defaultBranch },
    scannedAt: nowIso(),
    directPackages: directTypes.size,
    totalPackages: graph.nodes.size || directTypes.size,
    eligible: sorted.filter((c) => c.eligibility === "ELIGIBLE").length,
    refused: sorted.filter((c) => c.eligibility === "REFUSED").length,
    installScriptPackages: [...installScripts].sort(),
    candidates: sorted,
  };
}

interface AnalyzeOneArgs {
  repoPath: string;
  meta: ReturnType<typeof inspectRepo>;
  manifest: NonNullable<ReturnType<typeof readManifest>>;
  graph: DepGraph;
  usage: PackageUsage;
  name: string;
  dependencyType: PackageCandidate["dependencyType"];
  config: PolicyConfig;
  baselineTestCount: number;
  hasTestScript: boolean;
  options: ScanOptions;
}

function analyzeOne(args: AnalyzeOneArgs): PackageCandidate {
  const { repoPath, meta, graph, usage, name, dependencyType, config, baselineTestCount, options } = args;
  const pkgDir = findInstalledPackage(repoPath, name);
  const inspection = pkgDir ? inspectInstalledPackage(pkgDir) : null;
  const key = directKey(graph, name);
  const lockNode = key ? graph.nodes.get(key) : undefined;
  const version = inspection?.version ?? lockNode?.version ?? "unknown";

  // ---- usage symbols ----
  const usedExports: UsedExport[] = [];
  let dynamicAccess = [...usage.dynamicAccess];
  let callsites = 0;

  const captured = options.capturedSymbols ? new Set(options.capturedSymbols) : null;
  const symbolEntries = [...usage.symbols.entries()].filter(([sym]) => sym !== "*");
  for (const [symbol, sym] of symbolEntries) {
    if (captured && !captured.has(symbol)) {
      // Trial eligibility: only symbols actually observed in Watch count as used.
      continue;
    }
    const hint = inspection?.kindHints[symbol] ?? inspection?.kindHints["default"];
    const kind: UsedExport["kind"] = sym.callee ? "function" : (hint as UsedExport["kind"]) ?? "unknown";
    usedExports.push({
      name: symbol,
      kind,
      importStyles: [...sym.styles],
      callsites: sym.callsites,
    });
    callsites += sym.callsites;
  }
  if (captured) {
    // Watch-observed symbols that static analysis missed (e.g. CJS interop) still count.
    for (const sym of captured) {
      if (sym === "*") continue;
      if (!usedExports.some((e) => e.name === sym)) {
        usedExports.push({ name: sym, kind: "function", importStyles: ["default"], callsites: 1 });
        callsites += 1;
      }
    }
  }

  // ---- value from the dependency graph ----
  const value = { packagesRemoved: 1, transitiveRemoved: 0, installScriptsRemoved: 0, installBytesDelta: 0, packageTreeBytes: 0 };
  if (key) {
    const closure = graph.closure([key]);
    const others = unreachableExcludingTarget(graph, key);
    const exclusive = [...closure].filter((k) => k !== key && !others.has(k));
    value.transitiveRemoved = exclusive.length;
    let scripts = 0;
    let bytes = 0;
    for (const k of [key, ...exclusive]) {
      const node = graph.nodes.get(k);
      if (!node) continue;
      if (node.hasInstallScript) scripts += 1;
      bytes += dirSize(packagePathForKey(repoPath, k, node.name));
    }
    value.installScriptsRemoved = scripts;
    value.packageTreeBytes = bytes;
    value.installBytesDelta = -bytes;
    // Installed package metadata is authoritative for install scripts of the direct target.
    if (inspection?.hasInstallScript && scripts === 0) {
      value.installScriptsRemoved = 1;
    }
  } else if (inspection?.hasInstallScript) {
    value.installScriptsRemoved = 1;
  }

  const riskSignals: string[] = [];
  if (inspection?.hasInstallScript) riskSignals.push("install-script");
  if (value.transitiveRemoved > 0) riskSignals.push(`transitive-deps:${value.transitiveRemoved}`);
  if (inspection?.deprecated) riskSignals.push("deprecated");
  if (inspection && !inspection.license && !lockNode?.license) riskSignals.push("no-license");
  if (dependencyType === "devDependencies") riskSignals.push("dev-dependency");

  const usageCaptured = options.usageCaptured ?? (symbolEntries.length > 0 && callsites > 0);

  const decision = evaluateEligibility(
    {
      packageName: name,
      version,
      dependencyType,
      usedExportCount: usedExports.length,
      callsites,
      dynamicAccessCount: dynamicAccess.length,
      sideEffectSignals: inspection?.sideEffectSignals ?? [],
      nondeterminismSignals: inspection?.nondeterminismSignals ?? [],
      baselineTestCount,
      usageCaptured,
      packageSourceLoc: inspection?.sourceLoc ?? 0,
      hasNativeAddon: inspection?.hasNativeAddon ?? false,
      deprecated: inspection?.deprecated ?? false,
      valuePackagesRemoved: value.packagesRemoved,
      supportedRuntime: true,
      ecosystem: "npm",
    },
    config,
  );

  const rank = rankCandidate({
    name,
    eligible: decision.eligibility === "ELIGIBLE",
    usedExportCount: usedExports.length,
    callsites,
    transitiveRemoved: value.transitiveRemoved,
    installScriptsRemoved: value.installScriptsRemoved,
    packageTreeBytes: value.packageTreeBytes,
    packageSourceLoc: inspection?.sourceLoc ?? 0,
    riskSignals,
    deprecated: inspection?.deprecated ?? false,
    hasLicense: Boolean(inspection?.license ?? lockNode?.license),
  });

  const parts: string[] = [];
  if (usedExports.length) parts.push(`${usedExports.length} export${usedExports.length === 1 ? "" : "s"}`);
  if (inspection?.sourceLoc) parts.push(`~${inspection.sourceLoc} LOC in package`);
  if (inspection?.mainFile) parts.push(`entry ${inspection.mainFile}`);

  return {
    name,
    version,
    dependencyType,
    eligibility: decision.eligibility,
    reasons: decision.eligibility === "ELIGIBLE" ? decision.passReasons : decision.blockingReasons,
    usedExports,
    callsites,
    usageSites: usage.sites,
    dynamicAccess,
    sideEffectSignals: inspection?.sideEffectSignals ?? [],
    value,
    riskSignals,
    confidence: decision.eligibility === "ELIGIBLE" ? (usedExports.length <= 2 && callsites >= 3 ? "high" : "medium") : "low",
    score: rank.score,
    rankingReasons: rank.reasons,
    estimatedSurface: parts.join(" · ") || "no static source",
    mainFile: inspection?.mainFile ? `${pkgDir}/${inspection.mainFile}` : undefined,
    sourceFiles: inspection?.sourceFiles,
    license: inspection?.license ?? lockNode?.license,
  };
}

/** Check whether a repo has all node_modules installed for direct dependencies. */
export function hasInstalledDeps(repoPath: string): boolean {
  return existsSync(join(repoPath, "node_modules"));
}
