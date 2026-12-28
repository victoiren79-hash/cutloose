import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  CircleSlash,
  FileCheck2,
  GitPullRequest,
  LoaderCircle,
  Play,
  Plus,
  Scale,
  ShieldCheck,
  ShieldQuestion,
  TriangleAlert,
} from "lucide-react";
import { DEMO_REPO_ID, getRuntimeInfo, isDemoRepo, listRepoViews, listTrialViews } from "@/lib/data";
import { getWorkspaceMode } from "@/lib/mode";
import { fmtBytes, fmtDateShort, fmtDurationSec, fmtNumber, isRunningState, shortHash, stateMeta } from "@/lib/format";
import { StatusChip } from "@/components/StatusChip";
import { CodeBlock } from "@/components/CodeBlock";

function activityIcon(state: string) {
  if (isRunningState(state)) return <LoaderCircle size={15} className="spin" style={{ color: "var(--info)" }} aria-hidden="true" />;
  if (state === "SHIPPED" || state === "AWAITING_APPROVAL") return <CheckCircle2 size={15} style={{ color: "var(--success)" }} aria-hidden="true" />;
  if (state === "UNPROVEN") return <ShieldQuestion size={15} style={{ color: "var(--warning)" }} aria-hidden="true" />;
  if (state === "REFUSED") return <CircleSlash size={15} style={{ color: "var(--slate)" }} aria-hidden="true" />;
  if (state === "FAILED") return <TriangleAlert size={15} style={{ color: "var(--danger)" }} aria-hidden="true" />;
  return <CircleSlash size={15} style={{ color: "var(--slate)" }} aria-hidden="true" />;
}

const DEMO_HREF = "/api/mode?mode=demo&next=%2F";
const LIVE_HREF = "/api/mode?mode=live&next=%2F";

export default async function DashboardPage() {
  const mode = await getWorkspaceMode();
  const runtime = getRuntimeInfo();
  const repos = listRepoViews(mode);
  const trials = listTrialViews(mode);
  const isDemo = mode === "demo";

  // Clean workspace with no saved data yet: no fixture data mixed in.
  if (mode === "live" && repos.length === 0 && trials.length === 0) {
    return (
      <div>
        <div className="page-head">
          <div>
            <div className="page-head__eyebrow">{runtime.hosted ? "Hosted preview" : "Dashboard"}</div>
            {runtime.hosted ? (
              <>
                <h1 className="page-title page-title--display">Keep the behavior. Cut the dependency.</h1>
                <p className="page-sub">This hosted preview is read-only. Run Cutloose on your machine to add a repository and run a real trial — the bundled example works with no API keys.</p>
              </>
            ) : (
              <>
                <h1 className="page-title page-title--display">Add a repository.</h1>
                <p className="page-sub">Cut risky npm dependencies out of your app and prove your tests still pass.</p>
              </>
            )}
          </div>
          <div className="page-head__actions">
            {runtime.hosted ? (
              <Link href="/guide#modes" className="btn btn--primary">Run Cutloose on your machine</Link>
            ) : (
              <Link href="/repos#connect" className="btn btn--primary"><Plus size={15} aria-hidden="true" /> Add repository</Link>
            )}
          </div>
        </div>

        {runtime.hosted ? (
          <div className="welcome-grid">
            <section className="card">
              <div className="card__head"><div className="card__title">Quickstart</div></div>
              <div className="card__body stack stack--sm">
                <CodeBlock
                  code={`git clone https://github.com/victoiren79-hash/cutloose.git\ncd cutloose && npm ci && npm run prepare:demo\nnpm run dev`}
                  language="bash"
                  lineNumbers={false}
                />
                <p className="small muted">Then open the dashboard, add a repository, and run a trial. Approvals and replay run on your machine too.</p>
              </div>
            </section>
            <aside className="card">
              <div className="card__body stack stack--sm">
                <div className="card__title">Just looking?</div>
                <p className="small muted">Open the read-only demo to inspect a complete removal, its proof and a refusal.</p>
                <div className="subtle-demo" style={{ marginTop: 4, paddingTop: 0, borderTop: 0 }}>
                  <Link href={DEMO_HREF} className="subtle-link">Open the demo <ArrowRight size={13} aria-hidden="true" /></Link>
                </div>
              </div>
            </aside>
          </div>
        ) : (
          <section className="card">
            <div className="card__head"><div className="card__title">How it works</div></div>
            <div className="card__body">
              <div className="step-cards">
                <div className="step-card">
                  <span className="step-card__k">1 · Add</span>
                  <strong>Add a repository</strong>
                  <p>Your existing tests run and direct dependencies are ranked.</p>
                </div>
                <div className="step-card">
                  <span className="step-card__k">2 · Trial</span>
                  <strong>Builder vs Breaker</strong>
                  <p>Clean-room replacement, adversarial corpus, minimized counterexamples.</p>
                </div>
                <div className="step-card">
                  <span className="step-card__k">3 · Approve</span>
                  <strong>Gate decides</strong>
                  <p>12 deterministic checks. Signed proof. You approve; nothing auto-merges.</p>
                </div>
              </div>
              <div className="subtle-demo">
                <span className="small faint">Just exploring?</span>{" "}
                <Link href={DEMO_HREF} className="subtle-link">Open the demo <ArrowRight size={12} aria-hidden="true" /></Link>
                <span className="small faint">· Repositories and trials are saved on this machine.</span>
              </div>
            </div>
          </section>
        )}
      </div>
    );
  }

  const activeRepo = repos.find((r) => r.id === DEMO_REPO_ID) ?? repos.find((r) => r.fullName === "pulse-deploy") ?? repos[0] ?? null;
  const scan = activeRepo?.scan ?? null;
  const candidates = scan?.candidates ?? [];
  const eligible = candidates.filter((c) => c.eligibility === "ELIGIBLE").sort((a, b) => b.score - a.score);
  const refused = candidates.filter((c) => c.eligibility !== "ELIGIBLE");
  const shipped = trials.filter((t) => t.trial.state === "SHIPPED");
  const running = trials.filter((t) => isRunningState(t.trial.state));
  const awaiting = trials.filter((t) => t.trial.state === "AWAITING_APPROVAL");
  const unproven = trials.filter((t) => t.trial.state === "UNPROVEN");
  const refusedTrials = trials.filter((t) => t.trial.state === "REFUSED");
  const failedTrials = trials.filter((t) => t.trial.state === "FAILED");
  const cancelled = trials.filter((t) => t.trial.state === "CANCELLED");
  const latestShipped = shipped[0] ?? null;
  const latestProof = latestShipped?.proof ?? trials.find((t) => t.proof?.outcome === "SHIPPED")?.proof ?? null;
  const proofTrial = latestProof ? trials.find((t) => t.proof?.proofId === latestProof.proofId) ?? null : null;
  const surfacePkgs = shipped.reduce((a, t) => a + (t.gate?.metrics.packagesRemoved ?? 0), 0);
  const surfaceBytes = shipped.reduce((a, t) => a + (t.gate?.metrics.installBytesDelta ?? 0), 0);
  const totalEvidence = trials.reduce((a, t) => a + t.evidence.length, 0);
  const trialWizardHref = activeRepo ? `/repos/${activeRepo.id}/trials/new` : "/repos";
  const exampleRepo = activeRepo ? isDemoRepo(activeRepo.path) : false;
  const canStartTarget = (name: string, version: string) =>
    !isDemo && Boolean(activeRepo) && ((name === "ms" && version === "2.1.3") || (!exampleRepo && runtime.modelProviderEnv.length > 0));
  const topRefused = refused.slice(0, 3);
  const pageTitle = isDemo ? "Demo showcase" : activeRepo?.fullName ?? "Dashboard";
  const pageSub = isDemo
    ? "Committed fixture data — not your workspace. A complete removal and a policy refusal, ready to inspect."
    : activeRepo
      ? `Eligible targets, trials and proof for ${activeRepo.fullName}. Keep the behavior. Cut the dependency.`
      : "Keep the behavior. Cut the dependency.";

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">{isDemo ? "Read-only walkthrough" : "Dashboard"}</div>
          <h1 className="page-title page-title--display">{pageTitle}</h1>
          <p className="page-sub">{pageSub}</p>
        </div>
        {!isDemo ? (
          <div className="page-head__actions">
            <Link href="/repos#connect" className="btn btn--primary">
              <Plus size={15} aria-hidden="true" /> Add repository
            </Link>
          </div>
        ) : null}
      </div>

      <div className="hero-strip" aria-label="How Cutloose works">
        <span><ShieldCheck size={14} aria-hidden="true" /> Builder vs. Breaker</span>
        <span className="sep" aria-hidden="true">·</span>
        <span><Scale size={14} aria-hidden="true" /> Locked oracle</span>
        <span className="sep" aria-hidden="true">·</span>
        <span><CheckCircle2 size={14} aria-hidden="true" /> Deterministic Gate</span>
        <span className="sep" aria-hidden="true">·</span>
        <span><FileCheck2 size={14} aria-hidden="true" /> Replayable proof</span>
        <span className="sep" aria-hidden="true">·</span>
        <span className="faint">
          {isDemo
            ? "Committed fixture data · read-only"
            : `${trials.length} trial${trials.length === 1 ? "" : "s"} in your workspace`}
        </span>
      </div>

      {running.map((t) => {
        const elapsed = t.trial.budgetsUsed.wallClockSec;
        const cap = t.trial.budgets.wallClockSec;
        const pct = Math.min(100, Math.round((elapsed / Math.max(1, cap)) * 100));
        return (
          <div className="live-banner" key={t.trial.id}>
            <div className="live-banner__top">
              <span className="pulse-dot" aria-hidden="true" />
              <span className="live-banner__title">
                {stateMeta(t.trial.state).label} — {t.trial.target.name}@{t.trial.target.version} · {t.trial.repo.fullName}
              </span>
              <Link href={`/trials/${t.trial.id}`} className="btn btn--secondary btn--sm live-banner__link">
                Open trial <ArrowRight size={13} aria-hidden="true" />
              </Link>
            </div>
            <div className="meter">
              <div className="meter__bar"><div className="meter__fill meter__fill--info" style={{ width: `${pct}%` }} /></div>
              <div className="meter__head">
                <span className="meter__label">{stateMeta(t.trial.state).description}</span>
                <span className="meter__value">{fmtDurationSec(elapsed)} of {fmtDurationSec(cap)} · {fmtNumber(t.evidence.length)} exhibits</span>
              </div>
            </div>
          </div>
        );
      })}

      {awaiting.length > 0 ? (
        <div className="banner banner--accent mb-16">
          <span className="banner__icon"><GitPullRequest size={18} aria-hidden="true" /></span>
          <div className="banner__body">
            <div className="banner__title">{awaiting.length} trial{awaiting.length === 1 ? "" : "s"} awaiting your approval</div>
            <div className="banner__text">Gate passed. Nothing is opened or merged until a human reviews the evidence and approves.</div>
            <div className="banner__actions">
              {awaiting.map((t) => (
                <Link key={t.trial.id} href={`/trials/${t.trial.id}`} className="btn btn--primary btn--sm">
                  Review {t.trial.target.name}@{t.trial.target.version}
                </Link>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      <div className="metric-row mb-24">
        <div className="metric-card">
          <div className="metric-card__label">Direct packages</div>
          <div className="metric-card__value">{scan ? fmtNumber(scan.directPackages) : "—"} <small>direct</small></div>
          <div className="metric-card__context">{scan ? `of ${fmtNumber(scan.totalPackages)} installed incl. transitive in ${isDemo ? "fixture " : ""}${activeRepo?.fullName ?? "your repo"}` : "No repository scanned yet"}</div>
        </div>
        <div className="metric-card">
          <div className="metric-card__label">Eligible candidates</div>
          <div className="metric-card__value">{scan ? fmtNumber(eligible.length) : "—"} <small>of {scan ? fmtNumber(candidates.length) : "—"} direct</small></div>
          <div className="metric-card__context">{scan ? `${refused.length} refused by policy` : "Add a repository to scan"}</div>
        </div>
        <div className="metric-card">
          <div className="metric-card__label">Verified removals</div>
          <div className="metric-card__value">{fmtNumber(shipped.length)} <small>shipped</small></div>
          <div className="metric-card__context"><span className="good">Gate PASS + human approved</span> · 0 auto-merged</div>
        </div>
        <div className="metric-card">
          <div className="metric-card__label">Surface reduced</div>
          <div className="metric-card__value">−{fmtNumber(surfacePkgs)} <small>pkg</small></div>
          <div className="metric-card__context">{fmtBytes(surfaceBytes)} install delta · {fmtNumber(totalEvidence)} evidence records</div>
        </div>
      </div>

      <div className="overview-grid">
        <div className="stack gap-16">
          <section className="card card--flush" aria-label="Eligible targets">
            <div className="card__head">
              <div>
                <div className="card__title">Eligible targets <span className="tab__count">{eligible.length}</span></div>
                <div className="card__sub">Ranked by value, surface and risk from the latest scan of <span className="mono">{activeRepo?.fullName ?? "—"}</span>.</div>
              </div>
              {activeRepo ? (
                <Link href={`/repos/${activeRepo.id}?tab=candidates`} className="btn btn--ghost btn--sm">
                  View all <ArrowRight size={13} aria-hidden="true" />
                </Link>
              ) : null}
            </div>
            {eligible.length === 0 ? (
              <div className="table__empty">
                No eligible targets in this repository.{" "}
                <Link href={isDemo ? "/guide#eligibility" : "/repos#connect"} className="link">
                  {isDemo ? "Read the eligibility rules →" : "Add a repository with tests and pure dependencies →"}
                </Link>
              </div>
            ) : (
              eligible.slice(0, 5).map((c) => (
                <div className="surface-row" key={`${c.name}@${c.version}`}>
                  <span className="surface-row__pkg">{c.name}</span>
                  <span className="surface-row__ver">{c.version}</span>
                  <span className="surface-row__meta">
                    {c.usedExports.length} export{c.usedExports.length === 1 ? "" : "s"} · {c.callsites} call site{c.callsites === 1 ? "" : "s"} · −{c.value.packagesRemoved} pkg · {fmtBytes(c.value.installBytesDelta)}
                  </span>
                  {c.riskSignals.length > 0 ? <span className="chip chip--sm chip--warning">{c.riskSignals[0]}</span> : null}
                  {canStartTarget(c.name, c.version) ? (
                    <Link href={`${trialWizardHref}?candidate=${encodeURIComponent(c.name)}`} className="btn btn--primary btn--sm">
                      <Play size={12} aria-hidden="true" /> Start trial
                    </Link>
                  ) : (
                    <Link href={activeRepo ? `/repos/${activeRepo.id}?tab=candidates&candidate=${encodeURIComponent(c.name)}` : "/repos"} className="btn btn--secondary btn--sm">
                      Details
                    </Link>
                  )}
                </div>
              ))
            )}
            {topRefused.length > 0 ? (
              <div className="card__foot">
                {refused.length} refused by policy:{" "}
                {topRefused.map((c, i) => (
                  <span key={c.name}>
                    {i > 0 ? ", " : ""}
                    <span className="mono">{c.name}</span> <span className="faint">({c.reasons.find((r) => r.code.startsWith("R_"))?.code ?? "refused"})</span>
                  </span>
                ))}
                {refused.length > topRefused.length ? ` and ${refused.length - topRefused.length} more` : ""}.{" "}
                <Link href={activeRepo ? `/repos/${activeRepo.id}?tab=candidates` : "/repos"} className="link">Why?</Link>
              </div>
            ) : null}
          </section>

          <section className="card card--flush" aria-label="Recent activity">
            <div className="card__head">
              <div>
                <div className="card__title">Recent activity</div>
                <div className="card__sub">{isDemo ? "Committed fixture trials — read-only." : "Trials saved in your workspace."}</div>
              </div>
              <Link href="/trials" className="btn btn--ghost btn--sm">
                All trials <ArrowRight size={13} aria-hidden="true" />
              </Link>
            </div>
            <div className="activity-list">
              {trials.slice(0, 7).map((t) => (
                <Link key={t.trial.id} href={`/trials/${t.trial.id}`} className="activity-row">
                  <span className="activity-row__icon">{activityIcon(t.trial.state)}</span>
                  <span className="activity-row__text">
                    {stateMeta(t.trial.state).label} — <span className="mono">{t.trial.target.name}@{t.trial.target.version}</span> on {t.trial.repo.fullName}
                    {t.gate ? <span className="faint"> · Gate {t.gate.verdict}{t.gate.verdict === "PASS" ? ` · ${t.gate.checks.length}/${t.gate.checks.length}` : ""}</span> : null}
                  </span>
                  {t.source === "fixture" ? <span className="chip chip--sm chip--outline">fixture</span> : null}
                  <span className="activity-row__meta">{fmtDateShort(t.trial.updatedAt)}</span>
                </Link>
              ))}
              {trials.length === 0 ? <div className="table__empty">No trials yet in this workspace. <Link href="/repos#connect" className="link">Add a repository →</Link></div> : null}
            </div>
          </section>

          <div className="callout">
            <span className="callout__icon"><ShieldCheck size={14} aria-hidden="true" /></span>
            <span>
              <strong>Survived the Breaker. That&apos;s strong evidence, not proof of identical behavior.</strong>{" "}
              <Link href="/guide#limits" className="link">Read the limits</Link> — or inspect the {latestProof ? `${latestProof.gate.metrics.differentialCases} differential checks` : "verification"} yourself in {latestShipped ? <Link href={`/trials/${latestShipped.trial.id}?tab=replay`} className="link">the replay panel</Link> : "the replay panel"}.
            </span>
          </div>
        </div>

        <aside className="rail" aria-label="Proof and quick actions">
          {latestProof && proofTrial ? (
            <section className="card">
              <div className="card__head">
                <div>
                  <div className="card__title"><FileCheck2 size={15} aria-hidden="true" /> Latest signed proof</div>
                  <div className="card__sub"><span className="mono">{latestProof.target.name}@{latestProof.target.version}</span> · {latestProof.repo.fullName}</div>
                </div>
                <StatusChip state={latestProof.outcome} size="sm" />
              </div>
              <div className="card__body stack stack--sm">
                <div className="kv">
                  <div className="kv__row"><div className="kv__key">Differential</div><div className="kv__val"><strong>{latestProof.gate.metrics.differentialCases}</strong> checks · {latestProof.gate.metrics.mismatches} mismatches</div></div>
                  <div className="kv__row"><div className="kv__key">Mutation</div><div className="kv__val">{latestProof.gate.metrics.mutationScore.toFixed(3)} ≥ 0.80 ({latestProof.gate.mutationReport?.killed ?? "—"}/{latestProof.gate.mutationReport?.totalMutants ?? "—"} killed)</div></div>
                  <div className="kv__row"><div className="kv__key">Similarity</div><div className="kv__val">{latestProof.gate.metrics.similarityScore.toFixed(4)} &lt; 0.20 clean-room</div></div>
                  <div className="kv__row"><div className="kv__key">Tests</div><div className="kv__val">{latestProof.gate.metrics.baselineTestsBefore.passed} → {latestProof.gate.metrics.baselineTestsAfter.passed} · +{latestProof.gate.metrics.newTestsAdded} permanent</div></div>
                  <div className="kv__row"><div className="kv__key">Evidence</div><div className="kv__val">{latestProof.evidence.count} records anchored · head <span className="mono">{shortHash(latestProof.evidence.headHash, 8, 6)}</span></div></div>
                </div>
                <div className="small faint">
                  {proofTrial.source === "fixture" ? "Committed fixture · scripted provider · all checks re-executed by replay and judge-check." : "Trial bundle saved on this machine. Replay re-executes every check offline."}
                </div>
                <div className="flex wrap gap-8">
                  <Link href={`/proofs/${latestProof.proofId}`} className="btn btn--primary btn--sm">Open proof viewer</Link>
                  <Link href={`/trials/${proofTrial.trial.id}`} className="btn btn--secondary btn--sm">Watch the loop</Link>
                </div>
              </div>
            </section>
          ) : null}

          <section className="card">
            <div className="card__head">
              <div className="card__title">Honest outcomes</div>
            </div>
            <div className="card__body stack stack--sm">
              <div className="flex wrap gap-6">
                <Link href="/trials" className="chip chip--sm chip--success"><CheckCircle2 size={11} aria-hidden="true" /> {shipped.length} shipped</Link>
                <span className="chip chip--sm chip--accent">{awaiting.length} awaiting approval</span>
                <span className="chip chip--sm chip--warning"><ShieldQuestion size={11} aria-hidden="true" /> {unproven.length} unproven</span>
                <span className="chip chip--sm chip--slate"><CircleSlash size={11} aria-hidden="true" /> {refusedTrials.length} refused</span>
                <span className="chip chip--sm chip--danger"><TriangleAlert size={11} aria-hidden="true" /> {failedTrials.length} failed</span>
                <span className="chip chip--sm chip--neutral">{cancelled.length} cancelled</span>
              </div>
              <div className="small muted">
                UNPROVEN and REFUSED are first-class outcomes — no PR is ever opened for them.
                {mode === "demo" ? (
                  <> The committed refusal fixture shows <span className="mono">vitest@4.1.12</span> refused with <span className="mono">R_SIDE_EFFECT</span> and <span className="mono">R_LIKELY_TOO_LARGE</span>.</>
                ) : (
                  <> Refused packages never reach an agent; every refusal carries explicit reason codes.</>
                )}
              </div>
              {refusedTrials[0] ? (
                <Link href={`/trials/${refusedTrials[0].trial.id}`} className="small link">{mode === "demo" ? "Open the refusal fixture →" : "Open the refused trial →"}</Link>
              ) : null}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
