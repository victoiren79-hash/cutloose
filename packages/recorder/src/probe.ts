import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runProcess } from "@cutloose/sandbox";

export interface PackageProbe {
  target: string;
  mainFile: string;
  packageRoot: string;
  version: string;
  moduleType: "esm" | "cjs" | "dual";
  hasDefault: boolean;
  callable: boolean;
  defaultType: string;
  namedFunctions: string[];
  error?: string;
}

const PROBE_SCRIPT = fileURLToPath(new URL("../runtime/probe.mjs", import.meta.url));

function nearestPackageJson(startFile: string): { dir: string; manifest: Record<string, unknown> } | null {
  let dir = dirname(startFile);
  for (let i = 0; i < 8; i++) {
    const p = join(dir, "package.json");
    if (existsSync(p)) {
      try {
        return { dir, manifest: JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown> };
      } catch {
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function pickExportTarget(exp: unknown): string | null {
  if (typeof exp === "string") return exp;
  if (exp && typeof exp === "object") {
    const o = exp as Record<string, unknown>;
    return pickExportTarget(o.import) ?? pickExportTarget(o.node) ?? pickExportTarget(o.default) ?? pickExportTarget(o.require) ?? null;
  }
  return null;
}

/** Resolve the installed main file for a target package. */
export function resolvePackageMain(workspaceDir: string, target: string): { mainFile: string; packageRoot: string } | null {
  const pkgDir = join(workspaceDir, "node_modules", target);
  if (!existsSync(join(pkgDir, "package.json"))) return null;
  let realPkgDir = pkgDir;
  try {
    realPkgDir = realpathSync(pkgDir);
  } catch {
    /* keep logical path */
  }
  let manifest: Record<string, unknown> = {};
  try {
    manifest = JSON.parse(readFileSync(join(realPkgDir, "package.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }

  // 1) Node resolution from the workspace (handles exports maps for require condition).
  try {
    const req = createRequire(join(workspaceDir, "package.json"));
    const resolved = req.resolve(target);
    return { mainFile: resolved, packageRoot: nearestPackageJson(resolved)?.dir ?? realPkgDir };
  } catch {
    /* ESM-only exports maps can fail require.resolve; fall through */
  }

  // 2) Manual resolution through exports/main/module.
  const candidates: string[] = [];
  const exp = manifest.exports as Record<string, unknown> | string | undefined;
  if (exp && typeof exp === "object") {
    const root = ("." in (exp as Record<string, unknown>) ? (exp as Record<string, unknown>)["."] : exp) as unknown;
    const t = pickExportTarget(root);
    if (t) candidates.push(t);
  } else if (typeof exp === "string") candidates.push(exp);
  if (typeof manifest.module === "string") candidates.push(manifest.module as string);
  if (typeof manifest.main === "string") candidates.push(manifest.main as string);
  candidates.push("index.js", "index.mjs", "index.cjs");
  for (const c of candidates) {
    const base = join(realPkgDir, c);
    for (const attempt of [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, join(base, "index.js")]) {
      if (existsSync(attempt)) return { mainFile: resolve(attempt), packageRoot: realPkgDir };
    }
  }
  return null;
}

/** Execute the probe in a child process (sanitized env, timeout). */
export async function probePackage(workspaceDir: string, target: string): Promise<PackageProbe> {
  const resolved = resolvePackageMain(workspaceDir, target);
  if (!resolved) throw new Error(`package "${target}" is not installed in ${workspaceDir}/node_modules`);
  const manifestInfo = nearestPackageJson(resolved.mainFile);
  const manifest = manifestInfo?.manifest ?? {};
  const pkgJson = join(resolved.packageRoot, "package.json");
  let pkgManifest: Record<string, unknown> = manifest;
  try {
    pkgManifest = JSON.parse(readFileSync(pkgJson, "utf8")) as Record<string, unknown>;
  } catch {
    /* use nearest */
  }

  const run = await runProcess({
    cwd: resolved.packageRoot,
    command: process.execPath,
    argv: [PROBE_SCRIPT, resolved.mainFile],
    env: { NODE_OPTIONS: "" },
    timeoutMs: 20_000,
    maxOutputBytes: 1_000_000,
  });
  let probe: { hasDefault?: boolean; callable?: boolean; named?: string[]; defaultType?: string; error?: string } = {};
  for (const line of run.stdout.split(/\r?\n/)) {
    const idx = line.indexOf("@@PROBE@@");
    if (idx >= 0) {
      try {
        probe = JSON.parse(line.slice(idx + "@@PROBE@@".length));
      } catch {
        /* ignore */
      }
    }
  }

  const type = pkgManifest.type === "module" ? "esm" : "cjs";
  const exp = pkgManifest.exports as Record<string, unknown> | undefined;
  let moduleType: PackageProbe["moduleType"] = type;
  if (exp && typeof exp === "object") {
    const root = ("." in exp ? exp["."] : exp) as Record<string, unknown> | undefined;
    if (root && typeof root === "object" && "import" in root && "require" in root) moduleType = "dual";
  }

  return {
    target,
    mainFile: resolved.mainFile,
    packageRoot: resolved.packageRoot,
    version: typeof pkgManifest.version === "string" ? pkgManifest.version : "0.0.0",
    moduleType,
    hasDefault: probe.hasDefault ?? false,
    callable: probe.callable ?? false,
    defaultType: probe.defaultType ?? "unknown",
    namedFunctions: probe.named ?? [],
    ...(probe.error || run.timedOut ? { error: probe.error ?? "probe timed out" } : {}),
  };
}
