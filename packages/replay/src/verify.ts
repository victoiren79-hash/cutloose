import {
  canonicalJson,
  sha256Ref,
  type Candidate,
  type ContractSpec,
  type Counterexample,
  type EvidenceRecord,
  type GateReport,
  type ProofBundle,
  type TrialOutcome,
} from "@cutloose/core";
import { proofContentHash, verifyLedgerRecords, verifyProofSignature } from "@cutloose/engine";
import type { ReplayCheck, TrialBundle } from "./types.js";

export interface IntegrityResult {
  ok: boolean;
  checks: ReplayCheck[];
  proof: ProofBundle | null;
  evidence: { ok: boolean; count: number; headHash: string; error?: string };
  contract: ContractSpec | null;
  artifacts: {
    candidate: Candidate | null;
    gateReport: GateReport | null;
    counterexamples: Counterexample[] | null;
  };
}

export function parseArtifact<T>(artifacts: Record<string, Buffer>, name: string): T | null {
  const buf = artifacts[name];
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function outcomeForTrialState(state: TrialBundle["trial"]["state"]): TrialOutcome {
  switch (state) {
    case "AWAITING_APPROVAL":
    case "SHIPPED":
      return "SHIPPED";
    case "REFUSED":
      return "REFUSED";
    case "UNPROVEN":
      return "UNPROVEN";
    case "CANCELLED":
      return "CANCELLED";
    default:
      return "FAILED";
  }
}

/**
 * Offline bundle integrity verification: proof signature, evidence hash chain,
 * artifact content hashes, contract/corpus hashes, candidate hashes, gate binding,
 * counterexample closure and outcome binding. No execution, no network, no keys.
 */
export function verifyBundleIntegrity(bundle: TrialBundle): IntegrityResult {
  const checks: ReplayCheck[] = [];
  const add = (id: string, name: string, ok: boolean, message: string, details?: unknown): void => {
    checks.push({ id, name, ok, message, ...(details !== undefined ? { details } : {}) });
  };
  const { trial, artifacts } = bundle;

  // P1 — proof present & schema
  const proofBuf = artifacts["proof.json"] ?? (bundle.proof ? Buffer.from(JSON.stringify(bundle.proof), "utf8") : undefined);
  let proof: ProofBundle | null = null;
  let proofErr = "";
  if (proofBuf) {
    try {
      proof = JSON.parse(proofBuf.toString("utf8")) as ProofBundle;
    } catch (e) {
      proofErr = e instanceof Error ? e.message : String(e);
    }
  }
  add(
    "P1",
    "Proof bundle present & schema-valid",
    Boolean(proof) && proof?.schemaVersion === "1.0" && proof?.trialId === trial.id,
    proof ? `proof ${proof.proofId} · schema ${proof.schemaVersion} · trial ${proof.trialId}` : `missing or unparsable proof.json ${proofErr}`,
  );

  // P2 — signature
  if (proof) {
    const sig = verifyProofSignature(proof);
    add("P2", "Ed25519 proof signature", sig.ok, sig.ok ? `valid signature over canonical proof content (${proof.signature?.algorithm})` : sig.error ?? "invalid signature");
  } else {
    add("P2", "Ed25519 proof signature", false, "not verifiable: proof missing");
  }

  // P3 — evidence hash chain
  let evidence: EvidenceRecord[] = [];
  let parseErr: string | undefined;
  try {
    evidence = bundle.evidenceRaw
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as EvidenceRecord);
  } catch (e) {
    parseErr = e instanceof Error ? e.message : String(e);
  }
  const ledger = parseErr ? { ok: false, error: parseErr, headHash: "genesis", count: evidence.length } : verifyLedgerRecords(evidence);
  add(
    "P3",
    "Evidence hash chain",
    ledger.ok,
    ledger.ok
      ? `${ledger.count} records chained; head ${ledger.headHash.slice(0, 24)}…`
      : `chain invalid: ${ledger.error ?? "unknown error"} (${ledger.count} records read)`,
  );

  // P4 — proof <-> ledger binding (the proof anchors the chain at the record that existed when it was signed;
  // later records such as approval_requested / pr_opened extend the same chain).
  if (proof) {
    const n = proof.evidence.count;
    let bind = false;
    let msg = "";
    if (n <= 0 || n > evidence.length) {
      msg = `proof anchors ${n} record(s) but the ledger has ${evidence.length}`;
    } else {
      const prefixOk = verifyLedgerRecords(evidence.slice(0, n));
      const anchored = evidence[n - 1]?.hash === proof.evidence.headHash;
      bind = prefixOk.ok && anchored;
      if (bind) {
        const extra = evidence.length - n;
        msg = `proof anchors chain at record ${n}/${evidence.length} (${proof.evidence.headHash.slice(0, 20)}…)${extra > 0 ? `; ${extra} later record(s) extend the same chain` : ""}`;
      } else if (!anchored) {
        msg = `record ${n} hash ${String(evidence[n - 1]?.hash).slice(0, 20)}… ≠ proof head ${String(proof.evidence.headHash).slice(0, 20)}…`;
      } else {
        msg = `prefix chain invalid: ${prefixOk.error ?? "unknown error"}`;
      }
    }
    add("P4", "Proof ↔ ledger head binding", bind, msg);
  } else {
    add("P4", "Proof ↔ ledger head binding", false, "not verifiable: proof missing");
  }

  // P5 — artifact content hashes
  const artifactProblems: string[] = [];
  for (const [name, ref] of Object.entries(trial.artifacts)) {
    const buf = artifacts[name];
    if (!buf) {
      artifactProblems.push(`${name}: missing`);
      continue;
    }
    if (sha256Ref(buf) !== ref) artifactProblems.push(`${name}: sha256 mismatch`);
  }
  add(
    "P5",
    "Artifact content hashes",
    artifactProblems.length === 0,
    artifactProblems.length === 0
      ? `${Object.keys(trial.artifacts).length} artifacts match their recorded sha256`
      : `${artifactProblems.length} problem(s): ${artifactProblems.slice(0, 5).join("; ")}`,
    artifactProblems.length ? artifactProblems : undefined,
  );

  // P6 — contract & corpus hashes
  const shippedLike = trial.state === "AWAITING_APPROVAL" || trial.state === "SHIPPED";
  const contract = parseArtifact<ContractSpec>(artifacts, "contract.json");
  const problems6: string[] = [];
  if (!contract && !shippedLike) {
    add("P6", "Contract & corpus hash locks", true, "not applicable: the trial stopped before a contract was locked (no corpus was used for a verdict)");
  } else {
  if (!contract) problems6.push("contract.json missing");
  else {
    const { contractHash: _ch, ...body } = contract;
    const recomputed = sha256Ref(canonicalJson(body));
    if (recomputed !== contract.contractHash) problems6.push(`contractHash ${String(contract.contractHash).slice(0, 24)}… ≠ recomputed ${recomputed.slice(0, 24)}…`);
    if (proof && proof.contractHash !== contract.contractHash) problems6.push("proof.contractHash ≠ contract.contractHash");
    const pubHash = sha256Ref(canonicalJson(contract.publicCases));
    if (pubHash !== contract.publicCorpusHash) problems6.push("publicCases hash ≠ contract.publicCorpusHash");
    if (proof && proof.corpora.publicHash !== contract.publicCorpusHash) problems6.push("proof.corpora.publicHash ≠ contract.publicCorpusHash");
    const pubDoc = parseArtifact<unknown[]>(artifacts, "public-cases.json");
    if (!pubDoc) problems6.push("public-cases.json missing");
    else if (sha256Ref(canonicalJson(pubDoc)) !== contract.publicCorpusHash) problems6.push("public-cases.json does not match the locked public corpus hash");
    const heldout = parseArtifact<{ cases: unknown[] }>(artifacts, "heldout.json");
    if (!heldout) problems6.push("heldout.json missing");
    else {
      const hHash = sha256Ref(canonicalJson(heldout.cases));
      if (hHash !== contract.heldoutCorpusHash) problems6.push("held-out corpus hash mismatch");
      if (proof && proof.corpora.heldoutHash !== contract.heldoutCorpusHash) problems6.push("proof.corpora.heldoutHash ≠ contract.heldoutCorpusHash");
      if (heldout.cases.length !== contract.heldoutCaseCount) problems6.push(`heldout case count ${heldout.cases.length} ≠ contract ${contract.heldoutCaseCount}`);
    }
  }
  add(
    "P6",
    "Contract & corpus hash locks",
    problems6.length === 0,
    problems6.length === 0 ? "contract hash, public corpus hash and held-out corpus hash all recompute and bind to the proof" : problems6.join("; "),
  );
  }

  // P7 — candidate hashes
  const candidate = parseArtifact<Candidate>(artifacts, "candidate.json");
  const problems7: string[] = [];
  if (!candidate && !shippedLike) {
    add("P7", "Candidate artifact hashes", true, "not applicable: the trial stopped before any candidate was built");
  } else {
  if (!candidate) problems7.push("candidate.json missing");
  else if (proof) {
    if (candidate.entry !== proof.candidate.entry) problems7.push(`entry ${candidate.entry} ≠ proof ${proof.candidate.entry}`);
    if (candidate.files.length !== proof.candidate.files.length) problems7.push(`file count ${candidate.files.length} ≠ proof ${proof.candidate.files.length}`);
    for (const pf of proof.candidate.files) {
      const cf = candidate.files.find((f) => f.path.replace(/\\/g, "/") === pf.path);
      if (!cf) {
        problems7.push(`${pf.path}: missing from candidate artifact`);
        continue;
      }
      if (sha256Ref(cf.content) !== pf.sha256) problems7.push(`${pf.path}: sha256 ≠ proof`);
    }
  }
  add(
    "P7",
    "Candidate artifact hashes",
    problems7.length === 0,
    problems7.length === 0 ? `${candidate?.files.length ?? 0} candidate file(s) match proof hashes` : problems7.join("; "),
  );
  }

  // P8 — gate binding
  const gateReport = parseArtifact<GateReport>(artifacts, "gate-report.json");
  if (shippedLike) {
    if (proof && gateReport) {
      const same = canonicalJson(gateReport) === canonicalJson(proof.gate);
      add("P8", "Gate report ↔ proof binding", same, same ? `gate ${gateReport.verdict}, ${gateReport.checks.length} checks identical to proof.gate` : "gate-report.json differs from proof.gate");
    } else {
      add("P8", "Gate report ↔ proof binding", false, "gate-report.json or proof missing");
    }
  } else {
    const ok8 = Boolean(proof) && proof!.gate.verdict !== "PASS";
    add(
      "P8",
      "Gate report ↔ proof binding",
      ok8,
      ok8
        ? `non-shipped proof: gate verdict ${proof!.gate.verdict}${proof!.gate.failureCode ? ` (${proof!.gate.failureCode})` : ""}; no gate-report artifact required`
        : "non-shipped proof must not carry a passing gate verdict",
    );
  }

  // P9 — counterexamples closed
  const counterexamples = parseArtifact<Counterexample[]>(artifacts, "counterexamples.json");
  const problems9: string[] = [];
  if (!counterexamples && !shippedLike) {
    add("P9", "No open counterexamples", true, "no counterexamples recorded (the trial stopped before a candidate was tested)");
  } else {
    if (!counterexamples) problems9.push("counterexamples.json missing");
    else {
      if (proof && canonicalJson(counterexamples) !== canonicalJson(proof.counterexamples)) problems9.push("counterexamples.json differs from proof.counterexamples");
      const open = counterexamples.filter((c) => c.status === "OPEN");
      if (open.length) problems9.push(`${open.length} open counterexample(s): ${open.map((c) => c.id).join(", ")}`);
    }
    add("P9", "No open counterexamples", problems9.length === 0, problems9.length === 0 ? `${counterexamples?.length ?? 0} counterexample(s), all resolved` : problems9.join("; "));
  }

  // P10 — outcome & bindings
  let ok10 = false;
  let msg10 = "not verifiable: proof missing";
  if (proof) {
    const expected = outcomeForTrialState(trial.state);
    const problems: string[] = [];
    if (proof.outcome !== expected) problems.push(`proof outcome ${proof.outcome} vs trial state ${trial.state}`);
    if (proof.target.name !== trial.target.name || proof.target.version !== trial.target.version) problems.push("target mismatch");
    if (proof.repo.fullName !== trial.repo.fullName) problems.push("repo name mismatch");
    if (proof.repo.commitSha !== trial.repo.commitSha) problems.push("repo commit mismatch");
    if (proof.trialId !== trial.id) problems.push("trial id mismatch");
    ok10 = problems.length === 0;
    msg10 = ok10 ? `outcome ${proof.outcome} consistent with trial state ${trial.state}; target ${proof.target.name}@${proof.target.version}` : problems.join("; ");
  }
  add("P10", "Outcome, target & repo binding", ok10, msg10);

  // P11 — required artifacts for a shipped proof
  if (shippedLike) {
    const required = [
      "policy.json",
      "baseline.json",
      "contract.json",
      "public-cases.json",
      "heldout.json",
      "candidate.json",
      "counterexamples.json",
      "corpus.json",
      "corpus-expected.json",
      "mutation-corpus.json",
      "mutation-report.json",
      "differential.json",
      "gate-input.json",
      "gate-report.json",
      "original-package.json",
      "changes.json",
      "changes.patch",
      "pr-plan.json",
      "proof.json",
    ];
    const missing = required.filter((n) => !artifacts[n]);
    add("P11", "Replay-required artifacts present", missing.length === 0, missing.length === 0 ? `${required.length} artifacts present` : `missing: ${missing.join(", ")}`);
  } else {
    add("P11", "Replay-required artifacts present", true, "not a shipped proof; full artifact set not required", { skipped: true });
  }

  return {
    ok: checks.filter((c) => !c.skipped).every((c) => c.ok),
    checks,
    proof,
    evidence: ledger,
    contract,
    artifacts: { candidate, gateReport, counterexamples },
  };
}

/** Standalone verification for a proof.json file (no trial bundle needed). */
export function verifyProofStandalone(proof: ProofBundle): { ok: boolean; checks: ReplayCheck[]; contentHash: string } {
  const checks: ReplayCheck[] = [];
  const add = (id: string, name: string, ok: boolean, message: string): void => {
    checks.push({ id, name, ok, message });
  };
  add("S1", "Schema", proof.schemaVersion === "1.0" && typeof proof.trialId === "string" && typeof proof.proofId === "string", `schema ${proof.schemaVersion}, proof ${proof.proofId}, trial ${proof.trialId}`);
  const sig = verifyProofSignature(proof);
  add("S2", "Signature", sig.ok, sig.ok ? `valid Ed25519 signature (public key ${proof.signature?.publicKey.split("\n")[1]?.slice(0, 16) ?? "?"}…)` : sig.error ?? "invalid");
  let contentHash = "";
  try {
    contentHash = proofContentHash(proof);
    add("S3", "Canonical content hash", contentHash.startsWith("sha256:"), contentHash);
  } catch (e) {
    add("S3", "Canonical content hash", false, e instanceof Error ? e.message : String(e));
  }
  const gateOk = Boolean(proof.gate) && Array.isArray(proof.gate.checks) && proof.gate.checks.length > 0;
  add("S4", "Gate report present", gateOk, gateOk ? `${proof.gate.verdict} with ${proof.gate.checks.length} checks` : "missing gate report");
  const linked = Boolean(proof.contractHash && proof.corpora?.publicHash && proof.corpora?.heldoutHash && proof.evidence?.headHash);
  add("S5", "Evidence & hash references present", linked, linked ? `contract ${proof.contractHash.slice(0, 20)}… · ledger head ${proof.evidence.headHash.slice(0, 20)}… (${proof.evidence.count} records)` : "missing hash references");
  return { ok: checks.every((c) => c.ok), checks, contentHash };
}
