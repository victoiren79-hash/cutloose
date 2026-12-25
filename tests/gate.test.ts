import { describe, expect, it } from "vitest";
import {
  applyMutant,
  computeSimilarity,
  editNpmLock,
  evaluateGate,
  generateMutants,
  generateMutantsForFile,
  removeDependencyFromManifest,
  rewriteImportsInFile,
  scanCandidateStatic,
  verifyWhitelist,
  type GateEvaluateInput,
} from "@cutloose/gate";
import type { GateMetrics } from "@cutloose/core";

describe("manifest and lockfile edits", () => {
  it("removes the target from package.json without reformatting other fields", () => {
    const raw = JSON.stringify({ name: "demo", dependencies: { ms: "2.1.3", "left-pad": "1.3.0" }, devDependencies: { vitest: "^4" } }, null, 2) + "\n";
    const edit = removeDependencyFromManifest(raw, "ms");
    expect(edit.removed).toBe(true);
    const after = JSON.parse(edit.content);
    expect(after.dependencies).toEqual({ "left-pad": "1.3.0" });
    expect(after.devDependencies).toEqual({ vitest: "^4" });
    expect(edit.content.endsWith("\n")).toBe(true);
  });

  it("is a no-op when the target is absent and never throws on invalid JSON", () => {
    expect(removeDependencyFromManifest(JSON.stringify({ name: "x", dependencies: {} }), "ms").removed).toBe(false);
    const broken = removeDependencyFromManifest("{not json", "ms");
    expect(broken.removed).toBe(false);
    expect(broken.content).toBe("{not json");
  });

  it("prunes the target and its exclusive transitive subtree from package-lock.json", () => {
    const lock = {
      name: "demo",
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { ms: "2.1.3", "left-pad": "1.3.0" } },
        "node_modules/ms": { version: "2.1.3", dependencies: { "ms-sub": "1.0.0" } },
        "node_modules/ms-sub": { version: "1.0.0" },
        "node_modules/left-pad": { version: "1.3.0" },
      },
    };
    const edit = editNpmLock(JSON.stringify(lock, null, 2), "ms");
    expect(edit.format).toBe("npm");
    const after = JSON.parse(edit.content);
    expect(after.packages["node_modules/ms"]).toBeUndefined();
    expect(after.packages["node_modules/ms-sub"]).toBeUndefined();
    expect(after.packages["node_modules/left-pad"]).toBeDefined();
    expect(after.packages[""].dependencies).toEqual({ "left-pad": "1.3.0" });
    expect(edit.removedKeys).toContain("node_modules/ms");
    expect(edit.transitiveRemoved).toBe(1);
    expect(edit.removedKeys).toContain("node_modules/ms-sub");
    expect(edit.packagesRemoved).toBe(1);
  });

  it("keeps a shared transitive dependency that other packages still reach", () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { ms: "2.1.3", "left-pad": "1.3.0" } },
        "node_modules/ms": { version: "2.1.3", dependencies: { shared: "1.0.0" } },
        "node_modules/left-pad": { version: "1.3.0", dependencies: { shared: "1.0.0" } },
        "node_modules/shared": { version: "1.0.0" },
      },
    };
    const edit = editNpmLock(JSON.stringify(lock), "ms");
    const after = JSON.parse(edit.content);
    expect(after.packages["node_modules/ms"]).toBeUndefined();
    expect(after.packages["node_modules/shared"]).toBeDefined();
    expect(edit.transitiveRemoved).toBe(0);
  });
});

describe("AST import rewriting", () => {
  it("rewrites every static reference to the target and nothing else", () => {
    const src = [
      `import ms from "ms";`,
      `import { parse } from "ms";`,
      `export * from "ms";`,
      `const m = require("ms");`,
      `const dyn = import("ms");`,
      `import "ms";`,
      `import other from "ms-extra";`,
    ].join("\n");
    const rw = rewriteImportsInFile("src/utils/time.ts", src, "ms", "src/lib/replacements/ms.ts");
    expect(rw.occurrences).toBe(6);
    expect(rw.code).toContain(`from "../lib/replacements/ms"`);
    expect(rw.code).toContain(`require("../lib/replacements/ms")`);
    expect(rw.code).toContain(`import("../lib/replacements/ms")`);
    expect(rw.code).toContain(`"ms-extra"`);
    expect(rw.code).not.toContain(`"ms"`);
  });

  it("leaves unrelated files untouched", () => {
    const src = `import ms from "ms";\n`;
    const rw = rewriteImportsInFile("src/a.ts", src, "classnames", "src/lib/replacements/classnames.ts");
    expect(rw.occurrences).toBe(0);
    expect(rw.code).toBe(src);
  });
});

describe("static candidate scan", () => {
  it("accepts a pure, dependency-free shim and reports its exports", () => {
    const r = scanCandidateStatic([
      {
        path: "src/lib/replacements/ms.ts",
        content: `const SECOND = 1000;\nexport default function ms(v: number): number { return v * SECOND; }\n`,
      },
    ]);
    expect(r.violations).toEqual([]);
    expect(r.syntaxErrors).toEqual([]);
    expect(r.exports).toContain("default");
    expect(r.totalLoc).toBeGreaterThan(0);
  });

  it("flags forbidden APIs: network, fs/env, dynamic code, timers, nondeterminism", () => {
    const bad = scanCandidateStatic([
      {
        path: "src/shim.ts",
        content: [
          `const a = fetch("https://example.com");`,
          `const b = process.env.SECRET;`,
          `const c = require("fs");`,
          `const d = eval("1+1");`,
          `const e = setTimeout(() => {}, 10);`,
          `const f = Math.random();`,
          `const g = new Date();`,
          `const h = new Function("return 1");`,
          `export default function f() { return a + b + c + d + e + f + g + h; }`,
        ].join("\n"),
      },
    ]);
    expect(bad.violations.length).toBeGreaterThanOrEqual(6);
    const joined = bad.violations.join("\n");
    expect(joined).toContain("fetch");
    expect(joined).toContain("require");
    expect(joined).toContain("eval");
    expect(joined).toContain("Math.random");
    expect(joined).toContain("timers");
    expect(joined).toContain("Date");
  });

  it("rejects non-relative imports and mutating built-in prototypes", () => {
    const r = scanCandidateStatic([
      { path: "src/a.ts", content: `import x from "lodash";\nArray.prototype.foo = 1;\nexport default x;\n` },
    ]);
    expect(r.violations.join("\n")).toContain("non-relative import");
    expect(r.violations.join("\n")).toContain("prototype");
  });
});

describe("mutation engine", () => {
  it("generates deterministic, operator-diverse mutants", () => {
    const files = [{ path: "src/shim.ts", content: `export default function f(x: number): number {\n  if (x > 10) return x * 2;\n  return x + 1;\n}\n` }];
    const a = generateMutants(files, 24);
    const b = generateMutants(files, 24);
    expect(a.length).toBeGreaterThan(4);
    expect(a.map((m) => m.description)).toEqual(b.map((m) => m.description));
    const ops = new Set(a.map((m) => m.operator));
    expect(ops.size).toBeGreaterThanOrEqual(2);
    const mutated = applyMutant(files, a[0]);
    expect(mutated[0].content).not.toBe(files[0].content);
  });

  it("skips equivalent mutants that replace `return undefined` with `undefined`", () => {
    const ms = generateMutantsForFile("src/f.ts", `export default function f(x: string) {\n  if (!x) return undefined;\n  return x.length;\n}\n`);
    expect(ms.some((m) => m.operator === "return-value" && m.before === "undefined")).toBe(false);
    expect(ms.some((m) => m.before === "x.length")).toBe(true);
  });

  it("produces stable mutant sets for the committed fixture candidate", () => {
    const content = `const A = 10;\nexport default function f(n: number) {\n  if (n > A) return n * 2;\n  return n + 1;\n}\n`;
    const m1 = generateMutants([{ path: "src/f.ts", content }], 40);
    const m2 = generateMutants([{ path: "src/f.ts", content }], 40);
    expect(m1.map((m) => `${m.id}:${m.line}:${m.before}->${m.after}`)).toEqual(m2.map((m) => `${m.id}:${m.line}:${m.before}->${m.after}`));
  });
});

describe("clean-room similarity", () => {
  it("scores copied code near 1 and independent code low", () => {
    const original = [
      {
        path: "index.js",
        content: `var s = 1000; function parse(str) { var match = /^(\\d+)/.exec(str); if (!match) return; return parseFloat(match[1]) * s; } module.exports = parse;`,
      },
    ];
    const copy = [{ path: "shim.ts", content: original[0].content.replace("module.exports = parse;", "export default parse;") }];
    const fresh = [
      {
        path: "shim.ts",
        content: `const UNITS: Record<string, number> = { s: 1000 };\nexport default function toMillis(text: string) {\n  const digits = text.trim();\n  const amount = Number.parseInt(digits, 10);\n  return Number.isFinite(amount) ? amount * UNITS.s : Number.NaN;\n}\n`,
      },
    ];
    expect(computeSimilarity(copy, original).score).toBeGreaterThanOrEqual(0.8);
    expect(computeSimilarity(fresh, original).score).toBeLessThan(0.2);
  });
});

describe("diff whitelist", () => {
  const base = [
    { path: "src/a.ts", sha256: "aaa" },
    { path: "tests/a.test.ts", sha256: "ttt" },
    { path: "package.json", sha256: "ppp" },
  ];

  it("accepts only whitelisted changes with matching content hashes", () => {
    const r = verifyWhitelist({
      baselineFiles: base,
      currentFiles: [
        { path: "src/a.ts", sha256: "new-a" },
        { path: "tests/a.test.ts", sha256: "ttt" },
        { path: "package.json", sha256: "new-p" },
        { path: "src/lib/replacements/ms.ts", sha256: "shim" },
      ],
      allowed: [
        { path: "src/a.ts", kind: "rewritten", sha256: "new-a" },
        { path: "package.json", kind: "manifest", sha256: "new-p" },
        { path: "src/lib/replacements/ms.ts", kind: "shim", sha256: "shim" },
      ],
      target: "ms",
      targetInManifest: false,
      targetImportsRemaining: 0,
    });
    expect(r.ok).toBe(true);
    expect(r.changed.map((c) => c.path).sort()).toEqual(["package.json", "src/a.ts", "src/lib/replacements/ms.ts"]);
  });

  it("blocks modified existing tests, unexpected files, hash mismatches, remaining imports and target in manifest", () => {
    const testTamper = verifyWhitelist({
      baselineFiles: base,
      currentFiles: [{ path: "src/a.ts", sha256: "aaa" }, { path: "tests/a.test.ts", sha256: "hacked" }, { path: "package.json", sha256: "ppp" }],
      allowed: [{ path: "tests/a.test.ts", kind: "test", sha256: "hacked" }],
      target: "ms",
      targetInManifest: false,
      targetImportsRemaining: 0,
    });
    expect(testTamper.ok).toBe(false);
    expect(testTamper.violations.join(" ")).toContain("pre-existing test file");

    const unexpected = verifyWhitelist({
      baselineFiles: base,
      currentFiles: [...base, { path: "src/sneaky.ts", sha256: "x" }],
      allowed: [],
      target: "ms",
      targetInManifest: false,
      targetImportsRemaining: 0,
    });
    expect(unexpected.ok).toBe(false);
    expect(unexpected.unexpected).toContain("src/sneaky.ts");

    const hashMismatch = verifyWhitelist({
      baselineFiles: base,
      currentFiles: [{ path: "src/a.ts", sha256: "different" }, { path: "tests/a.test.ts", sha256: "ttt" }, { path: "package.json", sha256: "ppp" }],
      allowed: [{ path: "src/a.ts", kind: "rewritten", sha256: "expected" }],
      target: "ms",
      targetInManifest: false,
      targetImportsRemaining: 0,
    });
    expect(hashMismatch.ok).toBe(false);

    const leftovers = verifyWhitelist({
      baselineFiles: base,
      currentFiles: base,
      allowed: [],
      target: "ms",
      targetInManifest: true,
      targetImportsRemaining: 2,
    });
    expect(leftovers.ok).toBe(false);
    expect(leftovers.violations.join(" ")).toContain("still present");
    expect(leftovers.violations.join(" ")).toContain("import reference");
  });
});

function gateInput(over: Partial<GateEvaluateInput> = {}): GateEvaluateInput {
  const snapshot = {
    runner: "vitest" as const,
    command: "vitest run",
    total: 10,
    passed: 10,
    failed: 0,
    skipped: 0,
    tests: [],
    exitCode: 0,
    durationMs: 1,
    capturedAt: "2026-01-01T00:00:00.000Z",
  };
  const base: GateEvaluateInput = {
    trialId: "tr_test",
    policy: {
      verification: { mutationScoreThreshold: 0.8, similarityThreshold: 0.2, strictErrorMessages: false },
      budgets: { maxCandidateFiles: 4, maxCandidateLoc: 400 },
    },
    baseline: {
      createdAt: "2026-01-01T00:00:00.000Z",
      commitSha: "abc",
      packageManager: "npm",
      nodeVersion: "v22",
      testCommand: "vitest run",
      tests: snapshot,
      directPackages: 1,
      totalPackages: 2,
      installScriptPackages: [],
      manifest: {},
      lockfileBytes: 1,
      files: [],
    },
    baselineStable: true,
    afterTests: { ...snapshot, total: 12, passed: 12 },
    testDiff: { newFailures: [], missingTests: [], newTests: ["a", "b"], statusChanged: [] },
    typecheck: { configured: true, ok: true },
    build: { configured: false, ok: true },
    differential: {
      capturedCases: 5,
      breakerCases: 5,
      regressionCases: 0,
      heldoutCases: 5,
      deterministicCases: 0,
      totalCases: 15,
      mismatches: 0,
      messageOnlyMismatches: 0,
      invalidCases: 0,
      missingExportCount: 0,
      violationCount: 0,
      timeoutCount: 0,
      mismatchSamples: [],
    },
    staticScan: { violations: [], exports: ["default"], totalLoc: 40, fileCount: 1, syntaxErrors: [] },
    usedSymbols: ["default"],
    runtimeGuardViolations: [],
    determinism: { ok: true, mismatches: 0 },
    mutation: { totalMutants: 20, killed: 17, survived: 3, score: 0.85, threshold: 0.8, survivors: [], casesUsed: 15 },
    similarity: { score: 0.05, threshold: 0.2 },
    whitelist: { ok: true, violations: [], unexpected: [], changed: [{ path: "src/a.ts", change: "modified" }] },
    manifest: { targetRemoved: true, targetImportsRemaining: 0, packagesRemoved: 1, transitiveRemoved: 0, installScriptsRemoved: 0, installBytesDelta: -1000, noNewDependencies: true },
    evidence: { chainOk: true, count: 12, headHash: "sha256:abc", missingArtifacts: [] },
    leakScan: { hits: [], canaryHits: [] },
    newTestsAdded: 2,
  };
  return { ...base, ...over };
}

describe("deterministic gate evaluation (G0–G11)", () => {
  it("passes all twelve checks on a clean input", () => {
    const r = evaluateGate(gateInput());
    expect(r.verdict).toBe("PASS");
    expect(r.checks).toHaveLength(12);
    expect(r.checks.every((c) => c.status === "PASS")).toBe(true);
    expect(r.checks.map((c) => c.id)).toEqual(["G0", "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", "G9", "G10", "G11"]);
    expect(r.metrics.mutationScore).toBe(0.85);
  });

  it("fails closed with specific failure codes", () => {
    expect(evaluateGate(gateInput({ mutation: { totalMutants: 20, killed: 10, survived: 10, score: 0.5, threshold: 0.8, survivors: [], casesUsed: 15 } })).failureCode).toBe("GATE_WEAK_VERIFIER");
    expect(evaluateGate(gateInput({ similarity: { score: 0.9, threshold: 0.2 } })).failureCode).toBe("GATE_SIMILARITY");
    expect(evaluateGate(gateInput({ whitelist: { ok: false, violations: ["unexpected file"], unexpected: ["x"], changed: [] } })).failureCode).toBe("GATE_DIFF_WHITELIST");
    expect(evaluateGate(gateInput({ typecheck: { configured: true, ok: false, message: "tsc failed" } })).failureCode).toBe("GATE_TYPECHECK_FAILED");
    expect(evaluateGate(gateInput({ leakScan: { hits: ["sk-..."], canaryHits: [] } })).failureCode).toBe("GATE_LEAK_DETECTED");
    expect(evaluateGate(gateInput({ baselineStable: false })).failureCode).toBe("GATE_BASELINE_UNSTABLE");
    expect(evaluateGate(gateInput({ runtimeGuardViolations: ["calls fetch"] })).failureCode).toBe("GATE_PURITY_VIOLATION");
  });

  it("rejects candidate-introduced test regressions but tolerates pre-existing failures reproduced identically", () => {
    const snap = gateInput().baseline.tests;
    const withPreexisting = gateInput({
      baseline: { ...gateInput().baseline, tests: { ...snap, total: 10, passed: 9, failed: 1 } },
      afterTests: { ...snap, total: 12, passed: 11, failed: 1 },
    });
    expect(evaluateGate(withPreexisting).verdict).toBe("PASS");

    const introduced = gateInput({
      afterTests: { ...snap, total: 12, passed: 11, failed: 1 },
      testDiff: { newFailures: [{ name: "x", status: "failed" }], missingTests: [], newTests: [], statusChanged: [] },
    });
    const r = evaluateGate(introduced);
    expect(r.verdict).toBe("FAIL");
    expect(r.checks.find((c) => c.id === "G4")?.status).toBe("FAIL");
  });

  it("requires positive value for G9 and refuses on no-value failure code", () => {
    const r = evaluateGate(gateInput({ manifest: { targetRemoved: true, targetImportsRemaining: 0, packagesRemoved: 0, transitiveRemoved: 0, installScriptsRemoved: 0, installBytesDelta: 0, noNewDependencies: true } }));
    expect(r.failureCode).toBe("GATE_NO_VALUE");
    const m = r.metrics as GateMetrics;
    expect(m.packagesRemoved).toBe(0);
  });
});
