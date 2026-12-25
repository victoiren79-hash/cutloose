import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { join } from "node:path";
import {
  canonicalJson,
  countLoc,
  nowIso,
  proofId,
  sha256Ref,
  type Candidate,
  type ContractSpec,
  type Counterexample,
  type GateReport,
  type LoopStats,
  type ProofBundle,
  type TargetRef,
  type Trial,
  type TrialOutcome,
} from "@cutloose/core";
import type { Store } from "./store.js";

export interface InstanceKey {
  privateKeyPem: string;
  publicKeyPem: string;
}

/** Load or create the instance Ed25519 signing key (stored in the store root). */
export function ensureInstanceKey(store: Store): InstanceKey {
  const file = join(store.root, ".instance-key.json");
  if (existsSync(file)) {
    try {
      const k = JSON.parse(readFileSync(file, "utf8")) as InstanceKey;
      if (k.privateKeyPem && k.publicKeyPem) return k;
    } catch {
      /* regenerate */
    }
  }
  const pair = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const key: InstanceKey = { privateKeyPem: pair.privateKey, publicKeyPem: pair.publicKey };
  writeFileSync(file, JSON.stringify(key, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  return key;
}

export interface ProofBuildInput {
  trial: Trial;
  outcome: TrialOutcome;
  contract: ContractSpec;
  candidate: Candidate;
  strictErrorMessages: boolean;
  gate: GateReport;
  knownGaps: string[];
  counterexamples: Counterexample[];
  loop: LoopStats;
  agentStats: { builderModel: string; breakerModel: string; promptBundleHash: string; tokens: number; costUsd: number };
  evidence: { headHash: string; count: number };
  toolVersions: Record<string, string>;
  wallClockMs: number;
}

function unsigned(proof: ProofBundle): Omit<ProofBundle, "signature"> {
  const { signature: _sig, ...rest } = proof;
  return rest;
}

export function buildProofBundle(input: ProofBuildInput): ProofBundle {
  const { trial, contract, candidate } = input;
  const files = candidate.files.map((f) => ({ path: f.path, sha256: sha256Ref(f.content), loc: countLoc(f.content) }));
  const proof: ProofBundle = {
    schemaVersion: "1.0",
    proofId: proofId(),
    trialId: trial.id,
    outcome: input.outcome,
    repo: { fullName: trial.repo.fullName, commitSha: trial.repo.commitSha },
    target: {
      name: trial.target.name,
      version: trial.target.version,
      ...(trial.target.integrity ? { integrity: trial.target.integrity } : {}),
      ...(trial.target.license ? { license: trial.target.license } : {}),
    },
    runtime: {
      node: process.version,
      packageManager: trial.repo.packageManager,
      platform: process.platform,
      toolVersions: input.toolVersions,
    },
    contractHash: contract.contractHash,
    corpora: {
      publicHash: contract.publicCorpusHash,
      heldoutHash: contract.heldoutCorpusHash,
      capturedCases: contract.publicCases.length,
      breakerInputsEvaluated: input.loop.breakerInputsEvaluated,
      heldoutCases: contract.heldoutCaseCount,
    },
    candidate: {
      entry: candidate.entry,
      files,
      model: candidate.model,
      rationale: candidate.rationale,
    },
    agents: {
      builderModel: input.agentStats.builderModel,
      breakerModel: input.agentStats.breakerModel,
      promptBundleHash: input.agentStats.promptBundleHash,
      tokens: input.agentStats.tokens,
      costUsd: input.agentStats.costUsd,
    },
    loop: {
      ...input.loop,
      wallClockMs: input.wallClockMs,
      tokens: input.agentStats.tokens,
      costUsd: input.agentStats.costUsd,
    },
    gate: input.gate,
    knownGaps: input.knownGaps,
    counterexamples: input.counterexamples,
    evidence: input.evidence,
    replayCommand: `npx cutloose replay ${trial.id} --offline`,
    createdAt: nowIso(),
  };
  return proof;
}

export function signProof(proof: ProofBundle, key: InstanceKey): ProofBundle {
  const data = Buffer.from(canonicalJson(unsigned(proof)), "utf8");
  const sig = cryptoSign(null, data, key.privateKeyPem).toString("base64");
  return {
    ...proof,
    signature: { algorithm: "ed25519", publicKey: key.publicKeyPem, signature: sig },
  };
}

export function verifyProofSignature(proof: ProofBundle): { ok: boolean; error?: string } {
  if (!proof.signature) return { ok: false, error: "proof is not signed" };
  if (proof.signature.algorithm !== "ed25519") return { ok: false, error: `unsupported signature algorithm: ${proof.signature.algorithm}` };
  try {
    const data = Buffer.from(canonicalJson(unsigned(proof)), "utf8");
    const ok = cryptoVerify(null, data, proof.signature.publicKey, Buffer.from(proof.signature.signature, "base64"));
    return ok ? { ok: true } : { ok: false, error: "signature does not match proof payload" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Hash of the unsigned proof content (stable across signature formatting). */
export function proofContentHash(proof: ProofBundle): string {
  return sha256Ref(canonicalJson(unsigned(proof)));
}

/** A minimal gate report used when a trial terminates before the Gate runs. */
export function emptyGateReport(failureCode: string, message?: string): GateReport {
  return {
    verdict: "FAIL",
    checks: [],
    metrics: {
      capturedCases: 0,
      breakerCases: 0,
      heldoutCases: 0,
      regressionCases: 0,
      deterministicCases: 0,
      differentialCases: 0,
      mismatches: 0,
      baselineTestsBefore: { passed: 0, failed: 0, skipped: 0 },
      baselineTestsAfter: { passed: 0, failed: 0, skipped: 0 },
      newTestsAdded: 0,
      mutationScore: 0,
      similarityScore: 0,
      packagesRemoved: 0,
      transitiveRemoved: 0,
      installScriptsRemoved: 0,
      installBytesDelta: 0,
      candidateFiles: 0,
      candidateLoc: 0,
    },
    failureCode,
    generatedAt: nowIso(),
    ...(message ? { checks: [{ id: "G0", name: "Gate not run", status: "SKIPPED", evidenceIds: [], message }] } : {}),
  };
}
