import Link from "next/link";
import type { Metadata } from "next";
import { AlertCircle, CheckCircle2, ScrollText } from "lucide-react";
import { getTrialView, listTrialViews } from "@/lib/data";
import { getWorkspaceMode } from "@/lib/mode";
import { fmtDate, fmtNumber, shortHash } from "@/lib/format";
import { EvidenceTable } from "@/components/EvidenceTable";
import { StatusChip } from "@/components/StatusChip";
import { CopyField } from "@/components/CopyField";
import { EmptyState } from "@/components/Banner";

export const metadata: Metadata = { title: "Evidence" };

export default async function EvidencePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const trialParam = typeof sp.trial === "string" ? sp.trial : undefined;
  const mode = await getWorkspaceMode();
  const views = listTrialViews(mode);
  // Direct links to a trial outside the active mode (for example from a shared
  // proof or fixture URL) still resolve; the chip list stays scoped to the mode.
  const direct = trialParam ? getTrialView(trialParam) : null;
  const selected = views.find((v) => v.trial.id === trialParam) ?? (direct && !views.some((v) => v.trial.id === direct.trial.id) ? direct : null) ?? views.find((v) => v.evidence.length > 0) ?? views[0] ?? null;
  const totalExhibits = views.reduce((a, v) => a + v.evidence.length, 0);

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">Audit trail</div>
          <h1 className="page-title">Evidence ledger</h1>
          <p className="page-sub">
            Every decision, candidate, counterexample, Gate check and approval is appended to a per-trial hash chain. Each record&apos;s hash covers the previous hash plus the canonical JSON of the record, so editing or removing a record breaks verification.
          </p>
        </div>
      </div>

      {views.length === 0 && !selected ? (
        <EmptyState
          icon={<ScrollText size={18} aria-hidden="true" />}
          title={mode === "demo" ? "No fixture evidence found" : "No evidence yet"}
          text={
            mode === "demo"
              ? "The committed fixture bundles are missing from this deployment."
              : "Evidence appears as trials run. Add a repository and start a trial to create the first ledger — or open the read-only demo to inspect a complete one."
          }
          actions={
            mode === "live" ? (
              <>
                <Link href="/repos#connect" className="btn btn--primary">Add repository</Link>
                <Link href="/api/mode?mode=demo&next=%2Fevidence" className="btn btn--secondary">Open the demo</Link>
              </>
            ) : undefined
          }
        />
      ) : (
        <div className="stack gap-16">
          <div className="flex wrap gap-8">
            {views.map((v) => (
              <Link
                key={v.trial.id}
                href={`/evidence?trial=${encodeURIComponent(v.trial.id)}`}
                className={`chip chip--${selected?.trial.id === v.trial.id ? "accent" : "neutral"}`}
                style={{ height: 28, padding: "0 10px" }}
              >
                <span className="mono">{v.trial.target.name}@{v.trial.target.version}</span>
                <StatusChip state={v.trial.state} size="sm" showLabel={false} />
                <span className="faint">{v.evidence.length}</span>
              </Link>
            ))}
          </div>

          {selected ? (
            <>
              <div className="card">
                <div className="card__head">
                  <div>
                    <div className="card__title">
                      <span className="mono">{selected.trial.target.name}@{selected.trial.target.version}</span> on {selected.trial.repo.fullName}
                      <StatusChip state={selected.trial.state} size="sm" />
                    </div>
                    <div className="card__sub">
                      Trial <Link href={`/trials/${selected.trial.id}?tab=evidence`} className="link mono">{selected.trial.id}</Link> · started {fmtDate(selected.trial.createdAt)} · {fmtNumber(selected.evidence.length)} exhibits of {fmtNumber(totalExhibits)} across all trials
                    </div>
                  </div>
                  <Link href={`/trials/${selected.trial.id}?tab=evidence`} className="btn btn--secondary btn--sm">Open in trial <ScrollText size={13} aria-hidden="true" /></Link>
                </div>
                <div className="card__body">
                  <div className="flex wrap gap-12">
                    <span className="flex gap-6" style={{ color: selected.integrity.chainOk ? "var(--success)" : "var(--danger)", fontWeight: 600 }}>
                      {selected.integrity.chainOk ? <CheckCircle2 size={15} aria-hidden="true" /> : <AlertCircle size={15} aria-hidden="true" />}
                      {selected.integrity.chainOk ? "Chain verified" : "Chain invalid"}
                    </span>
                    <span className="small muted flex gap-6">head <CopyField value={selected.integrity.chainHead} display={shortHash(selected.integrity.chainHead, 20, 8)} ariaLabel="Copy chain head" /></span>
                    {selected.proof ? (
                      <span className="small muted">Signed proof anchors the first <strong>{selected.proof.evidence.count}</strong> records at <span className="mono">{shortHash(selected.proof.evidence.headHash, 12, 6)}</span>{selected.evidence.length > selected.proof.evidence.count ? `; ${selected.evidence.length - selected.proof.evidence.count} later record(s) extend the chain` : ""}.</span>
                    ) : (
                      <span className="small faint">No proof signed yet — the chain is still being built.</span>
                    )}
                  </div>
                </div>
              </div>
              <EvidenceTable
                records={selected.evidence}
                chain={{ ok: selected.integrity.chainOk, ...(selected.integrity.chainError ? { error: selected.integrity.chainError } : {}), headHash: selected.integrity.chainHead, count: selected.integrity.chainCount }}
                trialId={selected.trial.id}
              />
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
