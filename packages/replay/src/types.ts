import type { ProofBundle, Trial, TrialOutcome } from "@cutloose/core";

export interface ReplayCheck {
  id: string;
  name: string;
  ok: boolean;
  /** Explicitly not executed in this mode; never counted as passed. */
  skipped?: boolean;
  message: string;
  details?: unknown;
}

/** A self-contained trial bundle: the trial record, its artifacts, ledger and event log. */
export interface TrialBundle {
  trial: Trial;
  /** Every recorded artifact keyed by artifact name (including proof.json). */
  artifacts: Record<string, Buffer>;
  evidenceRaw: string;
  eventsRaw: string;
  proof: ProofBundle | null;
  source: { kind: "store" | "dir"; path: string };
}

export interface RecomputeSummary {
  totalCases?: number;
  matched?: number;
  mismatches?: number;
  invalid?: number;
  expectedDrift?: number;
  baselineTests?: { passed: number; failed: number; skipped: number; total: number };
  afterTests?: { passed: number; failed: number; skipped: number; total: number };
  newTests?: number;
  typecheckOk?: boolean;
  mutationRecomputed?: boolean;
  mutationScore?: number;
  mutationKilled?: number;
  mutationTotal?: number;
  similarityScore?: number;
  gateVerdict?: string;
  gateChecks?: { id: string; status: string }[];
  gateMetricDrift?: string[];
}

export interface ReplayReport {
  schemaVersion: "1.0";
  trialId: string;
  proofId?: string;
  proofContentHash?: string;
  outcome?: TrialOutcome;
  ok: boolean;
  mode: "hashes-only" | "bundle-replay" | "full-replay";
  startedAt: string;
  durationMs: number;
  checks: ReplayCheck[];
  recomputed?: RecomputeSummary;
  notes: string[];
}

export interface PlantedBugResult {
  ok: boolean;
  mutant: { id: string; file: string; line: number; operator: string; description: string; before: string; after: string } | null;
  attempted: number;
  detected: boolean;
  mismatches: number;
  matched: number;
  firstCounterexample?: { input: string; expected: string; actual: string; summary: string };
  shrunk?: { from: string; to: string; steps: number };
  message: string;
}

export function allChecksOk(checks: ReplayCheck[]): boolean {
  return checks.filter((c) => !c.skipped).every((c) => c.ok);
}
