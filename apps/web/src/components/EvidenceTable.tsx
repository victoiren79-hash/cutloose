"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronRight, Copy, FileText, Link2, Search, ShieldAlert, X } from "lucide-react";
import type { EvidenceRecord } from "@/lib/types";
import { evidenceSummary, evidenceTypeLabel } from "@/lib/evidence";
import { fmtDate, fmtTime, shortHash, truncate } from "@/lib/format";
import { CopyButton, copyText } from "./CopyButton";
import { CopyField } from "./CopyField";
import { CodeBlock } from "./CodeBlock";

export function EvidenceTable({
  records,
  chain,
  trialId,
}: {
  records: EvidenceRecord[];
  chain: { ok: boolean; error?: string; headHash?: string; count: number };
  trialId: string;
}) {
  const [selected, setSelected] = useState<EvidenceRecord | null>(null);
  const [typeFilter, setTypeFilter] = useState("all");
  const [phaseFilter, setPhaseFilter] = useState("all");
  const [query, setQuery] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);

  const types = useMemo(() => [...new Set(records.map((r) => r.type))].sort(), [records]);
  const phases = useMemo(() => [...new Set(records.map((r) => r.phase))].sort(), [records]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter((r) => {
      if (typeFilter !== "all" && r.type !== typeFilter) return false;
      if (phaseFilter !== "all" && r.phase !== phaseFilter) return false;
      if (!q) return true;
      return `${r.id} ${r.type} ${r.phase} ${evidenceSummary(r)} ${safeText(r)}`.toLowerCase().includes(q);
    });
  }, [records, typeFilter, phaseFilter, query]);

  useEffect(() => {
    if (!selected) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setSelected(null);
    }
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [selected]);

  const prevRecord = selected ? records.find((r) => r.hash === selected.prevHash) ?? null : null;

  return (
    <div>
      <div className="ledger-head">
        {chain.ok ? (
          <span className="ledger-head__chain">
            <CheckCircle2 size={15} aria-hidden="true" /> Chain verified · {chain.count} exhibit{chain.count === 1 ? "" : "s"}
          </span>
        ) : (
          <span className="ledger-head__chain ledger-head__chain--bad" role="alert">
            <ShieldAlert size={15} aria-hidden="true" /> Chain invalid{chain.error ? ` — ${chain.error}` : ""}
          </span>
        )}
        {chain.headHash ? (
          <span className="hash">
            head <CopyField value={chain.headHash} display={shortHash(chain.headHash, 12, 6)} title={chain.headHash} ariaLabel="Copy chain head hash" />
          </span>
        ) : null}
        <span className="grow" />
        <span className="filter-bar__search" style={{ maxWidth: 220 }}>
          <Search size={13} className="filter-bar__search-icon" aria-hidden="true" />
          <input className="input" placeholder="Search evidence…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search evidence" />
        </span>
        <select className="select" style={{ width: "auto", height: 32, fontSize: 12.5 }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filter by type">
          <option value="all">All types</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {evidenceTypeLabel(t)}
            </option>
          ))}
        </select>
        <select className="select" style={{ width: "auto", height: 32, fontSize: 12.5 }} value={phaseFilter} onChange={(e) => setPhaseFilter(e.target.value)} aria-label="Filter by phase">
          <option value="all">All phases</option>
          {phases.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Exhibit</th>
              <th scope="col">Type</th>
              <th scope="col">Phase</th>
              <th scope="col">Summary</th>
              <th scope="col">Hash</th>
              <th scope="col">Time (UTC)</th>
              <th scope="col"><span className="sr-only">View</span></th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="table__empty">
                  {records.length === 0 ? "Evidence appears as the trial runs." : "No evidence matches these filters."}
                </td>
              </tr>
            ) : (
              filtered.map((r) => (
                <tr
                  key={r.id}
                  className={`clickable ${selected?.id === r.id ? "selected" : ""}`}
                  tabIndex={0}
                  onClick={() => setSelected(r)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelected(r);
                    }
                  }}
                  aria-label={`View evidence ${r.id}`}
                >
                  <td className="mono nowrap" style={{ fontWeight: 600 }}>{r.id}</td>
                  <td className="nowrap">{evidenceTypeLabel(r.type)}</td>
                  <td className="nowrap"><span className="origin-tag">{r.phase}</span></td>
                  <td><div className="evidence-summary" title={evidenceSummary(r)}>{evidenceSummary(r)}</div></td>
                  <td className="nowrap">
                    <span className="hash-cell">
                      <span className="hash">{shortHash(r.hash, 10, 4)}</span>
                      <CopyButton text={r.hash} ariaLabel={`Copy hash of ${r.id}`} />
                    </span>
                  </td>
                  <td className="mono nowrap faint">{fmtTime(r.timestamp)}</td>
                  <td className="nowrap faint"><ChevronRight size={14} aria-hidden="true" /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div className="mt-8 small faint">
        Showing {filtered.length} of {records.length} exhibit{records.length === 1 ? "" : "s"}. Each record is chained to the previous one by{" "}
        <span className="mono">sha256(prevHash + canonicalJson(record))</span>. Click a row to inspect its canonical JSON and artifact links.
      </div>

      {selected ? (
        <div
          className="drawer-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelected(null);
          }}
        >
          <div className="drawer" role="dialog" aria-modal="true" aria-labelledby="evidence-drawer-title">
            <div className="drawer__head">
              <div>
                <div className="drawer__title" id="evidence-drawer-title">
                  <span className="mono">{selected.id}</span>
                  <span className="chip chip--sm chip--neutral">{evidenceTypeLabel(selected.type)}</span>
                  <span className="origin-tag">{selected.phase}</span>
                </div>
                <div className="small muted mt-4">{evidenceSummary(selected)}</div>
              </div>
              <button ref={closeRef} type="button" className="icon-btn" onClick={() => setSelected(null)} aria-label="Close evidence drawer">
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="drawer__body">
              <div className="kv">
                <div className="kv__row">
                  <div className="kv__key">Exhibit</div>
                  <div className="kv__val mono">{selected.id}</div>
                </div>
                <div className="kv__row">
                  <div className="kv__key">Type</div>
                  <div className="kv__val">{evidenceTypeLabel(selected.type)} <span className="faint mono small">({selected.type})</span></div>
                </div>
                <div className="kv__row">
                  <div className="kv__key">Phase</div>
                  <div className="kv__val">{selected.phase}</div>
                </div>
                <div className="kv__row">
                  <div className="kv__key">Recorded</div>
                  <div className="kv__val">{fmtDate(selected.timestamp)} <span className="faint mono small">({selected.timestamp})</span></div>
                </div>
                <div className="kv__row">
                  <div className="kv__key">Hash</div>
                  <div className="kv__val"><CopyField value={selected.hash} display={shortHash(selected.hash, 20, 10)} title={selected.hash} /></div>
                </div>
                <div className="kv__row">
                  <div className="kv__key">Previous hash</div>
                  <div className="kv__val">
                    {selected.prevHash === "genesis" ? (
                      <span className="mono">genesis</span>
                    ) : (
                      <CopyField value={selected.prevHash} display={shortHash(selected.prevHash, 20, 10)} title={selected.prevHash} />
                    )}
                  </div>
                </div>
                {selected.artifactRefs && selected.artifactRefs.length > 0 ? (
                  <div className="kv__row">
                    <div className="kv__key">Artifacts</div>
                    <div className="kv__val flex wrap gap-6">
                      {selected.artifactRefs.map((a) => (
                        <a key={a} href={`/api/trials/${encodeURIComponent(trialId)}/artifacts/${encodeURIComponent(a)}`} target="_blank" rel="noreferrer" className="chip chip--sm chip--outline">
                          <FileText size={11} aria-hidden="true" /> {a}
                        </a>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              {prevRecord ? (
                <button type="button" className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => setSelected(prevRecord)}>
                  <Link2 size={13} aria-hidden="true" /> Go to previous exhibit {prevRecord.id} ({evidenceTypeLabel(prevRecord.type)})
                </button>
              ) : null}

              <div>
                <div className="flex-between mb-8">
                  <div className="card__title">Structured payload</div>
                  <button type="button" className="copy-btn" onClick={() => void copyText(JSON.stringify(selected.payload, null, 2))}>
                    <Copy size={13} aria-hidden="true" /> Copy JSON
                  </button>
                </div>
                <CodeBlock code={JSON.stringify(selected.payload, null, 2)} language="json" title={`${selected.id}.payload.json`} lineNumbers={false} maxHeight={320} copyable={false} />
              </div>

              <div className="callout">
                <span className="callout__icon"><CheckCircle2 size={14} aria-hidden="true" /></span>
                <span>
                  This exhibit is part of the append-only evidence ledger for trial <span className="mono">{trialId}</span>. Its hash covers the payload, previous hash, type, phase and timestamp; changing any field breaks the chain.
                </span>
              </div>
            </div>
            <div className="drawer__foot">
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => void copyText(JSON.stringify(selected, null, 2))}>
                <Copy size={13} aria-hidden="true" /> Copy exhibit JSON
              </button>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function safeText(r: EvidenceRecord): string {
  try {
    return JSON.stringify(r.payload) ?? "";
  } catch {
    return "";
  }
}

export const EVIDENCE_ICON_REFS = { truncate };
