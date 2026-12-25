import * as fc from "fast-check";
import { canonicalJson } from "@cutloose/core";
import type { CaseSpec, ValueSpec } from "@cutloose/core";
import { caseHash, caseSize, caseToExpr } from "./valuespec.js";

export interface SymbolSignature {
  symbol: string;
  minArgs: number;
  maxArgs: number;
  /** Observed argument types per position ("string", "number", "object", "any"...). */
  argTypes: string[][];
  returns: string[];
  throws: boolean;
  async: boolean;
}

export function specKind(v: ValueSpec): string {
  switch (v.k) {
    case "undefined":
      return "undefined";
    case "null":
      return "null";
    case "boolean":
      return "boolean";
    case "number":
      return "number";
    case "string":
      return "string";
    case "bigint":
      return "bigint";
    case "array":
      return "array";
    case "object":
      return "object";
    case "date":
      return "date";
    case "regexp":
      return "regexp";
    case "map":
      return "map";
    case "set":
      return "set";
    case "typedarray":
      return "typedarray";
    case "buffer":
      return "buffer";
    case "symbol":
      return "symbol";
    case "function":
      return "function";
    case "error":
      return "error";
  }
}

/** Infer arity and argument types from the public corpus. */
export function inferSignatures(publicCases: CaseSpec[], symbols: string[]): SymbolSignature[] {
  const bySymbol = new Map<string, CaseSpec[]>();
  for (const sym of symbols) bySymbol.set(sym, []);
  for (const c of publicCases) {
    if (!bySymbol.has(c.symbol)) bySymbol.set(c.symbol, []);
    bySymbol.get(c.symbol)!.push(c);
  }
  const out: SymbolSignature[] = [];
  for (const [symbol, cases] of bySymbol) {
    const argCounts = cases.map((c) => c.args.length);
    const minArgs = argCounts.length ? Math.min(...argCounts) : 0;
    const maxArgs = argCounts.length ? Math.max(...argCounts) : Math.max(0, minArgs);
    const argTypes: string[][] = [];
    for (let i = 0; i < Math.max(maxArgs, 1); i++) {
      const kinds = new Map<string, number>();
      for (const c of cases) {
        if (c.args[i]) {
          const k = specKind(c.args[i]);
          kinds.set(k, (kinds.get(k) ?? 0) + 1);
        }
      }
      argTypes.push([...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k));
    }
    out.push({ symbol, minArgs, maxArgs, argTypes, returns: [], throws: false, async: false });
  }
  return out;
}

const NUMERIC_SPECIALS = [
  "0", "-0", "1", "-1", "1.5", "NaN", "Infinity", "-Infinity",
  "9007199254740991", "1e21", "-1e-7", "100", "365.25",
  // 1.5x unit thresholds (rounding / pluralization boundaries for duration-like formatters)
  "1500", "-1500", "90000", "-90000", "5400000", "129600000", "86400000", "999", "1000", "1001",
];

const STRING_SPECIALS = [
  "",
  " ",
  "  ",
  "0",
  "1",
  "-1",
  "1.5",
  ".5",
  "ms",
  "s",
  "m",
  "h",
  "d",
  "w",
  "y",
  "1s",
  "1m",
  "1h",
  "1d",
  "1w",
  "1y",
  "2 days",
  "2 day",
  "1.5 hours",
  "1 hour",
  "15 minutes",
  "1 minute",
  "500ms",
  "500 msecs",
  "500 milliseconds",
  "100",
  "1000",
  "1.5",
  "-5m",
  "-1 day",
  "0 days",
  " 15m",
  "15m ",
  "15 m",
  "15M",
  "1H",
  "1 mo",
  "1 month",
  "1 years",
  "100 days",
  "365.25 days",
  "２ days",
  "１h",
  "1\u00A0day",
  "😀",
  "a\u0301",
  "1e3",
  "0x10",
  "NaN",
  "Infinity",
  "null",
  "undefined",
  "true",
  "1h30m",
  "1 day, 2 hours",
  "y".repeat(101),
  "1" + "0".repeat(98),
  "1" + "0".repeat(99),
  "1" + "0".repeat(100),
  "\u0000",
  "1\n",
  "1d\n",
];

/** Deterministic list of high-value edge inputs. */
export function boundaryValues(): ValueSpec[] {
  const values: ValueSpec[] = [
    { k: "undefined" },
    { k: "null" },
    { k: "boolean", v: true },
    { k: "boolean", v: false },
    ...NUMERIC_SPECIALS.map((v) => ({ k: "number", v }) as ValueSpec),
    ...STRING_SPECIALS.map((v) => ({ k: "string", v }) as ValueSpec),
    { k: "bigint", v: "10" },
    { k: "array", items: [] },
    { k: "array", items: [{ k: "string", v: "a" }, { k: "hole" }, { k: "string", v: "b" }] },
    { k: "array", items: [{ k: "number", v: "1" }, { k: "number", v: "2" }] },
    { k: "array", items: [{ k: "array", items: [{ k: "string", v: "a" }] }, { k: "boolean", v: false }, { k: "null" }] },
    { k: "object", entries: [] },
    { k: "object", entries: [], proto: "null" },
    { k: "object", entries: [["long", { k: "boolean", v: true }]] },
    { k: "object", entries: [["long", { k: "boolean", v: false }]] },
    { k: "object", entries: [["toString", { k: "string", v: "1" }]], coerceValueOf: { k: "number", v: "5" } },
    { k: "object", entries: [], coerceValueOf: { k: "number", v: "5" } },
    { k: "object", entries: [], coerceValueOf: { k: "string", v: "7" } },
    { k: "object", entries: [], coerceToString: { k: "string", v: "3 days" } },
    { k: "object", entries: [], coerceToString: { k: "number", v: "4" } },
    { k: "object", entries: [["__proto__", { k: "object", entries: [["polluted", { k: "boolean", v: true }]] }]] },
    { k: "object", entries: [["constructor", { k: "string", v: "x" }], ["prototype", { k: "string", v: "y" }]] },
    { k: "object", entries: [["a", { k: "number", v: "1" }]], getters: [{ key: "boom", throwMessage: "getter exploded" }] },
    { k: "object", entries: [], getters: [{ key: "ok", value: { k: "string", v: "value" } }] },
    { k: "object", entries: [["a", { k: "number", v: "1" }]], frozen: true },
    { k: "date", v: "1970-01-01T00:00:00.000Z" },
    { k: "date", v: "invalid" },
    { k: "regexp", source: "^\\d+$", flags: "g" },
    { k: "map", entries: [[{ k: "string", v: "a" }, { k: "number", v: "1" }]] },
    { k: "set", values: [{ k: "number", v: "1" }, { k: "string", v: "1" }] },
    { k: "typedarray", kind: "Uint8Array", values: [1, 2, 3] },
    { k: "buffer", base64: "aGVsbG8=" },
    { k: "symbol", description: "sym" },
    { k: "function", name: "fn", returns: { k: "number", v: "1" } },
    { k: "function", name: "boom", throws: true },
    { k: "error", name: "TypeError", message: "boom" },
  ];
  return values;
}

const OPTION_VALUES: ValueSpec[] = [
  { k: "undefined" },
  { k: "object", entries: [] },
  { k: "object", entries: [["long", { k: "boolean", v: true }]] },
  { k: "object", entries: [["long", { k: "boolean", v: false }]] },
  { k: "object", entries: [["long", { k: "number", v: "1" }]] },
  { k: "null" },
  { k: "number", v: "0" },
];

/** Deterministic boundary corpus derived from the inferred signatures. */
export function boundaryCases(sigs: SymbolSignature[], limit = 400): CaseSpec[] {
  const out: CaseSpec[] = [];
  const values = boundaryValues();
  for (const sig of sigs) {
    const maxArity = Math.max(1, Math.min(3, sig.maxArgs + (sig.minArgs > sig.maxArgs ? 0 : 0)));
    if (sig.minArgs === 0 && sig.maxArgs === 0) {
      // Still probe with extra arguments: JS callees ignore them, edge behavior may differ.
      out.push({ symbol: sig.symbol, args: [], note: "boundary:no-args" });
      for (const v of values.slice(0, 24)) out.push({ symbol: sig.symbol, args: [v], note: "boundary:extra-arg" });
      continue;
    }
    for (const v of values) {
      out.push({ symbol: sig.symbol, args: [v], note: "boundary:arg0" });
      if (sig.maxArgs >= 2 || sig.minArgs >= 2) {
        for (const o of OPTION_VALUES.slice(0, 4)) {
          out.push({ symbol: sig.symbol, args: [v, o], note: "boundary:arg0+opt" });
        }
      }
    }
    if (sig.minArgs <= 1) {
      for (const v of values.slice(0, 20)) out.push({ symbol: sig.symbol, args: [v, ...Array(Math.max(0, sig.maxArgs)).fill({ k: "undefined" })], note: "boundary:extra" });
    }
  }
  return dedupeCases(out).slice(0, limit);
}

function valueArb(typeHint: string | undefined, depth: number): fc.Arbitrary<ValueSpec> {
  const stringArb: fc.Arbitrary<ValueSpec> = fc
    .oneof(
      fc.string({ minLength: 0, maxLength: 16 }),
      fc.constantFrom(...STRING_SPECIALS.slice(0, 40)),
      fc.tuple(fc.integer({ min: -500, max: 500 }), fc.constantFrom("ms", "s", "m", "h", "d", "w", "y", "", " seconds", " minutes", " hours", " days", "month")).map(
        ([n, u]) => `${n}${u}`,
      ),
    )
    .map((v) => ({ k: "string", v }) as ValueSpec);

  const numberArb: fc.Arbitrary<ValueSpec> = fc
    .oneof(
      fc.integer({ min: -1_000_000, max: 1_000_000 }),
      fc.double({ min: -1e6, max: 1e6, noNaN: true }),
      fc.constantFrom(...NUMERIC_SPECIALS),
      fc.integer({ min: 0, max: 600000 }).map((n) => String(n)),
    )
    .map((v) => ({ k: "number", v: String(v) }) as ValueSpec);

  const primitiveArb: fc.Arbitrary<ValueSpec> = fc.oneof(
    stringArb,
    numberArb,
    fc.boolean().map((v) => ({ k: "boolean", v }) as ValueSpec),
    fc.constant<ValueSpec>({ k: "undefined" }),
    fc.constant<ValueSpec>({ k: "null" }),
  );

  if (depth <= 0) return primitiveArb;

  const nested = valueArb(undefined, depth - 1);
  const arrArb: fc.Arbitrary<ValueSpec> = fc
    .array(fc.oneof(nested, fc.constant<ValueSpec | { k: "hole" }>({ k: "hole" })), { minLength: 0, maxLength: 4 })
    .map((items) => ({ k: "array", items }) as ValueSpec);

  const objArb: fc.Arbitrary<ValueSpec> = fc
    .dictionary(fc.string({ minLength: 1, maxLength: 8 }), nested, { maxKeys: 4 })
    .map((d) => ({ k: "object", entries: Object.entries(d).map(([k, v]) => [k, v] as [string, ValueSpec]) }) as ValueSpec);

  const optionArb: fc.Arbitrary<ValueSpec> = fc
    .dictionary(fc.constantFrom("long", "compact", "strict", "radix", "encoding", "separator"), fc.oneof(fc.boolean(), fc.integer({ min: -2, max: 36 }), fc.string({ maxLength: 6 }), fc.constant(null)), {
      maxKeys: 3,
    })
    .map((d) => ({ k: "object", entries: Object.entries(d).map(([k, v]) => [k, toSpecFromJs(v)] as [string, ValueSpec]) }) as ValueSpec);

  const dateArb: fc.Arbitrary<ValueSpec> = fc
    .oneof(fc.integer({ min: -10_000_000_000, max: 10_000_000_000_000 }), fc.constant("invalid"))
    .map((v) => ({ k: "date", v: typeof v === "number" ? new Date(v).toISOString() : "invalid" }) as ValueSpec);

  const anyArb = fc.oneof(primitiveArb, arrArb, objArb);
  switch (typeHint) {
    case "string":
      return fc.oneof({ weight: 7, arbitrary: stringArb }, { weight: 2, arbitrary: primitiveArb }, { weight: 1, arbitrary: optionArb });
    case "number":
      return fc.oneof({ weight: 7, arbitrary: numberArb }, { weight: 2, arbitrary: primitiveArb }, { weight: 1, arbitrary: optionArb });
    case "object":
      return fc.oneof({ weight: 5, arbitrary: optionArb }, { weight: 4, arbitrary: objArb }, { weight: 1, arbitrary: primitiveArb });
    case "array":
      return fc.oneof({ weight: 5, arbitrary: arrArb }, { weight: 3, arbitrary: stringArb }, { weight: 1, arbitrary: primitiveArb });
    case "date":
      return fc.oneof({ weight: 4, arbitrary: dateArb }, { weight: 2, arbitrary: primitiveArb });
    case "boolean":
      return fc.oneof({ weight: 4, arbitrary: fc.boolean().map((v) => ({ k: "boolean", v }) as ValueSpec) }, { weight: 2, arbitrary: primitiveArb });
    default:
      return fc.oneof({ weight: 4, arbitrary: anyArb }, { weight: 2, arbitrary: optionArb }, { weight: 1, arbitrary: arrArb });
  }
}

function toSpecFromJs(v: unknown): ValueSpec {
  if (v === null) return { k: "null" };
  if (v === undefined) return { k: "undefined" };
  if (typeof v === "boolean") return { k: "boolean", v };
  if (typeof v === "number") return { k: "number", v: Number.isNaN(v) ? "NaN" : String(v) };
  if (typeof v === "string") return { k: "string", v };
  if (Array.isArray(v)) return { k: "array", items: v.map((x) => ({ k: "string", v: String(x) }) as ValueSpec) };
  return { k: "string", v: String(v) };
}

/** Seeded property-based fuzz corpus. Deterministic for a given (seed, count, sigs). */
export async function fuzzCases(sigs: SymbolSignature[], seed: number, count: number): Promise<CaseSpec[]> {
  const out: CaseSpec[] = [];
  if (sigs.length === 0 || count <= 0) return out;
  const perSymbol = Math.max(1, Math.ceil(count / sigs.length));
  for (let idx = 0; idx < sigs.length; idx++) {
    const sig = sigs[idx];
    const arityMax = Math.max(1, Math.min(4, Math.max(sig.maxArgs, sig.minArgs)));
    const arityMin = Math.min(sig.minArgs, arityMax);
    const argArbs = Array.from({ length: arityMax }, (_, i) => valueArb(sig.argTypes[i]?.[0], i === 0 ? 2 : 1));
    const argArb = fc.tuple(...(argArbs.length ? argArbs : [valueArb(undefined, 1)])).map((t) => t as ValueSpec[]);
    const caseArb: fc.Arbitrary<CaseSpec> = argArb.map((args) => ({
      symbol: sig.symbol,
      args: args.slice(0, Math.max(arityMin, Math.min(arityMax, args.length))),
      note: "fuzz",
    }));
    let samples: CaseSpec[] = [];
    try {
      samples = await fc.sample(caseArb, { numRuns: perSymbol, seed: (seed + idx * 7919) >>> 0 });
    } catch {
      samples = [];
    }
    for (const s of samples) {
      // vary arity a little: sometimes drop optional args or add an extra one
      out.push(s);
      if (s.args.length > 0 && (out.length % 5 === 0)) out.push({ symbol: s.symbol, args: s.args.slice(0, -1), note: "fuzz:arity-" });
    }
  }
  return dedupeCases(out).slice(0, count);
}

export function dedupeCases(cases: CaseSpec[]): CaseSpec[] {
  const seen = new Set<string>();
  const out: CaseSpec[] = [];
  for (const c of cases) {
    const h = caseHash(c);
    if (seen.has(h)) continue;
    seen.add(h);
    out.push(c);
  }
  return out;
}

export interface HeldoutCorpus {
  cases: CaseSpec[];
  seeds: { boundary: number; fuzz: number; count: number };
  hashInput: string;
}

/** Generate the locked held-out corpus used by the Gate (never shown to agents). */
export async function generateHeldout(sigs: SymbolSignature[], seed: number, opts: { limit?: number } = {}): Promise<HeldoutCorpus> {
  const limit = opts.limit ?? 420;
  const boundary = boundaryCases(sigs, Math.min(260, Math.ceil(limit * 0.6)));
  const remaining = Math.max(0, limit - boundary.length);
  const fuzz = await fuzzCases(sigs, (seed ^ 0x9e3779b9) >>> 0, remaining);
  const cases = dedupeCases([...boundary, ...fuzz]).sort((a, b) => caseSize(a) - caseSize(b) || caseToExpr(a).localeCompare(caseToExpr(b)));
  return {
    cases,
    seeds: { boundary: seed, fuzz: (seed ^ 0x9e3779b9) >>> 0, count: cases.length },
    hashInput: canonicalJson({ seed, count: cases.length }),
  };
}
