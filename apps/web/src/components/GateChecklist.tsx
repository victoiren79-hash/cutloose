import Link from "next/link";
import { CheckCircle2, ChevronRight, Circle, CircleSlash2, MinusCircle, TriangleAlert, XCircle } from "lucide-react";
import type { GateCheck, GateReport } from "@/lib/types";
import { gateTone } from "@/lib/format";
import { CodeBlock } from "./CodeBlock";

export function GateStatusIcon({ status }: { status: string }) {
  switch (status) {
    case "PASS":
      return <CheckCircle2 size={17} style={{ color: "var(--success)" }} aria-hidden="true" />;
    case "FAIL":
    case "ERROR":
      return <XCircle size={17} style={{ color: "var(--danger)" }} aria-hidden="true" />;
    case "SKIPPED":
    case "SKIP":
      return <MinusCircle size={17} style={{ color: "var(--slate)" }} aria-hidden="true" />;
    default:
      return <Circle size={17} style={{ color: "var(--text-faint)" }} aria-hidden="true" />;
  }
}

function GateStatusChip({ status }: { status: string }) {
  const tone = gateTone(status);
  const icon = status === "PASS" ? <CheckCircle2 size={12} aria-hidden="true" /> : status === "FAIL" || status === "ERROR" ? <XCircle size={12} aria-hidden="true" /> : status === "SKIPPED" || status === "SKIP" ? <MinusCircle size={12} aria-hidden="true" /> : <CircleSlash2 size={12} aria-hidden="true" />;
  return (
    <span className={`chip chip--sm chip--${tone}`}>
      {icon} {status === "SKIP" ? "SKIPPED" : status}
    </span>
  );
}

function metricText(v: number | string | boolean): string {
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000);
  return v;
}

function CheckRow({ check, trialId }: { check: GateCheck; trialId?: string }) {
  const detailsJson = check.details ? JSON.stringify(check.details, null, 2) : null;
  return (
    <details className="gate-row">
      <summary className="gate-row__summary">
        <span className="gate-row__icon">
          <GateStatusIcon status={check.status} />
        </span>
        <span className="gate-row__main">
          <span className="gate-row__top">
            <span className="gate-row__id">{check.id}</span>
            <span className="gate-row__name">{check.name}</span>
            <span className="gate-row__side">
              <GateStatusChip status={check.status} />
              <span className="gate-row__chevron"><ChevronRight size={15} aria-hidden="true" /></span>
            </span>
          </span>
          {check.message ? <span className="gate-row__msg" style={{ display: "block" }}>{check.message}</span> : null}
        </span>
      </summary>
      <div className="gate-row__details">
        {check.metrics && Object.keys(check.metrics).length > 0 ? (
          <div className="gate-metrics">
            {Object.entries(check.metrics).map(([k, v]) => (
              <span className="gate-metric" key={k}>
                {k} <b>{metricText(v)}</b>
              </span>
            ))}
          </div>
        ) : null}
        {check.evidenceIds && check.evidenceIds.length > 0 ? (
          <div className="flex wrap gap-6">
            <span className="small faint">Evidence:</span>
            {check.evidenceIds.map((eid) =>
              trialId ? (
                <Link key={eid} href={`/evidence/${eid}?trial=${encodeURIComponent(trialId)}`} className="chip chip--sm chip--outline">
                  {eid}
                </Link>
              ) : (
                <span key={eid} className="chip chip--sm chip--outline">{eid}</span>
              ),
            )}
          </div>
        ) : null}
        {detailsJson ? <CodeBlock code={detailsJson} language="json" title={`${check.id.toLowerCase()}-details.json`} lineNumbers={false} maxHeight={240} /> : null}
        {!check.metrics?.length && !check.details && !check.evidenceIds?.length ? (
          <div className="small muted">{check.message ?? "No additional detail recorded for this check."}</div>
        ) : null}
      </div>
    </details>
  );
}

export function GateChecklist({ gate, trialId }: { gate: GateReport; trialId?: string }) {
  return (
    <div className="gate-list">
      {gate.checks.map((c) => (
        <CheckRow key={c.id} check={c} trialId={trialId} />
      ))}
    </div>
  );
}

export { GateStatusChip, TriangleAlert };
