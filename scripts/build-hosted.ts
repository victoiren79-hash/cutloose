/**
 * Build the read-only hosted showcase stage for ZCode Sites.
 *
 * Produces `.zcode-site/stage/` containing:
 *   - a Next.js standalone server (compiled dashboard, trimmed runtime node_modules)
 *   - the committed fixtures + demo repository metadata (no local store, no secrets)
 *   - start.sh (Node 24, 0.0.0.0:3000, CUTLOOSE_HOSTED=1 → read-only fixture views)
 *
 * The hosted showcase is deliberately read-only: live trials, scans, approvals
 * and replay spawn real processes and require the repository checkout and
 * installed demo dependencies, so they are disabled when CUTLOOSE_HOSTED=1.
 *
 * Usage: npm run build:hosted
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const WEB = join(ROOT, "apps", "web");
const STAGE = join(ROOT, ".zcode-site", "stage");

/** Runtime modules that are only needed for Next image optimization (unused by the dashboard). */
const PRUNE_MODULES = new Set(["@img", "sharp", "@emnapi", "detect-libc"]);
/** Native-looking files must never ship in the hosted stage (built for local OS). */
const NATIVE_EXT = new Set([".node", ".exe", ".dll", ".so", ".dylib", ".pdb", ".wasm"]);

function log(msg: string): void {
  console.log(msg);
}

function fail(msg: string): never {
  console.error(`build-hosted: ${msg}`);
  process.exit(1);
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function dirSize(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const f of walkFiles(dir)) total += statSync(f).size;
  return total;
}

function main(): void {
  if (!existsSync(join(ROOT, "node_modules", "next", "dist", "bin", "next"))) {
    fail("next is not installed. Run `npm ci` at the repository root first.");
  }
  log("Building hosted showcase stage");
  log(`  source: ${ROOT}`);
  log(`  stage:  ${STAGE}`);

  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(STAGE, { recursive: true });

  // 1) Build Next.js in standalone mode.
  log("\n[1/6] next build (standalone)…");
  const build = spawnSync(process.execPath, [join(ROOT, "node_modules", "next", "dist", "bin", "next"), "build"], {
    cwd: WEB,
    env: { ...process.env, CUTLOOSE_STANDALONE: "1", NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" },
    encoding: "utf8",
    stdio: "pipe",
    timeout: 600_000,
    windowsHide: true,
  });
  if (build.status !== 0) {
    fail(`next build failed (exit ${build.status ?? "?"}):\n${(build.stdout ?? "").slice(-2000)}\n${(build.stderr ?? "").slice(-3000)}`);
  }

  const standalone = join(WEB, ".next", "standalone");
  const appOut = join(standalone, "apps", "web");
  if (!existsSync(join(appOut, "server.js"))) fail(`standalone server not found at ${join(appOut, "server.js")}`);
  if (!existsSync(join(standalone, "node_modules"))) fail("standalone node_modules not found");

  // 2) Copy the compiled server app (no TS sources, no build caches).
  log("[2/6] Copy standalone app + static assets…");
  const appDest = join(STAGE, "apps", "web");
  cpSync(appOut, appDest, {
    recursive: true,
    filter: (src) => {
      const rel = relative(appOut, src).replace(/\\/g, "/");
      if (!rel) return true;
      if (rel === "src" || rel.startsWith("src/")) return false;
      if (rel === "next.config.ts" || rel === "tsconfig.json") return false;
      if (rel === ".next/cache" || rel.startsWith(".next/cache/")) return false;
      if (rel.startsWith(".next/trace")) return false;
      return true;
    },
  });
  cpSync(join(WEB, ".next", "static"), join(appDest, ".next", "static"), { recursive: true });
  if (existsSync(join(WEB, "public"))) cpSync(join(WEB, "public"), join(appDest, "public"), { recursive: true });

  // 3) Copy runtime node_modules (pure JS subset; prune image-only/foreign modules).
  log("[3/6] Copy trimmed runtime node_modules…");
  const nmSrc = join(standalone, "node_modules");
  const nmDest = join(STAGE, "node_modules");
  cpSync(nmSrc, nmDest, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      const rel = relative(nmSrc, src).replace(/\\/g, "/");
      if (!rel) return true;
      const first = rel.split("/")[0];
      if (PRUNE_MODULES.has(first)) return false;
      return true;
    },
  });

  // 4) Copy only the committed fixtures and demo-repo metadata (never .cutloose/store or node_modules).
  log("[4/6] Copy committed fixtures + demo repo metadata…");
  cpSync(join(ROOT, "evals", "fixtures"), join(STAGE, "evals", "fixtures"), { recursive: true });
  const demoDest = join(STAGE, "examples", "demo-repo");
  mkdirSync(demoDest, { recursive: true });
  for (const f of [".cutloose.yml", "package.json", "package-lock.json"]) {
    const src = join(ROOT, "examples", "demo-repo", f);
    if (existsSync(src)) cpSync(src, join(demoDest, f));
  }

  // Minimal stage package.json (not the monorepo manifest with devDependencies).
  writeFileSync(
    join(STAGE, "package.json"),
    JSON.stringify({ name: "cutloose-hosted-stage", version: "0.1.0", private: true, type: "module", description: "Read-only hosted showcase of the Cutloose dashboard (committed fixtures)." }, null, 2) + "\n",
    "utf8",
  );

  // 5) start.sh (LF endings, foreground, 0.0.0.0:3000, hosted read-only mode).
  log("[5/6] Write start.sh…");
  const startSh = `#!/usr/bin/env bash
# ZCode Sites start script for the Cutloose hosted showcase (read-only fixtures).
set -euo pipefail
cd "$(dirname "\${BASH_SOURCE[0]}")"

export NODE_ENV=production
export PORT="\${PORT:-3000}"
export HOST=0.0.0.0 HOSTNAME=0.0.0.0
export NODE_OPTIONS="\${NODE_OPTIONS:---max-old-space-size=640}"

# Writable but temporary storage (lost when the instance is recycled).
export DATA_DIR="\${DATA_DIR:-$PWD/data}"
mkdir -p "$DATA_DIR"

# Hosted showcase: static fixture views only. Live trials, repository scans,
# approvals and replay spawn real processes and stay disabled here.
export CUTLOOSE_HOSTED=1
export CUTLOOSE_STORE_DIR="$DATA_DIR/store"

exec node apps/web/server.js
`;
  writeFileSync(join(STAGE, "start.sh"), startSh.replace(/\r\n/g, "\n"), "utf8");

  // 6) Safety checks: no native binaries, no local store, no env files, required files present.
  log("[6/6] Verify stage…");
  const problems: string[] = [];
  for (const f of walkFiles(STAGE)) {
    const rel = relative(STAGE, f).replace(/\\/g, "/");
    const ext = extname(f).toLowerCase();
    if (NATIVE_EXT.has(ext)) problems.push(`native/wasm file in stage: ${rel}`);
    if (/(^|\/)\.env(\.|$)/.test(rel)) problems.push(`env file in stage: ${rel}`);
    if (rel.includes(".cutloose/store")) problems.push(`local store leaked into stage: ${rel}`);
  }
  for (const req of ["start.sh", "apps/web/server.js", "apps/web/.next/static", "node_modules/next/package.json", "evals/fixtures/trial-ms/trial.json", "evals/fixtures/refusal-vitest/trial.json", "examples/demo-repo/package.json", "examples/demo-repo/.cutloose.yml"]) {
    if (!existsSync(join(STAGE, req))) problems.push(`missing required stage file: ${req}`);
  }
  if (!existsSync(join(STAGE, "evals", "fixtures", "demo-scan.json"))) problems.push("missing demo-scan.json");
  const demoNodeModules = join(STAGE, "examples", "demo-repo", "node_modules");
  if (existsSync(demoNodeModules)) problems.push("examples/demo-repo/node_modules must not be in the stage (it would enable live replay claims without dependencies)");
  if (problems.length > 0) fail(`stage verification failed:\n  - ${problems.join("\n  - ")}`);

  const files = walkFiles(STAGE).length;
  const bytes = dirSize(STAGE);
  log("");
  log(`Hosted stage ready: ${STAGE}`);
  log(`  files: ${files} · size: ${(bytes / (1024 * 1024)).toFixed(1)} MB`);
  log("  pages: dashboard, repos, trials, evidence, proofs, policies, settings, docs — read-only fixtures");
  log("  disabled in hosted mode: start trial, connect repo, rescan, approve, cancel, feedback, replay");
  log("");
  log("Next:");
  log("  node \"C:/Users/VIGO/.zcode/cli/plugins/cache/zcode-plugins-official/zcode-site/0.5.1/skills/site-deploy/scripts/zcode-site.mjs\" check .zcode-site/stage");
}

main();
