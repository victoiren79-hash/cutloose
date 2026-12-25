import {
  Activity,
  ArrowRight,
  Bug,
  Check,
  CheckCircle2,
  Circle,
  CircleDot,
  CircleSlash,
  FileCode2,
  GitPullRequest,
  Info,
  ListChecks,
  Lock,
  MinusCircle,
  Play,
  ScrollText,
  ShieldCheck,
  ShieldQuestion,
  TriangleAlert,
} from "lucide-react";
import type { AgentStats, TrialEvent } from "@/lib/types";
import { fmtDate, fmtTime, safeJson, titleCase } from "@/lib/format";
import { CodeBlock } from "./CodeBlock";
import { CopyField } from "./CopyField";

function eventIcon(type: string) {
  const size = 12;
  if (type === "trial.opened") return <Play size={size} aria-hidden="true" />;
  if (type === "trial.state_changed") return <CircleDot size={size} aria-hidden="true" />;
  if (type === "phase.started") return <CircleDot size={size} aria-hidden="true" />;
  if (type === "phase.completed") return <Check size={size} aria-hidden="true" />;
  if (type === "candidate.created") return <FileCode2 size={size} aria-hidden="true" />;
  if (type === "breaker.batch") return <Bug size={size} aria-hidden="true" />;
  if (type === "counterexample.found") return <TriangleAlert size={size} aria-hidden="true" style={{ color: "var(--warning)" }} />;
  if (type === "counterexample.fixed") return <CheckCircle2 size={size} aria-hidden="true" style={{ color: "var(--success)" }} />;
  if (type === "gate.check") return <ListChecks size={size} aria-hidden="true" />;
  if (type === "gate.completed") return <ShieldCheck size={size} aria-hidden="true" />;
  if (type === "evidence.appended") return <ScrollText size={size} aria-hidden="true" />;
  if (type === "log") return <Info size={size} aria-hidden="true" />;
  if (type === "trial.needs_approval") return <Lock size={size} aria-hidden="true" />;
  if (type === "trial.shipped") return <GitPullRequest size={size} aria-hidden="true" />;
  if (type === "trial.refused") return <CircleSlash size={size} aria-hidden="true" />;
  if (type === "trial.unproven") return <ShieldQuestion size={size} aria-hidden="true" />;
  if (type === "trial.cancelled") return <MinusCircle size={size} aria-hidden="true" />;
  if (type === "trial.failed") return <TriangleAlert size={size} aria-hidden="true" />;
  return <Circle size={size} aria-hidden="true" />;
}

function eventTitle(ev: TrialEvent): string {
  const d = (ev.data ?? {}) as Record<string, unknown>;
  switch (ev.type) {
    case "trial.opened":
      return "Trial opened";
    case "trial.state_changed":
      return `State → ${ev.phase ?? "?"}`;
    case "phase.started":
      return `${titleCase(ev.phase ?? "phase")} started`;
    case "phase.completed":
      return `${titleCase(ev.phase ?? "phase")} completed`;
    case "candidate.created":
      return `Candidate v${String(d.version ?? "?")} written · ${String(d.loc ?? "?")} LOC`;
    case "breaker.batch":
      return `Breaker round ${String(d.round ?? "?")} · ${String(d.cases ?? 0)} inputs · ${String(d.mismatches ?? 0)} mismatches`;
    case "counterexample.found":
      return `${String(d.id ?? "CX")} found · ${String(d.input ?? "")}`;
    case "counterexample.fixed":
      return `${String(d.id ?? "CX")} fixed in candidate v${String(d.candidateVersion ?? "?")}`;
    case "gate.check":
      return `${String(d.id ?? "G?")} ${String(d.name ?? "check")}: ${String(d.status ?? "?")}`;
    case "gate.completed":
      return `Gate completed: ${String(d.verdict ?? "?")}`;
    case "evidence.appended":
      return `Evidence ${String(d.evidenceId ?? "?")} appended (${String(d.kind ?? "record")})`;
    case "trial.needs_approval":
      return "Awaiting human approval";
    case "trial.shipped":
      return "Shipped after human approval";
    case "trial.refused":
      return "Trial refused";
    case "trial.unproven":
      return "Trial ended UNPROVEN";
    case "trial.cancelled":
      return "Trial cancelled";
    case "trial.failed":
      return "Trial failed";
    case "log":
      return "Log";
    default:
      return titleCase(ev.type);
  }
}

function eventBody(ev: TrialEvent): string | null {
  const d = (ev.data ?? {}) as Record<string, unknown>;
  if (ev.message) return ev.message;
  switch (ev.type) {
    case "candidate.created":
      return `Entry ${String(d.entry ?? "?")} · ${String(d.files ?? "?")} file(s) · ${String(d.loc ?? "?")} LOC`;
    case "breaker.batch":
      return d.hypothesis ? `Hypothesis: ${String(d.hypothesis)} · ${String(d.newCounterexamples ?? 0)} new counterexample(s)` : null;
    case "counterexample.found":
      return d.summary ? `${String(d.summary)} · origin ${String(d.origin ?? "?")} · expected ${String(d.expected ?? "?")} vs actual ${String(d.actual ?? "?")}` : null;
    case "gate.check":
      return typeof d.message === "string" ? d.message : null;
    case "gate.completed": {
      const m = d.metrics as { differentialCases?: number; mismatches?: number; mutationScore?: number; similarityScore?: number } | undefined;
      if (!m) return null;
      return `${m.differentialCases ?? "?"} differential checks · ${m.mismatches ?? "?"} mismatches · mutation ${m.mutationScore ?? "?"} · similarity ${m.similarityScore ?? "?"}`;
    }
    case "trial.needs_approval":
      return d.branch ? `Branch ${String(d.branch)} · ${String(d.changedFiles ?? "?")} file(s) · ${String(d.testsAdded ?? "?")} tests` : null;
    case "trial.shipped":
      return d.provider ? `Provider ${String(d.provider)} · branch ${String(d.branch ?? "?")}` : null;
    default:
      return null;
  }
}

const DETAIL_TYPES = new Set(["candidate.created", "breaker.batch", "counterexample.found", "counterexample.fixed", "gate.completed", "trial.needs_approval", "trial.shipped", "trial.refused", "trial.unproven", "trial.failed", "trial.cancelled"]);

export function TraceTimeline({ events, agentStats }: { events: TrialEvent[]; agentStats: AgentStats | null }) {
  return (
    <div className="stack gap-16">
      {agentStats ? (
        <section className="card">
          <div className="card__head">
            <div>
              <div className="card__title"><Activity size={15} aria-hidden="true" /> Agent activity</div>
              <div className="card__sub">Structured outputs and tool actions only — no hidden chain-of-thought. Held-out corpora never appear in events.</div>
            </div>
          </div>
          <div className="card__body">
            <div className="grid grid--4">
              <div className="stat"><div className="stat__value mono" style={{ fontSize: 13 }}>{agentStats.builderModel}</div><div className="stat__label">Builder model</div></div>
              <div className="stat"><div className="stat__value mono" style={{ fontSize: 13 }}>{agentStats.breakerModel}</div><div className="stat__label">Breaker model</div></div>
              <div className="stat"><div className="stat__value">{agentStats.calls.length}</div><div className="stat__label">model calls · {agentStats.tokens ?? 0} tokens</div></div>
              <div className="stat"><div className="stat__value">${Number(agentStats.costUsd ?? 0).toFixed(2)}</div><div className="stat__label">cost · prompt bundle {agentStats.promptBundleHash ? agentStats.promptBundleHash.slice(7, 15) : "—"}…</div></div>
            </div>
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="card__head">
          <div>
            <div className="card__title">Event timeline</div>
            <div className="card__sub">{events.length} events · newest last. Times are UTC; hover for full timestamps.</div>
          </div>
          {agentStats ? (
            <span className="small faint flex gap-6">prompt bundle <CopyField value={agentStats.promptBundleHash} display={agentStats.promptBundleHash.slice(0, 19) + "…"} /></span>
          ) : null}
        </div>
        <div className="card__body">
          {events.length === 0 ? (
            <div className="small muted">Trace events appear as the trial runs.</div>
          ) : (
            <div className="trace">
              {events.map((ev, i) => {
                const body = eventBody(ev);
                const extraKeys = ev.data ? Object.keys(ev.data) : [];
                const showDetails = ev.data && DETAIL_TYPES.has(ev.type) && extraKeys.length > 0;
                return (
                  <div className="trace-item" key={`${ev.seq}-${i}`}>
                    <div className="trace-item__rail">
                      <span className="trace-item__icon">{eventIcon(ev.type)}</span>
                      {i < events.length - 1 ? <span className="trace-item__line" /> : null}
                    </div>
                    <div className="trace-item__body">
                      <div className="trace-item__head">
                        {ev.phase ? <span className="trace-item__phase">{ev.phase}</span> : null}
                        <span className="trace-item__title">{eventTitle(ev)}</span>
                        <span className="trace-item__time" title={fmtDate(ev.timestamp)}>{fmtTime(ev.timestamp)}</span>
                      </div>
                      {body ? <div className="trace-item__text">{body}</div> : null}
                      {showDetails ? (
                        <details className="trace-item__data">
                          <summary className="small muted" style={{ cursor: "pointer" }}>Structured event data</summary>
                          <div className="mt-8">
                            <CodeBlock code={safeJson(ev.data)} language="json" title={`event-${ev.seq}.json`} lineNumbers={false} maxHeight={220} />
                          </div>
                        </details>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export const TRACE_ICON_REFS = { ArrowRight };
