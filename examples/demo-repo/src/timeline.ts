import ms from "ms";
import { ONE_MINUTE, ONE_SECOND, parseWithMs, type Millis } from "./durations.js";

export type Severity = "info" | "warning" | "critical";

export interface TimelineEventInput {
  /** Offset from incident open, e.g. "2m", "30s", "1h". */
  at: string;
  label: string;
  severity?: Severity;
}

export interface TimelineEvent {
  offsetMs: Millis;
  label: string;
  severity: Severity;
}

export interface IncidentTimeline {
  id: string;
  title: string;
  openedAt: Date;
  events: TimelineEvent[];
}

/** Default SLA for incident acknowledgement. */
export const DEFAULT_SLA: Millis = ms("30m");
/** Check-in cadence for critical incidents. */
export const CRITICAL_CADENCE: Millis = ms("1m");
/** Check-in cadence for everything else. */
export const ROUTINE_CADENCE: Millis = ms("5m");

/** Parse an event offset ("90s", "2m", "1 hour") into milliseconds. */
export function parseOffset(label: string): Millis {
  const value = parseWithMs(label);
  if (value === undefined) throw new RangeError(`could not parse offset "${label}"`);
  return value;
}

export function cadenceFor(severity: Severity): Millis {
  if (severity === "critical") return CRITICAL_CADENCE;
  if (severity === "warning") return ms("2m");
  return ROUTINE_CADENCE;
}

export function normalizeEvents(inputs: TimelineEventInput[]): TimelineEvent[] {
  const events = inputs.map((e) => ({
    offsetMs: parseOffset(e.at),
    label: e.label,
    severity: e.severity ?? "info",
  }));
  return events.sort((a, b) => a.offsetMs - b.offsetMs);
}

/** Format an elapsed duration for the incident timeline ("45s", "2 minutes"). */
export function formatElapsed(elapsedMs: Millis): string {
  if (elapsedMs < 0) return "0s";
  if (elapsedMs < ONE_SECOND) return `${Math.round(elapsedMs)}ms`;
  if (elapsedMs < ONE_MINUTE) return `${Math.round(elapsedMs / ONE_SECOND)}s`;
  return ms(elapsedMs, { long: true });
}

/** Build a timeline with absolute timestamps attached to each event. */
export function buildTimeline(
  incident: { id: string; title: string; openedAt: Date },
  inputs: TimelineEventInput[],
): IncidentTimeline & { absolute: Date[] } {
  const events = normalizeEvents(inputs);
  return {
    id: incident.id,
    title: incident.title,
    openedAt: incident.openedAt,
    events,
    absolute: events.map((e) => new Date(incident.openedAt.getTime() + e.offsetMs)),
  };
}

/** Total elapsed since the incident opened, including resolution time when present. */
export function totalElapsed(timeline: IncidentTimeline, resolvedAt: Date | null): Millis {
  const end = resolvedAt ? resolvedAt.getTime() : Math.max(timeline.openedAt.getTime(), ...timeline.events.map((e) => timeline.openedAt.getTime() + e.offsetMs));
  return Math.max(0, end - timeline.openedAt.getTime());
}

/** Whether an incident has exceeded its acknowledgement SLA. */
export function breachSla(openedAt: Date, acknowledgedAt: Date | null, sla: string | number = DEFAULT_SLA): boolean {
  const parsed = typeof sla === "string" ? parseWithMs(sla) : sla;
  const limit = typeof parsed === "number" ? parsed : DEFAULT_SLA;
  if (acknowledgedAt === null) return false;
  return acknowledgedAt.getTime() - openedAt.getTime() > limit;
}

/** Resolve an SLA string to milliseconds, falling back to the default when empty. */
export function resolveSla(sla?: string): Millis {
  if (!sla) return DEFAULT_SLA;
  const value = parseWithMs(sla);
  return value === undefined ? DEFAULT_SLA : value;
}

/** Time remaining before the SLA deadline (negative when overdue). */
export function slaRemaining(openedAt: Date, now: Date, sla?: string): Millis {
  return openedAt.getTime() + resolveSla(sla) - now.getTime();
}
