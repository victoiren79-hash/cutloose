import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  compareOutcomes,
  type CaseSpec,
  type CompareKind,
  type Outcome,
  type ShimFile,
} from "@cutloose/core";
import { runProcess } from "@cutloose/sandbox";

export interface OracleModuleRef {
  /** Absolute path to the JS module entry to import. */
  modulePath: string;
  /** Directory with the module's files (for require-cache reset). */
  packageRoot?: string;
  /** Install the purity guard before loading/invoking (candidate arm). */
  guard?: boolean;
}

export interface OracleOptions {
  batchSize?: number;
  /** Wall-clock cap per child batch process. */
  batchTimeoutMs?: number;
  /** Per-case timeout for async results. */
  asyncTimeoutMs?: number;
  concurrency?: number;
  strictErrorMessages?: boolean;
  /** Use Node's permission model in the runner (default true, falls back automatically). */
  usePermissionModel?: boolean;
}

export type ArmStatus = "ok" | "timeout" | "crash" | "missing-export" | "violation" | "invalid" | "load-error";

export interface ArmCaseResult {
  index: number;
  status: ArmStatus;
  outcome?: Outcome;
  violation?: string;
  message?: string;
}

export interface CaseComparison {
  index: number;
  case: CaseSpec;
  valid: boolean;
  match: boolean;
  kind: CompareKind | "missing-export" | "violation" | "timeout" | "crash" | "invalid";
  messageOnly: boolean;
  summary: string;
  expected?: Outcome;
  actual?: Outcome;
  violation?: string;
}

const RUNNER_PATH = fileURLToPath(new URL("../runtime/oracle-runner.mjs", import.meta.url));
const MARKER = "@@CL@@";

function permissionArgs(ref: OracleModuleRef): string[] {
  const allow = new Set<string>();
  allow.add(RUNNER_PATH);
  allow.add(dirname(ref.modulePath));
  allow.add(ref.modulePath);
  if (ref.packageRoot) allow.add(ref.packageRoot);
  return ["--permission", ...[...allow].map((p) => `--allow-fs-read=${p}`)];
}

interface RawLine {
  i?: number;
  outcome?: Outcome;
  violation?: string;
  missingExport?: boolean;
  timedOut?: boolean;
  materializeError?: string;
  loadError?: string;
  runnerError?: string;
  fatal?: string;
}

interface BatchOutcome {
  lines: Map<number, RawLine>;
  fatal?: string;
  timedOut: boolean;
  exitCode: number | null;
  stderr: string;
}

async function runBatch(
  ref: OracleModuleRef,
  cases: CaseSpec[],
  indices: number[],
  opts: OracleOptions,
  usePermission: boolean,
): Promise<BatchOutcome> {
  const config = {
    modulePath: ref.modulePath,
    packageRoot: ref.packageRoot,
    cases: indices.map((i) => cases[i]),
    guard: Boolean(ref.guard),
    asyncTimeoutMs: opts.asyncTimeoutMs ?? 1500,
  };
  const args = [...(usePermission ? permissionArgs(ref) : []), RUNNER_PATH];
  const res = await runProcess({
    cwd: dirname(ref.modulePath),
    command: process.execPath,
    argv: args,
    env: { NODE_OPTIONS: "" },
    timeoutMs: opts.batchTimeoutMs ?? Math.max(20_000, cases.length * 400 + 12_000),
    maxOutputBytes: 12_000_000,
    stdin: JSON.stringify(config),
  });
  const lines = new Map<number, RawLine>();
  let fatal: string | undefined;
  for (const raw of res.stdout.split("\n")) {
    const pos = raw.indexOf(MARKER);
    if (pos < 0) continue;
    try {
      const parsed = JSON.parse(raw.slice(pos + MARKER.length)) as RawLine & { i?: number };
      if (parsed.fatal !== undefined) fatal = parsed.fatal;
      else if (typeof parsed.i === "number") {
        const local = parsed.i;
        const globalIndex = indices[local];
        if (globalIndex !== undefined) lines.set(globalIndex, parsed);
      }
    } catch {
      /* ignore malformed line */
    }
  }
  return { lines, fatal, timedOut: res.timedOut, exitCode: res.exitCode, stderr: res.stderr };
}

async function pool<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const idx = next++;
      if (idx >= tasks.length) return;
      results[idx] = await tasks[idx]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
  return results;
}

function lineToResult(index: number, line: RawLine | undefined, batch: BatchOutcome): ArmCaseResult {
  if (!line) {
    return {
      index,
      status: batch.timedOut ? "timeout" : "crash",
      message: batch.timedOut ? "batch timed out" : (batch.stderr.slice(-300) || "no result produced"),
    };
  }
  if (line.outcome) return { index, status: "ok", outcome: line.outcome };
  if (line.violation) return { index, status: "violation", violation: line.violation, message: `prohibited operation: ${line.violation}` };
  if (line.missingExport) return { index, status: "missing-export", message: "export missing or not callable" };
  if (line.timedOut) return { index, status: "timeout", message: "async call timed out" };
  if (line.materializeError) return { index, status: "invalid", message: line.materializeError };
  if (line.loadError) return { index, status: "load-error", message: line.loadError };
  if (line.runnerError) return { index, status: "crash", message: line.runnerError };
  return { index, status: "crash", message: "unknown runner line" };
}

/** Run a batch of cases against one module arm. Handles crashes/timeouts by isolating cases. */
export async function runArm(ref: OracleModuleRef, cases: CaseSpec[], opts: OracleOptions = {}): Promise<ArmCaseResult[]> {
  const batchSize = opts.batchSize ?? 80;
  const concurrency = opts.concurrency ?? 3;
  const usePermission = opts.usePermissionModel ?? true;
  const results: ArmCaseResult[] = new Array(cases.length);
  const batches: number[][] = [];
  for (let i = 0; i < cases.length; i += batchSize) {
    batches.push(Array.from({ length: Math.min(batchSize, cases.length - i) }, (_, k) => i + k));
  }

  const batchOutputs = await pool(
    batches.map((indices) => async () => ({ indices, batch: await runBatch(ref, cases, indices, opts, usePermission) })),
    concurrency,
  );

  // Auto-fallback: if the permission model itself blocks module loading, rerun without it.
  const permissionBlocked =
    usePermission &&
    batchOutputs.some(
      ({ batch }) =>
        batch.fatal !== undefined &&
        /ERR_ACCESS_DENIED|access to the file or directory is not allowed|permission/i.test(batch.fatal + " " + batch.stderr),
    );

  for (const { indices, batch } of batchOutputs) {
    const missing: number[] = [];
    if (batch.fatal) {
      for (const idx of indices) {
        if (permissionBlocked) missing.push(idx);
        else results[idx] = { index: idx, status: "load-error", message: batch.fatal };
      }
    } else {
      for (const idx of indices) {
        const line = batch.lines.get(idx);
        if (!line) missing.push(idx);
        else results[idx] = lineToResult(idx, line, batch);
      }
    }
    // Isolate crashing/hanging cases individually.
    for (const idx of missing) {
      if (permissionBlocked) continue;
      const single = await runBatch(ref, cases, [idx], { ...opts, batchTimeoutMs: 6000 + (opts.asyncTimeoutMs ?? 1500) }, usePermission);
      if (single.fatal) results[idx] = { index: idx, status: "load-error", message: single.fatal };
      else results[idx] = lineToResult(idx, single.lines.get(idx), single);
    }
  }

  if (permissionBlocked) {
    return runArm(ref, cases, { ...opts, usePermissionModel: false });
  }
  return results;
}

/** Compare original and candidate arms case-by-case. */
export async function compareCaseSets(
  original: OracleModuleRef,
  candidate: OracleModuleRef,
  cases: CaseSpec[],
  opts: OracleOptions = {},
): Promise<CaseComparison[]> {
  if (cases.length === 0) return [];
  const [orig, cand] = await Promise.all([runArm(original, cases, opts), runArm({ ...candidate, guard: candidate.guard ?? true }, cases, opts)]);
  const out: CaseComparison[] = [];
  for (let i = 0; i < cases.length; i++) {
    const o = orig[i];
    const c = cand[i];
    const cse = cases[i];
    if (o.status !== "ok" || !o.outcome) {
      out.push({
        index: i,
        case: cse,
        valid: false,
        match: false,
        kind: "invalid",
        messageOnly: false,
        summary: `original arm produced no comparable outcome (${o.status}: ${o.message ?? ""})`,
      });
      continue;
    }
    if (c.status !== "ok" || !c.outcome) {
      let kind: CaseComparison["kind"] = "crash";
      if (c.status === "violation") kind = "violation";
      else if (c.status === "missing-export") kind = "missing-export";
      else if (c.status === "timeout") kind = "timeout";
      else if (c.status === "load-error" || c.status === "crash") kind = "crash";
      out.push({
        index: i,
        case: cse,
        valid: true,
        match: false,
        kind,
        messageOnly: false,
        summary: `original ${summarizeOutcome(o.outcome)}; candidate ${c.message ?? c.status}`,
        expected: o.outcome,
        violation: c.violation,
      });
      continue;
    }
    const cmp = compareOutcomes(o.outcome, c.outcome, { strictErrorMessages: opts.strictErrorMessages ?? false });
    out.push({
      index: i,
      case: cse,
      valid: true,
      match: cmp.match,
      kind: cmp.kind,
      messageOnly: cmp.messageOnly,
      summary: cmp.summary,
      expected: o.outcome,
      actual: c.outcome,
    });
  }
  return out;
}

function summarizeOutcome(o: Outcome): string {
  if (o.ok) {
    const v = o.value;
    if (v.t === "string") return `returns ${JSON.stringify(v.v)}`;
    if (v.t === "number") return `returns ${v.v}`;
    if (v.t === "undefined") return "returns undefined";
    return `returns <${v.t}>`;
  }
  if (o.error.t === "error") return `throws ${o.error.name}`;
  return `throws <${o.error.t}>`;
}

export async function compareSingle(
  original: OracleModuleRef,
  candidate: OracleModuleRef,
  c: CaseSpec,
  opts: OracleOptions = {},
): Promise<CaseComparison> {
  const [res] = await compareCaseSets(original, candidate, [c], opts);
  return res;
}

// ---------------------------------------------------------------------------
// Candidate compilation (TS -> ESM .mjs, deterministic, no model in the loop)
// ---------------------------------------------------------------------------

export interface CompiledCandidate {
  modulePath: string;
  packageRoot: string;
  entryOut: string;
  files: { sourcePath: string; outPath: string }[];
  syntaxErrors: string[];
}

function normalizeRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function outNameFor(path: string): string {
  if (path.endsWith(".cjs")) return path;
  if (path.endsWith(".json")) return path;
  return path.replace(/\.(ts|tsx|mts|cts|js|jsx|mjs)$/i, ".mjs");
}

function fixRelativeSpecifiers(code: string): string {
  const hasExt = /\.(mjs|cjs|js|json)$/i;
  return code.replace(
    /((?:from\s+|import\s*\(\s*|export\s*\*\s*from\s*)["'])(\.\.?\/[^"']+)(["'])/g,
    (match, pre: string, spec: string, post: string) => {
      if (hasExt.test(spec)) return match;
      return `${pre}${spec}.mjs${post}`;
    },
  );
}

/**
 * Compile candidate shim files to JavaScript in an isolated output directory.
 * TypeScript is transpiled with the compiler API; relative imports are normalised
 * to `.mjs` so the module loads as ESM regardless of the containing package.json.
 */
export function compileCandidateForOracle(files: ShimFile[], entry: string, outDir: string): CompiledCandidate {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const syntaxErrors: string[] = [];
  const compiled: { sourcePath: string; outPath: string; content: string }[] = [];

  for (const file of files) {
    const rel = normalizeRel(file.path);
    if (rel.startsWith("/") || rel.split("/").includes("..")) {
      syntaxErrors.push(`${file.path}: path escapes the candidate directory`);
      continue;
    }
    const outRel = outNameFor(rel);
    let content = file.content;
    if (rel.endsWith(".json")) {
      /* keep json as-is */
    } else if (rel.endsWith(".cjs")) {
      /* plain CJS, keep as-is */
    } else {
      const result = ts.transpileModule(content, {
        fileName: rel,
        reportDiagnostics: true,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          esModuleInterop: true,
          allowJs: true,
          isolatedModules: true,
          verbatimModuleSyntax: false,
          importHelpers: false,
          sourceMap: false,
          removeComments: false,
          jsx: ts.JsxEmit.Preserve,
        },
      });
      for (const d of result.diagnostics ?? []) {
        if (d.category === ts.DiagnosticCategory.Error) {
          const msg = ts.flattenDiagnosticMessageText(d.messageText, " ");
          syntaxErrors.push(`${rel}: ${msg}`);
        }
      }
      content = fixRelativeSpecifiers(result.outputText);
    }
    compiled.push({ sourcePath: rel, outPath: outRel, content });
  }

  for (const f of compiled) {
    const target = join(outDir, f.outPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.content, "utf8");
  }

  const entryRel = normalizeRel(entry);
  const entryOut = outNameFor(entryRel);
  if (!compiled.some((c) => c.outPath === entryOut)) {
    syntaxErrors.push(`entry "${entry}" is not among the candidate files`);
  }
  return {
    modulePath: resolve(outDir, entryOut),
    packageRoot: resolve(outDir),
    entryOut,
    files: compiled.map((c) => ({ sourcePath: c.sourcePath, outPath: join(outDir, c.outPath) })),
    syntaxErrors,
  };
}
