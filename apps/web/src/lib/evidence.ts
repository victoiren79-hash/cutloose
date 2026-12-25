import type { EvidenceRecord } from "./types";
import { safeJson, truncate } from "./format";

export function evidenceTypeLabel(type: string): string {
  return type
    .split("_")
    .map((w) => (w.length <= 3 && w === w.toLowerCase() ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/** A one-line, human-readable summary of an evidence record's structured payload. */
export function evidenceSummary(rec: EvidenceRecord): string {
  const p = (rec.payload ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  switch (rec.type) {
    case "trial_opened": {
      const target = (p.target ?? {}) as { name?: string; version?: string };
      const repo = (p.repo ?? {}) as { fullName?: string; commitSha?: string };
      return `Trial opened for ${target.name}@${target.version} on ${repo.fullName} @ ${(repo.commitSha ?? "").slice(0, 8)}`;
    }
    case "baseline_snapshot": {
      const b = (p.baseline ?? p) as { passed?: number; failed?: number; skipped?: number; runner?: string };
      return `Baseline ${b.passed ?? 0} passed, ${b.failed ?? 0} failed, ${b.skipped ?? 0} skipped${b.runner ? ` (${b.runner})` : ""}`;
    }
    case "eligibility_decision": {
      const decision = s(p.decision ?? p.eligibility ?? p.result);
      const reasons = Array.isArray(p.reasons) ? (p.reasons as { code?: string }[]).map((r) => r.code).filter(Boolean).join(", ") : "";
      const codes = reasons || (Array.isArray(p.reasonCodes) ? (p.reasonCodes as string[]).join(", ") : "");
      return `${decision || "Decision"}${codes ? ` — ${codes}` : ""}`;
    }
    case "contract_frozen": {
      const symbols = Array.isArray(p.usedSymbols) ? p.usedSymbols.length : undefined;
      const cases = num(p.capturedCases) ?? num(p.caseCount) ?? (Array.isArray(p.publicCases) ? p.publicCases.length : undefined);
      const hash = s(p.contractHash);
      return `Contract frozen${symbols !== undefined ? ` · ${symbols} symbol(s)` : ""}${cases !== undefined ? ` · ${cases} captured case(s)` : ""}${hash ? ` · ${hash.slice(0, 19)}…` : ""}`;
    }
    case "candidate_created": {
      const loc = num(p.loc) ?? num(p.locTotal);
      return `Candidate v${s(p.version) || "?"}${loc !== undefined ? ` · ${loc} LOC` : ""}${p.entry ? ` · ${s(p.entry)}` : ""}`;
    }
    case "breaker_batch":
    case "breaker_round": {
      const parts = [`Breaker round ${s(p.round) || "?"}`];
      if (num(p.cases) !== undefined) parts.push(`${num(p.cases)} input(s)`);
      if (num(p.mismatches) !== undefined) parts.push(`${num(p.mismatches)} mismatch(es)`);
      if (num(p.newCounterexamples) !== undefined) parts.push(`${num(p.newCounterexamples)} new counterexample(s)`);
      return parts.join(" · ");
    }
    case "counterexample_found": {
      const id = s(p.id) || s(p.counterexampleId) || "CX";
      return `${id} ${s(p.input) || s(p.inputExpr)}${p.summary ? ` — ${s(p.summary)}` : p.diffSummary ? ` — ${s(p.diffSummary)}` : ""}`;
    }
    case "counterexample_fixed": {
      const id = s(p.id) || s(p.counterexampleId) || "CX";
      return `${id} fixed in candidate v${s(p.candidateVersion) || "?"}`;
    }
    case "gate_check": {
      return `${s(p.id) || "G?"} ${s(p.name) || "check"}: ${s(p.status) || "?"}${p.message ? ` — ${s(p.message)}` : ""}`;
    }
    case "gate_result":
    case "gate_completed": {
      const checks = Array.isArray(p.checks) ? p.checks.length : undefined;
      return `Gate verdict ${s(p.verdict) || "?"}${checks !== undefined ? ` · ${checks} checks` : ""}${p.failureCode ? ` · ${s(p.failureCode)}` : ""}`;
    }
    case "proof_signed": {
      const count = num(p.evidenceCount) ?? num(p.count);
      return `Proof ${s(p.proofId) || "signed"}${p.outcome ? ` · ${s(p.outcome)}` : ""}${count !== undefined ? ` · ${count} evidence records anchored` : ""}`;
    }
    case "refusal": {
      return `Refused${p.code ? ` (${s(p.code)})` : ""}${p.reason ? ` — ${truncate(s(p.reason), 150)}` : ""}`;
    }
    case "approval_recorded": {
      return `Human approval recorded${p.approvedBy ? ` by ${s(p.approvedBy)}` : ""}${p.branch ? ` · branch ${s(p.branch)}` : ""}`;
    }
    case "pr_opened":
    case "shipped": {
      return `${s(p.message) || "Shipped"}${p.url ? ` — ${s(p.url)}` : p.branch ? ` · branch ${s(p.branch)}` : ""}`;
    }
    default: {
      const keys = Object.keys(p);
      if (keys.length === 0) return "—";
      if (keys.length <= 3 && keys.every((k) => typeof p[k] === "string" || typeof p[k] === "number" || typeof p[k] === "boolean")) {
        return keys.map((k) => `${k}: ${s(p[k])}`).join(" · ");
      }
      return truncate(safeJson(p).replace(/\s+/g, " "), 150);
    }
  }
}
