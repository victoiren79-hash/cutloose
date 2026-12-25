"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, CircleAlert, ExternalLink, Link2, LoaderCircle, Share2, Square, X } from "lucide-react";
import { copyText } from "./CopyButton";

interface LiveEvent {
  seq: number;
  type: string;
  timestamp?: string;
  phase?: string;
  message?: string;
  data?: Record<string, unknown>;
}

function sentenceFor(ev: LiveEvent | null, state: string): string {
  if (!ev) {
    if (state === "BASELINE") return "Running the repository baseline in the sandbox…";
    if (state === "ELIGIBILITY") return "Checking eligibility rules and analyzing how the app uses the package…";
    if (state === "WATCH") return "Watching how your app uses the package…";
    if (state === "BUILD") return "Builder is writing a replacement…";
    if (state === "BREAK") return "Breaker is looking for differences…";
    if (state === "REPAIR") return "Breaker found a difference. Builder is fixing it…";
    if (state === "GATE") return "Running deterministic checks against the evidence…";
    return "Trial is running…";
  }
  const d = (ev.data ?? {}) as Record<string, unknown>;
  switch (ev.type) {
    case "phase.started":
      return `Running ${String(ev.phase ?? "next phase").toLowerCase()}…`;
    case "candidate.created":
      return `Builder wrote candidate v${String(d.version ?? "?")} (${String(d.loc ?? "?")} LOC). Checking it against the contract.`;
    case "breaker.batch":
      return `Breaker round ${String(d.round ?? "?")}: ${String(d.cases ?? 0)} inputs evaluated, ${String(d.mismatches ?? 0)} mismatch(es), ${String(d.newCounterexamples ?? 0)} new counterexample(s).`;
    case "counterexample.found":
      return `Breaker found ${String(d.id ?? "a counterexample")}: ${String(d.input ?? "")} — ${String(d.summary ?? "difference detected")}.`;
    case "counterexample.fixed":
      return `${String(d.id ?? "Counterexample")} fixed in candidate v${String(d.candidateVersion ?? "?")}. Re-checking.`;
    case "gate.check":
      return `Gate ${String(d.id ?? "")} ${String(d.name ?? "check")}: ${String(d.status ?? "")}.`;
    case "gate.completed":
      return `Gate completed: ${String(d.verdict ?? "?")}.`;
    case "trial.needs_approval":
      return String(ev.message ?? "Gate passed. Awaiting human approval.");
    default:
      if (ev.message) return ev.message;
      return `Latest event: ${ev.type}`;
  }
}

/** Streams trial events over SSE and refreshes server-rendered data as the trial runs. */
export function LiveTrialBridge({ trialId, initialState, initialEvents }: { trialId: string; initialState: string; initialEvents: number }) {
  const router = useRouter();
  const [state, setState] = useState(initialState);
  const [last, setLast] = useState<LiveEvent | null>(null);
  const [connected, setConnected] = useState(false);
  const [eventCount, setEventCount] = useState(initialEvents);
  const [lost, setLost] = useState(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    let closed = false;
    const es = new EventSource(`/api/trials/${encodeURIComponent(trialId)}/events`);
    const scheduleRefresh = () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => {
        router.refresh();
      }, 450);
    };
    es.onopen = () => {
      if (!closed) setConnected(true);
    };
    es.onmessage = (msg) => {
      try {
        const payload = JSON.parse(msg.data) as { kind?: string; event?: LiveEvent; state?: string };
        if (payload.kind === "event" && payload.event) {
          setLast(payload.event);
          setEventCount((c) => Math.max(c, payload.event?.seq ?? c));
          scheduleRefresh();
        } else if (payload.kind === "state" && payload.state) {
          setState(payload.state);
          scheduleRefresh();
        } else if (payload.kind === "done") {
          if (payload.state) setState(payload.state);
          es.close();
          setConnected(false);
          router.refresh();
        }
      } catch {
        /* ignore malformed frames */
      }
    };
    es.onerror = () => {
      if (closed) return;
      setConnected(false);
      setLost(true);
      es.close();
    };
    return () => {
      closed = true;
      es.close();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, [trialId, router]);

  const sentence = sentenceFor(last, state);

  return (
    <div className="live-banner" aria-live="polite">
      <div className="live-banner__top">
        {connected ? <span className="pulse-dot" aria-hidden="true" /> : <CircleAlert size={15} style={{ color: "var(--warning)" }} aria-hidden="true" />}
        <span className="live-banner__title">Live · {sentence}</span>
        <span className="live-banner__link small faint">
          {eventCount} event{eventCount === 1 ? "" : "s"} recorded{lost ? " · live connection closed — refresh to update" : connected ? " · streaming" : " · connecting…"}
        </span>
      </div>
      <div className="small muted">
        This trial is running in the background. You can leave this page — it keeps running and stops at a terminal state. <span className="mono">{trialId}</span>
      </div>
    </div>
  );
}

export function TrialHeaderActions({
  trialId,
  source,
  state,
  proofId,
  replayCommand,
}: {
  trialId: string;
  source: "store" | "fixture";
  state: string;
  proofId?: string;
  replayCommand?: string;
}) {
  const router = useRouter();
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function copy(label: string, text: string) {
    const ok = await copyText(text);
    if (ok) {
      setCopied(label);
      setTimeout(() => setCopied((c) => (c === label ? null : c)), 1500);
    }
  }

  const canCancel = source === "store" && ["OPEN", "BASELINE", "ELIGIBILITY", "WATCH", "BUILD", "BREAK", "REPAIR", "GATE", "AWAITING_APPROVAL"].includes(state);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/trials/${encodeURIComponent(trialId)}/cancel`, { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      setConfirmCancel(false);
      if (!res.ok || !data.ok) setError(data.error ?? `Cancel failed (HTTP ${res.status})`);
      else router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setConfirmCancel(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error ? (
        <span className="chip chip--sm chip--danger" role="alert" title={error}>
          <CircleAlert size={12} aria-hidden="true" /> {error}
        </span>
      ) : null}
      {proofId ? (
        <>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => void copy("share", `${window.location.origin}/proofs/${proofId}`)}
            title="Copy shareable proof link"
          >
            {copied === "share" ? <Check size={14} aria-hidden="true" /> : <Share2 size={14} aria-hidden="true" />}
            {copied === "share" ? "Link copied" : "Share proof"}
          </button>
          <a className="btn btn--ghost btn--sm" href={`/proofs/${encodeURIComponent(proofId)}`} title="Open proof viewer">
            <ExternalLink size={14} aria-hidden="true" /> Proof
          </a>
        </>
      ) : null}
      {replayCommand ? (
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => void copy("replay", replayCommand)} title={replayCommand}>
          {copied === "replay" ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
          {copied === "replay" ? "Command copied" : "Copy verify command"}
        </button>
      ) : null}
      {canCancel ? (
        <button type="button" className="btn btn--danger btn--sm" onClick={() => setConfirmCancel(true)} disabled={busy}>
          {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}
          Cancel trial
        </button>
      ) : null}

      {confirmCancel ? (
        <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setConfirmCancel(false); }}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="Cancel trial">
            <div className="modal__head">
              <div className="modal__title">Cancel this trial?</div>
              <button type="button" className="icon-btn" onClick={() => setConfirmCancel(false)} disabled={busy} aria-label="Close dialog">
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="modal__body">
              <p>The sandbox is destroyed and no PR will be opened. The trial moves to <strong>CANCELLED</strong>; evidence already recorded stays in the ledger for audit.</p>
            </div>
            <div className="modal__foot">
              <button type="button" className="btn btn--secondary" onClick={() => setConfirmCancel(false)} disabled={busy} autoFocus>
                Keep running
              </button>
              <button type="button" className="btn btn--danger-solid" onClick={() => void cancel()} disabled={busy}>
                {busy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}
                Cancel trial
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
