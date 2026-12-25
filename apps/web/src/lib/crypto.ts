import { createHash, verify as cryptoVerify } from "node:crypto";
import type { EvidenceRecord, GateReport, IntegrationResult, ProofBundle, Trial } from "./types";

/** Deterministic JSON stringification with sorted keys — mirrors the core package's canonicalJson. */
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

export function sha256Hex(data: string | Uint8Array): string {
  const h = createHash("sha256");
  h.update(data);
  return h.digest("hex");
}

export function sha256Ref(data: string | Uint8Array): string {
  return `sha256:${sha256Hex(data)}`;
}

export function verifyEvidenceChain(records: EvidenceRecord[]): { ok: boolean; error?: string; headHash: string; count: number } {
  let prev = "genesis";
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const expectedId = `E-${String(i + 1).padStart(4, "0")}`;
    if (r.id !== expectedId) return { ok: false, error: `unexpected id ${r.id} at index ${i}`, headHash: prev, count: records.length };
    if (r.prevHash !== prev) return { ok: false, error: `prevHash mismatch at ${r.id}`, headHash: prev, count: records.length };
    const { hash: _h, ...rest } = r;
    const expected = sha256Ref(prev + canonicalJson(rest));
    if (r.hash !== expected) return { ok: false, error: `hash mismatch at ${r.id}`, headHash: prev, count: records.length };
    prev = r.hash;
  }
  return { ok: true, headHash: prev, count: records.length };
}

export function verifyProofSignature(proof: ProofBundle): { ok: boolean; error?: string } {
  if (!proof.signature) return { ok: false, error: "proof is not signed" };
  if (proof.signature.algorithm !== "ed25519") return { ok: false, error: `unsupported signature algorithm: ${proof.signature.algorithm}` };
  try {
    const { signature: _sig, ...rest } = proof;
    const data = Buffer.from(canonicalJson(rest), "utf8");
    const ok = cryptoVerify(null, data, proof.signature.publicKey, Buffer.from(proof.signature.signature, "base64"));
    return ok ? { ok: true } : { ok: false, error: "signature does not match proof payload" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Local, independent integrity check of a trial bundle as rendered in the UI:
 * evidence hash chain, proof signature, artifact hashes, contract/corpus hashes,
 * candidate hashes, gate binding, counterexample closure and outcome binding.
 */
export function checkBundleIntegrity(args: {
  trial: Trial;
  proof: ProofBundle | null;
  gate: GateReport | null;
  evidence: EvidenceRecord[];
  artifacts: Record<string, Buffer>;
  contract: Record<string, unknown> | null;
  publicCases: unknown[] | null;
  heldout: { cases: unknown[] } | null;
  candidate: { entry: string; files: { path: string; content: string }[] } | null;
  counterexamples: { status: string }[] | null;
}): IntegrationResult {
  const { trial, proof, gate, evidence, artifacts, contract, publicCases, heldout, candidate, counterexamples } = args;
  const chain = verifyEvidenceChain(evidence);
  const sig = proof ? verifyProofSignature(proof) : { ok: false, error: "proof missing" };

  const artifactProblems: string[] = [];
  for (const [name, ref] of Object.entries(trial.artifacts)) {
    const buf = artifacts[name];
    if (!buf) {
      artifactProblems.push(`${name}: missing`);
      continue;
    }
    if (sha256Ref(buf) !== ref) artifactProblems.push(`${name}: sha256 mismatch`);
  }
  const proofArtifactHashOk = Boolean(artifacts["proof.json"]) && (!trial.artifacts["proof.json"] || sha256Ref(artifacts["proof.json"]) === trial.artifacts["proof.json"]);

  // Contract & corpus hashes
  let contractHashOk = false;
  let corpusHashOk = false;
  if (contract) {
    const { contractHash, ...body } = contract as { contractHash?: string } & Record<string, unknown>;
    const recomputed = sha256Ref(canonicalJson(body));
    contractHashOk = recomputed === contractHash && Boolean(proof) && proof!.contractHash === contractHash;
    const pubHash = publicCases ? sha256Ref(canonicalJson(publicCases)) : null;
    const heldHash = heldout ? sha256Ref(canonicalJson(heldout.cases)) : null;
    corpusHashOk =
      Boolean(pubHash) &&
      pubHash === (contract as { publicCorpusHash?: string }).publicCorpusHash &&
      proof?.corpora.publicHash === pubHash &&
      Boolean(heldHash) &&
      heldHash === (contract as { heldoutCorpusHash?: string }).heldoutCorpusHash &&
      proof?.corpora.heldoutHash === heldHash;
  }

  // Candidate hashes
  let candidateHashOk = false;
  if (candidate && proof) {
    let ok = candidate.entry === proof.candidate.entry && candidate.files.length === proof.candidate.files.length;
    for (const pf of proof.candidate.files) {
      const cf = candidate.files.find((f) => f.path.replace(/\\/g, "/") === pf.path);
      if (!cf || sha256Ref(cf.content) !== pf.sha256) ok = false;
    }
    candidateHashOk = ok;
  }

  const gateBindingOk = Boolean(proof && gate) && canonicalJson(gate) === canonicalJson(proof!.gate);
  const counterexamplesClosed = (counterexamples ?? []).every((c) => c.status !== "OPEN") && (!proof || canonicalJson(counterexamples ?? []) === canonicalJson(proof.counterexamples));
  const shippedLike = trial.state === "AWAITING_APPROVAL" || trial.state === "SHIPPED";
  const expectedOutcome = shippedLike ? "SHIPPED" : trial.state;
  const anchored = Boolean(
    proof &&
      proof.evidence.count > 0 &&
      proof.evidence.count <= evidence.length &&
      evidence[proof.evidence.count - 1]?.hash === proof.evidence.headHash &&
      verifyEvidenceChain(evidence.slice(0, proof.evidence.count)).ok,
  );
  const outcomeBindingOk =
    Boolean(proof) &&
    proof!.trialId === trial.id &&
    proof!.outcome === expectedOutcome &&
    proof!.target.name === trial.target.name &&
    proof!.target.version === trial.target.version &&
    anchored;

  return {
    chainOk: chain.ok,
    chainCount: chain.count,
    chainHead: chain.headHash,
    ...(chain.error ? { chainError: chain.error } : {}),
    signatureOk: sig.ok,
    ...(!sig.ok && sig.error ? { signatureError: sig.error } : {}),
    proofArtifactHashOk,
    artifactsChecked: Object.keys(trial.artifacts).length,
    artifactsOk: artifactProblems.length === 0,
    artifactProblems,
    contractHashOk,
    corpusHashOk,
    candidateHashOk,
    gateBindingOk,
    counterexamplesClosed,
    outcomeBindingOk,
  };
}
