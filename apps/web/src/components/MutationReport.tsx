import { Bug, CheckCircle2, FlaskConical, ShieldAlert } from "lucide-react";
import type { MutationReport as MutationReportType } from "@/lib/types";
import { fmtNumber, pct } from "@/lib/format";

export function MutationReport({ report }: { report: MutationReportType }) {
  const score = report.score;
  const threshold = report.threshold;
  const failed = score < threshold;
  const width = Math.max(0, Math.min(1, score)) * 100;
  const tick = Math.max(0, Math.min(1, threshold)) * 100;
  return (
    <div className="stack">
      <div className="gauge">
        <div>
          <div className="gauge__value" style={{ color: failed ? "var(--danger)" : "var(--success)" }}>{score.toFixed(3)}</div>
          <div className="gauge__legend">mutation score · threshold {threshold.toFixed(2)} · conservative killed/total</div>
        </div>
        <div className="gauge__bar" role="img" aria-label={`Mutation score ${score.toFixed(3)} against threshold ${threshold.toFixed(2)}`}>
          <div className={`gauge__fill ${failed ? "gauge__fill--bad" : ""}`} style={{ width: `${width}%` }} />
          <div className="gauge__tick" style={{ left: `${tick}%` }} title={`Threshold ${threshold.toFixed(2)}`} />
        </div>
      </div>
      <div className="grid grid--3">
        <div className="stat">
          <div className="stat__value" style={{ color: "var(--success)" }}>
            <CheckCircle2 size={15} style={{ verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
            {report.killed}
          </div>
          <div className="stat__label">killed mutants</div>
        </div>
        <div className="stat">
          <div className="stat__value">
            {report.survived} <span className="faint small">of {report.totalMutants}</span>
          </div>
          <div className="stat__label">survived · score {pct(score, 1)}</div>
        </div>
        <div className="stat">
          <div className="stat__value">
            <FlaskConical size={15} style={{ verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
            {fmtNumber(report.casesUsed)}
          </div>
          <div className="stat__label">corpus cases used</div>
        </div>
      </div>
      <div>
        <div className="card__title mb-8">
          <Bug size={15} aria-hidden="true" /> Surviving mutants ({report.survivors.length})
        </div>
        {report.survivors.length === 0 ? (
          <div className="callout">
            <span className="callout__icon"><CheckCircle2 size={14} aria-hidden="true" /></span>
            <span>No surviving mutants. Every generated mutant was killed by the verification corpus.</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th scope="col">ID</th>
                  <th scope="col">Location</th>
                  <th scope="col">Mutation</th>
                  <th scope="col">Change</th>
                  <th scope="col">Note</th>
                </tr>
              </thead>
              <tbody>
                {report.survivors.map((m) => (
                  <tr key={m.id}>
                    <td className="mono nowrap" style={{ fontWeight: 600 }}>{m.id}</td>
                    <td className="mono nowrap">{m.file}:{m.line}</td>
                    <td>
                      <span className="chip chip--sm chip--outline">{m.operator ?? "mutant"}</span>
                      <div className="small muted mt-4">{m.description}</div>
                    </td>
                    <td className="mono nowrap">
                      <span style={{ color: "var(--diff-del-text)" }}>− {m.before}</span>
                      <br />
                      <span style={{ color: "var(--diff-add-text)" }}>+ {m.after}</span>
                    </td>
                    <td className="small muted">{m.operator === "number-literal" && (m.before === "1" || m.before === "0") ? "Suspected equivalent (index 1→0 on regex match); retained in the conservative denominator." : "Not killed by the corpus; retained in the conservative denominator."}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="callout">
        <span className="callout__icon"><ShieldAlert size={14} aria-hidden="true" /></span>
        <span>
          <strong>Why this exists:</strong> a replacement can pass every test and still be under-tested if the tests are weak. Cutloose mutates the <em>replacement</em> with generated, compiled
          mutants and requires the verification corpus to kill them. The score is deliberately conservative: every surviving mutant counts against the score, even suspected equivalents.
        </span>
      </div>
    </div>
  );
}
