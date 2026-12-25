import Link from "next/link";
import { CheckCircle2, ShieldAlert, Clock } from "lucide-react";
import type { Counterexample } from "@/lib/types";
import { fmtDate, originLabel, outcomeText } from "@/lib/format";
import { CopyButton } from "./CopyButton";

function OriginTag({ origin }: { origin: string }) {
  const label = originLabel(origin);
  const cls = label === "BREAKER" ? "origin-tag--breaker" : label === "CAPTURED" ? "origin-tag--captured" : label === "HELD-OUT" ? "origin-tag--held" : label === "GATE" ? "origin-tag--gate" : "";
  return <span className={`origin-tag ${cls}`}>{label}</span>;
}

export function CounterexampleCard({ cx, trialId }: { cx: Counterexample; trialId: string }) {
  const fixed = cx.status === "FIXED";
  const expected = outcomeText(cx.expected);
  const actual = outcomeText(cx.actual);
  const same = expected === actual;
  const caseJson = JSON.stringify(cx.case, null, 2);

  return (
    <article className={`cx-card ${fixed ? "cx-card--fixed" : ""}`} id={cx.id} aria-label={`Counterexample ${cx.id}`}>
      <div className="cx-card__head">
        <span className="cx-card__id">{cx.id}</span>
        {fixed ? (
          <span className="chip chip--sm chip--success">
            <CheckCircle2 size={12} aria-hidden="true" /> Fixed
          </span>
        ) : (
          <span className="chip chip--sm chip--warning">
            <ShieldAlert size={12} aria-hidden="true" /> Open
          </span>
        )}
        <OriginTag origin={cx.origin} />
        <span className="small muted">round {cx.round}</span>
        <span className="small muted">· {cx.kind} mismatch</span>
        <span className="cx-card__spacer" />
        <span className="small faint flex gap-4" title={fmtDate(cx.foundAt)}>
          <Clock size={12} aria-hidden="true" /> {fmtDate(cx.foundAt)}
        </span>
      </div>
      <div className="cx-card__body">
        <div className="cx-input">
          <span className="cx-input__label">input</span>
          <code className="cx-input__code">{cx.inputExpr}</code>
          {cx.shrunkFromExpr ? (
            <span className="cx-input__note">shrunk from {cx.shrunkFromExpr}{cx.shrinkSteps ? ` · ${cx.shrinkSteps} step${cx.shrinkSteps === 1 ? "" : "s"}` : ""}</span>
          ) : null}
        </div>
        <div className="cx-compare">
          <div className="cx-pane cx-pane--expected">
            <div className="cx-pane__label">Expected · original package (oracle)</div>
            <div className="cx-pane__value">{expected}</div>
          </div>
          <div className={`cx-pane ${same ? "cx-pane--same" : "cx-pane--actual"}`}>
            <div className="cx-pane__label">Actual · replacement candidate</div>
            <div className="cx-pane__value">{actual}</div>
          </div>
        </div>
        <div className="cx-note">
          <ShieldAlert size={13} aria-hidden="true" /> {cx.diffSummary}
        </div>
        {fixed ? (
          <div className="cx-fixed-line">
            <CheckCircle2 size={14} aria-hidden="true" /> Fixed in candidate v{cx.fixedInCandidate ?? "?"} · verified by re-run of the full corpus
          </div>
        ) : null}
        <div className="cx-actions">
          <CopyButton text={caseJson} label="Copy case JSON" ariaLabel={`Copy case JSON for ${cx.id}`} />
          <CopyButton text={cx.inputExpr} label="Copy input" ariaLabel={`Copy input expression for ${cx.id}`} />
          {cx.evidenceIds.map((eid) => (
            <Link key={eid} href={`/evidence/${eid}?trial=${encodeURIComponent(trialId)}`} className="chip chip--sm chip--outline" title={`Open evidence ${eid}`}>
              Evidence {eid}
            </Link>
          ))}
          <Link href={`/trials/${trialId}?tab=trace`} className="btn btn--ghost btn--sm">
            Open in trace
          </Link>
        </div>
      </div>
    </article>
  );
}
