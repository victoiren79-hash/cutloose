"use client";

import { useState } from "react";
import { CheckCircle2, CircleAlert, Download, LoaderCircle, MinusCircle, Play, ShieldAlert, XCircle } from "lucide-react";
import { CodeBlock } from "./CodeBlock";
import { fmtDurationMs, fmtNumber } from "@/lib/format";

interface ReplayCheck {
  id: string;
  name: string;
  ok: boolean;
  skipped?: boolean;
  message: string;
}

interface ReplayReport {
  trialId?: string;
  proofId?: string;
  proofContentHash?: string;
  outcome?: string;
  ok: boolean;
  mode?: "hashes-only" | "bundle-replay" | "full-replay";
  durationMs?: number;
  checks?: ReplayCheck[];
  notes?: string[];
  recomputed?: {
    totalCases?: number;
    matched?: number;
    mismatches?: number;
    expectedDrift?: number;
    baselineTests?: { passed: number; failed: number; total?: number };
    afterTests?: { passed: number; failed: number; total?: number };
    newTests?: number;
    typecheckOk?: boolean;
    mutationRecomputed?: boolean;
    mutationScore?: number;
    mutationKilled?: number;
    mutationTotal?: number;
    similarityScore?: number;
    gateVerdict?: string;
    gateMetricDrift?: string[];
  };
  error?: string;
}

const MODE_LABEL: Record<string, string> = {
  "full-replay": "Full replay (repository + bundle)",
  "bundle-replay": "Bundle replay (no repository checkout)",
  "hashes-only": "Hashes & signature only",
};

export function ReplayPanel({
  trialId,
  source,
  replayCommand,
  canFull,
  canFullNote,
  hosted = false,
}: {
  trialId: string;
  source: "store" | "fixture";
  replayCommand: string;
  canFull: boolean;
  canFullNote?: string;
  hosted?: boolean;
}) {
  const [useFull, setUseFull] = useState(canFull);
  const [useMutation, setUseMutation] = useState(true);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ReplayReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  async function run() {
    setRunning(true);
    setError(null);
    setResult(null);
    const t0 = Date.now();
    setStartedAt(t0);
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 500);
    try {
      const res = await fetch(`/api/trials/${encodeURIComponent(trialId)}/replay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ full: useFull && canFull, mutation: useMutation }),
      });
      const data = (await res.json()) as ReplayReport & { ok: boolean; error?: string };
      if (!res.ok && !data.checks) {
        setError(data.error ?? `Replay failed to start (HTTP ${res.status})`);
      } else {
        setResult(data);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      clearInterval(timer);
      setRunning(false);
      setStartedAt(null);
    }
  }

  const checks = result?.checks ?? [];
  const active = checks.filter((c) => !c.skipped);
  const passed = active.filter((c) => c.ok).length;
  const skipped = checks.length - active.length;
  const failed = active.length - passed;

  return (
    <div className="stack">
      <div className="callout">
        <span className="callout__icon"><ShieldAlert size={14} aria-hidden="true" /></span>
        <span>
          <strong>Replay re-runs the deterministic checks from stored artifacts.</strong> No API keys. No model calls. It rebuilds the workspace from the recorded original package and candidate,
          re-executes the differential oracle and repository tests, re-runs mutation calibration and recomputes the Gate. If recomputed results drift from the recorded proof, replay fails and the proof is flagged invalid.
        </span>
      </div>

      {hosted ? (
        <div className="callout">
          <span className="callout__icon"><ShieldAlert size={14} aria-hidden="true" /></span>
          <span>
            <strong>Hosted showcase is read-only.</strong> Replay re-executes code and repository tests in child processes, so the button below is disabled here. Copy the command above and run it on your machine from a clone (or use an exported bundle) — it needs no API keys and no network.
          </span>
        </div>
      ) : null}

      <div>
        <div className="card__title mb-8">Verify offline</div>
        <CodeBlock code={replayCommand} language="bash" lineNumbers={false} title="terminal — works offline from a cloned repo or exported bundle" />
        <div className="small faint mt-8">
          The dashboard runs the same CLI replay command server-side. Export a bundle for offline verification with{" "}
          <span className="mono">npx cutloose export {trialId} &lt;dir&gt;</span>.
        </div>
      </div>

      <div className="card">
        <div className="card__head">
          <div>
            <div className="card__title">Offline replay</div>
            <div className="card__sub">
              {hosted
                ? "Hosted showcase is read-only — run the command above on your machine to replay this fixture."
                : source === "fixture"
                  ? "Committed fixture bundle · verified against examples/demo-repo when dependencies are installed."
                  : "Trial bundle saved on this machine."}
            </div>
          </div>
          <button type="button" className="btn btn--primary" onClick={() => void run()} disabled={running || hosted}>
            {running ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
            {hosted ? "Run on your machine" : running ? `Replaying… ${elapsed}s` : "Run offline replay"}
          </button>
        </div>
        <div className="card__body stack">
          <div className="switch-row">
            <div>
              <div className="switch-row__label">Re-run repository checks (R7–R11: workspace, baseline tests, apply changes, after tests, typecheck)</div>
              <div className="switch-row__help">
                {canFull
                  ? "Requires the target repository checkout with installed dependencies. Runs in an isolated temporary workspace; your repository is never modified."
                  : canFullNote ?? "Repository checkout is unavailable in this environment, so replay runs in bundle-only mode; repository checks are reported as skipped, never counted as passed."}
              </div>
            </div>
            <button
              type="button"
              className={`switch ${useFull && canFull ? "switch--on" : ""} ${!canFull ? "switch--locked" : ""}`}
              role="switch"
              aria-checked={useFull && canFull}
              aria-label="Re-run repository checks"
              disabled={!canFull || running || hosted}
              onClick={() => { setUseFull((v) => !v); if (!useFull) setUseMutation(true); }}
            >
              <span className="switch__knob" />
            </button>
          </div>
          <div className="switch-row">
            <div>
              <div className="switch-row__label">Re-run mutation calibration (R6: recompile mutants, re-run the corpus)</div>
              <div className="switch-row__help">Adds a few seconds; recomputes the mutation score from scratch and compares it to the recorded proof.</div>
            </div>
            <button
              type="button"
              className={`switch ${useMutation ? "switch--on" : ""} ${!useFull ? "switch--locked" : ""}`}
              role="switch"
              aria-checked={useMutation}
              aria-label="Re-run mutation calibration"
              disabled={!useFull || running || hosted}
              onClick={() => setUseMutation((v) => !v)}
            >
              <span className="switch__knob" />
            </button>
          </div>
          <div className="small muted">
            Replay command used: <span className="mono">npx cutloose replay {trialId} --offline {useFull && canFull ? "" : "--bundle-only "}{useFull && canFull && !useMutation ? "--no-mutation " : ""}--json</span>
          </div>
        </div>
      </div>

      {error ? (
        <div className="banner banner--danger" role="alert">
          <span className="banner__icon"><CircleAlert size={18} aria-hidden="true" /></span>
          <div className="banner__body">
            <div className="banner__title">Replay could not run</div>
            <div className="banner__text">{error}</div>
          </div>
        </div>
      ) : null}

      {result ? (
        <>
          <div className={`banner ${result.ok ? "banner--success" : "banner--danger"}`} role={result.ok ? "status" : "alert"}>
            <span className="banner__icon">
              {result.ok ? <CheckCircle2 size={18} aria-hidden="true" /> : <XCircle size={18} aria-hidden="true" />}
            </span>
            <div className="banner__body">
              <div className="banner__title">{result.ok ? "Replay passed — recomputed results match the recorded proof" : "Replay mismatch — proof invalid"}</div>
              <div className="banner__text">
                {MODE_LABEL[result.mode ?? ""] ?? result.mode ?? "replay"} · {passed}/{active.length} executed checks passed
                {skipped > 0 ? ` · ${skipped} skipped (not counted as passed)` : ""}
                {failed > 0 ? ` · ${failed} failed` : ""}
                {result.durationMs !== undefined ? ` · ${fmtDurationMs(result.durationMs)}` : ""}
                {result.proofContentHash ? ` · proof content ${result.proofContentHash.slice(0, 22)}…` : ""}
              </div>
            </div>
          </div>

          {result.recomputed ? (
            <div className="grid grid--4">
              {result.recomputed.totalCases !== undefined ? (
                <div className="stat">
                  <div className="stat__value">{fmtNumber(result.recomputed.totalCases)}</div>
                  <div className="stat__label">differential cases · {fmtNumber(result.recomputed.mismatches ?? 0)} mismatches</div>
                </div>
              ) : null}
              {result.recomputed.mutationRecomputed ? (
                <div className="stat">
                  <div className="stat__value">{result.recomputed.mutationScore !== undefined ? result.recomputed.mutationScore.toFixed(3) : "—"}</div>
                  <div className="stat__label">mutation · {result.recomputed.mutationKilled ?? "—"}/{result.recomputed.mutationTotal ?? "—"} killed</div>
                </div>
              ) : null}
              {result.recomputed.baselineTests && result.recomputed.afterTests ? (
                <div className="stat">
                  <div className="stat__value">{result.recomputed.baselineTests.passed} → {result.recomputed.afterTests.passed}</div>
                  <div className="stat__label">repository tests · +{result.recomputed.newTests ?? 0}</div>
                </div>
              ) : null}
              {result.recomputed.similarityScore !== undefined ? (
                <div className="stat">
                  <div className="stat__value">{result.recomputed.similarityScore.toFixed(4)}</div>
                  <div className="stat__label">clean-room similarity</div>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col">Status</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {checks.map((c) => (
                  <tr key={c.id}>
                    <td className="nowrap">
                      <span className="mono muted" style={{ marginRight: 8 }}>{c.id}</span>
                      <span className="cell-strong">{c.name}</span>
                    </td>
                    <td className="nowrap">
                      {c.skipped ? (
                        <span className="chip chip--sm chip--slate"><MinusCircle size={12} aria-hidden="true" /> Skipped</span>
                      ) : c.ok ? (
                        <span className="chip chip--sm chip--success"><CheckCircle2 size={12} aria-hidden="true" /> Pass</span>
                      ) : (
                        <span className="chip chip--sm chip--danger"><XCircle size={12} aria-hidden="true" /> Fail</span>
                      )}
                    </td>
                    <td className="small muted" style={{ overflowWrap: "anywhere" }}>{c.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {result.notes && result.notes.length > 0 ? (
            <div className="callout">
              <span className="callout__icon"><ShieldAlert size={14} aria-hidden="true" /></span>
              <span>
                <strong>Replay notes:</strong> {result.notes.join(" · ")}
              </span>
            </div>
          ) : null}
        </>
      ) : null}

      <div>
        <div className="card__title mb-8">Download artifacts</div>
        <div className="artifact-list">
          <a className="artifact-link" href={`/api/trials/${encodeURIComponent(trialId)}/artifacts/proof.json?download=1`}>
            <Download size={13} aria-hidden="true" /><span className="artifact-link__name">proof.json</span>
          </a>
          <a className="artifact-link" href={`/api/trials/${encodeURIComponent(trialId)}/artifacts/gate-report.json?download=1`}>
            <Download size={13} aria-hidden="true" /><span className="artifact-link__name">gate-report.json</span>
          </a>
          <a className="artifact-link" href={`/api/trials/${encodeURIComponent(trialId)}/artifacts/changes.patch?download=1`}>
            <Download size={13} aria-hidden="true" /><span className="artifact-link__name">changes.patch</span>
          </a>
        </div>
      </div>
    </div>
  );
}
