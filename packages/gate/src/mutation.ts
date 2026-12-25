import ts from "typescript";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  compareOutcomes,
  type CaseSpec,
  type MutationReport,
  type MutationSurvivor,
  type ShimFile,
} from "@cutloose/core";
import { compileCandidateForOracle, runArm, type OracleModuleRef } from "@cutloose/oracle";

export interface MutantEdit {
  start: number;
  end: number;
  replacement: string;
}

export interface Mutant {
  id: string;
  file: string;
  line: number;
  operator: string;
  description: string;
  before: string;
  after: string;
  edits: MutantEdit[];
}

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(ts|mts|cts)$/.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

const BINOP_SWAPS: Partial<Record<ts.SyntaxKind, { text: string; op: string }>> = {
  [ts.SyntaxKind.PlusToken]: { text: "-", op: "arithmetic" },
  [ts.SyntaxKind.MinusToken]: { text: "+", op: "arithmetic" },
  [ts.SyntaxKind.AsteriskToken]: { text: "/", op: "arithmetic" },
  [ts.SyntaxKind.SlashToken]: { text: "*", op: "arithmetic" },
  [ts.SyntaxKind.PercentToken]: { text: "*", op: "arithmetic" },
  [ts.SyntaxKind.LessThanToken]: { text: "<=", op: "comparison" },
  [ts.SyntaxKind.LessThanEqualsToken]: { text: "<", op: "comparison" },
  [ts.SyntaxKind.GreaterThanToken]: { text: ">=", op: "comparison" },
  [ts.SyntaxKind.GreaterThanEqualsToken]: { text: ">", op: "comparison" },
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: { text: "!==", op: "comparison" },
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: { text: "===", op: "comparison" },
  [ts.SyntaxKind.EqualsEqualsToken]: { text: "!=", op: "comparison" },
  [ts.SyntaxKind.ExclamationEqualsToken]: { text: "==", op: "comparison" },
  [ts.SyntaxKind.AmpersandAmpersandToken]: { text: "||", op: "logical" },
  [ts.SyntaxKind.BarBarToken]: { text: "&&", op: "logical" },
};

const CALL_SWAPS: Record<string, { text: string; op: string }> = {
  "Math.round": { text: "Math.floor", op: "math-round" },
  "Math.floor": { text: "Math.ceil", op: "math-round" },
  "Math.ceil": { text: "Math.round", op: "math-round" },
  "Math.max": { text: "Math.min", op: "math-bound" },
  "Math.min": { text: "Math.max", op: "math-bound" },
  "Math.abs": { text: "Math.trunc", op: "math-round" },
};

function chain(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const base = chain(node.expression);
    return base ? `${base}.${node.name.text}` : null;
  }
  return null;
}

/** Generate candidate mutants for one source file using span edits. */
export function generateMutantsForFile(file: string, content: string): Mutant[] {
  let sf: ts.SourceFile;
  try {
    sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKind(file));
  } catch {
    return [];
  }
  const mutants: Mutant[] = [];
  let counter = 0;
  const push = (node: ts.Node, operator: string, description: string, edits: MutantEdit[], before: string, after: string): void => {
    const line = sf.getLineAndCharacterOfPosition(Math.max(0, node.getStart(sf))).line + 1;
    mutants.push({ id: `m${++counter}`, file, line, operator, description, before, after, edits });
  };

  const isInsideImport = (node: ts.Node): boolean => {
    let cur: ts.Node | undefined = node.parent;
    while (cur) {
      if (ts.isImportDeclaration(cur) || ts.isExportDeclaration(cur) || ts.isImportEqualsDeclaration(cur)) return true;
      if (ts.isStatement(cur)) return false;
      cur = cur.parent;
    }
    return false;
  };

  function visit(node: ts.Node): void {
    if (ts.isBinaryExpression(node)) {
      const swap = BINOP_SWAPS[node.operatorToken.kind];
      if (swap) {
        const start = node.operatorToken.getStart(sf);
        const end = node.operatorToken.getEnd();
        push(node, swap.op, `binary operator ${node.operatorToken.getText(sf)} -> ${swap.text}`, [{ start, end, replacement: ` ${swap.text} ` }], node.operatorToken.getText(sf), swap.text);
      }
    }

    if (ts.isNumericLiteral(node) && !isInsideImport(node)) {
      const raw = node.getText(sf);
      const n = Number(node.text);
      if (!raw.includes("_") && !raw.startsWith("0x") && !raw.startsWith("0b") && !raw.startsWith("0o") && Number.isFinite(n)) {
        const repl = n === 0 ? "1" : n === 1 ? "0" : String(n + 1);
        push(node, "number-literal", `number literal ${raw} -> ${repl}`, [{ start: node.getStart(sf), end: node.getEnd(), replacement: repl }], raw, repl);
      }
    }

    if (ts.isStringLiteral(node) && !isInsideImport(node)) {
      const parent = node.parent;
      const isName = ts.isPropertyAssignment(parent) && parent.name === node;
      if (!isName && node.text.length <= 64) {
        const repl = node.text.length > 0 ? '""' : '"x"';
        push(node, "string-literal", `string literal ${JSON.stringify(node.text.slice(0, 24))} -> ${repl}`, [{ start: node.getStart(sf), end: node.getEnd(), replacement: repl }], JSON.stringify(node.text.slice(0, 24)), repl);
      }
    }

    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const start = node.getStart(sf);
      push(node, "negation", "remove logical negation", [{ start, end: start + 1, replacement: "" }], "!", "");
    }

    if (ts.isCallExpression(node)) {
      const c = chain(node.expression);
      if (c && CALL_SWAPS[c]) {
        const swap = CALL_SWAPS[c];
        push(node, swap.op, `${c} -> ${swap.text}`, [{ start: node.expression.getStart(sf), end: node.expression.getEnd(), replacement: swap.text }], c, swap.text);
      }
      if (c && /\.(toLowerCase|toUpperCase)$/.test(c)) {
        const repl = c.endsWith("toLowerCase") ? c.replace(/toLowerCase$/, "toUpperCase") : c.replace(/toUpperCase$/, "toLowerCase");
        push(node, "string-case", `${c} -> ${repl}`, [{ start: node.expression.getStart(sf), end: node.expression.getEnd(), replacement: repl }], c, repl);
      }
    }

    if (ts.isIfStatement(node)) {
      const cond = node.expression;
      push(node, "condition-negation", "negate if condition", [
        { start: cond.getStart(sf), end: cond.getStart(sf), replacement: "!(" },
        { start: cond.getEnd(), end: cond.getEnd(), replacement: ")" },
      ], "if (cond)", "if (!(cond))");
    }

    if (ts.isReturnStatement(node) && node.expression) {
      // Returning `undefined` in place of `undefined` is an equivalent mutant; skip it.
      const exprText = node.expression.getText(sf).trim();
      if (exprText !== "undefined" && exprText !== "void 0") {
        push(node, "return-value", "replace return value with undefined", [
          { start: node.expression.getStart(sf), end: node.expression.getEnd(), replacement: "undefined" },
        ], exprText.slice(0, 40), "undefined");
      }
    }

    ts.forEachChild(node, visit);
  }
  visit(sf);
  return mutants;
}

function applyEdits(content: string, edits: MutantEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = content;
  for (const e of sorted) out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
  return out;
}

/** Generate a bounded, operator-diverse mutant set across all shim files. */
export function generateMutants(files: ShimFile[], maxTotal = 48): Mutant[] {
  const all: Mutant[] = [];
  const perFileCap = Math.max(8, Math.ceil(maxTotal / Math.max(1, files.length)));
  for (const f of files) {
    if (f.path.endsWith(".json") || f.path.endsWith(".cjs")) continue;
    all.push(...generateMutantsForFile(f.path, f.content).slice(0, perFileCap));
  }
  // Round-robin across operator buckets so the mutant set covers many operators.
  const buckets = new Map<string, Mutant[]>();
  for (const m of all) {
    if (!buckets.has(m.operator)) buckets.set(m.operator, []);
    buckets.get(m.operator)!.push(m);
  }
  const keys = [...buckets.keys()].sort();
  const selected: Mutant[] = [];
  let added = true;
  while (selected.length < maxTotal && added) {
    added = false;
    for (const k of keys) {
      const list = buckets.get(k)!;
      if (list.length) {
        selected.push(list.shift()!);
        added = true;
        if (selected.length >= maxTotal) break;
      }
    }
  }
  // Stable ids.
  return selected.map((m, i) => ({ ...m, id: `M-${String(i + 1).padStart(2, "0")}` }));
}

export function applyMutant(files: ShimFile[], mutant: Mutant): ShimFile[] {
  return files.map((f) => (f.path.replace(/\\/g, "/") === mutant.file ? { ...f, content: applyEdits(f.content, mutant.edits) } : f));
}

export interface MutationCalibrationArgs {
  original: OracleModuleRef;
  /** Compiled reference to the unmutated candidate (fast baseline arm). */
  candidateRef: OracleModuleRef;
  candidateFiles: ShimFile[];
  entry: string;
  corpus: CaseSpec[];
  threshold: number;
  workDir: string;
  maxMutants?: number;
  concurrency?: number;
  asyncTimeoutMs?: number;
}

/**
 * Deterministic verifier calibration (Gate G7).
 *
 * Mutants of the candidate are generated and executed against the verification
 * corpus. A mutant is killed when the corpus observes different behavior from
 * the unmutated candidate (which already matches the original package on that
 * same corpus). Score = killed / generated mutants.
 */
export async function runMutationCalibration(args: MutationCalibrationArgs): Promise<{
  report: MutationReport;
  generated: number;
  skippedInvalid: number;
}> {
  const maxMutants = args.maxMutants ?? 48;
  const concurrency = args.concurrency ?? 4;
  const mutants = generateMutants(args.candidateFiles, maxMutants);
  const baseResults = await runArm(args.candidateRef, args.corpus, {
    concurrency: 2,
    asyncTimeoutMs: args.asyncTimeoutMs ?? 1500,
    usePermissionModel: true,
  });

  mkdirSync(args.workDir, { recursive: true });
  let skippedInvalid = 0;

  interface EvalOutcome {
    mutant: Mutant;
    killed: boolean;
  }

  const tasks: Array<() => Promise<EvalOutcome>> = [];
  const validMutants: Array<{ mutant: Mutant; ref: OracleModuleRef }> = [];
  for (const mutant of mutants) {
    const mutatedFiles = applyMutant(args.candidateFiles, mutant);
    const outDir = join(args.workDir, "mutation", mutant.id);
    const compiled = compileCandidateForOracle(mutatedFiles, args.entry, outDir);
    if (compiled.syntaxErrors.length > 0) {
      skippedInvalid++;
      continue;
    }
    validMutants.push({ mutant, ref: { modulePath: compiled.modulePath, packageRoot: compiled.packageRoot, guard: true } });
  }

  let next = 0;
  for (const item of validMutants) {
    tasks.push(async () => {
      const results = await runArm(item.ref, args.corpus, {
        concurrency: 1,
        batchSize: Math.max(40, args.corpus.length),
        asyncTimeoutMs: args.asyncTimeoutMs ?? 1500,
        usePermissionModel: true,
      });
      let killed = false;
      for (let i = 0; i < args.corpus.length && !killed; i++) {
        const base = baseResults[i];
        const mut = results[i];
        if (!base || base.status !== "ok" || !base.outcome) continue;
        if (mut.status !== "ok" || !mut.outcome) {
          // A mutant that crashes, hangs, or violates constraints is detected.
          killed = true;
          break;
        }
        const cmp = compareOutcomes(base.outcome, mut.outcome, { strictErrorMessages: false });
        if (!cmp.match && !cmp.messageOnly) killed = true;
      }
      return { mutant: item.mutant, killed };
    });
  }

  const outcomes: EvalOutcome[] = new Array(tasks.length);
  async function worker(): Promise<void> {
    for (;;) {
      const idx = next++;
      if (idx >= tasks.length) return;
      outcomes[idx] = await tasks[idx]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));

  const total = outcomes.length;
  const killed = outcomes.filter((o) => o.killed).length;
  const survived = total - killed;
  const survivors: MutationSurvivor[] = outcomes
    .filter((o) => !o.killed)
    .slice(0, 30)
    .map((o) => ({
      id: o.mutant.id,
      file: o.mutant.file,
      line: o.mutant.line,
      operator: o.mutant.operator,
      description: o.mutant.description,
      before: o.mutant.before,
      after: o.mutant.after,
    }));
  const score = total === 0 ? 0 : Number((killed / total).toFixed(4));
  return {
    report: {
      totalMutants: total,
      killed,
      survived,
      score,
      threshold: args.threshold,
      survivors,
      casesUsed: args.corpus.length,
    },
    generated: mutants.length,
    skippedInvalid,
  };
}
