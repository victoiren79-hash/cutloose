"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleSlash,
  Info,
  LoaderCircle,
  Lock,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { Budgets, EligibleCandidateLite } from "@/lib/types";
import { fmtBytes } from "@/lib/format";

type Step = 1 | 2 | 3;

interface LimitsState {
  maxRounds: string;
  maxInputs: string;
  wallClockMin: string;
  maxCostUsd: string;
}

function validateLimits(l: LimitsState): string | null {
  const rounds = Number(l.maxRounds);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) return "Repair/Breaker rounds must be a whole number from 1 to 10.";
  const inputs = Number(l.maxInputs);
  if (!Number.isFinite(inputs) || inputs < 10 || inputs > 5000) return "Breaker inputs total must be between 10 and 5,000.";
  const wall = Number(l.wallClockMin);
  if (!Number.isFinite(wall) || wall < 1 || wall > 60) return "Wall-clock budget must be between 1 and 60 minutes.";
  const cost = Number(l.maxCostUsd);
  if (!Number.isFinite(cost) || cost < 0 || cost > 100) return "Cost cap must be between $0 and $100.";
  return null;
}

export function NewTrialWizard({
  repoId,
  repoName,
  candidates,
  budgets,
  initialCandidate,
  demoMode,
  canRunNonDemo,
  providerNote,
  hosted = false,
}: {
  repoId: string;
  repoName: string;
  candidates: EligibleCandidateLite[];
  budgets: Budgets;
  initialCandidate?: string;
  demoMode: boolean;
  canRunNonDemo: boolean;
  providerNote: string;
  hosted?: boolean;
}) {
  const router = useRouter();
  const eligible = useMemo(() => candidates.filter((c) => c.eligibility === "ELIGIBLE").sort((a, b) => b.score - a.score), [candidates]);
  const refusedCount = candidates.length - eligible.length;
  const initial = eligible.find((c) => c.name === initialCandidate) ?? eligible[0] ?? null;

  const [step, setStep] = useState<Step>(1);
  const [selectedName, setSelectedName] = useState<string | null>(initial?.name ?? null);
  const [query, setQuery] = useState("");
  const [limits, setLimits] = useState<LimitsState>({
    maxRounds: String(budgets.maxRepairRounds ?? 3),
    maxInputs: String(budgets.maxBreakerInputsTotal ?? 1000),
    wallClockMin: String(Math.round((budgets.wallClockSec ?? 1200) / 60)),
    maxCostUsd: String(budgets.maxCostUsd ?? 5),
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selected = eligible.find((c) => c.name === selectedName) ?? null;
  const supported = selected ? !demoMode || (selected.name === "ms" && selected.version === "2.1.3") : false;
  const providerReady = Boolean(selected) && supported && (demoMode || canRunNonDemo);
  const limitsError = validateLimits(limits);

  const filtered = eligible.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return `${c.name} ${c.version} ${c.usedExports.map((e) => e.name).join(" ")}`.toLowerCase().includes(q);
  });

  function goStep(next: Step) {
    setError(null);
    setStep(next);
  }

  async function runTrial() {
    if (!selected || limitsError) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/trials", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repoId,
          target: `${selected.name}@${selected.version}`,
          limits: {
            maxRounds: Number(limits.maxRounds),
            maxInputs: Number(limits.maxInputs),
            wallClockSec: Math.round(Number(limits.wallClockMin) * 60),
            maxCostUsd: Number(limits.maxCostUsd),
          },
        }),
      });
      const data = (await res.json()) as { ok?: boolean; trialId?: string; error?: string };
      if (!res.ok || !data.ok || !data.trialId) {
        setError(data.error ?? `Could not start the trial (HTTP ${res.status}).`);
        setSubmitting(false);
        return;
      }
      router.push(`/trials/${data.trialId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSubmitting(false);
    }
  }

  const stepDefs: { n: Step; label: string }[] = [
    { n: 1, label: "Target" },
    { n: 2, label: "Limits" },
    { n: 3, label: "Review" },
  ];

  if (eligible.length === 0) {
    return (
      <div className="empty">
        <span className="empty__icon"><CircleSlash size={18} aria-hidden="true" /></span>
        <div className="empty__title">No eligible targets in this repository.</div>
        <div className="empty__text">
          Cutloose analyzed {candidates.length} direct dependenc{candidates.length === 1 ? "y" : "ies"} and none passed eligibility. Open the Candidates tab to see the refusal reason codes — no trial can be started.
        </div>
        <div className="empty__actions">
          <Link href={`/repos/${repoId}?tab=candidates`} className="btn btn--secondary">View candidates</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="wizard">
      <div className="wizard__steps" aria-label="Wizard steps">
        {stepDefs.map((s, i) => (
          <span key={s.n} className="flex gap-8">
            <button
              type="button"
              className={`wizard__step ${step === s.n ? "wizard__step--active" : step > s.n ? "wizard__step--done" : ""}`}
              onClick={() => { if (s.n < step || selected) goStep(s.n); }}
              disabled={s.n > step && !selected}
              aria-current={step === s.n ? "step" : undefined}
            >
              <span className="wizard__step-num">{step > s.n ? <Check size={12} aria-hidden="true" /> : s.n}</span>
              {s.label}
            </button>
            {i < stepDefs.length - 1 ? <span className="wizard__sep" aria-hidden="true"><ChevronRight size={14} /></span> : null}
          </span>
        ))}
      </div>

      <div className="callout mb-16">
        <span className="callout__icon"><Info size={14} aria-hidden="true" /></span>
        <span><strong>Provider:</strong> {providerNote}</span>
      </div>

      {error ? (
        <div className="banner banner--danger mb-16" role="alert">
          <span className="banner__icon"><AlertTriangle size={18} aria-hidden="true" /></span>
          <div className="banner__body">
            <div className="banner__title">The trial could not start</div>
            <div className="banner__text">{error}</div>
          </div>
        </div>
      ) : null}

      {step === 1 ? (
        <>
          <div className="wizard__layout">
            <div className="wizard__panel">
              <div className="flex-between mb-12 wrap gap-8">
                <div>
                  <div className="card__title">Choose a package to cut</div>
                  <div className="card__sub">{eligible.length} eligible target{eligible.length === 1 ? "" : "s"} in {repoName}; {refusedCount} refused.</div>
                </div>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelectedName(eligible[0]?.name ?? null)}>
                  <Sparkles size={13} aria-hidden="true" /> Auto-pick top eligible
                </button>
              </div>
              <span className="filter-bar__search" style={{ display: "block", maxWidth: "100%", marginBottom: 12 }}>
                <Search size={13} className="filter-bar__search-icon" aria-hidden="true" />
                <input className="input" placeholder="Search eligible packages…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search eligible packages" />
              </span>
              <div className="choice-list" role="radiogroup" aria-label="Eligible targets">
                {filtered.map((c) => {
                  const active = selectedName === c.name;
                  const demoBlocked = demoMode && !(c.name === "ms" && c.version === "2.1.3");
                  return (
                    <button
                      key={`${c.name}@${c.version}`}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`choice ${active ? "choice--selected" : ""}`}
                      onClick={() => setSelectedName(c.name)}
                    >
                      <span className="choice__radio" aria-hidden="true" />
                      <span className="choice__body">
                        <span className="choice__title">
                          <span className="mono">{c.name}@{c.version}</span>
                          <span className="chip chip--sm chip--success"><CheckCircle2 size={11} aria-hidden="true" /> Eligible</span>
                          {demoBlocked ? <span className="chip chip--sm chip--warning">needs LLM provider</span> : null}
                        </span>
                        <span className="choice__sub">
                          {c.usedExports.length} used export{c.usedExports.length === 1 ? "" : "s"} · {c.callsites} call site{c.callsites === 1 ? "" : "s"} · −{c.value.packagesRemoved} package · {fmtBytes(c.value.installBytesDelta)} install delta
                        </span>
                        {c.rankingReasons.length > 0 ? (
                          <span className="choice__meta">
                            {c.rankingReasons.slice(0, 3).map((r) => <span key={r} className="chip chip--sm chip--neutral">{r}</span>)}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
                {filtered.length === 0 ? <div className="small muted">No eligible package matches “{query}”.</div> : null}
              </div>
            </div>
            <aside className="wizard__panel" aria-label="Selected target summary">
              {selected ? (
                <div className="stack stack--sm">
                  <div className="flex-between">
                    <div className="card__title mono">{selected.name}@{selected.version}</div>
                    <span className="chip chip--sm chip--success">Eligible</span>
                  </div>
                  <div className="small muted">{selected.estimatedSurface}</div>
                  <div className="kv mt-4">
                    <div className="kv__row"><div className="kv__key">Exports</div><div className="kv__val">{selected.usedExports.map((e) => `${e.name} (${e.kind})`).join(", ")}</div></div>
                    <div className="kv__row"><div className="kv__key">Call sites</div><div className="kv__val">{selected.callsites}</div></div>
                    <div className="kv__row"><div className="kv__key">Value</div><div className="kv__val">−{selected.value.packagesRemoved} direct · {selected.value.transitiveRemoved} transitive · {selected.value.installScriptsRemoved} scripts · {fmtBytes(selected.value.installBytesDelta)}</div></div>
                    <div className="kv__row"><div className="kv__key">Risk signals</div><div className="kv__val">{selected.riskSignals.length === 0 ? "none" : selected.riskSignals.join(", ")}</div></div>
                    <div className="kv__row"><div className="kv__key">Confidence</div><div className="kv__val">{selected.confidence}</div></div>
                  </div>
                  {selected.rankingReasons.length > 0 ? (
                    <div className="flex wrap gap-6 mt-4">
                      {selected.rankingReasons.map((r) => <span key={r} className="chip chip--sm chip--neutral">{r}</span>)}
                    </div>
                  ) : null}
                  {demoMode && !supported ? (
                    <div className="banner banner--warning mt-8">
                      <span className="banner__icon"><AlertTriangle size={16} aria-hidden="true" /></span>
                      <div className="banner__body">
                        <div className="banner__title">This target needs an LLM provider</div>
                        <div className="banner__text">The offline scripted demo provider supports ms@2.1.3 only. Pick ms, or configure an LLM provider for other packages.</div>
                      </div>
                    </div>
                  ) : null}
                  {!demoMode && !canRunNonDemo ? (
                    <div className="banner banner--warning mt-8">
                      <span className="banner__icon"><AlertTriangle size={16} aria-hidden="true" /></span>
                      <div className="banner__body">
                        <div className="banner__title">No model provider configured</div>
                        <div className="banner__text">Set CUTLOOSE_MODEL_API_KEY, OPENAI_API_KEY, GROQ_API_KEY or ANTHROPIC_API_KEY (or run Ollama and set OLLAMA_BASE_URL) on the server, then reload.</div>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="small muted">Select an eligible target to see its summary.</div>
              )}
            </aside>
          </div>
          <div className="wizard__foot">
            <Link href={`/repos/${repoId}?tab=candidates`} className="btn btn--ghost"><ArrowLeft size={14} aria-hidden="true" /> Back to candidates</Link>
            <button type="button" className="btn btn--primary" disabled={!selected || !providerReady} onClick={() => goStep(2)}>
              Next: limits <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        </>
      ) : null}

      {step === 2 ? (
        <>
          <div className="wizard__panel">
            <div className="card__title mb-4">Budgets for {selected?.name}@{selected?.version}</div>
            <div className="card__sub mb-16">Prefilled from the effective repository policy (version {budgets ? "1" : "1"}). You can tighten them for this trial.</div>
            <div className="form-grid">
              <label className="field">
                <span className="field__label">Repair / Breaker rounds <span className="faint">(max {budgets.maxRepairRounds})</span></span>
                <input className="input" type="number" min={1} max={10} step={1} value={limits.maxRounds} onChange={(e) => setLimits({ ...limits, maxRounds: e.target.value })} aria-describedby="help-rounds" />
                <span className="field__help" id="help-rounds">How many Breaker→Repair rounds the loop may run before it must stop. Default {budgets.maxRepairRounds}.</span>
              </label>
              <label className="field">
                <span className="field__label">Breaker inputs total <span className="faint">(max {budgets.maxBreakerInputsTotal})</span></span>
                <input className="input" type="number" min={10} max={5000} step={10} value={limits.maxInputs} onChange={(e) => setLimits({ ...limits, maxInputs: e.target.value })} aria-describedby="help-inputs" />
                <span className="field__help" id="help-inputs">Total Breaker inputs across rounds; the per-round cap is {budgets.maxBreakerInputsPerRound} from policy. Default {budgets.maxBreakerInputsTotal}.</span>
              </label>
              <label className="field">
                <span className="field__label">Wall-clock budget</span>
                <span className="input-affix">
                  <input className="input" type="number" min={1} max={60} step={1} value={limits.wallClockMin} onChange={(e) => setLimits({ ...limits, wallClockMin: e.target.value })} aria-describedby="help-wall" />
                  <span className="input-affix__suffix">minutes</span>
                </span>
                <span className="field__help" id="help-wall">Hard stop for the whole trial. Default {Math.round(budgets.wallClockSec / 60)} minutes.</span>
              </label>
              <label className="field">
                <span className="field__label">Cost cap</span>
                <span className="input-affix">
                  <span className="input-affix__prefix">$</span>
                  <input className="input" type="number" min={0} max={100} step={0.5} value={limits.maxCostUsd} onChange={(e) => setLimits({ ...limits, maxCostUsd: e.target.value })} aria-describedby="help-cost" />
                  <span className="input-affix__suffix">USD</span>
                </span>
                <span className="field__help" id="help-cost">Hard stop for model spend. Default ${budgets.maxCostUsd}. Scripted demo trials cost $0; the cap still applies.</span>
              </label>
            </div>
            {limitsError ? <div className="field__error mt-12" role="alert">{limitsError}</div> : null}
            <div className="callout mt-16">
              <span className="callout__icon"><Lock size={14} aria-hidden="true" /></span>
              <span><strong>Budgets are hard stops.</strong> If the loop can&apos;t converge within them, the trial ends <strong>UNPROVEN</strong> — no PR.</span>
            </div>
            <div className="small faint mt-12">
              Policy also caps candidates at {budgets.maxCandidateFiles} files / {budgets.maxCandidateLoc} LOC and requires a mutation score ≥ 0.80 and similarity &lt; 0.20.
            </div>
          </div>
          <div className="wizard__foot">
            <button type="button" className="btn btn--ghost" onClick={() => goStep(1)}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
            <button type="button" className="btn btn--primary" disabled={Boolean(limitsError)} onClick={() => goStep(3)}>
              Next: review <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        </>
      ) : null}

      {step === 3 && selected ? (
        <>
          <div className="wizard__layout">
            <div className="wizard__panel stack">
              <div>
                <div className="card__title mb-12">Review</div>
                <div className="kv">
                  <div className="kv__row"><div className="kv__key">Repository</div><div className="kv__val"><span className="mono">{repoName}</span>{demoMode ? " · demo repository" : ""}</div></div>
                  <div className="kv__row"><div className="kv__key">Target</div><div className="kv__val"><span className="mono">{selected.name}@{selected.version}</span> · {selected.usedExports.length} export(s) · {selected.callsites} call site(s)</div></div>
                  <div className="kv__row"><div className="kv__key">Rounds</div><div className="kv__val">{limits.maxRounds} repair / Breaker rounds</div></div>
                  <div className="kv__row"><div className="kv__key">Inputs</div><div className="kv__val">{limits.maxInputs} Breaker inputs total</div></div>
                  <div className="kv__row"><div className="kv__key">Wall clock</div><div className="kv__val">{limits.wallClockMin} minute(s)</div></div>
                  <div className="kv__row"><div className="kv__key">Cost cap</div><div className="kv__val">${Number(limits.maxCostUsd).toFixed(2)}</div></div>
                  <div className="kv__row"><div className="kv__key">Provider</div><div className="kv__val">{providerNote}</div></div>
                </div>
              </div>
              <div>
                <div className="card__title mb-8">What Cutloose will do</div>
                <ul className="review-list">
                  <li><ChevronRight size={13} aria-hidden="true" /><span><strong>Watch</strong> records real usage of {selected.name} in your app and freezes the behavioral contract.</span></li>
                  <li><ChevronRight size={13} aria-hidden="true" /><span><strong>Build → Break → Repair</strong>: the Builder writes a replacement and the Breaker tries to prove it wrong with captured, generated and boundary inputs.</span></li>
                  <li><ChevronRight size={13} aria-hidden="true" /><span><strong>Verify</strong>: the deterministic Gate runs 12 checks (differential oracle, your tests, mutation calibration, similarity, whitelist, typecheck, leak scan, …).</span></li>
                  <li><ChevronRight size={13} aria-hidden="true" /><span><strong>Ship</strong>: only if the Gate passes, a proof bundle is signed and the trial waits for <strong>your approval</strong> before any PR is opened.</span></li>
                </ul>
              </div>
            </div>
            <aside className="wizard__panel stack stack--sm">
              <div className="flex gap-8" style={{ color: "var(--accent)" }}>
                <ShieldCheck size={17} aria-hidden="true" />
                <span className="card__title">No auto-merge. You review the evidence and approve.</span>
              </div>
              <p className="small muted">
                If the Gate fails or the budgets run out, the trial ends <strong>UNPROVEN</strong> or <strong>REFUSED</strong> and no PR is opened. Every step appends to a hash-chained evidence ledger.
              </p>
              {hosted ? (
                <div className="callout">
                  <span className="callout__icon"><Info size={14} aria-hidden="true" /></span>
                  <span>
                    <strong>Hosted showcase is read-only.</strong> A trial spawns real test runs, oracle subprocesses and mutation calibration on the server, so starting one is disabled here. Run Cutloose on your machine (<span className="mono">npm ci &amp;&amp; npm run prepare:demo &amp;&amp; npm run dev</span>) to execute this exact wizard end to end.
                  </span>
                </div>
              ) : null}
              {demoMode ? (
                <div className="callout">
                  <span className="callout__icon"><Info size={14} aria-hidden="true" /></span>
                  <span>
                    <strong>Demo honesty note:</strong> this repository uses the deterministic scripted provider. The Builder starts with a known defect (365-day year); the Breaker corpus catches it as CX-001 and the Builder repairs it. Watch, oracle, Gate, mutation calibration, repository tests, proof signing and approval all run for real — no results are pre-recorded.
                  </span>
                </div>
              ) : null}
              <div className="callout">
                <span className="callout__icon"><Info size={14} aria-hidden="true" /></span>
                <span><strong>Nothing leaves your machine.</strong> No source code, artifacts or evidence are uploaded to a Cutloose service; Git operations happen only when you approve and a GitHub token is configured.</span>
              </div>
            </aside>
          </div>
          <div className="wizard__foot">
            <button type="button" className="btn btn--ghost" onClick={() => goStep(2)} disabled={submitting}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
            <button type="button" className="btn btn--primary btn--lg" onClick={() => void runTrial()} disabled={submitting || hosted || !providerReady || Boolean(limitsError)}>
              {submitting ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
              {hosted ? "Read-only hosted demo" : submitting ? "Starting trial…" : "Run trial"}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

export const WIZARD_ICON_REFS = { CircleSlash };
