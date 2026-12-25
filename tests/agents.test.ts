import { describe, expect, it } from "vitest";
import { parseBreakerOutput, parseBuilderOutput } from "@cutloose/agents";

const validBuilder = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    shim: { entry: "src/lib/replacements/ms.ts", files: [{ path: "src/lib/replacements/ms.ts", content: "export default function ms() { return 0; }" }] },
    rationale: "test",
    knownGaps: [],
    ...over,
  });

describe("builder output validation", () => {
  it("accepts a well-formed shim", () => {
    const r = parseBuilderOutput(validBuilder());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.shim.entry).toBe("src/lib/replacements/ms.ts");
      expect(r.value.shim.files).toHaveLength(1);
    }
  });

  it("rejects invalid JSON with a clear error", () => {
    const r = parseBuilderOutput("{not json");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("invalid JSON");
  });

  it("rejects path traversal and absolute paths", () => {
    const traversal = parseBuilderOutput(
      JSON.stringify({ shim: { entry: "../evil.ts", files: [{ path: "../evil.ts", content: "export default 1" }] } }),
    );
    expect(traversal.ok).toBe(false);
    const abs = parseBuilderOutput(JSON.stringify({ shim: { entry: "/etc/evil.ts", files: [{ path: "/etc/evil.ts", content: "export default 1" }] } }));
    expect(abs.ok).toBe(false);
  });

  it("rejects protected paths (package.json, tests, lockfiles) and unsupported extensions", () => {
    for (const p of ["package.json", "tests/a.test.ts", "src/a.spec.ts", "pnpm-lock.yaml", "src/shim.exe"]) {
      const r = parseBuilderOutput(JSON.stringify({ shim: { entry: p, files: [{ path: p, content: "x" }] } }));
      expect(r.ok, `path ${p} should be rejected`).toBe(false);
    }
  });

  it("requires the entry to be one of the files and paths to be unique", () => {
    const badEntry = parseBuilderOutput(JSON.stringify({ shim: { entry: "src/a.ts", files: [{ path: "src/b.ts", content: "x" }] } }));
    expect(badEntry.ok).toBe(false);
    const dup = parseBuilderOutput(
      JSON.stringify({
        shim: { entry: "src/a.ts", files: [{ path: "src/a.ts", content: "x" }, { path: "./src/a.ts", content: "y" }] },
      }),
    );
    expect(dup.ok).toBe(false);
  });

  it("rejects unknown top-level fields (strict schema)", () => {
    const r = parseBuilderOutput(validBuilder({ unexpected: true }));
    expect(r.ok).toBe(false);
  });
});

describe("breaker output validation", () => {
  const allowed = new Set(["default", "parse"]);

  it("accepts a valid adversarial batch", () => {
    const r = parseBreakerOutput(
      JSON.stringify({
        hypothesis: "unicode digits differ",
        cases: [
          { symbol: "default", args: [{ k: "string", v: "２ days" }], note: "full-width digit" },
          { symbol: "parse", args: [{ k: "number", v: "NaN" }] },
        ],
        done: false,
      }),
      allowed,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.cases).toHaveLength(2);
      expect(r.value.hypothesis).toContain("unicode");
      expect(r.value.done).toBe(false);
    }
  });

  it("rejects symbols outside the contract", () => {
    const r = parseBreakerOutput(
      JSON.stringify({ hypothesis: "h", cases: [{ symbol: "eval", args: [] }], done: false }),
      allowed,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.toLowerCase()).toContain("symbol");
  });

  it("rejects malformed ValueSpecs", () => {
    const bad = parseBreakerOutput(
      JSON.stringify({ hypothesis: "h", cases: [{ symbol: "default", args: [{ k: "code", v: "process.exit(1)" }] }], done: false }),
      allowed,
    );
    expect(bad.ok).toBe(false);
  });

  it("rejects unbounded batches (>80 cases)", () => {
    const cases = Array.from({ length: 81 }, (_, i) => ({ symbol: "default", args: [{ k: "number", v: String(i) }] }));
    const r = parseBreakerOutput(JSON.stringify({ hypothesis: "h", cases, done: false }), allowed);
    expect(r.ok).toBe(false);
  });

  it("rejects invalid JSON without throwing", () => {
    const r = parseBreakerOutput("not-json", allowed);
    expect(r.ok).toBe(false);
  });
});
