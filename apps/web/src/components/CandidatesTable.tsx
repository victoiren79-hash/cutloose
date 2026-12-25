"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ChevronRight, CircleSlash, Filter, Play, Search, ShieldAlert, X } from "lucide-react";
import type { EligibleCandidateLite } from "@/lib/types";
import { fmtBytes, fmtDate } from "@/lib/format";
import { StatusChip } from "./StatusChip";

export interface CandidateTrialRef {
  id: string;
  target: string;
  version: string;
  state: string;
  createdAt: string;
}

type SortKey = "value" | "name" | "surface" | "risk";

function valueScore(c: EligibleCandidateLite): number {
  return c.score || c.value.packagesRemoved * 100 + c.value.transitiveRemoved * 10 + c.value.installScriptsRemoved * 5 + Math.max(0, -c.value.installBytesDelta) / 1024;
}

function CandidateRow({
  c,
  lastTrial,
  onOpen,
  repoId,
  demoMode,
  readOnly,
}: {
  c: EligibleCandidateLite;
  lastTrial?: CandidateTrialRef;
  onOpen: () => void;
  repoId: string;
  demoMode: boolean;
  readOnly: boolean;
}) {
  const eligible = c.eligibility === "ELIGIBLE";
  const demoBlocked = eligible && demoMode && !(c.name === "ms" && c.version === "2.1.3");
  return (
    <tr className="clickable" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }} aria-label={`Open details for ${c.name}@${c.version}`}>
      <td>
        <div className="cell-strong mono" style={{ fontSize: 13 }}>{c.name}</div>
        <div className="small faint mono">{c.version}{c.license ? ` · ${c.license}` : ""}</div>
      </td>
      <td>
        <div>{c.usedExports.length} export{c.usedExports.length === 1 ? "" : "s"} · {c.callsites} call site{c.callsites === 1 ? "" : "s"}</div>
        <div className="small faint">{c.estimatedSurface}</div>
      </td>
      <td className="nowrap">
        <div><span style={{ color: "var(--success)", fontWeight: 500 }}>−{c.value.packagesRemoved} pkg</span> <span className="muted">· {c.value.transitiveRemoved} transitive</span></div>
        <div className="small faint">{c.value.installScriptsRemoved} script{c.value.installScriptsRemoved === 1 ? "" : "s"} · {fmtBytes(c.value.installBytesDelta)} · ~{Math.max(0, Math.round(c.value.installBytesDelta / -60)) || "—"} LOC est.</div>
      </td>
      <td>
        {c.riskSignals.length === 0 && c.dynamicAccess.length === 0 ? (
          <span className="chip chip--sm chip--slate">no risk signals</span>
        ) : (
          <div className="flex wrap gap-4">
            {c.riskSignals.slice(0, 3).map((r) => (
              <span key={r} className="chip chip--sm chip--warning"><ShieldAlert size={11} aria-hidden="true" /> {r}</span>
            ))}
            {c.dynamicAccess.length > 0 ? <span className="chip chip--sm chip--danger">{c.dynamicAccess.length} dynamic</span> : null}
          </div>
        )}
      </td>
      <td>
        {eligible ? (
          <span className="chip chip--sm chip--success"><CheckCircle2 size={12} aria-hidden="true" /> Eligible</span>
        ) : (
          <span className="chip chip--sm chip--slate"><CircleSlash size={12} aria-hidden="true" /> Refused</span>
        )}
      </td>
      <td>
        {lastTrial ? (
          <Link href={`/trials/${lastTrial.id}`} onClick={(e) => e.stopPropagation()} className="flex gap-6">
            <StatusChip state={lastTrial.state} size="sm" />
            <ChevronRight size={13} className="faint" aria-hidden="true" />
          </Link>
        ) : (
          <span className="small faint">No trial yet</span>
        )}
      </td>
      <td onClick={(e) => e.stopPropagation()} style={{ textAlign: "right" }}>
        {readOnly ? (
          <span className="chip chip--sm chip--outline">Demo fixture</span>
        ) : eligible ? (
          demoBlocked ? (
            <button type="button" className="btn btn--secondary btn--sm" disabled title="The offline scripted demo provider only solves ms@2.1.3. Configure an LLM provider to trial other packages.">
              Start trial
            </button>
          ) : (
            <Link href={`/repos/${repoId}/trials/new?candidate=${encodeURIComponent(c.name)}`} className="btn btn--primary btn--sm">
              <Play size={12} aria-hidden="true" /> Start trial
            </Link>
          )
        ) : (
          <button type="button" className="btn btn--secondary btn--sm" disabled title="Not eligible — no trial can start. Open the row for the blocking rules.">
            Not eligible
          </button>
        )}
      </td>
    </tr>
  );
}

export function CandidatesTable({
  repoId,
  candidates,
  trialRefs,
  demoMode,
  initialCandidate,
  readOnly = false,
}: {
  repoId: string;
  candidates: EligibleCandidateLite[];
  trialRefs: CandidateTrialRef[];
  demoMode: boolean;
  initialCandidate?: string;
  readOnly?: boolean;
}) {
  const [filter, setFilter] = useState<"all" | "eligible" | "refused">("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("value");
  const [openName, setOpenName] = useState<string | null>(initialCandidate ?? null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const eligibleCount = candidates.filter((c) => c.eligibility === "ELIGIBLE").length;
  const refusedCount = candidates.length - eligibleCount;

  const lastTrialFor = (c: EligibleCandidateLite): CandidateTrialRef | undefined => {
    const matching = trialRefs.filter((t) => t.target === c.name).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return matching[0];
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let rows = candidates.filter((c) => {
      if (filter === "eligible" && c.eligibility !== "ELIGIBLE") return false;
      if (filter === "refused" && c.eligibility === "ELIGIBLE") return false;
      if (!q) return true;
      return `${c.name} ${c.version} ${c.usedExports.map((e) => e.name).join(" ")} ${c.riskSignals.join(" ")} ${c.reasons.map((r) => r.code).join(" ")}`.toLowerCase().includes(q);
    });
    rows = [...rows].sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name);
      if (sort === "surface") return b.callsites - a.callsites;
      if (sort === "risk") return b.riskSignals.length + b.dynamicAccess.length - (a.riskSignals.length + a.dynamicAccess.length);
      return valueScore(b) - valueScore(a);
    });
    return rows;
  }, [candidates, filter, query, sort]);

  const open = openName ? candidates.find((c) => c.name === openName) ?? null : null;

  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpenName(null);
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prevFocus?.focus?.();
    };
  }, [open]);

  return (
    <div>
      <div className="filter-bar">
        <div className="seg" role="group" aria-label="Filter by eligibility">
          <button type="button" className={`seg__btn ${filter === "all" ? "seg__btn--active" : ""}`} onClick={() => setFilter("all")}>All <span className="faint">{candidates.length}</span></button>
          <button type="button" className={`seg__btn ${filter === "eligible" ? "seg__btn--active" : ""}`} onClick={() => setFilter("eligible")}>Eligible <span className="faint">{eligibleCount}</span></button>
          <button type="button" className={`seg__btn ${filter === "refused" ? "seg__btn--active" : ""}`} onClick={() => setFilter("refused")}>Refused <span className="faint">{refusedCount}</span></button>
        </div>
        <span className="filter-bar__search">
          <Search size={13} className="filter-bar__search-icon" aria-hidden="true" />
          <input className="input" placeholder="Search packages, exports, reason codes…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search candidates" />
        </span>
        <span className="grow" />
        <label className="flex gap-6 small muted">
          <Filter size={13} aria-hidden="true" />
          <span className="sr-only">Sort candidates</span>
          <select className="select" style={{ width: "auto", height: 32, fontSize: 12.5 }} value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="value">Sort: Value</option>
            <option value="name">Sort: Name</option>
            <option value="surface">Sort: Used surface</option>
            <option value="risk">Sort: Risk signals</option>
          </select>
        </label>
      </div>

      {candidates.length === 0 ? (
        <div className="empty">
          <span className="empty__icon"><Search size={18} aria-hidden="true" /></span>
          <div className="empty__title">No direct dependencies were found to analyze</div>
          <div className="empty__text">Cutloose scans direct npm dependencies that are used in application code. Check that dependencies are installed and the repository contains TypeScript or JavaScript sources.</div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="table__empty">No candidates match this filter.</div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Package</th>
                <th scope="col">Used surface</th>
                <th scope="col">Value</th>
                <th scope="col">Risk signals</th>
                <th scope="col">Eligibility</th>
                <th scope="col">Last trial</th>
                <th scope="col" style={{ textAlign: "right" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => (
                <CandidateRow key={`${c.name}@${c.version}`} c={c} repoId={repoId} demoMode={demoMode} readOnly={readOnly} lastTrial={lastTrialFor(c)} onOpen={() => setOpenName(c.name)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="small faint mt-8">
        {eligibleCount} eligible · {refusedCount} refused · eligibility is evaluated deterministically from usage analysis, package source inspection and baseline test coverage. Click any row for the full reasoning.
      </div>

      {open ? (
        <div className="drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpenName(null); }}>
          <div className="drawer" role="dialog" aria-modal="true" aria-labelledby="candidate-drawer-title">
            <div className="drawer__head">
              <div>
                <div className="drawer__title" id="candidate-drawer-title">
                  <span className="mono">{open.name}@{open.version}</span>
                  {open.eligibility === "ELIGIBLE" ? (
                    <span className="chip chip--sm chip--success"><CheckCircle2 size={12} aria-hidden="true" /> Eligible</span>
                  ) : (
                    <span className="chip chip--sm chip--slate"><CircleSlash size={12} aria-hidden="true" /> Refused</span>
                  )}
                </div>
                <div className="small muted mt-4">{open.estimatedSurface} · confidence {open.confidence} · score {open.score.toFixed(2)}</div>
              </div>
              <button ref={closeRef} type="button" className="icon-btn" onClick={() => setOpenName(null)} aria-label="Close candidate details">
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="drawer__body">
              {open.eligibility !== "ELIGIBLE" ? (
                <div className="banner banner--slate">
                  <span className="banner__icon"><CircleSlash size={17} aria-hidden="true" /></span>
                  <div className="banner__body">
                    <div className="banner__title">Not eligible — no trial can start</div>
                    <div className="banner__text">Blocking rules are listed below. Eligibility is re-evaluated on every scan; changing usage, tests or the package version can change the outcome.</div>
                  </div>
                </div>
              ) : demoMode && !(open.name === "ms" && open.version === "2.1.3") ? (
                <div className="banner banner--warning">
                  <span className="banner__icon"><ShieldAlert size={17} aria-hidden="true" /></span>
                  <div className="banner__body">
                    <div className="banner__title">Needs an LLM provider for a trial</div>
                    <div className="banner__text">The offline scripted demo provider only solves ms@2.1.3. Configure an LLM provider to run a real trial for {open.name}.</div>
                  </div>
                </div>
              ) : null}

              <div className="grid grid--2">
                <div className="stat">
                  <div className="stat__value">−{open.value.packagesRemoved} <span className="faint small">direct pkg</span></div>
                  <div className="stat__label">{open.value.transitiveRemoved} transitive removed</div>
                </div>
                <div className="stat">
                  <div className="stat__value">{fmtBytes(open.value.installBytesDelta)}</div>
                  <div className="stat__label">install bytes · {open.value.installScriptsRemoved} scripts removed</div>
                </div>
              </div>

              <div>
                <div className="card__title mb-8">Used exports</div>
                <div className="kv">
                  {open.usedExports.map((e) => (
                    <div className="kv__row" key={e.name}>
                      <div className="kv__key mono">{e.name}</div>
                      <div className="kv__val">
                        {e.kind} · {e.callsites} call site{e.callsites === 1 ? "" : "s"} · import style{e.importStyles.length === 1 ? "" : "s"}: <span className="mono">{e.importStyles.join(", ")}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {open.usageSites.length > 0 ? (
                <div>
                  <div className="card__title mb-8">Call sites ({open.usageSites.length})</div>
                  <div className="table-wrap">
                    <table className="table table--compact">
                      <thead>
                        <tr><th scope="col">File</th><th scope="col">Line</th><th scope="col">Symbols</th><th scope="col">Style</th></tr>
                      </thead>
                      <tbody>
                        {open.usageSites.map((u, i) => (
                          <tr key={i}>
                            <td className="mono" style={{ fontSize: 11.5 }}>{u.file}</td>
                            <td className="mono">{u.line}</td>
                            <td className="mono">{u.importedSymbols.join(", ")}</td>
                            <td>{u.importStyle}{u.dynamic ? " · dynamic" : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              <div>
                <div className="card__title mb-8">Rule evaluation</div>
                <div className="kv">
                  {open.reasons.map((r) => (
                    <div className="kv__row" key={r.code}>
                      <div className="kv__key"><span className={`rule-id`} style={{ color: r.code.startsWith("R_") ? "var(--danger)" : "var(--success)" }}>{r.code}</span></div>
                      <div className="kv__val">{r.message}</div>
                    </div>
                  ))}
                </div>
              </div>

              {open.rankingReasons.length > 0 ? (
                <div>
                  <div className="card__title mb-8">Why this ranking</div>
                  <div className="flex wrap gap-6">
                    {open.rankingReasons.map((r) => (
                      <span key={r} className="chip chip--sm chip--neutral">{r}</span>
                    ))}
                  </div>
                </div>
              ) : null}

              {open.riskSignals.length > 0 || open.dynamicAccess.length > 0 ? (
                <div>
                  <div className="card__title mb-8">Risk signals</div>
                  <div className="flex wrap gap-6">
                    {open.riskSignals.map((r) => <span key={r} className="chip chip--sm chip--warning">{r}</span>)}
                    {open.dynamicAccess.map((d, i) => <span key={i} className="chip chip--sm chip--danger">{d.file}:{d.line} {d.detail}</span>)}
                  </div>
                </div>
              ) : null}

              {open.eligibility === "ELIGIBLE" ? (
                <div className="card">
                  <div className="card__body">
                    <div className="card__title mb-8">What will happen</div>
                    <ul className="review-list">
                      <li><CheckCircle2 size={13} aria-hidden="true" /><span><strong>Watch</strong> records how your app actually calls {open.name} and freezes a behavioral contract.</span></li>
                      <li><CheckCircle2 size={13} aria-hidden="true" /><span><strong>Builder</strong> writes a clean-room replacement with zero runtime dependencies; <strong>Breaker</strong> attacks it with generated and captured inputs.</span></li>
                      <li><CheckCircle2 size={13} aria-hidden="true" /><span><strong>Gate</strong> re-runs everything deterministically: differential oracle, your tests, mutation calibration, similarity, diff whitelist, typecheck, leak scan.</span></li>
                      <li><CheckCircle2 size={13} aria-hidden="true" /><span><strong>You approve.</strong> A PR is opened only after Gate PASS and human approval. No auto-merge. <Link href="/guide#limits" className="link">Read the limits</Link>.</span></li>
                    </ul>
                  </div>
                </div>
              ) : null}
            </div>
            <div className="drawer__foot">
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpenName(null)}>Close</button>
              {!readOnly && open.eligibility === "ELIGIBLE" && !(demoMode && !(open.name === "ms" && open.version === "2.1.3")) ? (
                <Link href={`/repos/${repoId}/trials/new?candidate=${encodeURIComponent(open.name)}`} className="btn btn--primary btn--sm" onClick={() => setOpenName(null)}>
                  <Play size={13} aria-hidden="true" /> Start removal trial
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export const CANDIDATE_ICON_REFS = { fmtDate };
