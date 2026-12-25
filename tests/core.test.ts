import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  compareOutcomes,
  serializeValue,
  sha256Hex,
  sha256Ref,
  counterexampleId,
  trialId,
  type Outcome,
} from "@cutloose/core";

const err = (name: string, message: string): Outcome => {
  const Ctor = name === "RangeError" ? RangeError : name === "Error" ? Error : TypeError;
  return { ok: false, async: false, error: serializeValue(new Ctor(message)) };
};

describe("canonical value serialization", () => {
  it("distinguishes NaN, -0, Infinity, -Infinity and BigInt", () => {
    expect(serializeValue(NaN)).toEqual({ t: "number", v: "NaN" });
    expect(serializeValue(-0)).toEqual({ t: "number", v: "-0" });
    expect(serializeValue(0)).toEqual({ t: "number", v: "0" });
    expect(serializeValue(Infinity)).toEqual({ t: "number", v: "Infinity" });
    expect(serializeValue(-Infinity)).toEqual({ t: "number", v: "-Infinity" });
    expect(serializeValue(42n)).toEqual({ t: "bigint", v: "42" });
  });

  it("normalizes object keys so canonical JSON is order independent", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: "x" } })).toBe(canonicalJson({ a: { c: "x", d: [1, 2] }, b: 1 }));
  });

  it("captures sparse arrays, holes and nested structures faithfully", () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [1, , 3] as unknown[];
    const canon = serializeValue(sparse);
    expect(canon).toEqual({
      t: "array",
      items: [{ t: "number", v: "1" }, { t: "hole" }, { t: "number", v: "3" }],
    });
  });

  it("captures Map, Set, Date, RegExp, Buffer and Errors", () => {
    expect(serializeValue(new Map([["a", 1]]))).toEqual({ t: "map", entries: [[{ t: "string", v: "a" }, { t: "number", v: "1" }]] });
    expect(serializeValue(new Set([1, 2]))).toEqual({ t: "set", values: [{ t: "number", v: "1" }, { t: "number", v: "2" }] });
    const date = serializeValue(new Date("2020-01-02T03:04:05.000Z"));
    expect(date.t).toBe("date");
    expect((date as { v: string }).v).toBe("2020-01-02T03:04:05.000Z");
    expect(serializeValue(/^a+$/gi)).toEqual({ t: "regexp", source: "^a+$", flags: "gi" });
    expect(serializeValue(new Uint8Array([1, 2]))).toEqual({ t: "typedarray", kind: "Uint8Array", values: ["1", "2"] });
    const e = serializeValue(new RangeError("bad"));
    expect(e.t).toBe("error");
    expect((e as { name: string }).name).toBe("RangeError");
  });

  it("handles circular structures without throwing", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    const c = serializeValue(a);
    expect(c.t).toBe("object");
    expect(JSON.stringify(c)).toContain("circular");
  });

  it("produces stable hashes and typed ids", () => {
    expect(sha256Hex("cutloose")).toBe(sha256Hex("cutloose"));
    expect(sha256Ref("cutloose")).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(sha256Ref("a")).not.toBe(sha256Ref("b"));
    expect(trialId()).toMatch(/^tr_[0-9A-Z]{20,}$/);
    expect(counterexampleId(1)).toBe("CX-001");
    expect(counterexampleId(12)).toBe("CX-012");
  });
});

describe("outcome comparison", () => {
  const ok = (value: unknown): Outcome => ({ ok: true, async: false, value: serializeValue(value) });

  it("matches identical outcomes", () => {
    const r = compareOutcomes(ok(1000), ok(1000));
    expect(r.match).toBe(true);
    expect(r.kind).toBe("match");
  });

  it("reports value mismatches with a readable summary", () => {
    const r = compareOutcomes(ok("1d"), ok("24h"));
    expect(r.match).toBe(false);
    expect(r.kind).toBe("value");
    expect(r.summary).toContain("original returns");
    expect(r.summary).toContain("candidate returns");
  });

  it("distinguishes error classes from message-only differences (strict flag)", () => {
    const typeErrA = err("TypeError", "first message");
    const typeErrB = err("TypeError", "second message");
    const rangeErr = err("RangeError", "first message");
    const loose = compareOutcomes(typeErrA, typeErrB, { strictErrorMessages: false });
    expect(loose.match).toBe(true);
    expect(loose.messageOnly).toBe(true);
    expect(loose.kind).toBe("message-only");
    const strict = compareOutcomes(typeErrA, typeErrB, { strictErrorMessages: true });
    expect(strict.match).toBe(false);
    expect(strict.messageOnly).toBe(true);
    expect(strict.kind).toBe("message-only");
    expect(compareOutcomes(typeErrA, rangeErr).match).toBe(false);
  });

  it("treats return-vs-throw as an error mismatch", () => {
    const r = compareOutcomes(ok(undefined), err("TypeError", "boom"));
    expect(r.match).toBe(false);
    expect(r.kind).toBe("error");
  });

  it("detects async/sync differences", () => {
    const r = compareOutcomes({ ok: true, async: false, value: serializeValue(1) }, { ok: true, async: true, value: serializeValue(1) });
    expect(r.match).toBe(false);
    expect(r.kind).toBe("async");
  });

  it("detects argument mutation differences", () => {
    const before = serializeValue([{ a: 1 }]);
    const expected: Outcome = { ok: true, async: false, value: serializeValue(1), argsAfter: [null] };
    const actual: Outcome = { ok: true, async: false, value: serializeValue(1), argsAfter: [null, serializeValue([{ a: 2 }])] };
    void before;
    const r = compareOutcomes(expected, actual);
    expect(r.match).toBe(false);
    expect(r.kind).toBe("mutation");
  });

  it("never equates -0 and 0 or NaN and null", () => {
    expect(compareOutcomes(ok(-0), ok(0)).match).toBe(false);
    expect(compareOutcomes(ok(NaN), ok(null)).match).toBe(false);
  });
});
