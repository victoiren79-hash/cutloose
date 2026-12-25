import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleSlash,
  GitBranch,
  Play,
  Plus,
  ShieldCheck,
} from "lucide-react";
import { getPolicyPageData, getRepoView, isDemoRepo } from "@/lib/data";
import { getWorkspaceMode } from "@/lib/mode";
import { fmtBytes, fmtDate, fmtNumber, fmtUsd, shortHash } from "@/lib/format";
import type { EligibleCandidateLite } from "@/lib/types";
import { Tabs } from "@/components/Tabs";
import { StatusChip } from "@/components/StatusChip";
import { CopyField } from "@/components/CopyField";
import { CodeBlock } from "@/components/CodeBlock";
import { CandidatesTable } from "@/components/CandidatesTable";
import { RescanButton } from "@/components/RescanButton";
import { EmptyState } from "@/components/Banner";

export const metadata: Metadata = { title: "Repository" };

const TABS = ["overview", "candidates", "trials", "history", "settings"] as const;

function refusalCodes(c: EligibleCandidateLite): { code: string; message: string }[] {
  const blocking = c.reasons.filter((r) => r.code.startsWith("R_"));
  return blocking.length ? blocking : c.reasons;
}

export default async function RepoDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ repoId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { repoId } = await params;
  const sp = await searchParams;
  const mode = await getWorkspaceMode();
  const readOnlyDemo = mode === "demo";
  const repo = getRepoView(decodeURIComponent(repoId));
  if (!repo) notFound();
  const tabParam = typeof sp.tab === "string" ? sp.tab : "overview";
  const active = (TABS as readonly string[]).includes(tabParam) ? tabParam : "overview";
  const scan = repo.scan;
  const candidates = scan?.candidates ?? [];
  const eligible = candidates.filter((c) => c.eligibility === "ELIGIBLE");
  const refused = candidates.filter((c) => c.eligibility !== "ELIGIBLE");
  const demoMode = repo.source === "fixture" || isDemoRepo(repo.path);
  const shipped = repo.trials.filter((t) => t.trial.state === "SHIPPED");
  const policyData = getPolicyPageData();
  let rawYaml: string | null = null;
  try {
    const p = join(repo.path, ".cutloose.yml");
    if (existsSync(p)) rawYaml = readFileSync(p, "utf8");
  } catch {
    rawYaml = null;
  }
  if (!rawYaml) rawYaml = policyData.rawYaml;
  const trialRefs = repo.trials.map((t) => ({ id: t.trial.id, target: t.trial.target.name, version: t.trial.target.version, state: t.trial.state, createdAt: t.trial.createdAt }));

  return (
    <div>
      <Link href="/repos" className="back-link"><ArrowLeft size={14} aria-hidden="true" /> All repositories</Link>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">
            Repository {repo.source === "fixture" ? <span className="chip chip--sm chip--info">Demo fixture</span> : <span className="chip chip--sm chip--success">Added</span>}
          </div>
          <h1 className="page-title">{repo.fullName}</h1>
          <div className="page-head__meta">
            <span className="flex gap-6"><GitBranch size={13} aria-hidden="true" /><span className="mono">{repo.defaultBranch ?? "main"}</span></span>
            <CopyField value={repo.commitSha} display={`@ ${shortHash(repo.commitSha, 10, 0)}`} ariaLabel="Copy commit SHA" />
            <span className="chip chip--sm chip--neutral">{repo.packageManager}</span>
            {scan ? <span>Last analyzed {fmtDate(scan.scannedAt)}</span> : <span>Not analyzed yet</span>}
          </div>
          <div className="small faint mono mt-4" style={{ overflowWrap: "anywhere" }}>{repo.path}</div>
        </div>
        {!readOnlyDemo ? (
          <div className="page-head__actions">
            {repo.source === "store" ? <RescanButton repoId={repo.id} /> : null}
            {eligible.length > 0 ? (
              <Link href={`/repos/${repo.id}/trials/new`} className="btn btn--primary"><Plus size={15} aria-hidden="true" /> New trial</Link>
            ) : (
              <button type="button" className="btn btn--secondary" disabled title="No eligible targets in this repository."><Plus size={15} aria-hidden="true" /> New trial</button>
            )}
          </div>
        ) : null}
      </div>

      <Tabs
        basePath={`/repos/${repo.id}`}
        active={active}
        label="Repository sections"
        tabs={[
          { key: "overview", label: "Overview" },
          { key: "candidates", label: "Candidates", count: candidates.length || undefined },
          { key: "trials", label: "Trials", count: repo.trials.length },
          { key: "history", label: "History", count: shipped.length || undefined },
          { key: "settings", label: "Settings" },
        ]}
      />

      {active === "overview" ? (
        <div className="stack gap-16">
          <div className="metric-row">
            <div className="metric-card">
              <div className="metric-card__label">Direct packages</div>
              <div className="metric-card__value">{scan ? fmtNumber(scan.directPackages) : "—"}</div>
              <div className="metric-card__context">declared in package.json</div>
            </div>
            <div className="metric-card">
              <div className="metric-card__label">Installed packages</div>
              <div className="metric-card__value">{scan ? fmtNumber(scan.totalPackages) : "—"}</div>
              <div className="metric-card__context">{scan ? `${fmtNumber(Math.max(0, scan.totalPackages - scan.directPackages))} transitive` : "—"}</div>
            </div>
            <div className="metric-card">
              <div className="metric-card__label">Eligible candidates</div>
              <div className="metric-card__value">{scan ? fmtNumber(eligible.length) : "—"}</div>
              <div className="metric-card__context">passed all eligibility rules</div>
            </div>
            <div className="metric-card">
              <div className="metric-card__label">Refused candidates</div>
              <div className="metric-card__value">{scan ? fmtNumber(refused.length) : "—"}</div>
              <div className="metric-card__context">with explicit reason codes</div>
            </div>
          </div>

          <div className="grid grid--2">
            <section className="card">
              <div className="card__head"><div className="card__title">Repository details</div></div>
              <div className="card__body">
                <div className="kv">
                  <div className="kv__row"><div className="kv__key">Full name</div><div className="kv__val mono">{repo.fullName}</div></div>
                  <div className="kv__row"><div className="kv__key">Package manager</div><div className="kv__val">{repo.packageManager}</div></div>
                  <div className="kv__row"><div className="kv__key">Default branch</div><div className="kv__val mono">{repo.defaultBranch ?? "main"}</div></div>
                  <div className="kv__row"><div className="kv__key">Commit analyzed</div><div className="kv__val"><CopyField value={repo.commitSha} display={repo.commitSha.slice(0, 16)} /></div></div>
                  <div className="kv__row"><div className="kv__key">Install-script packages</div><div className="kv__val">{scan?.installScriptPackages.length ? <span className="flex wrap gap-4">{scan.installScriptPackages.map((p) => <span key={p} className="chip chip--sm chip--warning">{p}</span>)}</span> : "none detected"}</div></div>
                  <div className="kv__row"><div className="kv__key">Policy snapshot</div><div className="kv__val">{repo.trials[0]?.trial.policySnapshotHash ? <CopyField value={repo.trials[0].trial.policySnapshotHash} display={shortHash(repo.trials[0].trial.policySnapshotHash, 16, 6)} /> : "no trial yet"}</div></div>
                </div>
              </div>
            </section>

            <section className="card">
              <div className="card__head"><div className="card__title">Dependency surface</div></div>
              <div className="card__body stack stack--sm">
                <div className="kv">
                  <div className="kv__row"><div className="kv__key">Direct → transitive</div><div className="kv__val">{scan ? `${scan.directPackages} direct · ${Math.max(0, scan.totalPackages - scan.directPackages)} transitive` : "—"}</div></div>
                  <div className="kv__row"><div className="kv__key">Candidates analyzed</div><div className="kv__val">{candidates.length} direct package{candidates.length === 1 ? "" : "s"}</div></div>
                  <div className="kv__row"><div className="kv__key">Eligible</div><div className="kv__val">{eligible.length ? eligible.map((c) => <span key={c.name} className="chip chip--sm chip--success" style={{ marginRight: 4 }}>{c.name}@{c.version}</span>) : <span className="muted">none</span>}</div></div>
                  <div className="kv__row"><div className="kv__key">Analysis basis</div><div className="kv__val">static import graph + package source inspection + baseline test coverage ({scan?.eligible ?? 0} eligible from {scan?.candidates.length ?? 0})</div></div>
                </div>
                <div className="callout">
                  <span className="callout__icon"><ShieldCheck size={14} aria-hidden="true" /></span>
                  <span>How candidates are chosen: ecosystem, used-export surface, static access, purity, baseline tests and removal value. <Link href="/guide#eligibility" className="link">Read the rules and reason codes</Link>.</span>
                </div>
              </div>
            </section>
          </div>

          <section className="card card--flush">
            <div className="card__head">
              <div>
                <div className="card__title">Eligible targets <span className="tab__count">{eligible.length}</span></div>
                <div className="card__sub">Start a trial from a candidate that passed every eligibility rule.</div>
              </div>
              <Link href={`/repos/${repo.id}?tab=candidates`} className="btn btn--ghost btn--sm">All candidates <ArrowRight size={13} aria-hidden="true" /></Link>
            </div>
            {eligible.length === 0 ? (
              <div className="table__empty">No eligible targets in this repository. See refused candidates below for the binding rules.</div>
            ) : (
              eligible.map((c) => (
                <div className="surface-row" key={c.name}>
                  <span className="surface-row__pkg">{c.name}</span>
                  <span className="surface-row__ver">{c.version}</span>
                  <span className="surface-row__meta">{c.usedExports.length} export · {c.callsites} call sites · −{c.value.packagesRemoved} pkg · {fmtBytes(c.value.installBytesDelta)} · confidence {c.confidence}</span>
                  {demoMode && !(c.name === "ms" && c.version === "2.1.3") ? (
                    <span className="chip chip--sm chip--warning">needs LLM provider</span>
                  ) : null}
                  {!readOnlyDemo ? (
                    <Link href={`/repos/${repo.id}/trials/new?candidate=${encodeURIComponent(c.name)}`} className="btn btn--primary btn--sm">
                      <Play size={12} aria-hidden="true" /> Start trial
                    </Link>
                  ) : null}
                </div>
              ))
            )}
          </section>

          {refused.length > 0 ? (
            <section className="card card--flush">
              <div className="card__head">
                <div>
                  <div className="card__title">Refused candidates <span className="tab__count">{refused.length}</span></div>
                  <div className="card__sub">Neutral policy outcomes with explicit reason codes — no trial can start.</div>
                </div>
              </div>
              <div className="table-wrap table-wrap--flush">
                <table className="table table--compact">
                  <thead><tr><th scope="col">Package</th><th scope="col">Used surface</th><th scope="col">Value estimate</th><th scope="col">Blocking rules</th></tr></thead>
                  <tbody>
                    {refused.map((c) => (
                      <tr key={c.name}>
                        <td className="mono cell-strong">{c.name}@{c.version}</td>
                        <td>{c.usedExports.length} export · {c.callsites} call sites</td>
                        <td>−{c.value.packagesRemoved} pkg · {fmtBytes(c.value.installBytesDelta)}</td>
                        <td>
                          <div className="flex wrap gap-4">
                            {refusalCodes(c).map((r) => (
                              <span key={r.code} className="chip chip--sm chip--slate" title={r.message}><CircleSlash size={11} aria-hidden="true" /> <span className="mono">{r.code}</span></span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {active === "candidates" ? (
        <CandidatesTable
          repoId={repo.id}
          candidates={candidates}
          trialRefs={trialRefs}
          demoMode={demoMode}
          readOnly={readOnlyDemo}
          initialCandidate={typeof sp.candidate === "string" ? sp.candidate : undefined}
        />
      ) : null}

      {active === "trials" ? (
        repo.trials.length === 0 ? (
          <EmptyState
            icon={<Play size={18} aria-hidden="true" />}
            title="No trials yet for this repository"
            text="Start a trial on an eligible candidate. Every step is recorded in an append-only evidence ledger."
            actions={eligible.length > 0 && !readOnlyDemo ? <Link href={`/repos/${repo.id}/trials/new`} className="btn btn--primary"><Plus size={14} aria-hidden="true" /> New trial</Link> : undefined}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th scope="col">Target</th><th scope="col">State</th><th scope="col">Gate</th><th scope="col">Proof</th><th scope="col">PR / review</th><th scope="col">Started</th><th scope="col"><span className="sr-only">Open</span></th></tr>
              </thead>
              <tbody>
                {repo.trials.map((v) => (
                  <tr key={v.trial.id}>
                    <td>
                      <Link href={`/trials/${v.trial.id}`} className="cell-strong mono">{v.trial.target.name}@{v.trial.target.version}</Link>
                      <div className="small faint mono">{v.trial.id}</div>
                    </td>
                    <td><StatusChip state={v.trial.state} size="sm" /></td>
                    <td>{v.gate ? <span className={`chip chip--sm chip--${v.gate.verdict === "PASS" ? "success" : "danger"}`}>{v.gate.verdict}</span> : <span className="small faint">—</span>}</td>
                    <td>{v.proof ? <Link href={`/proofs/${v.proof.proofId}`} className="mono small link">{shortHash(v.proof.proofId, 10, 4)}</Link> : <span className="small faint">—</span>}</td>
                    <td className="small muted">{v.trial.pr ? (v.trial.pr.provider === "local" ? `Prepared patch · ${v.trial.pr.branch}` : v.trial.pr.url ?? "GitHub PR") : "—"}</td>
                    <td className="small faint nowrap">{fmtDate(v.trial.createdAt)}</td>
                    <td><Link href={`/trials/${v.trial.id}`} className="btn btn--ghost btn--sm">Open <ArrowRight size={13} aria-hidden="true" /></Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {active === "history" ? (
        shipped.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 size={18} aria-hidden="true" />}
            title="No verified removals yet"
            text="Approved trials with a passing Gate and signed proof will appear here with their cumulative surface reduction."
          />
        ) : (
          <div className="stack gap-16">
            <div className="metric-row">
              <div className="metric-card"><div className="metric-card__label">Verified removals</div><div className="metric-card__value">{shipped.length}</div><div className="metric-card__context">Gate PASS + human approved</div></div>
              <div className="metric-card"><div className="metric-card__label">Packages removed</div><div className="metric-card__value">−{shipped.reduce((a, t) => a + (t.gate?.metrics.packagesRemoved ?? 0), 0)}</div><div className="metric-card__context">{shipped.reduce((a, t) => a + (t.gate?.metrics.transitiveRemoved ?? 0), 0)} transitive</div></div>
              <div className="metric-card"><div className="metric-card__label">Install size delta</div><div className="metric-card__value">{fmtBytes(shipped.reduce((a, t) => a + (t.gate?.metrics.installBytesDelta ?? 0), 0))}</div><div className="metric-card__context">measured from installed package trees</div></div>
              <div className="metric-card"><div className="metric-card__label">Proofs signed</div><div className="metric-card__value">{shipped.filter((t) => t.proof).length}</div><div className="metric-card__context">Ed25519 · hash-chained ledger</div></div>
            </div>
            <section className="card card--flush">
              <div className="card__head"><div><div className="card__title">Removal history</div><div className="card__sub">Ordered by when the trial shipped. Bars show install-size reduction.</div></div></div>
              <div className="card__body stack">
                {(() => {
                  const max = Math.max(1, ...shipped.map((t) => Math.abs(t.gate?.metrics.installBytesDelta ?? 0)));
                  return shipped.map((t) => {
                    const m = t.gate?.metrics;
                    const delta = m?.installBytesDelta ?? 0;
                    const width = Math.min(100, Math.round((Math.abs(delta) / max) * 100));
                    return (
                      <div key={t.trial.id}>
                        <div className="flex-between wrap gap-8 mb-4">
                          <div className="flex wrap gap-8">
                            <Link href={`/trials/${t.trial.id}`} className="cell-strong mono">{t.trial.target.name}@{t.trial.target.version}</Link>
                            <StatusChip state={t.trial.state} size="sm" />
                            {t.proof ? <Link href={`/proofs/${t.proof.proofId}`} className="mono small link">{shortHash(t.proof.proofId, 10, 4)}</Link> : null}
                          </div>
                          <span className="small muted">{m ? `−${m.packagesRemoved} pkg · +${m.newTestsAdded} tests · ${fmtBytes(delta)}` : ""}</span>
                        </div>
                        <div className="meter">
                          <div className="meter__bar"><div className="meter__fill" style={{ width: `${width}%` }} /></div>
                          <div className="meter__head"><span className="meter__label">{m ? `${m.differentialCases} differential checks · mutation ${m.mutationScore.toFixed(3)} · similarity ${m.similarityScore.toFixed(4)}` : ""}</span><span className="meter__value">{fmtDate(t.trial.updatedAt)}</span></div>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </section>
          </div>
        )
      ) : null}

      {active === "settings" ? (
        <div className="grid grid--2">
          <section className="card">
            <div className="card__head">
              <div>
                <div className="card__title">Repository configuration</div>
                <div className="card__sub">Cutloose reads <span className="mono">.cutloose.yml</span> from the repository root. Edit it in your editor or VCS, then re-scan.</div>
              </div>
              <CopyField value={rawYaml ?? ""} display="copy YAML" ariaLabel="Copy .cutloose.yml" />
            </div>
            <div className="card__body">
              {rawYaml ? <CodeBlock code={rawYaml} language="yaml" title=".cutloose.yml" lineNumbers={false} maxHeight={420} /> : <div className="small muted">No .cutloose.yml found; defaults apply.</div>}
              <div className="callout mt-12">
                <span className="callout__icon"><ShieldCheck size={14} aria-hidden="true" /></span>
                <span>Validate changes with <span className="mono">npx cutloose config --validate -C .</span>. Unsafe states cannot be saved: human approval is always required and auto-merge does not exist. <Link href="/policies" className="link">View effective policy</Link>.</span>
              </div>
            </div>
          </section>
          <div className="stack gap-16">
            <section className="card">
              <div className="card__head"><div className="card__title">Test &amp; build commands</div></div>
              <div className="card__body">
                <div className="kv">
                  <div className="kv__row"><div className="kv__key">Test</div><div className="kv__val mono">{policyData.policy?.commands.test ?? "— (auto-detected)"}</div></div>
                  <div className="kv__row"><div className="kv__key">Typecheck</div><div className="kv__val mono">{policyData.policy?.commands.typecheck ?? "—"}</div></div>
                  <div className="kv__row"><div className="kv__key">Build</div><div className="kv__val mono">{policyData.policy?.commands.build ?? "— (defaults to typecheck)"}</div></div>
                  <div className="kv__row"><div className="kv__key">Baseline required</div><div className="kv__val">{policyData.policy?.scope.requireBaselineTests === false ? "no" : "yes"}</div></div>
                </div>
              </div>
            </section>
            <section className="card">
              <div className="card__head"><div className="card__title">Trial defaults for this workspace</div></div>
              <div className="card__body">
                <div className="kv">
                  <div className="kv__row"><div className="kv__key">Wall clock</div><div className="kv__val">{policyData.policy ? `${Math.round(policyData.policy.budgets.wallClockSec / 60)} minutes` : "—"}</div></div>
                  <div className="kv__row"><div className="kv__key">Rounds</div><div className="kv__val">{policyData.policy ? `${policyData.policy.budgets.maxRepairRounds} repair · ${policyData.policy.budgets.maxBreakerRounds} Breaker` : "—"}</div></div>
                  <div className="kv__row"><div className="kv__key">Breaker inputs</div><div className="kv__val">{policyData.policy ? `${policyData.policy.budgets.maxBreakerInputsTotal} total · ${policyData.policy.budgets.maxBreakerInputsPerRound} per round` : "—"}</div></div>
                  <div className="kv__row"><div className="kv__key">Cost cap</div><div className="kv__val">{policyData.policy ? fmtUsd(policyData.policy.budgets.maxCostUsd) : "—"}</div></div>
                  <div className="kv__row"><div className="kv__key">Candidate size</div><div className="kv__val">{policyData.policy ? `${policyData.policy.budgets.maxCandidateFiles} files · ${policyData.policy.budgets.maxCandidateLoc} LOC` : "—"}</div></div>
                  <div className="kv__row"><div className="kv__key">Approval</div><div className="kv__val">Human required (locked) · auto-merge off</div></div>
                </div>
              </div>
            </section>
          </div>
        </div>
      ) : null}
    </div>
  );
}
