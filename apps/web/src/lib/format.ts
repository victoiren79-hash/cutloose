// Formatting helpers shared by server and client components. All date
// formatting is deterministic (UTC) to avoid hydration mismatches.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fmtDate(iso: string | undefined | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()} · ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

export function fmtDateShort(iso: string | undefined | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function fmtTime(iso: string | undefined | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function fmtDurationMs(ms: number | undefined | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(totalSec < 10 ? 1 : 0)}s`;
  const m = Math.floor(totalSec / 60);
  const s = Math.round(totalSec % 60);
  if (m < 60) return `${m}m ${String(s).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

export function durationSeconds(fromIso: string, toIso?: string): number {
  const a = new Date(fromIso).getTime();
  const b = toIso ? new Date(toIso).getTime() : Date.now();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.round((b - a) / 1000));
}

export function fmtDurationSec(sec: number | undefined | null): string {
  if (sec === undefined || sec === null || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m}m ${String(s).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

export function fmtNumber(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US");
}

export function fmtBytes(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return "—";
  const sign = n < 0 ? "−" : n > 0 ? "+" : "";
  const a = Math.abs(n);
  if (a < 1024) return `${sign}${a} B`;
  if (a < 1024 * 1024) return `${sign}${(a / 1024).toFixed(1)} KB`;
  return `${sign}${(a / (1024 * 1024)).toFixed(1)} MB`;
}

export function fmtUsd(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return "—";
  return `$${n.toFixed(n > 0 && n < 0.1 ? 4 : 2)}`;
}

export function pct(ratio: number | undefined | null, digits = 1): string {
  if (ratio === undefined || ratio === null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function shortHash(hash: string | undefined | null, front = 10, back = 6): string {
  if (!hash) return "—";
  const clean = hash.startsWith("sha256:") ? hash.slice(7) : hash;
  if (clean.length <= front + back + 1) return clean;
  return `${clean.slice(0, front)}…${clean.slice(-back)}`;
}

export function middleEllipsis(value: string, max = 48): string {
  if (value.length <= max) return value;
  const half = Math.floor((max - 1) / 2);
  return `${value.slice(0, half)}…${value.slice(value.length - (max - 1 - half))}`;
}

export function truncate(value: string, max = 120): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

export function titleCase(s: string): string {
  return s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---------------------------------------------------------------------------
// Status vocabulary
// ---------------------------------------------------------------------------

export type Tone = "success" | "warning" | "danger" | "slate" | "info" | "accent" | "neutral";

export interface StateMeta {
  label: string;
  tone: Tone;
  description: string;
}

export function stateMeta(state: string): StateMeta {
  switch (state) {
    case "SHIPPED":
      return { label: "Shipped", tone: "success", description: "Proof passed and human-approved. Awaiting review/merge." };
    case "AWAITING_APPROVAL":
      return { label: "Awaiting approval", tone: "accent", description: "Gate passed. Human approval is required before any PR is opened." };
    case "UNPROVEN":
      return { label: "Unproven", tone: "warning", description: "We couldn't prove the replacement safe. No PR was opened." };
    case "REFUSED":
      return { label: "Refused", tone: "slate", description: "Not eligible. No trial was run and no PR was opened." };
    case "FAILED":
      return { label: "Failed", tone: "danger", description: "Run failed — no changes were made." };
    case "CANCELLED":
      return { label: "Cancelled", tone: "slate", description: "Cancelled by the user. No PR was opened." };
    case "OPEN":
      return { label: "Opened", tone: "info", description: "Trial record created." };
    case "BASELINE":
      return { label: "Baseline", tone: "info", description: "Capturing repository baseline tests." };
    case "ELIGIBILITY":
      return { label: "Eligibility", tone: "info", description: "Analyzing package usage and eligibility rules." };
    case "WATCH":
      return { label: "Watching", tone: "info", description: "Watching how the app uses the package." };
    case "BUILD":
      return { label: "Building", tone: "info", description: "Builder is writing a replacement." };
    case "BREAK":
      return { label: "Breaking", tone: "info", description: "Breaker is looking for differences." };
    case "REPAIR":
      return { label: "Repairing", tone: "info", description: "Builder is fixing a counterexample." };
    case "GATE":
      return { label: "Verifying", tone: "info", description: "Running deterministic checks against the evidence." };
    default:
      return { label: titleCase(state), tone: "neutral", description: "" };
  }
}

export const RUNNING_STATES = new Set(["OPEN", "BASELINE", "ELIGIBILITY", "WATCH", "BUILD", "BREAK", "REPAIR", "GATE"]);
export const TERMINAL_STATES = new Set(["SHIPPED", "UNPROVEN", "REFUSED", "FAILED", "CANCELLED", "AWAITING_APPROVAL"]);

export function isRunningState(state: string): boolean {
  return RUNNING_STATES.has(state);
}

export function toneForTrial(state: string): Tone {
  if (RUNNING_STATES.has(state)) return "info";
  return stateMeta(state).tone;
}

export function gateTone(status: string): Tone {
  switch (status) {
    case "PASS":
      return "success";
    case "FAIL":
    case "ERROR":
      return "danger";
    case "SKIPPED":
    case "SKIP":
      return "slate";
    default:
      return "neutral";
  }
}

export function originLabel(origin: string): string {
  switch (origin.toUpperCase()) {
    case "CAPTURED":
      return "CAPTURED";
    case "BREAKER":
    case "BREAK":
      return "BREAKER";
    case "HELD_OUT":
    case "HELDOUT":
      return "HELD-OUT";
    case "GATE":
      return "GATE";
    case "DETERMINISTIC":
      return "DETERMINISTIC";
    default:
      return origin.toUpperCase();
  }
}

export function safeJson(value: unknown, indent = 2): string {
  try {
    return JSON.stringify(value, (_k, v) => {
      if (typeof v === "bigint") return `${v.toString()}n`;
      return v;
    }, indent) ?? String(value);
  } catch {
    return String(value);
  }
}

export function scalarText(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return safeJson(value);
}

/** Turn a canonical outcome value ({ok, value:{t,v}, error?}) into a short string. */
export function outcomeText(outcome: unknown): string {
  if (!outcome || typeof outcome !== "object") return scalarText(outcome);
  const o = outcome as { ok?: boolean; value?: { t?: string; v?: string }; error?: { name?: string; message?: string }; async?: boolean; timeout?: boolean };
  if (o.timeout) return "timeout";
  if (o.ok === false) return `throws ${o.error?.name ?? "Error"}${o.error?.message ? `: ${o.error.message}` : ""}`;
  const v = o.value;
  if (!v) return safeJson(outcome);
  switch (v.t) {
    case "number":
      return `number ${v.v}`;
    case "string":
      return `string ${JSON.stringify(v.v)}`;
    case "boolean":
      return `boolean ${v.v}`;
    case "undefined":
      return "undefined";
    case "null":
      return "null";
    default:
      return `${v.t ?? "value"} ${v.v ?? safeJson(v)}`;
  }
}

export function stateSentence(state: string, lastEvent?: { type?: string; message?: string; data?: Record<string, unknown> } | null): string {
  switch (state) {
    case "BASELINE":
      return "Running the repository baseline in the sandbox…";
    case "ELIGIBILITY":
      return "Analyzing how the app uses the package and applying eligibility rules…";
    case "WATCH":
      return "Watching how your app uses this package…";
    case "BUILD":
      return "Builder wrote a replacement. Checking it against the contract.";
    case "BREAK":
      return "Breaker is looking for differences…";
    case "REPAIR":
      return "Breaker found a difference. Builder is fixing it.";
    case "GATE":
      return "Running deterministic checks against the evidence.";
    case "AWAITING_APPROVAL":
      return "Gate passed. Human approval is required before any PR is opened.";
    default:
      if (lastEvent?.message) return lastEvent.message;
      return stateMeta(state).description;
  }
}

export function finalLine(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return lines.length ? lines[lines.length - 1] : "";
}

export function plural(n: number, single: string, pluralForm?: string): string {
  return `${fmtNumber(n)} ${n === 1 ? single : pluralForm ?? `${single}s`}`;
}

/** Extract the first line of a unified diff hunk as a compact preview. */
export function firstLines(text: string, n: number): string {
  return text.split(/\r?\n/).slice(0, n).join("\n");
}
