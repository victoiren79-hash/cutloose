/**
 * Watch recorder runtime. This file is bundled to `runtime/recorder-runtime.mjs`
 * and `.cjs` and copied next to generated wrapper modules inside the watch sandbox.
 *
 * It wraps a target package's exports in recording proxies/functions and appends
 * one JSON line per call or suspicious module access to `CUTLOOSE_WATCH_LOG`.
 */
import { appendFileSync } from "node:fs";
import { canonicalJson, serializeValue, type Canon, type Outcome } from "@cutloose/core";

interface RecCtx {
  logPath: string;
  seq: number;
}

let ctx: RecCtx | null = null;

function getCtx(): RecCtx {
  if (!ctx) {
    ctx = { logPath: process.env.CUTLOOSE_WATCH_LOG ?? "", seq: 0 };
  }
  return ctx;
}

function logLine(line: Record<string, unknown>): void {
  const c = getCtx();
  if (!c.logPath) return;
  try {
    appendFileSync(c.logPath, JSON.stringify(line) + "\n");
  } catch {
    /* recording must never break the application under test */
  }
}

function snapshot(args: unknown[]): Canon[] {
  return args.map((a) => {
    try {
      return serializeValue(a);
    } catch {
      return { t: "opaque", note: "unserializable" } as Canon;
    }
  });
}

function mutationSnapshot(args: unknown[], before: Canon[]): (Canon | null)[] | undefined {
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

function makeOutcome(ok: boolean, asyncValue: boolean, payload: { value?: Canon; error?: Canon }, argsAfter?: (Canon | null)[]): Outcome {
  const base = { async: asyncValue, ...(argsAfter ? { argsAfter } : {}) };
  if (ok) return { ok: true, ...base, value: payload.value ?? { t: "undefined" } };
  return { ok: false, ...base, error: payload.error ?? { t: "undefined" } };
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return v !== null && (typeof v === "object" || typeof v === "function") && typeof (v as { then?: unknown }).then === "function";
}

/** Wrap a single function export so every call is recorded. */
export function wrapFunction(symbol: string, fn: Function): Function {
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    const c = getCtx();
    const seq = ++c.seq;
    let before: Canon[];
    try {
      before = snapshot(args);
    } catch {
      before = [];
    }
    let result: unknown;
    let threw = false;
    let error: unknown;
    try {
      result = Reflect.apply(fn, this, args);
    } catch (e) {
      threw = true;
      error = e;
    }
    if (threw) {
      const outcome = makeOutcome(false, false, { error: safeSerialize(error) }, mutationSnapshot(args, before));
      logLine({ t: "call", pid: process.pid, seq, symbol, args: before, outcome });
      throw error;
    }
    if (isThenable(result)) {
      try {
        Promise.resolve(result).then(
          (value) => {
            const outcome = makeOutcome(true, true, { value: safeSerialize(value) }, mutationSnapshot(args, before));
            logLine({ t: "call", pid: process.pid, seq, symbol, args: before, outcome });
          },
          (err) => {
            const outcome = makeOutcome(false, true, { error: safeSerialize(err) }, mutationSnapshot(args, before));
            logLine({ t: "call", pid: process.pid, seq, symbol, args: before, outcome });
          },
        );
      } catch {
        /* attaching an observer must never alter the result */
      }
      return result;
    }
    const outcome = makeOutcome(true, false, { value: safeSerialize(result) }, mutationSnapshot(args, before));
    logLine({ t: "call", pid: process.pid, seq, symbol, args: before, outcome });
    return result;
  };
  try {
    Object.defineProperty(wrapped, "name", { value: (fn as { name?: string }).name || symbol, configurable: true });
  } catch {
    /* ignore */
  }
  return wrapped;
}

function safeSerialize(v: unknown): Canon {
  try {
    return serializeValue(v);
  } catch {
    return { t: "opaque", note: "unserializable" };
  }
}

/** Wrap a named export: functions are recorded, other values pass through. */
export function wrapNamed(symbol: string, value: unknown): unknown {
  if (typeof value === "function") return wrapFunction(symbol, value);
  return value;
}

const BENIGN_STRING_PROPS = new Set<string>([
  "default",
  "__esModule",
  "then",
  "constructor",
  "prototype",
  "name",
  "length",
  "caller",
  "arguments",
  "toString",
  "valueOf",
  "toJSON",
  "inspect",
  "apply",
  "call",
  "bind",
  "arguments",
]);

function isBenignSymbol(prop: symbol): boolean {
  return (
    prop === Symbol.toStringTag ||
    prop === Symbol.iterator ||
    prop === Symbol.toPrimitive ||
    prop === Symbol.for("nodejs.util.inspect.custom") ||
    prop === Symbol.for("node.util.inspect.custom") ||
    prop === Symbol.for("nodejs.util.promisify.custom")
  );
}

/**
 * Wrap a module object (CJS `module.exports`, an ESM default export, or a module
 * namespace) in a recording Proxy.
 */
export function wrapModule(real: unknown, targetName?: string): unknown {
  if (real === null || real === undefined || (typeof real !== "object" && typeof real !== "function")) return real;
  const target = real as Record<PropertyKey, unknown>;
  const isCallable = typeof real === "function";
  const wrappedFns = new Map<PropertyKey, { fn: Function; wrapped: Function }>();
  let defaultWrapper: Function | null = null;
  let proxy: unknown;

  const recordAccess = (kind: string, prop?: PropertyKey): void => {
    logLine({
      t: "access",
      pid: process.pid,
      kind,
      prop: typeof prop === "symbol" ? prop.toString() : prop === undefined ? undefined : String(prop),
      target: targetName,
    });
  };

  const getWrapped = (prop: PropertyKey): unknown => {
    let val: unknown;
    try {
      val = Reflect.get(target, prop, target);
    } catch (e) {
      throw e;
    }
    if (typeof val === "function" && prop !== "constructor") {
      const cached = wrappedFns.get(prop);
      if (cached && cached.fn === val) return cached.wrapped;
      const wrapped = wrapFunction(typeof prop === "symbol" ? prop.toString() : String(prop), val);
      wrappedFns.set(prop, { fn: val, wrapped });
      return wrapped;
    }
    return val;
  };

  const handler: ProxyHandler<Record<PropertyKey, unknown>> = {
    get(t, prop) {
      if (prop === "default") {
        if (Object.prototype.hasOwnProperty.call(t, "default")) return getWrapped(prop);
        return proxy;
      }
      if (prop === "then") {
        if (!Object.prototype.hasOwnProperty.call(t, "then")) return undefined;
      }
      if (typeof prop === "symbol" ? isBenignSymbol(prop) : BENIGN_STRING_PROPS.has(prop)) {
        return Reflect.get(t, prop, t);
      }
      if (Object.prototype.hasOwnProperty.call(t, prop)) {
        return getWrapped(prop);
      }
      if (prop in t) {
        // Inherited property (e.g. Function.prototype helpers used as methods).
        return Reflect.get(t, prop, t);
      }
      recordAccess("get", prop);
      return undefined;
    },
    apply(_t, thisArg, args) {
      if (!defaultWrapper) defaultWrapper = wrapFunction("default", real as Function);
      return Reflect.apply(defaultWrapper, thisArg, args);
    },
    construct(t, args) {
      if (!defaultWrapper) defaultWrapper = wrapFunction("default", real as Function);
      const result = Reflect.construct(t as unknown as Function, args);
      return result;
    },
    ownKeys(t) {
      recordAccess("ownKeys");
      return Reflect.ownKeys(t);
    },
    set(t, prop, value) {
      recordAccess("set", prop);
      return Reflect.set(t, prop, value);
    },
    deleteProperty(t, prop) {
      recordAccess("delete", prop);
      return Reflect.deleteProperty(t, prop);
    },
  };

  proxy = isCallable ? new Proxy(target, handler) : new Proxy(target, handler);
  return proxy;
}
