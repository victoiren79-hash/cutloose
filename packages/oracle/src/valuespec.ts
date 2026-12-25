import {
  canonicalJson,
  serializeValue,
  sha256Ref,
  type Canon,
  type CaseSpec,
  type Outcome,
  type ValueSpec,
} from "@cutloose/core";

// ---------------------------------------------------------------------------
// Materialization
// ---------------------------------------------------------------------------

export function parseNumberSpec(v: string): number {
  if (v === "NaN") return NaN;
  if (v === "-0") return -0;
  if (v === "Infinity") return Infinity;
  if (v === "-Infinity") return -Infinity;
  const n = Number(v);
  if (Number.isNaN(n) && v !== "NaN") throw new Error(`invalid number spec: ${v}`);
  return n;
}

export function numberToSpec(n: number): string {
  if (Number.isNaN(n)) return "NaN";
  if (n === 0 && Object.is(n, -0)) return "-0";
  if (n === Infinity) return "Infinity";
  if (n === -Infinity) return "-Infinity";
  return String(n);
}

/** Build a fresh JS value from a ValueSpec. Every value is created fresh per call. */
export function materialize(spec: ValueSpec): unknown {
  switch (spec.k) {
    case "undefined":
      return undefined;
    case "null":
      return null;
    case "boolean":
      return spec.v;
    case "number":
      return parseNumberSpec(spec.v);
    case "string":
      return spec.v;
    case "bigint":
      return BigInt(spec.v);
    case "array": {
      const arr: unknown[] = [];
      for (const it of spec.items) {
        if (it.k === "hole") {
          arr.length += 1;
          continue;
        }
        arr.push(materialize(it));
      }
      return arr;
    }
    case "object": {
      const obj: Record<string, unknown> = spec.proto === "null" ? Object.create(null) : {};
      for (const [key, valueSpec] of spec.entries) {
        Object.defineProperty(obj, key, {
          value: materialize(valueSpec),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      if (spec.coerceValueOf) {
        const v = spec.coerceValueOf;
        Object.defineProperty(obj, "valueOf", {
          value: function valueOf() {
            return materialize(v);
          },
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
      if (spec.coerceToString) {
        const t = spec.coerceToString;
        Object.defineProperty(obj, "toString", {
          value: function toString() {
            return materialize(t);
          },
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
      for (const g of spec.getters ?? []) {
        const gs = g;
        Object.defineProperty(obj, gs.key, {
          enumerable: true,
          configurable: true,
          get() {
            if (gs.throwMessage !== undefined) throw new Error(gs.throwMessage);
            return gs.value ? materialize(gs.value) : undefined;
          },
        });
      }
      if (spec.frozen) Object.freeze(obj);
      return obj;
    }
    case "date":
      return spec.v === "invalid" ? new Date(NaN) : new Date(spec.v);
    case "regexp":
      return new RegExp(spec.source, spec.flags);
    case "map":
      return new Map(spec.entries.map(([k, v]) => [materialize(k), materialize(v)]));
    case "set":
      return new Set(spec.values.map((v) => materialize(v)));
    case "typedarray": {
      const Ctor = (globalThis as Record<string, unknown>)[spec.kind];
      if (typeof Ctor !== "function" || !/Array$/.test(spec.kind) || spec.kind === "Array") {
        throw new Error(`unsupported typed array kind: ${spec.kind}`);
      }
      return new (Ctor as new (values: number[]) => unknown)(spec.values);
    }
    case "buffer":
      return Buffer.from(spec.base64, "base64");
    case "symbol":
      return Symbol(spec.description);
    case "function": {
      const specFn = spec;
      const fn = function (): unknown {
        if (specFn.throws) throw new Error("test function threw");
        if (specFn.returns) return materialize(specFn.returns);
        return undefined;
      };
      if (specFn.name) {
        try {
          Object.defineProperty(fn, "name", { value: specFn.name });
        } catch {
          /* ignore */
        }
      }
      return fn;
    }
    case "error": {
      const Ctor = (globalThis as Record<string, unknown>)[spec.name];
      if (typeof Ctor === "function" && /Error$/.test(spec.name)) {
        return new (Ctor as new (message: string) => Error)(spec.message);
      }
      const err = new Error(spec.message);
      err.name = spec.name;
      return err;
    }
  }
}

// ---------------------------------------------------------------------------
// Canon -> ValueSpec (for replaying captured calls)
// ---------------------------------------------------------------------------

function isNumericString(v: string): boolean {
  return v === "NaN" || v === "-0" || v === "Infinity" || v === "-Infinity" || (v.trim() !== "" && !Number.isNaN(Number(v)));
}

/** Convert a canonical value back into a replayable ValueSpec, or null when not replayable. */
export function canonToValueSpec(c: Canon): ValueSpec | null {
  switch (c.t) {
    case "undefined":
      return { k: "undefined" };
    case "null":
      return { k: "null" };
    case "boolean":
      return { k: "boolean", v: c.v };
    case "number":
      return isNumericString(c.v) ? { k: "number", v: c.v } : null;
    case "string":
      return { k: "string", v: c.v };
    case "bigint":
      return { k: "bigint", v: c.v };
    case "array": {
      if (c.extra && c.extra.length) return null;
      const items: (ValueSpec | { k: "hole" })[] = [];
      for (const it of c.items) {
        if (it.t === "hole") {
          items.push({ k: "hole" });
          continue;
        }
        const spec = canonToValueSpec(it);
        if (!spec) return null;
        items.push(spec);
      }
      return { k: "array", items };
    }
    case "object": {
      if (c.symbols && c.symbols.length) return null;
      if (c.proto !== "plain" && c.proto !== "null") return null;
      const entries: [string, ValueSpec][] = [];
      for (const [key, value] of c.entries) {
        const spec = canonToValueSpec(value);
        if (!spec) return null;
        entries.push([key, spec]);
      }
      const out: Extract<ValueSpec, { k: "object" }> = { k: "object", entries };
      if (c.proto === "null") out.proto = "null";
      if (c.frozen) out.frozen = true;
      return out;
    }
    case "date":
      return { k: "date", v: c.v === "Invalid" ? "invalid" : c.v };
    case "regexp":
      return { k: "regexp", source: c.source, flags: c.flags };
    case "map": {
      const entries: [ValueSpec, ValueSpec][] = [];
      for (const [k, v] of c.entries) {
        const ks = canonToValueSpec(k);
        const vs = canonToValueSpec(v);
        if (!ks || !vs) return null;
        entries.push([ks, vs]);
      }
      return { k: "map", entries };
    }
    case "set": {
      const values: ValueSpec[] = [];
      for (const v of c.values) {
        const vs = canonToValueSpec(v);
        if (!vs) return null;
        values.push(vs);
      }
      return { k: "set", values };
    }
    case "typedarray": {
      const values: number[] = [];
      for (const v of c.values) {
        const n = Number(v);
        if (Number.isNaN(n) && v !== "NaN") return null;
        values.push(n);
      }
      if (!/^(?:Big)?(?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array$/.test(c.kind) || c.kind.includes("Big")) return null;
      return { k: "typedarray", kind: c.kind, values };
    }
    case "buffer":
      return { k: "buffer", base64: c.base64 };
    case "error":
      return { k: "error", name: c.name, message: c.message };
    default:
      return null;
  }
}

/** Convert canonical captured args into a replayable CaseSpec, or null when any arg is opaque. */
export function canonArgsToCase(symbol: string, args: Canon[]): CaseSpec | null {
  const specs: ValueSpec[] = [];
  for (const a of args) {
    const s = canonToValueSpec(a);
    if (!s) return null;
    specs.push(s);
  }
  return { symbol, args: specs };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function escapeControl(s: string): string {
  return JSON.stringify(s);
}

export function renderValueSpec(spec: ValueSpec, mode: "expr" | "display" = "expr"): string {
  switch (spec.k) {
    case "undefined":
      return "undefined";
    case "null":
      return "null";
    case "boolean":
      return String(spec.v);
    case "number":
      return spec.v;
    case "string":
      return escapeControl(spec.v);
    case "bigint":
      return `${spec.v}n`;
    case "array": {
      const parts = spec.items.map((it) => (it.k === "hole" ? (mode === "expr" ? "undefined" : "<hole>") : renderValueSpec(it, mode)));
      return `[${parts.join(", ")}]`;
    }
    case "object": {
      const parts: string[] = [];
      for (const [key, val] of spec.entries) {
        const k = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) && key !== "__proto__" ? key : `[${JSON.stringify(key)}]`;
        parts.push(`${k}: ${renderValueSpec(val, mode)}`);
      }
      if (spec.coerceValueOf) parts.push(`valueOf: () => ${renderValueSpec(spec.coerceValueOf, mode)}`);
      if (spec.coerceToString) parts.push(`toString: () => ${renderValueSpec(spec.coerceToString, mode)}`);
      for (const g of spec.getters ?? []) {
        const body = g.throwMessage !== undefined ? `throw new Error(${JSON.stringify(g.throwMessage)})` : renderValueSpec(g.value ?? { k: "undefined" }, mode);
        parts.push(`get ${JSON.stringify(g.key)}() { ${body} }`);
      }
      const prefix = spec.proto === "null" ? (mode === "expr" ? "Object.assign(Object.create(null), " : "[null-proto] ") : "";
      const suffix = spec.proto === "null" ? (mode === "expr" ? ")" : " ") : "";
      const frozen = spec.frozen ? (mode === "expr" ? "Object.freeze(" : "[frozen] ") : "";
      const frozenClose = spec.frozen ? (mode === "expr" ? ")" : "") : "";
      return `${frozen}${prefix}{ ${parts.join(", ")} }${suffix}${frozenClose}`;
    }
    case "date":
      return spec.v === "invalid" ? "new Date(NaN)" : `new Date(${JSON.stringify(spec.v)})`;
    case "regexp":
      return mode === "expr" ? `new RegExp(${JSON.stringify(spec.source)}, ${JSON.stringify(spec.flags)})` : `/${spec.source}/${spec.flags}`;
    case "map":
      return `new Map([${spec.entries.map(([k, v]) => `[${renderValueSpec(k, mode)}, ${renderValueSpec(v, mode)}]`).join(", ")}])`;
    case "set":
      return `new Set([${spec.values.map((v) => renderValueSpec(v, mode)).join(", ")}])`;
    case "typedarray":
      return `new ${spec.kind}([${spec.values.join(", ")}])`;
    case "buffer":
      return `Buffer.from(${JSON.stringify(spec.base64)}, "base64")`;
    case "symbol":
      return `Symbol(${spec.description !== undefined ? JSON.stringify(spec.description) : ""})`;
    case "function":
      return `[Function${spec.name ? " " + spec.name : ""}]`;
    case "error":
      return `new ${spec.name}(${JSON.stringify(spec.message)})`;
  }
}

/** Human/agent readable call expression, e.g. `ms("2 days")`. */
export function caseToExpr(c: CaseSpec, mode: "expr" | "display" = "display"): string {
  const callee = c.symbol === "default" ? "target" : `target.${c.symbol}`;
  return `${callee}(${c.args.map((a) => renderValueSpec(a, mode)).join(", ")})`;
}

/** Structural size used by the shrinker to prefer smaller counterexamples. */
export function caseSize(c: CaseSpec): number {
  const size = (s: ValueSpec): number => {
    switch (s.k) {
      case "string":
        return 1 + s.v.length;
      case "array":
        return 1 + s.items.reduce((a, it) => a + (it.k === "hole" ? 1 : size(it)), 0);
      case "object":
        return (
          1 +
          s.entries.reduce((a, [k, v]) => a + k.length + size(v), 0) +
          (s.coerceValueOf ? size(s.coerceValueOf) : 0) +
          (s.coerceToString ? size(s.coerceToString) : 0) +
          (s.getters ?? []).reduce((a, g) => a + g.key.length + (g.value ? size(g.value) : 0) + (g.throwMessage ? g.throwMessage.length : 0), 0)
        );
      case "map":
        return 1 + s.entries.reduce((a, [k, v]) => a + size(k) + size(v), 0);
      case "set":
        return 1 + s.values.reduce((a, v) => a + size(v), 0);
      case "typedarray":
        return 1 + s.values.length;
      case "regexp":
        return 1 + s.source.length;
      case "buffer":
        return 1 + s.base64.length;
      case "bigint":
        return 1 + s.v.length;
      case "number":
        return 1 + s.v.length;
      default:
        return 1;
    }
  };
  return 1 + c.args.reduce((a, arg) => a + size(arg), 0);
}

export function caseHash(c: CaseSpec): string {
  return sha256Ref(canonicalJson({ symbol: c.symbol, args: c.args }));
}

// ---------------------------------------------------------------------------
// Module & invocation helpers (used by the oracle runner and generated tests)
// ---------------------------------------------------------------------------

/** Resolve a callable export from a module namespace. */
export function resolveSymbol(mod: unknown, symbol: string): Function | undefined {
  if (mod === null || mod === undefined) return undefined;
  const m = mod as Record<string, unknown>;
  const def = m.default;
  if (symbol === "default") {
    if (typeof mod === "function") return mod as unknown as Function;
    if (typeof def === "function") return def;
    return undefined;
  }
  if (typeof m[symbol] === "function") return m[symbol] as Function;
  if (def && (typeof def === "object" || typeof def === "function")) {
    const v = (def as Record<string, unknown>)[symbol];
    if (typeof v === "function") return v;
  }
  return undefined;
}

export function mutationSnapshot(args: unknown[], before: Canon[]): (Canon | null)[] | undefined {
  let changed = false;
  const out: (Canon | null)[] = [];
  for (let i = 0; i < args.length; i++) {
    let after: Canon;
    try {
      after = serializeValue(args[i]);
    } catch {
      after = { t: "opaque", note: "unserializable" };
    }
    if (canonicalJson(before[i]) !== canonicalJson(after)) {
      changed = true;
      out.push(after);
    } else {
      out.push(null);
    }
  }
  return changed ? out : undefined;
}

const TIMEOUT_MARK = Symbol("cutloose-timeout");
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;

/** Race a thenable against a timeout using captured native timers (guard-safe). */
export function withTimeout<T>(value: Promise<T>, ms: number | undefined): Promise<T> {
  if (!ms || ms <= 0) return value;
  return new Promise<T>((resolve, reject) => {
    const timer = realSetTimeout(() => reject(TIMEOUT_MARK), ms);
    value.then(
      (v) => {
        realClearTimeout(timer);
        resolve(v);
      },
      (e) => {
        realClearTimeout(timer);
        reject(e);
      },
    );
  });
}

export function isTimeoutMark(e: unknown): boolean {
  return e === TIMEOUT_MARK;
}

export interface InvokeOutcome {
  outcome?: Outcome;
  missingExport?: boolean;
  timedOut?: boolean;
  materializeError?: string;
}

/**
 * Invoke one case against a loaded module and capture its canonical outcome.
 * Never throws for user-code failures; they become error outcomes.
 */
export async function invokeCase(mod: unknown, c: CaseSpec, opts: { asyncTimeoutMs?: number } = {}): Promise<InvokeOutcome> {
  const fn = resolveSymbol(mod, c.symbol);
  if (!fn) return { missingExport: true };
  let args: unknown[];
  try {
    args = c.args.map((a) => materialize(a));
  } catch (e) {
    return { materializeError: e instanceof Error ? e.message : String(e) };
  }
  const before = args.map((a) => serializeValue(a));
  let result: unknown;
  let threw = false;
  let error: unknown;
  try {
    result = Reflect.apply(fn, undefined, args);
  } catch (e) {
    threw = true;
    error = e;
  }
  if (!threw && result !== null && (typeof result === "object" || typeof result === "function") && typeof (result as { then?: unknown }).then === "function") {
    try {
      const value = await withTimeout(Promise.resolve(result), opts.asyncTimeoutMs ?? 3000);
      const argsAfter = mutationSnapshot(args, before);
      const outcome: Outcome = { ok: true, async: true, value: serializeValue(value) };
      if (argsAfter) outcome.argsAfter = argsAfter;
      return { outcome };
    } catch (e) {
      if (isTimeoutMark(e)) return { timedOut: true };
      const argsAfter = mutationSnapshot(args, before);
      const outcome: Outcome = { ok: false, async: true, error: serializeValue(e) };
      if (argsAfter) outcome.argsAfter = argsAfter;
      return { outcome };
    }
  }
  const argsAfter = mutationSnapshot(args, before);
  if (threw) {
    const outcome: Outcome = { ok: false, async: false, error: serializeValue(error) };
    if (argsAfter) outcome.argsAfter = argsAfter;
    return { outcome };
  }
  const outcome: Outcome = { ok: true, async: false, value: serializeValue(result) };
  if (argsAfter) outcome.argsAfter = argsAfter;
  return { outcome };
}

