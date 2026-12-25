/**
 * Canonical value serialization.
 *
 * Every observable value that crosses a trust boundary (recorded calls, oracle
 * outcomes, counterexamples, proof bundles) is converted to a tagged tree
 * (`Canon`) first. The tree is JSON-safe, type-faithful (NaN, -0, BigInt,
 * sparse arrays, key order, accessors, prototypes) and deterministic, so two
 * runs can be compared by string equality.
 */

export type Canon =
  | { t: "undefined" }
  | { t: "null" }
  | { t: "boolean"; v: boolean }
  | { t: "number"; v: string }
  | { t: "string"; v: string }
  | { t: "bigint"; v: string }
  | { t: "symbol"; v: string }
  | { t: "function"; name: string; kind?: "function" | "class" }
  | { t: "array"; items: CanonAtom[]; extra?: [string, Canon][]; frozen?: boolean }
  | { t: "object"; proto: string; entries: [string, Canon][]; symbols?: [string, Canon][]; frozen?: boolean }
  | { t: "date"; v: string }
  | { t: "regexp"; source: string; flags: string }
  | { t: "map"; entries: [Canon, Canon][] }
  | { t: "set"; values: Canon[] }
  | { t: "typedarray"; kind: string; values: string[] }
  | { t: "buffer"; base64: string }
  | { t: "error"; name: string; message: string; code?: Canon; props?: [string, Canon][] }
  | { t: "opaque"; note: string };

export type CanonAtom = Canon | { t: "hole" };

const MAX_DEPTH = 64;

function numberToCanon(n: number): Extract<Canon, { t: "number" }> {
  if (Number.isNaN(n)) return { t: "number", v: "NaN" };
  if (n === 0 && Object.is(n, -0)) return { t: "number", v: "-0" };
  if (n === Infinity) return { t: "number", v: "Infinity" };
  if (n === -Infinity) return { t: "number", v: "-Infinity" };
  return { t: "number", v: String(n) };
}

function tagOf(v: object): string {
  try {
    return Object.prototype.toString.call(v);
  } catch {
    return "[object Unknown]";
  }
}

function isErrorLike(v: object): boolean {
  if (v instanceof Error) return true;
  const tag = tagOf(v);
  return tag === "[object Error]" || tag === "[object DOMException]";
}

function symbolToString(s: symbol): string {
  const key = Symbol.keyFor(s);
  if (key !== undefined) return `Symbol.for(${key})`;
  return `Symbol(${s.description ?? ""})`;
}

function functionCanon(fn: Function): Canon {
  let name = "anonymous";
  let kind: "function" | "class" = "function";
  try {
    name = fn.name || "anonymous";
    const src = Function.prototype.toString.call(fn);
    if (/^class[\s{]/.test(src)) kind = "class";
  } catch {
    /* host or proxy function */
  }
  return { t: "function", name, kind };
}

function serializeError(err: object, depth: number, stack: Set<object>): Canon {
  let name = "Error";
  let message = "";
  let code: Canon | undefined;
  const props: [string, Canon][] = [];
  try {
    name = typeof (err as { name?: unknown }).name === "string" ? String((err as { name?: unknown }).name) : "Error";
    message = typeof (err as { message?: unknown }).message === "string" ? String((err as { message?: unknown }).message) : "";
    const c = (err as { code?: unknown }).code;
    if (c !== undefined) code = serializeInner(c, depth + 1, stack);
    for (const key of Object.keys(err)) {
      if (key === "name" || key === "message" || key === "stack" || key === "code") continue;
      const desc = Object.getOwnPropertyDescriptor(err, key);
      if (!desc) continue;
      if (desc.get) props.push([key, { t: "opaque", note: "accessor" }]);
      else props.push([key, serializeInner(desc.value, depth + 1, stack)]);
    }
  } catch {
    /* hostile error object: keep defaults */
  }
  const out: Extract<Canon, { t: "error" }> = { t: "error", name, message };
  if (code !== undefined) out.code = code;
  if (props.length) out.props = props;
  return out;
}

function serializeObject(v: object, depth: number, stack: Set<object>): Canon {
  let proto: string;
  try {
    const p = Object.getPrototypeOf(v);
    if (p === null) proto = "null";
    else if (p === Object.prototype) proto = "plain";
    else {
      const ctorName = (p as { constructor?: { name?: string } }).constructor?.name;
      proto = `class:${ctorName || "anonymous"}`;
    }
  } catch {
    proto = "unknown";
  }

  const entries: [string, Canon][] = [];
  try {
    for (const key of Object.keys(v)) {
      const desc = Object.getOwnPropertyDescriptor(v, key);
      if (!desc) continue;
      if (desc.get || desc.set) entries.push([key, { t: "opaque", note: "accessor" }]);
      else entries.push([key, serializeInner(desc.value, depth + 1, stack)]);
    }
  } catch {
    return { t: "opaque", note: "unreadable-object" };
  }

  const symbols: [string, Canon][] = [];
  try {
    for (const sym of Object.getOwnPropertySymbols(v)) {
      const desc = Object.getOwnPropertyDescriptor(v, sym);
      if (!desc || !desc.enumerable) continue;
      const key = symbolToString(sym);
      if (desc.get || desc.set) symbols.push([key, { t: "opaque", note: "accessor" }]);
      else symbols.push([key, serializeInner(desc.value, depth + 1, stack)]);
    }
  } catch {
    /* ignore symbol failures */
  }

  let frozen = false;
  try {
    frozen = Object.isFrozen(v);
  } catch {
    /* ignore */
  }

  const out: Extract<Canon, { t: "object" }> = { t: "object", proto, entries };
  if (symbols.length) out.symbols = symbols;
  if (frozen) out.frozen = true;
  return out;
}

function serializeArray(v: unknown[], depth: number, stack: Set<object>): Canon {
  const items: CanonAtom[] = [];
  const len = v.length;
  for (let i = 0; i < len; i++) {
    if (!(i in v)) {
      items.push({ t: "hole" });
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(v, i);
    if (desc && (desc.get || desc.set)) items.push({ t: "opaque", note: "accessor" });
    else if (desc) items.push(serializeInner(desc.value, depth + 1, stack));
    else items.push({ t: "undefined" });
  }
  const extra: [string, Canon][] = [];
  try {
    for (const key of Object.keys(v)) {
      if (/^(0|[1-9]\d*)$/.test(key) && Number(key) < len) continue;
      const desc = Object.getOwnPropertyDescriptor(v, key);
      if (!desc) continue;
      extra.push([
        key,
        desc.get || desc.set ? { t: "opaque", note: "accessor" } : serializeInner(desc.value, depth + 1, stack),
      ]);
    }
  } catch {
    /* ignore */
  }
  let frozen = false;
  try {
    frozen = Object.isFrozen(v);
  } catch {
    /* ignore */
  }
  const out: Extract<Canon, { t: "array" }> = { t: "array", items };
  if (extra.length) out.extra = extra;
  if (frozen) out.frozen = true;
  return out;
}

function serializeInner(value: unknown, depth: number, stack: Set<object>): Canon {
  if (value === undefined) return { t: "undefined" };
  if (value === null) return { t: "null" };
  const ty = typeof value;
  if (ty === "boolean") return { t: "boolean", v: value as boolean };
  if (ty === "number") return numberToCanon(value as number);
  if (ty === "string") return { t: "string", v: value as string };
  if (ty === "bigint") return { t: "bigint", v: (value as bigint).toString() };
  if (ty === "symbol") return { t: "symbol", v: symbolToString(value as symbol) };
  if (ty === "function") return functionCanon(value as Function);

  if (depth > MAX_DEPTH) return { t: "opaque", note: "max-depth" };
  const obj = value as object;
  if (stack.has(obj)) return { t: "opaque", note: "circular" };
  stack.add(obj);
  try {
    if (Array.isArray(obj)) return serializeArray(obj as unknown[], depth, stack);

    const tag = tagOf(obj);
    if (obj instanceof Date || tag === "[object Date]") {
      const ms = Date.prototype.getTime.call(obj as Date);
      return { t: "date", v: Number.isNaN(ms) ? "Invalid" : new Date(ms).toISOString() };
    }
    if (obj instanceof RegExp || tag === "[object RegExp]") {
      const re = obj as RegExp;
      return { t: "regexp", source: re.source, flags: re.flags };
    }
    if (isErrorLike(obj)) return serializeError(obj, depth, stack);
    if (tag === "[object Promise]") return { t: "opaque", note: "promise" };
    if (tag === "[object WeakMap]" || tag === "[object WeakSet]") return { t: "opaque", note: "weak-collection" };
    if (tag === "[object ArrayBuffer]") return { t: "opaque", note: `arraybuffer:${(obj as ArrayBuffer).byteLength}` };
    if (tag === "[object SharedArrayBuffer]") return { t: "opaque", note: "shared-arraybuffer" };

    if (typeof Buffer !== "undefined" && Buffer.isBuffer(obj)) {
      return { t: "buffer", base64: Buffer.prototype.toString.call(obj, "base64") };
    }
    if (ArrayBuffer.isView(obj)) {
      if (tag === "[object DataView]") return { t: "opaque", note: "dataview" };
      const ta = obj as unknown as { length?: number; [i: number]: unknown };
      const kind = (obj as { constructor?: { name?: string } }).constructor?.name ?? "TypedArray";
      const values: string[] = [];
      const length = typeof ta.length === "number" ? ta.length : 0;
      for (let i = 0; i < length; i++) {
        const el = (obj as unknown as ArrayLike<number | bigint>)[i];
        values.push(typeof el === "bigint" ? `${el}n` : numberToCanon(el as number).v);
      }
      return { t: "typedarray", kind, values };
    }
    if (obj instanceof Map || tag === "[object Map]") {
      const entries: [Canon, Canon][] = [];
      for (const [k, val] of obj as Map<unknown, unknown>) {
        entries.push([serializeInner(k, depth + 1, stack), serializeInner(val, depth + 1, stack)]);
      }
      return { t: "map", entries };
    }
    if (obj instanceof Set || tag === "[object Set]") {
      const values: Canon[] = [];
      for (const val of obj as Set<unknown>) values.push(serializeInner(val, depth + 1, stack));
      return { t: "set", values };
    }
    return serializeObject(obj, depth, stack);
  } catch {
    return { t: "opaque", note: "unserializable" };
  } finally {
    stack.delete(obj);
  }
}

/** Convert any JS value into a canonical, JSON-safe tagged tree. Never invokes getters. */
export function serializeValue(value: unknown): Canon {
  return serializeInner(value, 0, new Set<object>());
}

/** Serialize an error that was caught (or any thrown value). */
export function serializeThrown(value: unknown): Canon {
  return serializeValue(value);
}

/** Canonical JSON: deterministic stringification with sorted object keys. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number") {
      if (Number.isNaN(value)) return '"__NaN__"';
      if (value === Infinity) return '"__Infinity__"';
      if (value === -Infinity) return '"__-Infinity__"';
      if (Object.is(value, -0)) return '"__-0__"';
    }
    if (typeof value === "bigint") return `"${value.toString()}n"`;
    if (value === undefined) return "null";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/** Deep canonical equality (structural; key order irrelevant at JSON level). */
export function canonEqual(a: Canon, b: Canon): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** Human-readable canonical representation (stable, for display). */
export function canonToString(c: Canon): string {
  return canonicalJson(c);
}

// ---------------------------------------------------------------------------
// Rendering (for UI, prompts and generated test code)
// ---------------------------------------------------------------------------

function numberLiteral(v: string): string {
  if (v === "NaN" || v === "Infinity" || v === "-Infinity" || v === "-0") return v;
  return v;
}

/** Render a Canon as a readable, JS-like expression. Not meant to be eval'd for hostile values. */
export function renderCanon(c: Canon, opts: { maxString?: number } = {}): string {
  const maxString = opts.maxString ?? 160;
  const truncStr = (s: string) => {
    if (s.length <= maxString) return JSON.stringify(s);
    return `${JSON.stringify(s.slice(0, maxString))}…(${s.length} chars)`;
  };
  switch (c.t) {
    case "undefined":
      return "undefined";
    case "null":
      return "null";
    case "boolean":
      return String(c.v);
    case "number":
      return numberLiteral(c.v);
    case "string":
      return truncStr(c.v);
    case "bigint":
      return `${c.v}n`;
    case "symbol":
      return c.v;
    case "function":
      return `[${c.kind === "class" ? "class" : "Function"} ${c.name}]`;
    case "array": {
      const items = c.items.map((it) => (it.t === "hole" ? "<hole>" : renderCanon(it, opts)));
      for (const [k, val] of c.extra ?? []) items.push(`${JSON.stringify(k)}: ${renderCanon(val, opts)}`);
      return `[${items.join(", ")}]`;
    }
    case "object": {
      const parts = c.entries.map(([k, v]) => `${JSON.stringify(k)}: ${renderCanon(v, opts)}`);
      for (const [k, v] of c.symbols ?? []) parts.push(`[${k}]: ${renderCanon(v, opts)}`);
      const prefix = c.proto === "plain" ? "" : c.proto === "null" ? "[null-proto] " : `[${c.proto}] `;
      return `${prefix}{${parts.join(", ")}}`;
    }
    case "date":
      return c.v === "Invalid" ? "new Date(NaN)" : `new Date(${JSON.stringify(c.v)})`;
    case "regexp":
      return `/${c.source}/${c.flags}`;
    case "map": {
      const parts = c.entries.map(([k, v]) => `[${renderCanon(k, opts)}, ${renderCanon(v, opts)}]`);
      return `new Map([${parts.join(", ")}])`;
    }
    case "set": {
      const parts = c.values.map((v) => renderCanon(v, opts));
      return `new Set([${parts.join(", ")}])`;
    }
    case "typedarray":
      return `new ${c.kind}([${c.values.join(", ")}])`;
    case "buffer":
      return `Buffer.from(${JSON.stringify(c.base64)}, "base64")`;
    case "error": {
      const code = c.code ? `, code: ${renderCanon(c.code, opts)}` : "";
      const props = (c.props ?? []).map(([k, v]) => `${k}: ${renderCanon(v, opts)}`).join(", ");
      const extra = props ? ` { ${props} }` : "";
      return `${c.name}(${truncStr(c.message)}${code})${extra}`;
    }
    case "opaque":
      return `<${c.note}>`;
  }
}

// ---------------------------------------------------------------------------
// Outcome comparison
// ---------------------------------------------------------------------------

export interface OutcomeBase {
  async: boolean;
  /** Canonical snapshots of mutated arguments; null entries mean "unchanged". */
  argsAfter?: (Canon | null)[];
}

export type Outcome =
  | (OutcomeBase & { ok: true; value: Canon })
  | (OutcomeBase & { ok: false; error: Canon });

export type CompareKind =
  | "match"
  | "value"
  | "error"
  | "error-class"
  | "message-only"
  | "mutation"
  | "async";

export interface CompareResult {
  match: boolean;
  kind: CompareKind;
  /** True when the only difference is error message text (or stack-like props). */
  messageOnly: boolean;
  summary: string;
}

export interface CompareOptions {
  strictErrorMessages?: boolean;
}

function errorParts(c: Canon): { name: string; message: string; rest: string } {
  if (c.t === "error") {
    return {
      name: c.name,
      message: c.message,
      rest: canonicalJson({ code: c.code ?? null, props: c.props ?? [] }),
    };
  }
  return { name: "NonError:" + c.t, message: "", rest: canonicalJson(c) };
}

function describeOutcome(o: Outcome): string {
  const asyncPrefix = o.async ? "async " : "";
  if (o.ok) return `${asyncPrefix}returns ${renderCanon(o.value, { maxString: 80 })}`;
  return `${asyncPrefix}throws ${renderCanon(o.error, { maxString: 80 })}`;
}

export function compareOutcomes(expected: Outcome, actual: Outcome, opts: CompareOptions = {}): CompareResult {
  const strict = opts.strictErrorMessages ?? false;

  const mutationsDiffer = (() => {
    const a = expected.argsAfter ?? [];
    const b = actual.argsAfter ?? [];
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      if (canonicalJson(a[i] ?? null) !== canonicalJson(b[i] ?? null)) return true;
    }
    return false;
  })();

  if (expected.ok !== actual.ok) {
    return {
      match: false,
      kind: "error",
      messageOnly: false,
      summary: `original ${describeOutcome(expected)} but candidate ${describeOutcome(actual)}`,
    };
  }

  if (expected.async !== actual.async) {
    return {
      match: false,
      kind: "async",
      messageOnly: false,
      summary: `original ${expected.async ? "resolved asynchronously" : "returned synchronously"} but candidate ${
        actual.async ? "resolved asynchronously" : "returned synchronously"
      }`,
    };
  }

  if (expected.ok && actual.ok) {
    if (canonicalJson(expected.value) !== canonicalJson(actual.value)) {
      return {
        match: false,
        kind: "value",
        messageOnly: false,
        summary: `original returns ${renderCanon(expected.value, { maxString: 80 })} but candidate returns ${renderCanon(
          actual.value,
          { maxString: 80 },
        )}`,
      };
    }
    if (mutationsDiffer) {
      return {
        match: false,
        kind: "mutation",
        messageOnly: false,
        summary: "original and candidate mutate their arguments differently",
      };
    }
    return { match: true, kind: "match", messageOnly: false, summary: "match" };
  }

  // Both threw / rejected.
  const exp = errorParts((expected as Extract<Outcome, { ok: false }>).error);
  const act = errorParts((actual as Extract<Outcome, { ok: false }>).error);
  if (exp.name !== act.name) {
    return {
      match: false,
      kind: "error-class",
      messageOnly: false,
      summary: `original throws ${exp.name} but candidate throws ${act.name}`,
    };
  }
  if (exp.rest !== act.rest) {
    return {
      match: false,
      kind: "error",
      messageOnly: false,
      summary: `error structure differs: original ${describeOutcome(expected)} vs candidate ${describeOutcome(actual)}`,
    };
  }
  if (exp.message !== act.message) {
    const summary = `error message differs: original ${JSON.stringify(exp.message)} vs candidate ${JSON.stringify(act.message)}`;
    return {
      match: !strict,
      kind: "message-only",
      messageOnly: true,
      summary,
    };
  }
  if (mutationsDiffer) {
    return {
      match: false,
      kind: "mutation",
      messageOnly: false,
      summary: "arguments were mutated differently before throwing",
    };
  }
  return { match: true, kind: "match", messageOnly: false, summary: "match" };
}

/** Stable fingerprint used to deduplicate counterexamples. */
export function outcomeDiffKey(kind: CompareKind, expected: Outcome, actual: Outcome): string {
  return canonicalJson({
    kind,
    e: expected.ok ? { v: expected.value } : { e: stripErrorMessage(expected.error) },
    a: actual.ok ? { v: actual.value } : { e: stripErrorMessage(actual.error) },
  });
}

function stripErrorMessage(c: Canon): Canon {
  if (c.t !== "error") return c;
  return { ...c, message: "<msg>" };
}

/** Compact human summary of an outcome. */
export function describeOutcomeShort(o: Outcome): string {
  return describeOutcome(o);
}
