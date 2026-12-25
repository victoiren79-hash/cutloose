import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  CircleSlash,
  Clock,
  Download,
  ExternalLink,
  FileCheck2,
  GitPullRequest,
  Info,
  Link2,
  LoaderCircle,
  Lock,
  Play,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  ShieldQuestion,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import { getRuntimeInfo, getTrialView } from "@/lib/data";
import {
  fmtBytes,
  fmtDate,
  fmtDurationMs,
  fmtDurationSec,
  fmtNumber,
  fmtTime,
  fmtUsd,
  isRunningState,
  pct,
  shortHash,
  stateMeta,
  stateSentence,
} from "@/lib/format";
import { evidenceSummary } from "@/lib/evidence";
import type { GateReport } from "@/lib/types";
import { StatusChip } from "@/components/StatusChip";
import { PhaseStepper } from "@/components/PhaseStepper";
import { Tabs } from "@/components/Tabs";
import { Banner, EmptyState } from "@/components/Banner";
import { CopyField } from "@/components/CopyField";
import { CodeBlock } from "@/components/CodeBlock";
import { EvidenceTable } from "@/components/EvidenceTable";
import { CounterexampleCard } from "@/components/CounterexampleCard";
import { GateChecklist, GateStatusChip, GateStatusIcon } from "@/components/GateChecklist";
import { MutationReport } from "@/components/MutationReport";
import { DiffViewer } from "@/components/DiffViewer";
import { ApprovalPanel } from "@/components/ApprovalPanel";
import { ReplayPanel } from "@/components/ReplayPanel";
import { LiveTrialBridge, TrialHeaderActions } from "@/components/TrialLive";
import { TraceTimeline } from "@/components/TraceTimeline";

const TAB_KEYS = ["overview", "evidence", "counterexamples", "trace", "diff", "gate", "proof", "replay"] as const;

export async function generateMetadata({ params }: { params: Promise<{ trialId: string }> }): Promise<Metadata> {
  const { trialId } = await params;
  const view = getTrialView(trialId);
  if (!view) return { title: "Trial not found" };
  return { title: `${view.trial.target.name}@${view.trial.target.version} · ${stateMeta(view.trial.state).label}` };
}

function ReasonBlock({ reason }: { reason?: string }) {
  if (!reason) return null;
  const parts = reason.split(/\s+\|\s+/).filter(Boolean);
  if (parts.length <= 1) return <>{reason}</>;
  return (
    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
      {parts.map((p, i) => (
        <li key={i}>{p}</li>
      ))}
    </ul>
  );
}

function BudgetMeter({ label, used, cap, text }: { label: string; used: number; cap: number; text: string }) {
  const ratio = cap > 0 ? used / cap : 0;
  const width = Math.min(100, Math.round(ratio * 100));
  const cls = ratio >= 1 ? "meter__fill--danger" : ratio >= 0.8 ? "meter__fill--warn" : "";
  return (
    <div className="meter">
      <div className="meter__head">
        <span className="meter__label">{label}</span>
        <span className="meter__value">{text}</span>
      </div>
      <div className="meter__bar">
        <div className={`meter__fill ${cls}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function CompactGateList({ gate }: { gate: GateReport }) {
  return (
    <div className="gate-list" style={{ border: 0, borderRadius: 0 }}>
      {gate.checks.map((c) => (
        <div className="gate-row" key={c.id}>
          <div className="gate-row__summary" style={{ cursor: "default" }}>
            <span className="gate-row__icon"><GateStatusIcon status={c.status} /></span>
            <span className="gate-row__main">
              <span className="gate-row__top">
                <span className="gate-row__id">{c.id}</span>
                <span className="gate-row__name">{c.name}</span>
                <span className="gate-row__side"><GateStatusChip status={c.status} /></span>
              </span>
              {c.message ? <span className="gate-row__msg" style={{ display: "block" }}>{c.message}</span> : null}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

function artifactSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const PRIORITY_ARTIFACTS = ["proof.json", "gate-report.json", "changes.patch", "candidate.json", "contract.json", "counterexamples.json", "mutation-report.json", "pr-body.md", "evidence.jsonl"];

export default async function TrialDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ trialId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { trialId } = await params;
  const sp = await searchParams;
  const view = getTrialView(decodeURIComponent(trialId));
  if (!view) notFound();

  const trial = view.trial;
  const proof = view.proof;
  const gate = view.gate;
  const contract = view.contract;
  const counterexamples = view.counterexamples;
  const metrics = gate?.metrics ?? null;
  const running = isRunningState(trial.state);
  const runtime = getRuntimeInfo();
  const tabParam = typeof sp.tab === "string" ? sp.tab : "overview";
  const active = (TAB_KEYS as readonly string[]).includes(tabParam) ? tabParam : "overview";

  const opened = view.evidence.find((e) => e.type === "trial_opened");
  const providerInfo = (opened?.payload as { provider?: { kind?: string; builderModel?: string; breakerModel?: string; reason?: string } } | undefined)?.provider;
  const builderModel = proof?.agents.builderModel ?? view.agentStats?.builderModel ?? providerInfo?.builderModel ?? "—";
  const breakerModel = proof?.agents.breakerModel ?? view.agentStats?.breakerModel ?? providerInfo?.breakerModel ?? "—";
  const replayCommand = proof?.replayCommand ?? `npx cutloose replay ${trial.id} --offline`;
  const trialRepoDeps = runtime.demoHasDeps || existsSync(join(trial.repo.path, "node_modules", "vitest"));
  const canFullReplay = runtime.demoHasDeps || trialRepoDeps;
  const cxs = counterexamples;
  const cxFound = cxs.length;
  const cxFixed = cxs.filter((c) => c.status === "FIXED").length;
  const cxOpen = cxFound - cxFixed;
  const p = trial.budgetsUsed;
  const b = trial.budgets;
  const filesChanged = view.changes?.changes.length ?? 0;
  const anchored =
    Boolean(proof) &&
    proof!.evidence.count > 0 &&
    proof!.evidence.count <= view.evidence.length &&
    view.evidence[proof!.evidence.count - 1]?.hash === proof!.evidence.headHash;

  const tabs = [
    { key: "overview", label: "Overview" },
    { key: "evidence", label: "Evidence", count: view.evidence.length },
    { key: "counterexamples", label: "Counterexamples", count: cxs.length || undefined },
    { key: "trace", label: "Trace", count: view.events.length || undefined },
    { key: "diff", label: "Diff", count: view.changes?.changes.length || undefined },
    { key: "gate", label: "Gate", count: gate?.checks.length || undefined },
    { key: "proof", label: "Proof", count: undefined },
    { key: "replay", label: "Replay" },
  ];

  // -------------------------------------------------------------------------
  // Outcome banner (Overview)
  // -------------------------------------------------------------------------
  let outcomeBanner: React.ReactNode = null;
  if (running) {
    outcomeBanner = (
      <Banner tone="info" icon={<LoaderCircle size={18} className="spin" />} title="Trial in progress" role="status">
        {stateSentence(trial.state)} This page updates live as phases complete.
      </Banner>
    );
  } else if (trial.state === "AWAITING_APPROVAL") {
    outcomeBanner = (
      <Banner tone="success" icon={<CheckCircle2 size={18} />} title="Gate passed. Human approval required before any PR is opened." role="status">
        {gate ? `${gate.checks.filter((c) => c.status === "PASS").length}/${gate.checks.length} deterministic checks passed. ` : ""}
        Review the evidence below, then approve to {runtime.hasGithubToken ? "open a pull request" : "prepare the local reviewable patch (no GitHub token is configured on the server)"}. <strong>Nothing is merged automatically.</strong>
      </Banner>
    );
  } else if (trial.state === "SHIPPED") {
    const pr = trial.pr;
    outcomeBanner = (
      <Banner
        tone="success"
        icon={<CheckCircle2 size={18} />}
        title={pr?.provider === "github" ? "Proof passed. PR opened — awaiting human review." : "Proof passed. Local reviewable patch prepared — awaiting human review."}
        actions={
          <>
            {proof ? <Link href={`/proofs/${proof.proofId}`} className="btn btn--primary btn--sm"><FileCheck2 size={13} aria-hidden="true" /> Open proof viewer</Link> : null}
            {pr?.url ? <a href={pr.url} target="_blank" rel="noreferrer" className="btn btn--secondary btn--sm"><ExternalLink size={13} aria-hidden="true" /> View PR{pr.number ? ` #${pr.number}` : ""}</a> : null}
            <a href={`/api/trials/${encodeURIComponent(trial.id)}/artifacts/changes.patch?download=1`} className="btn btn--secondary btn--sm"><Download size={13} aria-hidden="true" /> Download patch</a>
            <Link href={`/trials/${trial.id}?tab=replay`} className="btn btn--ghost btn--sm"><RotateCcw size={13} aria-hidden="true" /> Replay offline</Link>
          </>
        }
      >
        {pr?.provider === "github" ? (
          <>
            Pull request opened on branch <strong className="mono">{pr.branch}</strong>{pr.baseBranch ? <> from <strong className="mono">{pr.baseBranch}</strong></> : null}. Nothing was merged automatically — a human reviews and merges on GitHub.
          </>
        ) : (
          <>
            No GitHub token was connected, so Cutloose recorded your approval and prepared the reviewable patch and PR body in the local bundle on branch <strong className="mono">{pr?.branch ?? "—"}</strong> (provider: local). Nothing was merged automatically.
          </>
        )}
      </Banner>
    );
  } else if (trial.state === "UNPROVEN") {
    outcomeBanner = (
      <Banner
        tone="warning"
        icon={<ShieldQuestion size={18} />}
        title="We couldn't prove this replacement safe."
        actions={
          <>
            {proof ? <Link href={`/trials/${trial.id}?tab=proof`} className="btn btn--secondary btn--sm"><FileCheck2 size={13} aria-hidden="true" /> View proof</Link> : null}
            <Link href={`/trials/${trial.id}?tab=replay`} className="btn btn--ghost btn--sm"><RotateCcw size={13} aria-hidden="true" /> Replay</Link>
            {cxOpen > 0 ? <Link href={`/trials/${trial.id}?tab=counterexamples`} className="btn btn--ghost btn--sm"><AlertCircle size={13} aria-hidden="true" /> {cxOpen} unresolved difference{cxOpen === 1 ? "" : "s"}</Link> : null}
          </>
        }
      >
        <strong>No PR was opened.</strong> <ReasonBlock reason={trial.outcomeReason ?? "The loop stopped before the Gate could pass."} />
      </Banner>
    );
  } else if (trial.state === "REFUSED") {
    outcomeBanner = (
      <Banner
        tone="slate"
        icon={<CircleSlash size={18} />}
        title="Not eligible — no trial was run."
        actions={
          <>
            <Link href={`/repos/${encodeURIComponent(view.trial.repo.fullName)}?tab=candidates`} className="btn btn--secondary btn--sm">Back to candidates</Link>
            {proof ? <Link href={`/proofs/${proof.proofId}`} className="btn btn--ghost btn--sm"><FileCheck2 size={13} aria-hidden="true" /> Open refusal proof</Link> : null}
          </>
        }
      >
        <ReasonBlock reason={trial.outcomeReason ?? "The package was refused during eligibility."} />
        <div className="mt-4">No candidate was ever built and no PR exists. This is a neutral policy outcome, not an error.</div>
      </Banner>
    );
  } else if (trial.state === "FAILED") {
    outcomeBanner = (
      <Banner tone="danger" icon={<TriangleAlert size={18} />} title="Run failed — no changes were made." role="alert">
        <ReasonBlock reason={trial.outcomeReason ?? "An infrastructure error stopped the trial before any change was made."} />
      </Banner>
    );
  } else if (trial.state === "CANCELLED") {
    outcomeBanner = (
      <Banner tone="slate" icon={<CircleSlash size={18} />} title="Cancelled">
        No PR was opened. Evidence already recorded stays in the ledger for audit. <ReasonBlock reason={trial.outcomeReason} />
      </Banner>
    );
  }

  return (
    <div>
      <Link href="/trials" className="back-link"><ArrowLeft size={14} aria-hidden="true" /> All trials</Link>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">
            Trial · {view.source === "fixture" ? "Committed fixture" : "Live local trial"}
            {view.source === "fixture" ? <span className="chip chip--sm chip--outline">scripted provider</span> : null}
          </div>
          <h1 className="page-title">
            <span className="mono">{trial.target.name}@{trial.target.version}</span>
            <StatusChip state={trial.state} />
          </h1>
          <div className="page-head__meta">
            <span>{trial.repo.fullName}</span>
            <CopyField value={trial.repo.commitSha} display={`@ ${shortHash(trial.repo.commitSha, 8, 0)}`} ariaLabel="Copy commit SHA" />
            <CopyField value={trial.id} display={trial.id} ariaLabel="Copy trial ID" />
            <span className="flex gap-4"><Clock size={13} aria-hidden="true" /> Started {fmtDate(trial.createdAt)}</span>
            <span>Elapsed {fmtDurationSec(p.wallClockSec)}{proof ? ` · loop work ${fmtDurationMs(proof.loop.wallClockMs)}` : ""}</span>
            <span>Cost {fmtUsd(p.costUsd)} / {fmtUsd(b.maxCostUsd)}</span>
          </div>
        </div>
        <div className="page-head__actions">
          <TrialHeaderActions trialId={trial.id} source={view.source} state={trial.state} proofId={proof?.proofId} replayCommand={proof?.replayCommand} />
        </div>
      </div>

      <PhaseStepper trial={trial} trialId={trial.id} />

      <Tabs basePath={`/trials/${trial.id}`} active={active} tabs={tabs} label="Trial sections" />

      {/* ------------------------------------------------------------------ */}
      {/* OVERVIEW                                                           */}
      {/* ------------------------------------------------------------------ */}
      {active === "overview" ? (
        <>
          {running ? <LiveTrialBridge trialId={trial.id} initialState={trial.state} initialEvents={view.events.length} /> : null}
          <div className="stack gap-16 mb-16">
            {outcomeBanner}
            {view.source === "fixture" && view.fixtureMeta?.note ? (
              <div className="callout">
                <span className="callout__icon"><Info size={14} aria-hidden="true" /></span>
                <span>
                  <strong>Fixture disclosure:</strong> {String(view.fixtureMeta.note)} <Link href="/guide#limits" className="link">Read the limits</Link>.
                </span>
              </div>
            ) : null}
            {trial.state === "AWAITING_APPROVAL" && gate && proof && view.prPlan ? (
              <ApprovalPanel
                trialId={trial.id}
                source={view.source}
                repoName={trial.repo.fullName}
                target={`${trial.target.name}@${trial.target.version}`}
                branch={view.prPlan.branch}
                baseBranch={view.prPlan.baseBranch}
                candidateFiles={metrics?.candidateFiles ?? 0}
                candidateLoc={metrics?.candidateLoc ?? 0}
                filesChanged={filesChanged}
                newTests={metrics?.newTestsAdded ?? 0}
                differentialCases={metrics?.differentialCases ?? 0}
                cxFound={cxFound}
                cxFixed={cxFixed}
                packagesRemoved={metrics?.packagesRemoved ?? 0}
                transitiveRemoved={metrics?.transitiveRemoved ?? 0}
                installScriptsRemoved={metrics?.installScriptsRemoved ?? 0}
                installBytesDelta={metrics?.installBytesDelta ?? 0}
                testsBefore={metrics?.baselineTestsBefore.passed ?? 0}
                testsAfter={metrics?.baselineTestsAfter.passed ?? 0}
                knownGaps={proof.knownGaps ?? []}
                replayCommand={replayCommand}
                gatePassed={gate.checks.filter((c) => c.status === "PASS").length}
                gateTotal={gate.checks.length}
                githubConfigured={runtime.hasGithubToken}
                approved={trial.pr ? { provider: trial.pr.provider, ...(trial.pr.url ? { url: trial.pr.url } : {}), branch: trial.pr.branch } : null}
              />
            ) : null}
          </div>

          <div className="overview-grid">
            <div className="stack gap-16">
              {gate && metrics ? (
                <section className="card card--flush" aria-label="Verification summary">
                  <div className="card__head">
                    <div>
                      <div className="card__title">
                        Verification summary{" "}
                        <span className={`chip chip--sm chip--${gate.verdict === "PASS" ? "success" : "danger"}`}>Gate {gate.verdict}</span>
                      </div>
                      <div className="card__sub">
                        {fmtNumber(metrics.differentialCases)} differential checks · {metrics.mismatches} mismatches · mutation {metrics.mutationScore.toFixed(3)} · similarity {metrics.similarityScore.toFixed(4)}
                      </div>
                    </div>
                    <Link href={`/trials/${trial.id}?tab=gate`} className="btn btn--ghost btn--sm">Gate details <ArrowRight size={13} aria-hidden="true" /></Link>
                  </div>
                  <CompactGateList gate={gate} />
                  <div className="card__foot">
                    Tests {metrics.baselineTestsBefore.passed} → {metrics.baselineTestsAfter.passed} passed (+{metrics.newTestsAdded} permanent) · candidate {metrics.candidateFiles} file · {metrics.candidateLoc} LOC · {metrics.packagesRemoved} package removed · {fmtBytes(metrics.installBytesDelta)} install delta
                  </div>
                </section>
              ) : running ? (
                <section className="card">
                  <div className="card__body stack stack--sm">
                    <div className="card__title">Verification summary</div>
                    <div className="small muted">The Gate has not run yet. It runs after the Breaker loop converges or stops, and always records 12 deterministic checks (G0–G11).</div>
                  </div>
                </section>
              ) : null}

              <section className="card card--flush" aria-label="Counterexamples">
                <div className="card__head">
                  <div>
                    <div className="card__title">
                      Counterexamples <span className="tab__count">{cxFound}</span>
                      {cxOpen > 0 ? <span className="chip chip--sm chip--warning"><ShieldQuestion size={11} aria-hidden="true" /> {cxOpen} open</span> : null}
                    </div>
                    <div className="card__sub">{cxFound} found · {cxFixed} fixed · {cxOpen} open. Each is a minimized input where the original package and the candidate disagree.</div>
                  </div>
                  <Link href={`/trials/${trial.id}?tab=counterexamples`} className="btn btn--ghost btn--sm">Details <ArrowRight size={13} aria-hidden="true" /></Link>
                </div>
                <div className="card__body stack">
                  {cxFound === 0 ? (
                    <div className="small muted">
                      {running
                        ? "No differences found yet. The Breaker is still probing."
                        : trial.state === "REFUSED"
                          ? "No trial was run — the package was refused during eligibility."
                          : "No differential mismatches were recorded across captured, Breaker, regression and held-out corpora."}
                    </div>
                  ) : (
                    cxs.map((cx) => <CounterexampleCard key={cx.id} cx={cx} trialId={trial.id} />)
                  )}
                </div>
              </section>

              <section className="card card--flush" aria-label="Recent evidence">
                <div className="card__head">
                  <div>
                    <div className="card__title">Recent evidence</div>
                    <div className="card__sub">Append-only, hash-chained ledger · {view.evidence.length} exhibit{view.evidence.length === 1 ? "" : "s"}</div>
                  </div>
                  <Link href={`/trials/${trial.id}?tab=evidence`} className="btn btn--ghost btn--sm">All evidence <ArrowRight size={13} aria-hidden="true" /></Link>
                </div>
                <div className="activity-list">
                  {view.evidence.slice(-5).reverse().map((rec) => (
                    <Link key={rec.id} href={`/evidence/${rec.id}?trial=${encodeURIComponent(trial.id)}`} className="activity-row">
                      <span className="activity-row__icon" style={{ color: "var(--text-muted)" }}><ScrollText size={14} aria-hidden="true" /></span>
                      <span className="activity-row__text"><span className="mono">{rec.id}</span> · {evidenceSummary(rec)}</span>
                      <span className="activity-row__meta">{fmtTime(rec.timestamp)}</span>
                    </Link>
                  ))}
                  {view.evidence.length === 0 ? <div className="table__empty">Evidence appears as the trial runs.</div> : null}
                </div>
                <div className="card__foot flex wrap gap-8">
                  <span className="flex gap-6" style={{ color: view.integrity.chainOk ? "var(--success)" : "var(--danger)", fontWeight: 500 }}>
                    {view.integrity.chainOk ? <CheckCircle2 size={13} aria-hidden="true" /> : <CircleAlert size={13} aria-hidden="true" />}
                    {view.integrity.chainOk ? "Chain verified" : "Chain invalid"}
                  </span>
                  <span className="faint">head</span>
                  <CopyField value={view.integrity.chainHead} display={shortHash(view.integrity.chainHead, 12, 6)} ariaLabel="Copy chain head hash" />
                </div>
              </section>
            </div>

            <aside className="rail" aria-label="Trial context">
              <section className="card">
                <div className="card__head"><div className="card__title">Budgets</div></div>
                <div className="card__body stack stack--sm">
                  <BudgetMeter label="Wall clock" used={p.wallClockSec} cap={b.wallClockSec} text={`${fmtDurationSec(p.wallClockSec)} / ${fmtDurationSec(b.wallClockSec)}`} />
                  <BudgetMeter label="Repair rounds" used={p.repairRounds} cap={b.maxRepairRounds} text={`${p.repairRounds} / ${b.maxRepairRounds}`} />
                  <BudgetMeter label="Breaker inputs" used={p.breakerInputs} cap={b.maxBreakerInputsTotal} text={`${fmtNumber(p.breakerInputs)} / ${fmtNumber(b.maxBreakerInputsTotal)}`} />
                  <BudgetMeter label="Cost" used={p.costUsd} cap={b.maxCostUsd} text={`${fmtUsd(p.costUsd)} / ${fmtUsd(b.maxCostUsd)}`} />
                  <div className="small faint mt-4">Budgets are hard stops. If the loop can&apos;t converge within them, the trial ends UNPROVEN — no PR. <Link href="/guide#limits" className="link">How limits work</Link>.</div>
                </div>
              </section>

              <section className="card">
                <div className="card__head"><div className="card__title">Trial record</div></div>
                <div className="card__body">
                  <div className="kv">
                    <div className="kv__row"><div className="kv__key">Repository</div><div className="kv__val">{trial.repo.fullName} · <span className="mono">{trial.repo.packageManager}</span></div></div>
                    <div className="kv__row"><div className="kv__key">Builder model</div><div className="kv__val mono">{builderModel}</div></div>
                    <div className="kv__row"><div className="kv__key">Breaker model</div><div className="kv__val mono">{breakerModel}</div></div>
                    <div className="kv__row"><div className="kv__key">Candidate versions</div><div className="kv__val">{trial.candidateVersions || 0}</div></div>
                    <div className="kv__row"><div className="kv__key">Policy snapshot</div><div className="kv__val"><CopyField value={trial.policySnapshotHash} display={shortHash(trial.policySnapshotHash, 14, 6)} ariaLabel="Copy policy hash" /></div></div>
                    <div className="kv__row"><div className="kv__key">Created</div><div className="kv__val small">{fmtDate(trial.createdAt)}</div></div>
                    <div className="kv__row"><div className="kv__key">Updated</div><div className="kv__val small">{fmtDate(trial.updatedAt)}</div></div>
                    {proof ? <div className="kv__row"><div className="kv__key">Loop wall clock</div><div className="kv__val">{fmtDurationMs(proof.loop.wallClockMs)} · {proof.loop.tokens} tokens</div></div> : null}
                  </div>
                </div>
              </section>

              {contract ? (
                <section className="card">
                  <div className="card__head"><div className="card__title">Behavioral contract</div></div>
                  <div className="card__body">
                    <div className="kv">
                      <div className="kv__row"><div className="kv__key">Used symbols</div><div className="kv__val">{contract.usedSymbols.map((s) => <span key={s.name} className="chip chip--sm chip--outline" style={{ marginRight: 4 }}>{s.name} · {s.kind}</span>)}</div></div>
                      <div className="kv__row"><div className="kv__key">Signatures</div><div className="kv__val">{contract.signatures.map((s) => <div key={s.symbol} className="mono small">{s.symbol}({s.argTypes.map((t, i) => `${t.join("|")}${i === s.minArgs ? "?" : ""}`).join(", ")}) → {s.returnKinds.join("|")}{s.throws ? " · throws" : ""}</div>)}</div></div>
                      <div className="kv__row"><div className="kv__key">Captured cases</div><div className="kv__val">{contract.publicCases.length} public · {contract.heldoutCaseCount} held-out sealed</div></div>
                      <div className="kv__row"><div className="kv__key">Purity</div><div className="kv__val">{contract.purity} · {contract.dynamicAccess.length} dynamic access{contract.dynamicAccess.length === 1 ? "" : "es"}</div></div>
                      <div className="kv__row"><div className="kv__key">Excluded captures</div><div className="kv__val">{contract.excludedCapturedCount}</div></div>
                    </div>
                  </div>
                </section>
              ) : null}

              <section className="card">
                <div className="card__body stack stack--sm">
                  <div className="card__title"><ShieldCheck size={15} aria-hidden="true" /> How this trial stays honest</div>
                  <ul className="review-list small">
                    <li><Link2 size={13} aria-hidden="true" /><span>Every action appends to a hash-chained ledger; the signed proof anchors its head.</span></li>
                    <li><Lock size={13} aria-hidden="true" /><span>The oracle runs the original package in a locked child process; the Builder never sees held-out cases.</span></li>
                    <li><ShieldCheck size={13} aria-hidden="true" /><span>The Gate is deterministic code, not a model. Mutation calibration tests the verifier itself.</span></li>
                    <li><RotateCcw size={13} aria-hidden="true" /><span>Replay re-executes the deterministic checks from artifacts — no API keys, no model calls.</span></li>
                  </ul>
                  <Link href="/guide#verification" className="small link">How verification works →</Link>
                </div>
              </section>
            </aside>
          </div>
        </>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* EVIDENCE                                                           */}
      {/* ------------------------------------------------------------------ */}
      {active === "evidence" ? (
        <div className="stack gap-12">
          {proof ? (
            <div className="callout">
              <span className="callout__icon"><Info size={14} aria-hidden="true" /></span>
              <span>
                The signed proof anchors the first <strong>{proof.evidence.count}</strong> record{proof.evidence.count === 1 ? "" : "s"} at head <span className="mono">{shortHash(proof.evidence.headHash, 18, 8)}</span>.{" "}
                {view.evidence.length > proof.evidence.count
                  ? `${view.evidence.length - proof.evidence.count} later record(s) — human approval, shipping — extend the same chain.`
                  : "No later records have extended the chain."}
              </span>
            </div>
          ) : null}
          <EvidenceTable
            records={view.evidence}
            chain={{ ok: view.integrity.chainOk, ...(view.integrity.chainError ? { error: view.integrity.chainError } : {}), headHash: view.integrity.chainHead, count: view.integrity.chainCount }}
            trialId={trial.id}
          />
        </div>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* COUNTEREXAMPLES                                                    */}
      {/* ------------------------------------------------------------------ */}
      {active === "counterexamples" ? (
        <div className="stack gap-16">
          <div className="callout">
            <span className="callout__icon"><ShieldQuestion size={14} aria-hidden="true" /></span>
            <span>
              A counterexample is a <strong>minimized input where the original package (oracle) and the replacement candidate disagree</strong>. The Breaker searches captured, generated and boundary inputs; the shrinker reduces each mismatch to the smallest reproducing input before the Builder repairs it. Open counterexamples block shipping: if any remain when the loop stops, the trial ends UNPROVEN and no PR is opened.
            </span>
          </div>
          {cxs.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 size={18} aria-hidden="true" />}
              title={running ? "No differences found yet. The Breaker is still probing." : trial.state === "REFUSED" ? "Not eligible — no trial was run." : "No differential mismatches were recorded."}
              text={running ? "Counterexamples appear here as soon as the Breaker finds a mismatch." : trial.state === "REFUSED" ? "The package was refused during eligibility, so no candidate was built and no corpus was executed." : "Captured examples, generated edge cases, the Breaker corpus, regression cases and sealed held-out cases all matched between the original package and the candidate."}
            />
          ) : (
            <>
              {cxOpen > 0 ? (
                <section>
                  <h2 className="card__title mb-8">Open · {cxOpen}</h2>
                  <div className="stack gap-12">
                    {cxs.filter((c) => c.status !== "FIXED").map((cx) => <CounterexampleCard key={cx.id} cx={cx} trialId={trial.id} />)}
                  </div>
                </section>
              ) : null}
              {cxFixed > 0 ? (
                <section>
                  <h2 className="card__title mb-8">Resolved · {cxFixed}</h2>
                  <div className="stack gap-12">
                    {cxs.filter((c) => c.status === "FIXED").map((cx) => <CounterexampleCard key={cx.id} cx={cx} trialId={trial.id} />)}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* TRACE                                                              */}
      {/* ------------------------------------------------------------------ */}
      {active === "trace" ? <TraceTimeline events={view.events} agentStats={view.agentStats} /> : null}

      {/* ------------------------------------------------------------------ */}
      {/* DIFF                                                               */}
      {/* ------------------------------------------------------------------ */}
      {active === "diff" ? <DiffViewer patchText={view.patchText} changes={view.changes} trialId={trial.id} /> : null}

      {/* ------------------------------------------------------------------ */}
      {/* GATE                                                               */}
      {/* ------------------------------------------------------------------ */}
      {active === "gate" ? (
        !gate || !metrics ? (
          <EmptyState
            icon={<ShieldCheck size={18} aria-hidden="true" />}
            title="No Gate report yet"
            text="The Gate runs after the Breaker loop converges or stops. It executes 12 deterministic checks (G0–G11) and records a signed report in the evidence ledger."
          />
        ) : (
          <div className="stack gap-16">
            {gate.verdict === "PASS" ? (
              <Banner tone="success" icon={<CheckCircle2 size={18} />} title="Gate PASS — all checks passed">
                Proven enough to ship. Gate PASS alone does not open a PR: a human still reviews the evidence and approves.
              </Banner>
            ) : (
              <Banner tone="danger" icon={<XCircle size={18} />} title={`Gate FAILED — ${gate.failureCode ?? "verification failed"}`} role="alert">
                No PR was opened. {gate.checks.filter((c) => c.status !== "PASS").map((c) => `${c.id} ${c.name}: ${c.message ?? c.status}`).join(" · ")}
              </Banner>
            )}

            {metrics.differentialCases > 0 || metrics.candidateFiles > 0 ? (
              <div className="grid grid--3">
                <div className="metric-card">
                  <div className="metric-card__label">Differential checks</div>
                  <div className="metric-card__value">{fmtNumber(metrics.differentialCases)}</div>
                  <div className="metric-card__context">captured {metrics.capturedCases} · breaker {metrics.breakerCases} · held-out {metrics.heldoutCases} · regression {metrics.regressionCases} · edge {metrics.deterministicCases}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-card__label">Mismatches</div>
                  <div className="metric-card__value" style={{ color: metrics.mismatches === 0 ? "var(--success)" : "var(--danger)" }}>{metrics.mismatches}</div>
                  <div className="metric-card__context">{metrics.mismatches === 0 ? "every executed case matched the original package" : "open differences — shipping blocked"}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-card__label">Repository tests</div>
                  <div className="metric-card__value">{metrics.baselineTestsBefore.passed} → {metrics.baselineTestsAfter.passed}</div>
                  <div className="metric-card__context">+{metrics.newTestsAdded} permanent tests · {metrics.baselineTestsAfter.failed} failed · {metrics.baselineTestsBefore.skipped} skipped before</div>
                </div>
                <div className="metric-card">
                  <div className="metric-card__label">Mutation score</div>
                  <div className="metric-card__value" style={{ color: metrics.mutationScore >= (view.mutation?.threshold ?? 0.8) ? "var(--success)" : "var(--danger)" }}>{metrics.mutationScore.toFixed(3)}</div>
                  <div className="metric-card__context">threshold {(view.mutation?.threshold ?? 0.8).toFixed(2)} · {view.mutation ? `${view.mutation.killed}/${view.mutation.totalMutants} mutants killed` : "conservative killed/total"}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-card__label">Clean-room similarity</div>
                  <div className="metric-card__value">{metrics.similarityScore.toFixed(4)}</div>
                  <div className="metric-card__context">threshold &lt; 0.20 · 5-gram Jaccard vs original source</div>
                </div>
                <div className="metric-card">
                  <div className="metric-card__label">Candidate &amp; value</div>
                  <div className="metric-card__value">{metrics.candidateLoc} <small>LOC · {metrics.candidateFiles} file</small></div>
                  <div className="metric-card__context">−{metrics.packagesRemoved} pkg · {metrics.transitiveRemoved} transitive · {metrics.installScriptsRemoved} scripts · {fmtBytes(metrics.installBytesDelta)}</div>
                </div>
              </div>
            ) : null}

            <section>
              <h2 className="card__title mb-8">Gate checks G0–G11</h2>
              <GateChecklist gate={gate} trialId={trial.id} />
              <div className="small faint mt-8">
                Every check is deterministic code and references its evidence exhibits. Expand a row for metrics, evidence links and structured detail. Gate report generated {fmtDate(gate.generatedAt)}.
              </div>
            </section>

            {view.mutation ? (
              <section className="card">
                <div className="card__head">
                  <div>
                    <div className="card__title">Mutation calibration (G7)</div>
                    <div className="card__sub">Generated mutants of the replacement are compiled and run against the verification corpus. Threshold {view.mutation.threshold.toFixed(2)}; score is conservative killed / total.</div>
                  </div>
                  <Link href={`/trials/${trial.id}?tab=evidence`} className="btn btn--ghost btn--sm">Evidence <ArrowRight size={13} aria-hidden="true" /></Link>
                </div>
                <div className="card__body">
                  <MutationReport report={view.mutation} />
                </div>
              </section>
            ) : null}
          </div>
        )
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* PROOF                                                              */}
      {/* ------------------------------------------------------------------ */}
      {active === "proof" ? (
        !proof ? (
          <EmptyState
            icon={<FileCheck2 size={18} aria-hidden="true" />}
            title="No proof bundle has been signed yet"
            text="A proof is produced when the Gate runs (PASS or FAIL) and anchors the evidence ledger with an Ed25519 signature. Running trials will show it here when they reach the Gate."
          />
        ) : (
          <div className="stack gap-16">
            <div className="verify-strip" aria-label="Proof verification checks">
              <span className={`verify-strip__item ${view.integrity.chainOk ? "verify-strip__item--ok" : "verify-strip__item--bad"}`}>
                {view.integrity.chainOk ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} Chain {view.integrity.chainOk ? "verified" : "invalid"}
              </span>
              <span className={`verify-strip__item ${anchored ? "verify-strip__item--ok" : "verify-strip__item--bad"}`}>
                {anchored ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} Ledger anchor {anchored ? "verified" : "mismatch"}
              </span>
              <span className={`verify-strip__item ${view.integrity.signatureOk ? "verify-strip__item--ok" : "verify-strip__item--bad"}`}>
                {view.integrity.signatureOk ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} Signature {view.integrity.signatureOk ? "verified" : "invalid"}
              </span>
              <span className={`verify-strip__item ${view.integrity.artifactsOk ? "verify-strip__item--ok" : "verify-strip__item--bad"}`}>
                {view.integrity.artifactsOk ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} Artifacts {view.integrity.artifactsOk ? `${view.integrity.artifactsChecked} match` : "mismatch"}
              </span>
              <span className={`verify-strip__item ${view.integrity.outcomeBindingOk ? "verify-strip__item--ok" : "verify-strip__item--bad"}`}>
                {view.integrity.outcomeBindingOk ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} Outcome bound
              </span>
              <span className={`verify-strip__item ${view.integrity.gateBindingOk ? "verify-strip__item--ok" : "verify-strip__item--bad"}`}>
                {view.integrity.gateBindingOk ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} Gate bound
              </span>
              <span className="grow" />
              <Link href={`/trials/${trial.id}?tab=replay`} className="chip chip--sm chip--accent"><RotateCcw size={11} aria-hidden="true" /> Run replay to re-execute checks</Link>
            </div>

            {!view.integrity.signatureOk || !view.integrity.chainOk || !view.integrity.artifactsOk || !view.integrity.outcomeBindingOk || !view.integrity.gateBindingOk || !anchored || !view.integrity.contractHashOk || !view.integrity.corpusHashOk || !view.integrity.candidateHashOk ? (
              <Banner tone="danger" icon={<TriangleAlert size={18} />} title="Proof integrity check failed" role="alert">
                This bundle did not pass local integrity verification:{" "}
                {[
                  !view.integrity.chainOk ? `evidence chain (${view.integrity.chainError ?? "invalid"})` : null,
                  !anchored ? "proof does not anchor the recorded ledger head" : null,
                  !view.integrity.signatureOk ? `signature (${view.integrity.signatureError ?? "invalid"})` : null,
                  !view.integrity.artifactsOk ? `artifacts (${view.integrity.artifactProblems.join("; ")})` : null,
                  !view.integrity.contractHashOk ? "contract hash" : null,
                  !view.integrity.corpusHashOk ? "corpus hashes" : null,
                  !view.integrity.candidateHashOk ? "candidate hashes" : null,
                  !view.integrity.gateBindingOk ? "gate binding" : null,
                  !view.integrity.outcomeBindingOk ? "outcome binding" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                . Run the CLI verifier for details.
              </Banner>
            ) : null}

            <div className="card">
              <div className="card__head">
                <div>
                  <div className="card__title">Proof bundle <span className="chip chip--sm chip--success"><CheckCircle2 size={11} aria-hidden="true" /> {proof.outcome}</span></div>
                  <div className="card__sub"><span className="mono">{proof.proofId}</span> · schema {proof.schemaVersion} · signed {fmtDate(proof.createdAt)}</div>
                </div>
                <div className="flex wrap gap-8">
                  <a href={`/api/trials/${encodeURIComponent(trial.id)}/artifacts/proof.json?download=1`} className="btn btn--secondary btn--sm"><Download size={13} aria-hidden="true" /> Download proof JSON</a>
                  <Link href={`/proofs/${proof.proofId}`} className="btn btn--ghost btn--sm">Read-only viewer <ArrowRight size={13} aria-hidden="true" /></Link>
                </div>
              </div>
              <div className="card__body">
                <div className="grid grid--2">
                  <div>
                    <div className="card__title mb-8">Loop</div>
                    <div className="kv">
                      <div className="kv__row"><div className="kv__key">Repair rounds</div><div className="kv__val">{proof.loop.repairRounds} of {trial.budgets.maxRepairRounds}</div></div>
                      <div className="kv__row"><div className="kv__key">Breaker rounds</div><div className="kv__val">{proof.loop.breakerRounds} of {trial.budgets.maxBreakerRounds}</div></div>
                      <div className="kv__row"><div className="kv__key">Inputs evaluated</div><div className="kv__val">{fmtNumber(proof.loop.breakerInputsEvaluated)} Breaker · {fmtNumber(proof.loop.generatorCasesEvaluated)} generator · {fmtNumber(proof.loop.regressionCases)} regression · {fmtNumber(proof.loop.heldoutCasesEvaluated)} held-out</div></div>
                      <div className="kv__row"><div className="kv__key">Counterexamples</div><div className="kv__val">{proof.loop.counterexamplesFound} found · {proof.loop.counterexamplesFixed} fixed · {proof.counterexamples.filter((c) => c.status !== "FIXED").length} open</div></div>
                      <div className="kv__row"><div className="kv__key">Loop work</div><div className="kv__val">{fmtDurationMs(proof.loop.wallClockMs)} · {proof.loop.tokens} tokens · {fmtUsd(proof.loop.costUsd)}</div></div>
                    </div>
                  </div>
                  <div>
                    <div className="card__title mb-8">Verification</div>
                    <div className="kv">
                      <div className="kv__row"><div className="kv__key">Differential</div><div className="kv__val">{proof.gate.metrics.differentialCases} checks · {proof.gate.metrics.mismatches} mismatches</div></div>
                      <div className="kv__row"><div className="kv__key">Repository tests</div><div className="kv__val">{proof.gate.metrics.baselineTestsBefore.passed} → {proof.gate.metrics.baselineTestsAfter.passed} passed (+{proof.gate.metrics.newTestsAdded} permanent)</div></div>
                      <div className="kv__row"><div className="kv__key">Mutation score</div><div className="kv__val">{proof.gate.metrics.mutationScore.toFixed(3)} ≥ {thresholdText(proof)} · {proof.gate.checks.length} checks {proof.gate.verdict}</div></div>
                      <div className="kv__row"><div className="kv__key">Similarity</div><div className="kv__val">{proof.gate.metrics.similarityScore.toFixed(4)} clean-room</div></div>
                      <div className="kv__row"><div className="kv__key">Value</div><div className="kv__val">−{proof.gate.metrics.packagesRemoved} pkg · {proof.gate.metrics.transitiveRemoved} transitive · {proof.gate.metrics.installScriptsRemoved} scripts · {fmtBytes(proof.gate.metrics.installBytesDelta)}</div></div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid--2">
              <section className="card">
                <div className="card__head"><div className="card__title">Behaviors deliberately left behind</div></div>
                <div className="card__body">
                  {proof.knownGaps.length === 0 ? (
                    <div className="small muted">None reported.</div>
                  ) : (
                    <ul className="review-list">
                      {proof.knownGaps.map((g, i) => <li key={i}><ShieldCheck size={13} aria-hidden="true" /><span>{g}</span></li>)}
                    </ul>
                  )}
                  <div className="small faint mt-12">Known gaps are declared by the Builder and reviewed in the proof. Strict error-message comparison is a policy setting; error name, class, code and structure always must match.</div>
                </div>
              </section>

              <section className="card">
                <div className="card__head"><div className="card__title">Evidence &amp; signature</div></div>
                <div className="card__body">
                  <div className="kv">
                    <div className="kv__row"><div className="kv__key">Ledger head</div><div className="kv__val"><CopyField value={proof.evidence.headHash} display={shortHash(proof.evidence.headHash, 22, 10)} /></div></div>
                    <div className="kv__row"><div className="kv__key">Anchored records</div><div className="kv__val">{proof.evidence.count} at signing · {view.evidence.length} now ({view.evidence.length - proof.evidence.count} later approval/ship records)</div></div>
                    <div className="kv__row"><div className="kv__key">Chain head now</div><div className="kv__val"><CopyField value={view.integrity.chainHead} display={shortHash(view.integrity.chainHead, 22, 10)} /></div></div>
                    <div className="kv__row"><div className="kv__key">Signature</div><div className="kv__val">{proof.signature ? <span className="flex gap-8 wrap">{proof.signature.algorithm} · {proof.signature.signature.length} base64 chars <CopyField value={proof.signature.publicKey} display={`key ${proof.signature.publicKey.slice(0, 14)}…`} ariaLabel="Copy signing public key" /></span> : "unsigned"}</div></div>
                    <div className="kv__row"><div className="kv__key">Contract / corpus</div><div className="kv__val"><span className="flex wrap gap-6"><span className={`chip chip--sm chip--${view.integrity.contractHashOk ? "success" : "danger"}`}>contract {view.integrity.contractHashOk ? "ok" : "bad"}</span><span className={`chip chip--sm chip--${view.integrity.corpusHashOk ? "success" : "danger"}`}>corpus {view.integrity.corpusHashOk ? "ok" : "bad"}</span><span className={`chip chip--sm chip--${view.integrity.candidateHashOk ? "success" : "danger"}`}>candidate {view.integrity.candidateHashOk ? "ok" : "bad"}</span><span className={`chip chip--sm chip--${view.integrity.counterexamplesClosed ? "success" : "danger"}`}>counterexamples {view.integrity.counterexamplesClosed ? "closed" : "open"}</span></span></div></div>
                  </div>
                </div>
              </section>
            </div>

            <section className="card">
              <div className="card__head">
                <div className="card__title">Verify locally</div>
                <CopyField value={replayCommand} display="copy replay command" ariaLabel="Copy replay command" />
              </div>
              <div className="card__body stack stack--sm">
                <CodeBlock code={replayCommand} language="bash" lineNumbers={false} title="no API keys · no model calls · re-runs the deterministic checks" />
                <ol className="review-list" style={{ paddingLeft: 0 }}>
                  <li><span className="chip chip--sm chip--neutral">1</span><span>Download <span className="mono">proof.json</span> (or export the full bundle: <span className="mono">npx cutloose export {trial.id} ./bundle</span>).</span></li>
                  <li><span className="chip chip--sm chip--neutral">2</span><span>Check the signature and hashes: <span className="mono">npx cutloose verify-proof proof.json</span> (offline).</span></li>
                  <li><span className="chip chip--sm chip--neutral">3</span><span>Re-execute deterministic checks: <span className="mono">npx cutloose replay {trial.id} --offline</span> or <span className="mono">--bundle ./bundle --require-full</span>.</span></li>
                  <li><span className="chip chip--sm chip--neutral">4</span><span>Or run the repository-wide judge path: <span className="mono">npm run judge-check</span>.</span></li>
                </ol>
              </div>
            </section>

            <section className="card">
              <div className="card__head"><div className="card__title">Artifacts <span className="tab__count">{view.artifactFiles.length}</span></div></div>
              <div className="card__body">
                <div className="artifact-list">
                  {[...view.artifactFiles]
                    .sort((a, b2) => {
                      const ia = PRIORITY_ARTIFACTS.indexOf(a.name);
                      const ib = PRIORITY_ARTIFACTS.indexOf(b2.name);
                      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || a.name.localeCompare(b2.name);
                    })
                    .map((f) => (
                      <a key={f.name} className="artifact-link" href={`/api/trials/${encodeURIComponent(trial.id)}/artifacts/${encodeURIComponent(f.name)}?download=1`} title={`Download ${f.name}`}>
                        <Download size={13} aria-hidden="true" />
                        <span className="artifact-link__name">{f.name}</span>
                        <span className="artifact-link__size">{artifactSize(f.bytes)}</span>
                      </a>
                    ))}
                </div>
              </div>
            </section>

            <details className="card">
              <summary className="card__summary" style={{ padding: "14px 18px", cursor: "pointer", fontWeight: 600, fontSize: 13.5 }}>Raw proof JSON</summary>
              <div className="card__body" style={{ paddingTop: 0 }}>
                <CodeBlock code={JSON.stringify(proof, null, 2)} language="json" title={`${proof.proofId}.json`} lineNumbers={false} maxHeight={460} />
              </div>
            </details>

            <div className="small faint">Strong evidence, not mathematical proof. <Link href="/guide#limits" className="link">Read the limits</Link>.</div>
          </div>
        )
      ) : null}

      {/* ------------------------------------------------------------------ */}
      {/* REPLAY                                                             */}
      {/* ------------------------------------------------------------------ */}
      {active === "replay" ? (
        <ReplayPanel
          trialId={trial.id}
          source={view.source}
          replayCommand={replayCommand}
          canFull={canFullReplay}
          hosted={runtime.hosted}
          canFullNote={
            canFullReplay
              ? undefined
              : "Repository dependencies (vitest) are not installed in this environment. Run `npm run prepare:demo` to enable repository-level replay checks; bundle-only replay still verifies hashes, signature, corpus hashes and taxonomy."
          }
        />
      ) : null}
    </div>
  );
}

function thresholdText(proof: { gate: { checks: { id: string; metrics?: Record<string, number | string | boolean> }[] } }): string {
  const g7 = proof.gate.checks.find((c) => c.id === "G7");
  const t = g7?.metrics?.threshold;
  return typeof t === "number" ? t.toFixed(2) : "0.80";
}

export const TRIAL_PAGE_ICON_REFS = { Clock, GitPullRequest, Play, pct, ShieldQuestion, Info };
