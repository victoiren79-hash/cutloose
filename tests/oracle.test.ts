import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  caseHash,
  caseSize,
  caseToExpr,
  compareCaseSets,
  compileCandidateForOracle,
  materialize,
  renderValueSpec,
  shrinkCase,
  validateCases,
  type OracleModuleRef,
} from "@cutloose/oracle";
import type { CaseSpec } from "@cutloose/core";

const dir = mkdtempSync(join(tmpdir(), "cutloose-oracle-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const originalFile = join(dir, "orig.mjs");
writeFileSync(
  originalFile,
  `export default function f(s) {\n  if (typeof s !== "string") throw new TypeError("want string");\n  return s.length;\n}\n`,
  "utf8",
);
const originalRef: OracleModuleRef = { modulePath: originalFile, packageRoot: dir };

function compileShim(content: string, name: string): OracleModuleRef {
  const comp = compileCandidateForOracle([{ path: "src/shim.ts", content }], "src/shim.ts", join(dir, name));
  expect(comp.syntaxErrors).toEqual([]);
  return { modulePath: comp.modulePath, packageRoot: comp.packageRoot, guard: true };
}

describe("ValueSpec validation and materialization", () => {
  it("validates well-formed cases and rejects malformed ones", () => {
    const good = validateCases([{ symbol: "default", args: [{ k: "string", v: "1s" }, { k: "number", v: "-0" }] }]);
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.cases).toHaveLength(1);

    expect(validateCases([{ symbol: "default", args: [{ k: "string" }] }]).ok).toBe(false);
    expect(validateCases([{ symbol: "default", args: [{ k: "code", v: "evil" }] }]).ok).toBe(false);
    expect(validateCases([{ args: [] }]).ok).toBe(false);
    expect(validateCases("not an array").ok).toBe(false);
  });

  it("materializes special numbers, sparse arrays, regexps, maps and sets", () => {
    expect(Number.isNaN(materialize({ k: "number", v: "NaN" }))).toBe(true);
    expect(Object.is(materialize({ k: "number", v: "-0" }), -0)).toBe(true);
    expect(materialize({ k: "number", v: "Infinity" })).toBe(Infinity);
    expect(materialize({ k: "bigint", v: "123" })).toBe(123n);

    const sparse = materialize({ k: "array", items: [{ k: "number", v: "1" }, { k: "hole" }, { k: "number", v: "3" }] }) as unknown[];
    expect(sparse).toHaveLength(3);
    expect(1 in sparse).toBe(false);
    expect(sparse[2]).toBe(3);

    const re = materialize({ k: "regexp", source: "^a+$", flags: "gi" }) as RegExp;
    expect(re).toBeInstanceOf(RegExp);
    expect(re.source).toBe("^a+$");
    expect(re.flags).toBe("gi");

    const map = materialize({ k: "map", entries: [[{ k: "string", v: "k" }, { k: "number", v: "7" }]] }) as Map<string, number>;
    expect(map.get("k")).toBe(7);
    expect((materialize({ k: "set", values: [{ k: "number", v: "1" }] }) as Set<number>).has(1)).toBe(true);
  });

  it("materializes objects with null prototype, frozen flag, getters and valueOf/toString coercion", () => {
    const nullProto = materialize({ k: "object", proto: "null", entries: [["a", { k: "number", v: "1" }]] });
    expect(Object.getPrototypeOf(nullProto)).toBeNull();

    const frozen = materialize({ k: "object", frozen: true, entries: [] });
    expect(Object.isFrozen(frozen)).toBe(true);

    const withGetter = materialize({ k: "object", entries: [], getters: [{ key: "boom", throwMessage: "getter exploded" }] }) as Record<string, unknown>;
    expect(() => withGetter.boom).toThrow("getter exploded");

    const coercing = materialize({
      k: "object",
      entries: [["toString", { k: "string", v: "1" }]],
      coerceValueOf: { k: "number", v: "5" },
    }) as { valueOf(): unknown };
    expect(coercing.valueOf()).toBe(5);
  });

  it("renders values and cases as readable expressions", () => {
    expect(renderValueSpec({ k: "string", v: "1s" }, "display")).toBe(`"1s"`);
    expect(renderValueSpec({ k: "number", v: "NaN" }, "display")).toBe("NaN");
    expect(renderValueSpec({ k: "array", items: [{ k: "number", v: "1" }, { k: "hole" }] }, "display")).toContain("<hole>");
    const c: CaseSpec = { symbol: "default", args: [{ k: "string", v: "15m" }] };
    expect(caseToExpr(c, "display")).toBe(`target("15m")`);
    expect(caseToExpr({ symbol: "parse", args: [] }, "display")).toBe("target.parse()");
  });
});

describe("case identity and size", () => {
  it("hashes structurally identical cases equally and different cases differently", () => {
    const a: CaseSpec = { symbol: "default", args: [{ k: "string", v: "1s" }, { k: "number", v: "0" }] };
    const b: CaseSpec = { symbol: "default", args: [{ k: "string", v: "1s" }, { k: "number", v: "0" }], note: "ignored for hash?" };
    expect(caseHash(a)).toBe(caseHash(b));
    expect(caseHash(a)).not.toBe(caseHash({ symbol: "default", args: [{ k: "string", v: "1m" }] }));
    expect(caseSize({ symbol: "default", args: [{ k: "string", v: "abc" }] })).toBeGreaterThan(caseSize({ symbol: "default", args: [] }));
  });
});

describe("oracle execution, comparison and shrinking", () => {
  const good = compileShim(`export default function f(s: unknown) {\n  if (typeof s !== "string") throw new TypeError("want string");\n  return s.length;\n}\n`, "good");
  const offByOne = compileShim(`export default function f(s: unknown) {\n  if (typeof s !== "string") throw new TypeError("want string");\n  return s.length + 1;\n}\n`, "offbyone");
  const messageDifferent = compileShim(`export default function f(s: unknown) {\n  if (typeof s !== "string") throw new TypeError("different message");\n  return s.length;\n}\n`, "msgdiff");
  const impure = compileShim(`export default function f() {\n  return fetch("https://example.com");\n}\n`, "impure");

  it("matches an identical reimplementation", async () => {
    const cases: CaseSpec[] = [
      { symbol: "default", args: [{ k: "string", v: "hello" }] },
      { symbol: "default", args: [{ k: "number", v: "5" }] },
    ];
    const res = await compareCaseSets(originalRef, good, cases, { concurrency: 2 });
    expect(res).toHaveLength(2);
    expect(res.every((r) => r.valid && r.match)).toBe(true);
  });

  it("detects a value mismatch and reports expected vs actual", async () => {
    const res = await compareCaseSets(originalRef, offByOne, [{ symbol: "default", args: [{ k: "string", v: "hello" }] }]);
    expect(res[0].valid).toBe(true);
    expect(res[0].match).toBe(false);
    expect(res[0].kind).toBe("value");
    expect(res[0].expected?.ok && res[0].expected.value).toEqual({ t: "number", v: "5" });
    expect(res[0].actual?.ok && res[0].actual.value).toEqual({ t: "number", v: "6" });
    expect(res[0].summary).toContain("original returns 5");
  });

  it("treats error-message-only differences according to strictErrorMessages", async () => {
    const cases: CaseSpec[] = [{ symbol: "default", args: [{ k: "number", v: "5" }] }];
    const loose = await compareCaseSets(originalRef, messageDifferent, cases, { strictErrorMessages: false });
    expect(loose[0].match).toBe(true);
    const strict = await compareCaseSets(originalRef, messageDifferent, cases, { strictErrorMessages: true });
    expect(strict[0].match).toBe(false);
    expect(strict[0].messageOnly).toBe(true);
  });

  it("turns a runtime guard violation into a non-match (purity enforcement)", async () => {
    const res = await compareCaseSets(originalRef, impure, [{ symbol: "default", args: [{ k: "string", v: "x" }] }]);
    expect(res[0].valid).toBe(true);
    expect(res[0].match).toBe(false);
    expect(["violation", "error"]).toContain(res[0].kind);
    if (res[0].kind === "violation") expect(res[0].violation ?? "").toContain("fetch");
  });

  it("shrinks a counterexample while preserving the mismatch", async () => {
    const cx: CaseSpec = { symbol: "default", args: [{ k: "string", v: "hello world this is long" }] };
    const sh = await shrinkCase(originalRef, offByOne, cx, { maxEvaluations: 32, maxRounds: 3 });
    expect(sh.case.symbol).toBe("default");
    expect(caseSize(sh.case)).toBeLessThanOrEqual(caseSize(cx));
    const check = await compareCaseSets(originalRef, offByOne, [sh.case]);
    expect(check[0].valid && !check[0].match).toBe(true);
  });

  it("reports missing exports as a non-match", async () => {
    const empty = compileShim(`export function somethingElse() { return 1; }\n`, "missing");
    const res = await compareCaseSets(originalRef, empty, [{ symbol: "default", args: [{ k: "string", v: "x" }] }]);
    expect(res[0].match).toBe(false);
    expect(["missing-export", "error"]).toContain(res[0].kind);
  });
});
