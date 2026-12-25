import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { readJson, type Manifest } from "./repo.js";

export type ExportKindHint = "function" | "constant" | "class" | "object" | "unknown";

export interface PackageInspection {
  name: string;
  version: string;
  dir: string;
  mainFile: string | null;
  sourceFiles: string[];
  sourceLoc: number;
  sourceBytes: number;
  hasNativeAddon: boolean;
  hasInstallScript: boolean;
  installScripts: string[];
  license: string | null;
  dependencies: string[];
  peerDependencies: string[];
  deprecated: boolean;
  hasBin: boolean;
  sideEffectSignals: string[];
  nondeterminismSignals: string[];
  kindHints: Record<string, ExportKindHint>;
}

const FORBIDDEN_MODULES = new Set([
  "fs",
  "node:fs",
  "fs/promises",
  "node:fs/promises",
  "net",
  "node:net",
  "tls",
  "node:tls",
  "http",
  "node:http",
  "https",
  "node:https",
  "http2",
  "node:http2",
  "dns",
  "node:dns",
  "dgram",
  "node:dgram",
  "child_process",
  "node:child_process",
  "worker_threads",
  "node:worker_threads",
  "cluster",
  "node:cluster",
  "vm",
  "node:vm",
  "module",
  "node:module",
  "timers",
  "node:timers",
  "os",
  "node:os",
  "readline",
  "node:readline",
  "inspector",
  "node:inspector",
  "async_hooks",
  "node:async_hooks",
  "perf_hooks",
  "node:perf_hooks",
  "process",
  "node:process",
]);

const ENV_MODULES = new Set(["crypto", "node:crypto", "util", "node:util"]);

function moduleSignal(mod: string): "side" | "nondeterminism" | null {
  if (FORBIDDEN_MODULES.has(mod)) return "side";
  if (ENV_MODULES.has(mod)) return "nondeterminism";
  return null;
}

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(ts|mts|cts)$/.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function propertyChain(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const base = propertyChain(node.expression);
    return base ? `${base}.${node.name.text}` : null;
  }
  return null;
}

function collectPackageFiles(pkgDir: string, cap = 150): string[] {
  const skip = new Set(["node_modules", ".git", "test", "tests", "__tests__", "spec", "benchmark", "benchmarks", "examples", "example", "docs", "doc", ".github", "coverage"]);
  const exts = /\.(js|mjs|cjs|ts|tsx|jsx)$/i;
  const out: string[] = [];
  const stack = [pkgDir];
  while (stack.length && out.length < cap) {
    const cur = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (out.length >= cap) break;
      const p = join(cur, e.name);
      if (e.isDirectory()) {
        if (skip.has(e.name)) continue;
        stack.push(p);
      } else if (e.isFile() && exts.test(e.name) && !e.name.endsWith(".d.ts")) {
        try {
          if (statSync(p).size > 400_000) continue;
        } catch {
          continue;
        }
        out.push(p);
      }
    }
  }
  return out.sort();
}

function countLoc(text: string): number {
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) continue;
    n++;
  }
  return n;
}

interface PurityScan {
  side: Set<string>;
  nondet: Set<string>;
  kindHints: Record<string, ExportKindHint>;
}

function scanSource(filePath: string, rel: string, text: string): PurityScan {
  const side = new Set<string>();
  const nondet = new Set<string>();
  const kindHints: Record<string, ExportKindHint> = {};

  let sf: ts.SourceFile;
  try {
    sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, scriptKind(rel));
  } catch {
    return { side, nondet, kindHints };
  }

  const addImport = (mod: string): void => {
    const sig = moduleSignal(mod);
    if (sig === "side") side.add(`imports ${mod.replace(/^node:/, "")}`);
    else if (sig === "nondeterminism") nondet.add(`imports ${mod.replace(/^node:/, "")}`);
  };

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) addImport(node.moduleSpecifier.text);
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) addImport(node.moduleSpecifier.text);

    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        if (name === "require") {
          const arg = node.arguments[0];
          if (arg && ts.isStringLiteral(arg)) addImport(arg.text);
        }
        if (name === "fetch" || name === "setTimeout" || name === "setInterval" || name === "setImmediate") side.add(`calls ${name}`);
        if (name === "eval") side.add("dynamic code eval");
      }
      const chain = propertyChain(node.expression);
      if (chain === "Date.now" || chain === "performance.now") nondet.add(chain);
      if (chain === "Math.random") nondet.add("Math.random");
      if (chain === "process.cwd" || chain === "process.argv" || chain === "process.exit" || chain === "process.kill" || chain === "process.chdir") {
        side.add(`calls ${chain}`);
      }
      if (chain === "process.nextTick" || chain === "process.env") side.add("uses process");
    }

    if (ts.isNewExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        if (name === "Function") side.add("dynamic code Function");
        if (name === "Date" && (!node.arguments || node.arguments.length === 0)) nondet.add("new Date()");
        if (name === "WebSocket" || name === "XMLHttpRequest") side.add(`uses ${name}`);
      }
    }

    if (ts.isPropertyAccessExpression(node)) {
      const chain = propertyChain(node);
      if (chain) {
        if (chain === "process.env" || chain.startsWith("process.env.")) side.add("reads process.env");
        if (chain === "process.cwd" || chain === "process.argv" || chain === "process.platform") side.add(`reads ${chain}`);
        if (chain.startsWith("globalThis.") && node.parent && ts.isBinaryExpression(node.parent) && isAssignOp(node.parent.operatorToken)) {
          side.add("global mutation");
        }
        if (chain === "Date.now" || chain === "Math.random") {
          const parent = node.parent;
          if (!(ts.isCallExpression(parent) && parent.expression === node)) nondet.add(chain);
        }
      }
    }

    if (ts.isBinaryExpression(node) && isAssignOp(node.operatorToken)) {
      const chain = propertyChain(node.left);
      if (chain && (chain === "globalThis" || chain.startsWith("globalThis.") || chain === "global" || chain.startsWith("global."))) {
        side.add("global mutation");
      }
    }

    if (ts.isIdentifier(node)) {
      if (node.text === "globalThis" || node.text === "global") {
        const parent = node.parent;
        if (ts.isBinaryExpression(parent) && parent.left === node && isAssignOp(parent.operatorToken)) side.add("global mutation");
      }
      if (node.text === "setTimeout" || node.text === "setInterval" || node.text === "setImmediate") {
        const parent = node.parent;
        if (ts.isCallExpression(parent) && parent.expression === node) side.add(`calls ${node.text}`);
      }
      if (node.text === "__dirname" || node.text === "__filename") side.add("uses __dirname/__filename");
    }

    // Export shape hints (for informational symbol kinds only).
    if (ts.isFunctionDeclaration(node) && node.name) {
      if (hasExportModifier(node)) kindHints[node.name.text] = "function";
    } else if (ts.isClassDeclaration(node) && node.name && hasExportModifier(node)) {
      kindHints[node.name.text] = "class";
    } else if (ts.isVariableStatement(node) && hasExportModifier(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          kindHints[decl.name.text] = decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) ? "function" : "constant";
        }
      }
    } else if (ts.isBinaryExpression(node) && isAssignOp(node.operatorToken)) {
      const leftChain = propertyChain(node.left);
      if (leftChain && (leftChain === "module.exports" || leftChain.startsWith("module.exports."))) {
        const key = leftChain === "module.exports" ? "default" : leftChain.split(".").pop()!;
        const rhs = node.right;
        if (ts.isArrowFunction(rhs) || ts.isFunctionExpression(rhs) || ts.isIdentifier(rhs) || ts.isCallExpression(rhs)) {
          kindHints[key] = kindHints[key] ?? "function";
        } else if (ts.isObjectLiteralExpression(rhs)) kindHints[key] = "object";
        else kindHints[key] = kindHints[key] ?? "constant";
      }
    }

    ts.forEachChild(node, visit);
  }
  visit(sf);
  return { side, nondet, kindHints };
}

function isAssignOp(tok: ts.BinaryOperatorToken | ts.SyntaxKind): boolean {
  const k = typeof tok === "number" ? tok : tok.kind;
  return k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
}

function hasExportModifier(node: ts.Node): boolean {
  const mods = (node as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
  return Boolean(mods && mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function resolveMainFile(pkgDir: string, manifest: Manifest): string | null {
  const candidates: string[] = [];
  if (typeof manifest.main === "string") candidates.push(manifest.main);
  if (typeof manifest.module === "string") candidates.push(manifest.module);
  const exp = (manifest as { exports?: unknown }).exports;
  if (typeof exp === "string") candidates.push(exp);
  else if (exp && typeof exp === "object") {
    const root = (exp as Record<string, unknown>)["."] ?? exp;
    const pick = (v: unknown): string | undefined => {
      if (typeof v === "string") return v;
      if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        return pick(o.import) ?? pick(o.require) ?? pick(o.default) ?? pick(o.node) ?? undefined;
      }
      return undefined;
    };
    const picked = pick(root);
    if (picked) candidates.push(picked);
  }
  candidates.push("index.js", "index.cjs", "index.mjs");
  for (const c of candidates) {
    let p = join(pkgDir, c);
    for (const attempt of [p, `${p}.js`, `${p}.cjs`, `${p}.mjs`, join(p, "index.js")]) {
      if (existsSync(attempt) && statSync(attempt).isFile()) return relative(pkgDir, attempt).split(sep).join("/");
    }
  }
  return null;
}

export function inspectInstalledPackage(pkgDir: string): PackageInspection | null {
  const manifest = readJson<Manifest>(join(pkgDir, "package.json"));
  if (!manifest || !manifest.name) return null;
  const scripts = manifest.scripts ?? {};
  const installScripts = ["preinstall", "install", "postinstall"].filter((k) => typeof scripts[k] === "string");
  const hasNativeAddon = Boolean(manifest.gypfile) || existsSync(join(pkgDir, "binding.gyp")) || existsSync(join(pkgDir, "prebuilds"));
  const files = collectPackageFiles(pkgDir);

  const side = new Set<string>();
  const nondet = new Set<string>();
  const kindHints: Record<string, ExportKindHint> = {};
  let sourceLoc = 0;
  let sourceBytes = 0;
  const relFiles: string[] = [];
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    sourceBytes += text.length;
    sourceLoc += countLoc(text);
    relFiles.push(relative(pkgDir, f).split(sep).join("/"));
    const scan = scanSource(f, relative(pkgDir, f), text);
    for (const s of scan.side) side.add(s);
    for (const s of scan.nondet) nondet.add(s);
    for (const [k, v] of Object.entries(scan.kindHints)) kindHints[k] = kindHints[k] ?? v;
  }

  return {
    name: manifest.name,
    version: manifest.version ?? "0.0.0",
    dir: pkgDir,
    mainFile: resolveMainFile(pkgDir, manifest),
    sourceFiles: relFiles,
    sourceLoc,
    sourceBytes,
    hasNativeAddon,
    hasInstallScript: installScripts.length > 0,
    installScripts,
    license: typeof manifest.license === "string" ? manifest.license : null,
    dependencies: Object.keys(manifest.dependencies ?? {}),
    peerDependencies: Object.keys(manifest.peerDependencies ?? {}),
    deprecated: Boolean(manifest.deprecated),
    hasBin: Boolean(manifest.bin),
    sideEffectSignals: [...side].sort(),
    nondeterminismSignals: [...nondet].sort(),
    kindHints,
  };
}

/** Read raw source text of a package's collected files (for similarity checks). */
export function readPackageSources(pkgDir: string, sourceFiles: string[]): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  for (const rel of sourceFiles) {
    try {
      out.push({ path: rel, content: readFileSync(join(pkgDir, rel), "utf8") });
    } catch {
      /* skip unreadable */
    }
  }
  return out;
}
