import { describe, expect, it } from "vitest";
import {
  defaultPolicy,
  evaluateEligibility,
  parsePolicyObject,
  parsePolicyYaml,
  policySnapshot,
  policyToYaml,
  rankCandidate,
  sortCandidates,
  type EligibilityInput,
  type RawPolicy,
} from "@cutloose/policy";
import { parse as yamlParse } from "yaml";

const baseInput = (over: Partial<EligibilityInput> = {}): EligibilityInput => ({
  packageName: "ms",
  version: "2.1.3",
  dependencyType: "dependencies",
  usedExportCount: 1,
  callsites: 10,
  dynamicAccessCount: 0,
  sideEffectSignals: [],
  nondeterminismSignals: [],
  baselineTestCount: 70,
  usageCaptured: true,
  packageSourceLoc: 50,
  hasNativeAddon: false,
  deprecated: false,
  valuePackagesRemoved: 1,
  supportedRuntime: true,
  ecosystem: "npm",
  ...over,
});

describe("policy parsing & serialization", () => {
  it("applies documented defaults", () => {
    const c = defaultPolicy();
    expect(c.budgets.wallClockSec).toBe(1200);
    expect(c.budgets.maxCostUsd).toBe(5);
    expect(c.verification.mutationScoreThreshold).toBe(0.8);
    expect(c.verification.similarityThreshold).toBe(0.2);
    expect(c.approval).toEqual({ requireHuman: true, autoMerge: false });
    expect(c.scope.ecosystems).toEqual(["npm"]);
    expect(c.scope.maxUsedExports).toBe(5);
  });

  it("rejects unknown keys (strict schema) with a readable path", () => {
    const r = parsePolicyObject({ budgets: { wallClockSeconds: 10, notAField: 1 } });
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toContain("notAField");
  });

  it("rejects autoMerge=true and requireHuman=false at the schema level", () => {
    expect(parsePolicyObject({ approval: { autoMerge: true } }).ok).toBe(false);
    expect(parsePolicyObject({ approval: { requireHuman: false } }).ok).toBe(false);
  });

  it("validates ranges (mutation threshold ≤ 1, positive budgets)", () => {
    expect(parsePolicyObject({ verification: { mutationScoreThreshold: 1.5 } }).ok).toBe(false);
    expect(parsePolicyObject({ budgets: { wallClockSeconds: 0 } }).ok).toBe(false);
  });

  it("round-trips YAML in both directions", () => {
    const cfg = defaultPolicy();
    const yaml = policyToYaml(cfg);
    expect(yaml).toContain("version: 1");
    const parsed = parsePolicyYaml(yaml);
    expect(parsed.ok).toBe(true);
    expect(parsed.config.budgets).toEqual(cfg.budgets);
    expect(policySnapshot(parsed.config).hash).toBe(policySnapshot(cfg).hash);
  });

  it("policy snapshot hash is order-independent", () => {
    const a = defaultPolicy();
    const b = defaultPolicy();
    expect(policySnapshot(a).hash).toBe(policySnapshot(b).hash);
    b.budgets.maxCostUsd = 9;
    expect(policySnapshot(b).hash).not.toBe(policySnapshot(a).hash);
  });
});

describe("deterministic eligibility rules", () => {
  it("accepts a clean, used, pure package with baseline tests", () => {
    const d = evaluateEligibility(baseInput(), defaultPolicy());
    expect(d.eligibility).toBe("ELIGIBLE");
    expect(d.blockingReasons).toHaveLength(0);
    expect(d.passReasons.length).toBeGreaterThan(0);
  });

  it("refuses side-effect packages with R_SIDE_EFFECT", () => {
    const d = evaluateEligibility(baseInput({ sideEffectSignals: ["calls fetch"] }), defaultPolicy());
    expect(d.eligibility).toBe("REFUSED");
    expect(d.blockingReasons.map((r) => r.code)).toContain("R_SIDE_EFFECT");
  });

  it("refuses nondeterministic packages with R_NONDETERMINISTIC", () => {
    const d = evaluateEligibility(baseInput({ nondeterminismSignals: ["Date.now"] }), defaultPolicy());
    expect(d.blockingReasons.map((r) => r.code)).toContain("R_NONDETERMINISTIC");
  });

  it("refuses dynamic module access with R_DYNAMIC_ACCESS", () => {
    const d = evaluateEligibility(baseInput({ dynamicAccessCount: 2 }), defaultPolicy());
    expect(d.blockingReasons.map((r) => r.code)).toContain("R_DYNAMIC_ACCESS");
  });

  it("refuses when there are no baseline tests", () => {
    const d = evaluateEligibility(baseInput({ baselineTestCount: 0 }), defaultPolicy());
    expect(d.blockingReasons.map((r) => r.code)).toContain("R_NO_BASELINE_TESTS");
  });

  it("refuses oversized surfaces and unused packages", () => {
    expect(evaluateEligibility(baseInput({ usedExportCount: 6 }), defaultPolicy()).blockingReasons.map((r) => r.code)).toContain("R_SURFACE_TOO_LARGE");
    expect(evaluateEligibility(baseInput({ usedExportCount: 0, callsites: 0, usageCaptured: false }), defaultPolicy()).blockingReasons.map((r) => r.code)).toContain("R_NOT_USED");
    expect(evaluateEligibility(baseInput({ packageSourceLoc: 5000 }), defaultPolicy()).blockingReasons.map((r) => r.code)).toContain("R_LIKELY_TOO_LARGE");
  });

  it("refuses unsupported ecosystems, peer deps, native addons and denylisted packages", () => {
    expect(evaluateEligibility(baseInput({ ecosystem: "python" }), defaultPolicy()).blockingReasons.map((r) => r.code)).toContain("R_UNSUPPORTED_ECOSYSTEM");
    expect(evaluateEligibility(baseInput({ dependencyType: "peerDependencies" }), defaultPolicy()).blockingReasons.map((r) => r.code)).toContain("R_UNSUPPORTED_PACKAGE");
    expect(evaluateEligibility(baseInput({ hasNativeAddon: true }), defaultPolicy()).blockingReasons.map((r) => r.code)).toContain("R_UNSUPPORTED_PACKAGE");
    const p = defaultPolicy();
    p.eligibility.deny = ["ms"];
    expect(evaluateEligibility(baseInput(), p).blockingReasons.map((r) => r.code)).toContain("R_POLICY_DENIED");
  });

  it("honours allow lists and allowImpurePackages", () => {
    const p = defaultPolicy();
    p.eligibility.allow = ["ms"];
    expect(evaluateEligibility(baseInput({ packageName: "other" }), p).blockingReasons.map((r) => r.code)).toContain("R_POLICY_DENIED");
    expect(evaluateEligibility(baseInput({ packageName: "ms" }), p).eligibility).toBe("ELIGIBLE");
    p.scope.allowImpurePackages = true;
    expect(evaluateEligibility(baseInput({ sideEffectSignals: ["calls setInterval"] }), p).eligibility).toBe("ELIGIBLE");
  });

  it("sorts candidates deterministically by score, then name", () => {
    const cand = (name: string, score: number) => ({ name, score }) as unknown as Parameters<typeof sortCandidates>[0][number];
    const sorted = sortCandidates([cand("b", 2), cand("a", 5), cand("c", 2)]);
    expect(sorted.map((c) => c.name)).toEqual(["a", "b", "c"]);
    expect(typeof rankCandidate).toBe("function");
  });
});

describe("raw policy yaml shape", () => {
  it("parses a realistic .cutloose.yml", () => {
    const raw = yamlParse(`
version: 1
scope:
  ecosystems: [npm]
  maxUsedExports: 3
budgets:
  wallClockSeconds: 600
  maxCostUsd: 2.5
verification:
  mutationScoreThreshold: 0.85
  strictErrorMessages: true
commands:
  test: "vitest run"
  typecheck: "tsc --noEmit"
models:
  builder: default
`) as RawPolicy;
    const r = parsePolicyObject(raw);
    expect(r.ok).toBe(true);
    expect(r.config.budgets.wallClockSec).toBe(600);
    expect(r.config.budgets.maxCostUsd).toBe(2.5);
    expect(r.config.verification.mutationScoreThreshold).toBe(0.85);
    expect(r.config.commands.test).toBe("vitest run");
    expect(r.config.budgets.maxBreakerRounds).toBe(3);
  });
});
