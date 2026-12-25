import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, Play } from "lucide-react";
import { listTrialViews, summarizeTrial } from "@/lib/data";
import { getWorkspaceMode } from "@/lib/mode";
import { fmtDateShort, stateMeta, shortHash } from "@/lib/format";
import { StatusChip } from "@/components/StatusChip";

export const metadata: Metadata = { title: "Trials" };

export default async function TrialsPage() {
  const mode = await getWorkspaceMode();
  const views = listTrialViews(mode);
  const summaries = views.map(summarizeTrial);
  const counts = new Map<string, number>();
  for (const s of summaries) counts.set(s.state, (counts.get(s.state) ?? 0) + 1);
  const firstRepoWithTrial = views[0];

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">{mode === "demo" ? "Demo showcase" : "Workspace"}</div>
          <h1 className="page-title">Trials</h1>
          <p className="page-sub">
            {mode === "demo"
              ? "Committed fixture trials only — read-only. Exit the demo to return to your workspace."
              : "Every trial in your workspace keeps its record, hash-chained ledger, artifacts and signed proof when verification finishes. Refused and unproven outcomes stay here alongside shipped ones."}
          </p>
        </div>
        {mode === "live" ? (
          <div className="page-head__actions">
            <Link href="/repos" className="btn btn--secondary">Repositories</Link>
          </div>
        ) : null}
      </div>

      <div className="flex wrap gap-8 mb-16">
        {["SHIPPED", "AWAITING_APPROVAL", "UNPROVEN", "REFUSED", "FAILED", "CANCELLED"].map((s) =>
          counts.get(s) ? (
            <span key={s} className="chip chip--neutral"><StatusChip state={s} size="sm" showLabel={false} /> {stateMeta(s).label} <span className="faint">{counts.get(s)}</span></span>
          ) : null,
        )}
        <span className="grow" />
        <span className="small faint">{summaries.length} trial{summaries.length === 1 ? "" : "s"} · newest first</span>
      </div>

      {summaries.length === 0 ? (
        <div className="empty">
          <div className="empty__title">{mode === "demo" ? "No fixture trials found" : "No trials yet"}</div>
          <div className="empty__text">
            {mode === "demo"
              ? "The committed fixtures are missing from this deployment."
              : "Add a repository, then start a trial to see it here with its ledger, Gate report and proof. If you just want to see a finished example, open the read-only demo."}
          </div>
          <div className="empty__actions">
            <Link href="/repos#connect" className="btn btn--primary"><Play size={14} aria-hidden="true" /> Add repository</Link>
            {mode === "live" ? <Link href="/api/mode?mode=demo&next=%2Ftrials" className="btn btn--secondary">Open the demo</Link> : null}
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Target</th>
                <th scope="col">Repository</th>
                <th scope="col">State</th>
                <th scope="col">Gate</th>
                <th scope="col">Proof</th>
                <th scope="col">Review / PR</th>
                <th scope="col">Updated</th>
                <th scope="col"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody>
              {views.map((v) => {
                const t = v.trial;
                return (
                  <tr key={t.id}>
                    <td>
                      <Link href={`/trials/${t.id}`} className="cell-strong mono" style={{ fontSize: 13 }}>{t.target.name}@{t.target.version}</Link>
                      <div className="small faint mono">{t.id}</div>
                    </td>
                    <td>
                      <div>{t.repo.fullName}</div>
                      <div className="flex gap-6">
                        <span className="small faint mono">@{shortHash(t.repo.commitSha, 7, 0)}</span>
                        {v.source === "fixture" ? <span className="chip chip--sm chip--outline">fixture</span> : <span className="chip chip--sm chip--accent">saved</span>}
                      </div>
                    </td>
                    <td><StatusChip state={t.state} size="sm" /></td>
                    <td className="nowrap">
                      {v.gate ? (
                        <>
                          <span className={`chip chip--sm chip--${v.gate.verdict === "PASS" ? "success" : "danger"}`}>{v.gate.verdict}</span>
                          <div className="small faint">{v.gate.checks.filter((c) => c.status === "PASS").length}/{v.gate.checks.length} checks</div>
                        </>
                      ) : (
                        <span className="small faint">—</span>
                      )}
                    </td>
                    <td className="nowrap">
                      {v.proof ? (
                        <Link href={`/proofs/${v.proof.proofId}`} className="mono small link">{shortHash(v.proof.proofId, 10, 4)}</Link>
                      ) : (
                        <span className="small faint">—</span>
                      )}
                    </td>
                    <td className="nowrap">
                      {t.pr ? (
                        t.pr.provider === "github" && t.pr.url ? (
                          <a href={t.pr.url} target="_blank" rel="noreferrer" className="link small">PR #{t.pr.number}</a>
                        ) : (
                          <span className="small muted">Prepared patch · <span className="mono">{t.pr.branch}</span></span>
                        )
                      ) : t.state === "AWAITING_APPROVAL" ? (
                        <Link href={`/trials/${t.id}`} className="link small">Awaiting your approval →</Link>
                      ) : (
                        <span className="small faint">—</span>
                      )}
                    </td>
                    <td className="nowrap small faint">{fmtDateShort(t.updatedAt)}</td>
                    <td>
                      <Link href={`/trials/${t.id}`} className="btn btn--ghost btn--sm" aria-label={`Open trial ${t.id}`}>
                        Open <ArrowRight size={13} aria-hidden="true" />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
