import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, CheckCircle2, Download, FileText, Link2, ScrollText } from "lucide-react";
import { getTrialView, listAllTrialViews } from "@/lib/data";
import { evidenceSummary, evidenceTypeLabel } from "@/lib/evidence";
import { fmtDate, shortHash } from "@/lib/format";
import { CopyField } from "@/components/CopyField";
import { CopyButton } from "@/components/CopyButton";
import { CodeBlock } from "@/components/CodeBlock";
import { StatusChip } from "@/components/StatusChip";

export const metadata: Metadata = { title: "Evidence exhibit" };

export default async function EvidenceExhibitPage({
  params,
  searchParams,
}: {
  params: Promise<{ evidenceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { evidenceId } = await params;
  const sp = await searchParams;
  const eid = decodeURIComponent(evidenceId);
  const trialParam = typeof sp.trial === "string" ? sp.trial : undefined;

  let view = trialParam ? getTrialView(trialParam) : null;
  let record = view?.evidence.find((r) => r.id === eid) ?? null;
  if (!record) {
    for (const v of listAllTrialViews()) {
      if (trialParam && v.trial.id !== trialParam) continue;
      const r = v.evidence.find((e) => e.id === eid);
      if (r) {
        view = v;
        record = r;
        break;
      }
    }
  }
  if (!view || !record) notFound();

  const idx = view.evidence.findIndex((r) => r.id === record!.id);
  const prev = idx > 0 ? view.evidence[idx - 1] : null;
  const next = idx >= 0 && idx < view.evidence.length - 1 ? view.evidence[idx + 1] : null;
  const trial = view.trial;
  const chain = view.integrity;

  return (
    <div>
      <Link href={`/evidence?trial=${encodeURIComponent(trial.id)}`} className="back-link"><ArrowLeft size={14} aria-hidden="true" /> Evidence ledger</Link>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">Evidence exhibit · <span className="mono">{trial.target.name}@{trial.target.version}</span></div>
          <h1 className="page-title">
            <span className="mono">{record.id}</span> {evidenceTypeLabel(record.type)}
            <span className="chip chip--sm chip--neutral">{record.phase}</span>
          </h1>
          <div className="page-head__meta">
            <span>{evidenceSummary(record)}</span>
          </div>
          <div className="page-head__meta">
            <StatusChip state={trial.state} size="sm" />
            <span>Trial <Link href={`/trials/${trial.id}?tab=evidence`} className="link mono">{trial.id}</Link></span>
            <span>Recorded {fmtDate(record.timestamp)}</span>
            <span style={{ color: chain.chainOk ? "var(--success)" : "var(--danger)", fontWeight: 500 }} className="flex gap-4">
              {chain.chainOk ? <CheckCircle2 size={13} aria-hidden="true" /> : null} {chain.chainOk ? "Chain verified" : "Chain invalid"} · exhibit {idx + 1} of {view.evidence.length}
            </span>
          </div>
        </div>
        <div className="page-head__actions">
          <CopyButton text={JSON.stringify(record, null, 2)} label="Copy exhibit JSON" className="btn btn--secondary btn--sm" />
          <Link href={`/trials/${trial.id}?tab=evidence`} className="btn btn--secondary"><ScrollText size={15} aria-hidden="true" /> Open in trial ledger</Link>
        </div>
      </div>

      <div className="overview-grid">
        <div className="stack gap-16">
          <section className="card">
            <div className="card__head">
              <div>
                <div className="card__title">Structured payload</div>
                <div className="card__sub">Canonical JSON for exhibit <span className="mono">{record.id}</span>. This exact payload is covered by the record hash.</div>
              </div>
              <CopyButton text={JSON.stringify(record.payload, null, 2)} label="Copy payload" />
            </div>
            <div className="card__body">
              <CodeBlock code={JSON.stringify(record.payload, null, 2)} language="json" title={`${record.id}.payload.json`} lineNumbers={false} maxHeight={480} copyable={false} />
            </div>
          </section>

          <section className="card">
            <div className="card__body stack stack--sm">
              <div className="card__title"><Link2 size={15} aria-hidden="true" /> How this exhibit is chained</div>
              <div className="small muted">
                The record hash is <span className="mono">sha256(prevHash + canonicalJson(record without hash))</span>. The previous hash links this exhibit to <span className="mono">{record.prevHash === "genesis" ? "genesis (the first record)" : shortHash(record.prevHash, 20, 8)}</span>. Because the next record stores this record&apos;s hash, changing any byte here invalidates every later exhibit and the signed proof&apos;s ledger anchor.
              </div>
              <div className="flex wrap gap-6">
                {prev ? <Link href={`/evidence/${prev.id}?trial=${encodeURIComponent(trial.id)}`} className="btn btn--secondary btn--sm"><ArrowLeft size={13} aria-hidden="true" /> Previous: {prev.id} · {evidenceTypeLabel(prev.type)}</Link> : <span className="chip chip--sm chip--neutral">First exhibit in chain</span>}
                {next ? <Link href={`/evidence/${next.id}?trial=${encodeURIComponent(trial.id)}`} className="btn btn--secondary btn--sm">Next: {next.id} · {evidenceTypeLabel(next.type)} <ArrowRight size={13} aria-hidden="true" /></Link> : <span className="chip chip--sm chip--neutral">Latest exhibit in chain</span>}
              </div>
            </div>
          </section>
        </div>

        <aside className="rail">
          <section className="card">
            <div className="card__head"><div className="card__title">Exhibit details</div></div>
            <div className="card__body">
              <div className="kv">
                <div className="kv__row"><div className="kv__key">Exhibit</div><div className="kv__val mono">{record.id}</div></div>
                <div className="kv__row"><div className="kv__key">Type</div><div className="kv__val">{evidenceTypeLabel(record.type)} <span className="faint mono small">({record.type})</span></div></div>
                <div className="kv__row"><div className="kv__key">Phase</div><div className="kv__val">{record.phase}</div></div>
                <div className="kv__row"><div className="kv__key">Trial</div><div className="kv__val"><Link href={`/trials/${trial.id}`} className="link mono small">{trial.id}</Link></div></div>
                <div className="kv__row"><div className="kv__key">Recorded</div><div className="kv__val small">{fmtDate(record.timestamp)}</div></div>
                <div className="kv__row"><div className="kv__key">Hash</div><div className="kv__val"><CopyField value={record.hash} display={shortHash(record.hash, 20, 10)} title={record.hash} /></div></div>
                <div className="kv__row"><div className="kv__key">Previous hash</div><div className="kv__val">{record.prevHash === "genesis" ? <span className="mono">genesis</span> : <CopyField value={record.prevHash} display={shortHash(record.prevHash, 20, 10)} title={record.prevHash} />}</div></div>
                <div className="kv__row"><div className="kv__key">Chain head</div><div className="kv__val"><CopyField value={chain.chainHead} display={shortHash(chain.chainHead, 20, 10)} title={chain.chainHead} /></div></div>
                {record.artifactRefs && record.artifactRefs.length > 0 ? (
                  <div className="kv__row">
                    <div className="kv__key">Artifacts</div>
                    <div className="kv__val flex wrap gap-6">
                      {record.artifactRefs.map((a) => (
                        <a key={a} href={`/api/trials/${encodeURIComponent(trial.id)}/artifacts/${encodeURIComponent(a)}?download=1`} className="chip chip--sm chip--outline" title={`Download ${a}`}>
                          <FileText size={11} aria-hidden="true" /> {a}
                        </a>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </section>
          {view.proof ? (
            <section className="card">
              <div className="card__body stack stack--sm">
                <div className="card__title">Related proof</div>
                <div className="small muted">
                  Proof <Link href={`/proofs/${view.proof.proofId}`} className="link mono">{view.proof.proofId}</Link> anchors the first {view.proof.evidence.count} records at <span className="mono">{shortHash(view.proof.evidence.headHash, 16, 8)}</span>; {view.evidence.length} records exist now.
                </div>
                <Link href={`/proofs/${view.proof.proofId}`} className="btn btn--secondary btn--sm">Open proof viewer <ArrowRight size={13} aria-hidden="true" /></Link>
                <a href={`/api/trials/${encodeURIComponent(trial.id)}/artifacts/proof.json?download=1`} className="btn btn--ghost btn--sm"><Download size={13} aria-hidden="true" /> Download proof.json</a>
              </div>
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
