import Link from "next/link";
import { Check, CircleSlash, LoaderCircle, RotateCcw, X } from "lucide-react";
import type { PhaseRecord, Trial } from "@/lib/types";
import { isRunningState } from "@/lib/format";

type StepState = "done" | "active" | "pending" | "failed" | "refused";

interface StepDef {
  key: "watch" | "build" | "break" | "verify" | "ship";
  label: string;
  phases: string[];
  tab: string;
  meta: string;
  loop?: string;
}

const STEP_ORDER = ["WATCH", "BUILD", "REPAIR", "BREAK", "GATE", "AWAITING_APPROVAL", "SHIPPED"];

function phaseStatus(phases: PhaseRecord[], phase: string): PhaseRecord[] {
  return phases.filter((p) => p.phase === phase);
}

function isOk(phases: PhaseRecord[], phase: string): boolean {
  return phases.some((p) => p.phase === phase && p.status === "ok");
}

function durationMs(phases: PhaseRecord[], names: string[]): number | null {
  const list = phases.filter((p) => names.includes(p.phase) && p.startedAt && p.endedAt);
  if (!list.length) return null;
  const total = list.reduce((acc, p) => acc + Math.max(0, new Date(p.endedAt as string).getTime() - new Date(p.startedAt).getTime()), 0);
  return total > 0 ? total : null;
}

export function PhaseStepper({ trial, trialId }: { trial: Trial; trialId?: string }) {
  const phases = trial.phases ?? [];
  const state = trial.state;
  const running = isRunningState(state);
  const p = trial.budgetsUsed;
  const breakerRounds = phases.filter((ph) => ph.phase === "BREAK" && ph.status === "ok").length;

  const activeKey: StepDef["key"] | null =
    state === "OPEN" || state === "BASELINE" || state === "ELIGIBILITY" || state === "WATCH"
      ? "watch"
      : state === "BUILD"
        ? "build"
        : state === "BREAK" || state === "REPAIR"
          ? "break"
          : state === "GATE"
            ? "verify"
            : state === "AWAITING_APPROVAL"
              ? "ship"
              : null;

  const nonOk = phases.filter((ph) => ph.status !== "ok" && ph.status !== "skipped");
  const failedPhase = nonOk.length ? nonOk[nonOk.length - 1] : null;
  const failedKey: StepDef["key"] | null =
    state === "UNPROVEN" || state === "FAILED" || state === "REFUSED"
      ? failedPhase?.phase === "GATE"
        ? "verify"
        : failedPhase?.phase === "BREAK" || failedPhase?.phase === "REPAIR"
          ? "break"
          : failedPhase?.phase === "BUILD"
            ? "build"
            : failedPhase?.phase === "ELIGIBILITY" || failedPhase?.phase === "BASELINE" || failedPhase?.phase === "WATCH"
              ? "watch"
              : "verify"
      : null;

  const steps: StepDef[] = [
    { key: "watch", label: "Watch", phases: ["WATCH"], tab: "evidence", meta: "contract & corpus" },
    { key: "build", label: "Build", phases: ["BUILD"], tab: "diff", meta: `candidate v${Math.max(1, trial.candidateVersions || 1)}` },
    { key: "break", label: "Break", phases: ["BREAK"], tab: "counterexamples", meta: `${p.breakerInputs ?? 0} inputs` },
    { key: "verify", label: "Verify", phases: ["GATE"], tab: "gate", meta: "Gate G0–G11" },
    { key: "ship", label: "Ship", phases: [], tab: "proof", meta: state === "SHIPPED" ? "approved" : state === "AWAITING_APPROVAL" ? "awaiting approval" : "human approval" },
  ];

  const stateFor = (s: StepDef): StepState => {
    if (failedKey === s.key) return state === "REFUSED" ? "refused" : "failed";
    if (activeKey === s.key) return running || state === "AWAITING_APPROVAL" ? "active" : "active";
    if (s.key === "ship") {
      if (state === "SHIPPED") return "done";
      if (state === "CANCELLED") return "failed";
      return "pending";
    }
    if (isOk(phases, s.phases[0])) {
      // Build/break are done only if the loop is not currently in them
      if (s.key === "break" && isOk(phases, "REPAIR") && !isOk(phases, "BREAK")) return "pending";
      return "done";
    }
    if (s.key === "build" && (isOk(phases, "BREAK") || isOk(phases, "GATE"))) return "done";
    return "pending";
  };

  // If the trial terminated before Watch (refused/unproven at eligibility), Watch shows the terminal state.
  const watchRefused = (state === "REFUSED" || state === "FAILED") && !isOk(phases, "WATCH");

  return (
    <div className="stepper" role="list" aria-label="Trial phases">
      {steps.map((s, i) => {
        let st = stateFor(s);
        if (s.key === "watch" && watchRefused) st = state === "REFUSED" ? "refused" : "failed";
        let meta = s.meta;
        if (s.key === "watch") {
          const ms = durationMs(phases, ["WATCH"]);
          if (ms && st === "done") meta = "contract & corpus";
          if (st === "refused") meta = "not eligible";
          if (st === "active") meta = "watching usage";
        }
        if (s.key === "build") {
          meta = st === "pending" ? "replacement shim" : `candidate v${Math.max(1, trial.candidateVersions || 1)}`;
        }
        if (s.key === "break") {
          meta = st === "pending" ? "differential probes" : `${p.breakerInputs ?? 0} inputs`;
        }
        if (s.key === "verify") {
          const ms = durationMs(phases, ["GATE"]);
          if (st === "done") meta = "12 checks passed";
          else if (st === "active") meta = "running checks";
          else if (st === "failed") meta = ms ? "failed" : "not passed";
        }
        if (s.key === "ship") {
          if (state === "SHIPPED") meta = trial.pr?.provider === "github" ? "PR opened" : "patch prepared";
          else if (state === "AWAITING_APPROVAL") meta = "awaiting approval";
          else if (state === "UNPROVEN" || state === "REFUSED" || state === "FAILED" || state === "CANCELLED") meta = "no PR opened";
        }

        const icon =
          st === "done" ? (
            <Check size={13} aria-hidden="true" />
          ) : st === "active" ? (
            running ? (
              <LoaderCircle size={13} className="spin" aria-hidden="true" />
            ) : (
              <span className="chip__dot" aria-hidden="true" />
            )
          ) : st === "failed" ? (
            <X size={13} aria-hidden="true" />
          ) : st === "refused" ? (
            <CircleSlash size={13} aria-hidden="true" />
          ) : (
            <span className="sr-only">pending</span>
          );

        const inner = (
          <>
            <span className="step__node">{icon}</span>
            <span className="step__body">
              <span className="step__name">{s.label}</span>
              <span className="step__meta" style={{ display: "block" }}>
                {meta}
              </span>
              {s.key === "break" && breakerRounds > 0 ? (
                <span className="step__loop">
                  <RotateCcw size={10} aria-hidden="true" /> {breakerRounds} {breakerRounds === 1 ? "round" : "rounds"}
                  {p.repairRounds > 0 ? ` · ${p.repairRounds} repair` : ""}
                </span>
              ) : null}
              {s.key === "build" && p.repairRounds > 0 && st !== "pending" ? (
                <span className="step__loop">
                  <RotateCcw size={10} aria-hidden="true" /> {p.repairRounds} repair {p.repairRounds === 1 ? "round" : "rounds"}
                </span>
              ) : null}
            </span>
          </>
        );

        const cls = `step step--${st}`;
        return trialId ? (
          <Link key={s.key} href={`/trials/${trialId}?tab=${s.tab}`} className={cls} title={`${s.label} — ${meta}`} role="listitem">
            {inner}
          </Link>
        ) : (
          <div key={s.key} className={cls} title={`${s.label} — ${meta}`} role="listitem">
            {inner}
          </div>
        );
      })}
    </div>
  );
}
