import { canonicalJson, type CaseSpec, type ValueSpec } from "@cutloose/core";
import { caseSize, caseToExpr } from "./valuespec.js";
import { compareCaseSets, type OracleModuleRef, type OracleOptions } from "./oracle.js";

export interface ShrinkResult {
  case: CaseSpec;
  original: CaseSpec;
  steps: number;
  evaluations: number;
  trail: { expr: string; size: number }[];
}

function dropUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as T;
}

/** Produce strictly simpler ValueSpec variants (one-level edits plus bounded nesting). */
export function simplifyValue(v: ValueSpec, depth = 0): ValueSpec[] {
  const base = canonicalJson(v);
  const out: ValueSpec[] = [];
  const push = (s: ValueSpec): void => {
    if (canonicalJson(s) !== base) out.push(s);
  };

  switch (v.k) {
    case "string": {
      if (v.v !== "") {
        push({ k: "string", v: "" });
        const half = v.v.slice(0, Math.floor(v.v.length / 2));
        push({ k: "string", v: half });
        if (v.v.length > 2) push({ k: "string", v: v.v.slice(0, 1) });
        const trimmed = v.v.trim();
        if (trimmed !== v.v) push({ k: "string", v: trimmed });
        const noWs = v.v.replace(/\s+/g, "");
        if (noWs !== v.v && noWs.length > 0) push({ k: "string", v: noWs });
      }
      break;
    }
    case "number": {
      for (const s of ["0", "1", "-1", "NaN"]) if (s !== v.v) push({ k: "number", v: s });
      break;
    }
    case "boolean":
      push({ k: "boolean", v: !v.v });
      break;
    case "bigint":
      if (v.v !== "0") push({ k: "bigint", v: "0" });
      break;
    case "array": {
      if (v.items.length > 0) {
        push({ ...v, items: v.items.slice(0, -1) });
        if (depth < 3) {
          for (let i = 0; i < v.items.length && i < 4; i++) {
            const it = v.items[i];
            if (it.k === "hole") continue;
            for (const sv of simplifyValue(it, depth + 1).slice(0, 3)) {
              const items = v.items.slice();
              items[i] = sv;
              push({ ...v, items });
            }
          }
        }
      }
      break;
    }
    case "object": {
      v.entries.forEach((_, i) => push({ ...v, entries: v.entries.filter((__, j) => j !== i) }));
      if (v.coerceValueOf) push(dropUndefined({ ...v, coerceValueOf: undefined }));
      if (v.coerceToString) push(dropUndefined({ ...v, coerceToString: undefined }));
      if (v.getters && v.getters.length) {
        v.getters.forEach((_, i) => push({ ...v, getters: v.getters!.filter((__, j) => j !== i) }));
        for (let i = 0; i < v.getters.length && i < 2; i++) {
          const g = v.getters[i];
          if (g.value) {
            for (const sv of simplifyValue(g.value, depth + 1).slice(0, 2)) {
              const getters = v.getters.slice();
              getters[i] = { key: g.key, value: sv };
              push({ ...v, getters });
            }
          }
          if (g.throwMessage !== undefined) {
            const getters = v.getters.slice();
            getters[i] = { key: g.key, value: { k: "undefined" } };
            push({ ...v, getters });
          }
        }
      }
      if (v.frozen) push(dropUndefined({ ...v, frozen: undefined }));
      if (v.proto === "null") push(dropUndefined({ ...v, proto: undefined }));
      if (depth < 3) {
        for (let i = 0; i < v.entries.length && i < 4; i++) {
          const [key, val] = v.entries[i];
          for (const sv of simplifyValue(val, depth + 1).slice(0, 3)) {
            const entries = v.entries.slice();
            entries[i] = [key, sv];
            push({ ...v, entries });
          }
        }
      }
      break;
    }
    case "map": {
      v.entries.forEach((_, i) => push({ ...v, entries: v.entries.filter((__, j) => j !== i) }));
      if (depth < 2) {
        for (let i = 0; i < v.entries.length && i < 3; i++) {
          const [k, val] = v.entries[i];
          for (const sv of simplifyValue(val, depth + 1).slice(0, 2)) {
            const entries = v.entries.slice();
            entries[i] = [k, sv];
            push({ ...v, entries });
          }
        }
      }
      break;
    }
    case "set": {
      v.values.forEach((_, i) => push({ ...v, values: v.values.filter((__, j) => j !== i) }));
      if (depth < 2) {
        for (let i = 0; i < v.values.length && i < 3; i++) {
          for (const sv of simplifyValue(v.values[i], depth + 1).slice(0, 2)) {
            const values = v.values.slice();
            values[i] = sv;
            push({ ...v, values });
          }
        }
      }
      break;
    }
    case "typedarray":
      if (v.values.length > 0) push({ ...v, values: v.values.slice(0, -1) });
      break;
    case "date": {
      if (v.v !== "invalid") push({ k: "date", v: "invalid" });
      push({ k: "date", v: "1970-01-01T00:00:00.000Z" });
      break;
    }
    case "regexp": {
      push({ k: "regexp", source: v.source, flags: "" });
      if (v.source.length > 1) push({ k: "regexp", source: v.source.slice(0, Math.max(1, v.source.length - 1)), flags: v.flags });
      break;
    }
    case "function":
      if (v.returns || v.throws) push({ k: "function", name: v.name });
      break;
    case "error":
      if (v.message !== "") push({ k: "error", name: v.name, message: "" });
      break;
    case "buffer":
      if (v.base64 !== "") push({ k: "buffer", base64: "" });
      break;
    default:
      break;
  }

  // Deduplicate variants.
  const seen = new Set<string>();
  return out.filter((s) => {
    const key = canonicalJson(s);
    if (seen.has(key) || key === base) return false;
    seen.add(key);
    return true;
  });
}

/** Generate candidate simplifications of a whole CaseSpec (argument removal + value simplification). */
export function generateCaseVariants(c: CaseSpec): CaseSpec[] {
  const out: CaseSpec[] = [];
  for (let i = 0; i < c.args.length; i++) {
    out.push({ ...c, args: c.args.filter((_, j) => j !== i) });
  }
  c.args.forEach((arg, idx) => {
    for (const sv of simplifyValue(arg).slice(0, 12)) {
      const args = c.args.slice();
      args[idx] = sv;
      out.push({ ...c, args });
    }
  });
  const seen = new Set<string>();
  const base = canonicalJson({ symbol: c.symbol, args: c.args });
  return out
    .filter((v) => {
      const key = canonicalJson({ symbol: v.symbol, args: v.args });
      if (key === base || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => caseSize(a) - caseSize(b) || caseToExpr(a).localeCompare(caseToExpr(b)));
}

/**
 * Structure-aware counterexample minimisation. Each round evaluates a batch of
 * simpler variants against the oracle and keeps the smallest one that still
 * produces a genuine mismatch.
 */
export async function shrinkCase(
  original: OracleModuleRef,
  candidate: OracleModuleRef,
  caseSpec: CaseSpec,
  opts: OracleOptions & { maxEvaluations?: number; maxRounds?: number; maxVariantsPerRound?: number } = {},
): Promise<ShrinkResult> {
  const maxEvaluations = opts.maxEvaluations ?? 96;
  const maxRounds = opts.maxRounds ?? 7;
  const maxVariantsPerRound = opts.maxVariantsPerRound ?? 36;
  let current = caseSpec;
  let steps = 0;
  let evaluations = 0;
  const trail = [{ expr: caseToExpr(caseSpec), size: caseSize(caseSpec) }];

  for (let round = 0; round < maxRounds && evaluations < maxEvaluations; round++) {
    const variants = generateCaseVariants(current).slice(0, maxVariantsPerRound);
    if (variants.length === 0) break;
    evaluations += variants.length;
    const results = await compareCaseSets(original, candidate, variants, opts);
    // Variants are sorted smallest-first; pick the first genuine mismatch.
    const idx = results.findIndex((r) => r.valid && !r.match && !r.messageOnly);
    if (idx < 0) break;
    current = variants[idx];
    steps++;
    trail.push({ expr: caseToExpr(current), size: caseSize(current) });
  }

  return { case: current, original: caseSpec, steps, evaluations, trail };
}
