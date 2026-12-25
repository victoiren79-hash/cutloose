import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProofBundle } from "@cutloose/core";
import {
  loadBundleFromDir,
  replayTrialBundle,
  verifyBundleIntegrity,
  verifyProofStandalone,
  type ReplayCheck,
  type TrialBundle,
} from "@cutloose/replay";

const fixtureDir = resolve("evals/fixtures/trial-ms");
const refusalDir = resolve("evals/fixtures/refusal-vitest");

function cloneBundle(b: TrialBundle): TrialBundle {
  const artifacts: Record<string, Buffer> = {};
  for (const [k, v] of Object.entries(b.artifacts)) artifacts[k] = Buffer.from(v);
  return {
    trial: JSON.parse(JSON.stringify(b.trial)),
    artifacts,
    evidenceRaw: b.evidenceRaw,
    eventsRaw: b.eventsRaw,
    proof: b.proof ? (JSON.parse(JSON.stringify(b.proof)) as ProofBundle) : null,
    source: { ...b.source },
  };
}

function check(checks: ReplayCheck[], id: string): ReplayCheck {
  const c = checks.find((x) => x.id === id);
  if (!c) throw new Error(`missing check ${id}`);
  return c;
}

describe("bundle integrity verification", () => {
  it("verifies the committed ms removal fixture end to end", () => {
    const bundle = loadBundleFromDir(fixtureDir);
    expect(bundle.trial.state).toBe("SHIPPED");
    const r = verifyBundleIntegrity(bundle);
    const failed = r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.message}`);
    expect(failed).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.proof?.outcome).toBe("SHIPPED");
    expect(r.proof?.target).toMatchObject({ name: "ms", version: "2.1.3" });
    expect(r.proof?.gate.verdict).toBe("PASS");
    expect(check(r.checks, "P2").message).toContain("valid signature");
    expect(check(r.checks, "P3").message).toContain("records chained");
    // The committed fixture includes the post-proof shipping records (approval + PR opened).
    expect(check(r.checks, "P4").message).toMatch(/anchors chain at record \d+\/\d+/);
  });

  it("verifies the refusal fixture without requiring candidate artifacts", () => {
    const bundle = loadBundleFromDir(refusalDir);
    expect(bundle.trial.state).toBe("REFUSED");
    const r = verifyBundleIntegrity(bundle);
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
    expect(r.proof?.outcome).toBe("REFUSED");
    expect(r.proof?.gate.verdict).toBe("FAIL");
    expect(r.proof?.gate.failureCode).toBe("R_SIDE_EFFECT");
  });

  it("rejects a proof with a tampered gate metric (signature + proof hash)", () => {
    const b = cloneBundle(loadBundleFromDir(fixtureDir));
    const p = b.proof!;
    p.gate.metrics.mutationScore = 0.99;
    b.artifacts["proof.json"] = Buffer.from(JSON.stringify(p, null, 2) + "\n", "utf8");
    const r = verifyBundleIntegrity(b);
    expect(r.ok).toBe(false);
    expect(check(r.checks, "P2").ok).toBe(false);
    expect(check(r.checks, "P5").ok).toBe(false);
    expect(check(r.checks, "P8").ok).toBe(false);
  });

  it("rejects a tampered artifact content hash", () => {
    const b = cloneBundle(loadBundleFromDir(fixtureDir));
    const gate = JSON.parse(b.artifacts["gate-report.json"].toString("utf8"));
    gate.metrics.mutationScore = 0.99;
    b.artifacts["gate-report.json"] = Buffer.from(JSON.stringify(gate, null, 2) + "\n", "utf8");
    const r = verifyBundleIntegrity(b);
    expect(r.ok).toBe(false);
    expect(check(r.checks, "P5").ok).toBe(false);
    expect(check(r.checks, "P8").ok).toBe(false);
    expect(check(r.checks, "P2").ok).toBe(true); // proof itself untouched
  });

  it("rejects tampered candidate files (artifact hash and proof binding)", () => {
    const b = cloneBundle(loadBundleFromDir(fixtureDir));
    const cand = JSON.parse(b.artifacts["candidate.json"].toString("utf8"));
    cand.files[0].content = cand.files[0].content.replace("365.25", "365");
    b.artifacts["candidate.json"] = Buffer.from(JSON.stringify(cand, null, 2) + "\n", "utf8");
    const r = verifyBundleIntegrity(b);
    expect(r.ok).toBe(false);
    expect(check(r.checks, "P5").ok).toBe(false);
    expect(check(r.checks, "P7").ok).toBe(false);
  });

  it("detects a rewritten evidence record (hash chain break)", () => {
    const b = cloneBundle(loadBundleFromDir(fixtureDir));
    const lines = b.evidenceRaw.split("\n").filter(Boolean);
    const rec = JSON.parse(lines[2]);
    rec.payload = { ...rec.payload, tampered: true };
    lines[2] = JSON.stringify(rec);
    b.evidenceRaw = lines.join("\n") + "\n";
    const r = verifyBundleIntegrity(b);
    expect(r.ok).toBe(false);
    expect(check(r.checks, "P3").ok).toBe(false);
    expect(check(r.checks, "P4").ok).toBe(false);
  });

  it("detects a deleted evidence record", () => {
    const b = cloneBundle(loadBundleFromDir(fixtureDir));
    const lines = b.evidenceRaw.split("\n").filter(Boolean);
    lines.splice(1, 1);
    b.evidenceRaw = lines.join("\n") + "\n";
    const r = verifyBundleIntegrity(b);
    expect(r.ok).toBe(false);
    expect(check(r.checks, "P3").ok).toBe(false);
  });

  it("detects a tampered contract (contract hash recomputation)", () => {
    const b = cloneBundle(loadBundleFromDir(fixtureDir));
    const contract = JSON.parse(b.artifacts["contract.json"].toString("utf8"));
    contract.knownConstraints.push("tampered constraint");
    b.artifacts["contract.json"] = Buffer.from(JSON.stringify(contract, null, 2) + "\n", "utf8");
    const r = verifyBundleIntegrity(b);
    expect(r.ok).toBe(false);
    expect(check(r.checks, "P5").ok).toBe(false);
    expect(check(r.checks, "P6").ok).toBe(false);
  });

  it("standalone proof verification checks signature and canonical hash", () => {
    const bundle = loadBundleFromDir(fixtureDir);
    const r = verifyProofStandalone(bundle.proof!);
    expect(r.ok).toBe(true);
    expect(r.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    const tampered = JSON.parse(JSON.stringify(bundle.proof!)) as ProofBundle;
    tampered.knownGaps.push("sneaky");
    expect(verifyProofStandalone(tampered).ok).toBe(false);
  });
});

describe("bundle-only replay", () => {
  it("re-executes the differential corpus and similarity from artifacts alone", async () => {
    const bundle = loadBundleFromDir(fixtureDir);
    const report = await replayTrialBundle(bundle, { repoPath: null, runMutation: false, workRoot: resolve(".cutloose/tmp/test-replay") });
    const failed = report.checks.filter((c) => !c.ok && !c.skipped).map((c) => `${c.id}: ${c.message}`);
    expect(failed).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.mode).toBe("bundle-replay");
    expect(report.recomputed?.mismatches).toBe(0);
    expect(report.recomputed?.invalid).toBe(0);
    expect(report.recomputed?.expectedDrift).toBe(0);
    expect(report.recomputed?.totalCases).toBeGreaterThan(400);
    expect(report.recomputed?.similarityScore).toBeGreaterThan(0);
    expect(report.recomputed?.similarityScore).toBeLessThan(0.2);
    expect(check(report.checks, "R7").skipped).toBe(true);
    expect(check(report.checks, "R6").skipped).toBe(true);
  });

  it("verifies a refusal trial as hashes-only without trying to replay a non-existent candidate", async () => {
    const bundle = loadBundleFromDir(refusalDir);
    const report = await replayTrialBundle(bundle, { repoPath: null, runMutation: false });
    expect(report.ok).toBe(true);
    expect(report.mode).toBe("hashes-only");
    expect(report.checks.some((c) => c.id === "R0" && c.ok)).toBe(true);
  });
});
