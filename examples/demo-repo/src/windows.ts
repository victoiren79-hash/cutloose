import ms from "ms";
import { ONE_DAY, ONE_HOUR, ONE_MINUTE, parseDuration, parseWithMs, type Millis } from "./durations.js";

export interface DeploymentWindowInput {
  /** Short-form open offset, e.g. "15m" or "2 hours". */
  start: string;
  /** Short-form window length, e.g. "45m", "2h". */
  end: string;
  /** Optional freeze offset after close, e.g. "10m". */
  freeze?: string;
  /** Optional human lead time for notifications, e.g. "5m". */
  lead?: string;
  service?: string;
}

export interface WindowPlan {
  service: string;
  opensAt: Date;
  closesAt: Date;
  freezeUntil: Date;
  durationMs: Millis;
  leadMs: Millis;
  label: string;
}

/** Post-deploy freeze guard applied when a window does not specify one. */
export const FREEZE_GUARD: Millis = ms("2m");
/** Default notification lead time. */
export const DEFAULT_LEAD: Millis = ms("10m");

/**
 * Resolve a deployment window relative to `now` (injectable for deterministic tests).
 * All offsets are parsed through `ms`.
 */
export function resolveWindow(input: DeploymentWindowInput, now: Date = new Date(0)): WindowPlan {
  const leadMs = (input.lead ? parseWithMs(input.lead) : undefined) ?? DEFAULT_LEAD;
  const durationMs = parseDuration(input.end);
  const opensAt = new Date(now.getTime() + parseDuration(input.start));
  const closesAt = new Date(opensAt.getTime() + durationMs);
  const freezeMs = (input.freeze ? parseWithMs(input.freeze) : undefined) ?? FREEZE_GUARD;
  const freezeUntil = new Date(closesAt.getTime() + freezeMs);
  const service = input.service?.trim() || "service";
  return {
    service,
    opensAt,
    closesAt,
    freezeUntil,
    durationMs,
    leadMs,
    label: `${service} · ${formatSpan(durationMs)}`,
  };
}

/** Compact span for labels ("45m", "2h", "1 day"). */
export function formatSpan(value: Millis): string {
  if (value < ONE_MINUTE) return `${Math.round(value / 1000)}s`;
  if (value < ONE_HOUR) return ms(value);
  return ms(value, { long: true });
}

/** Human sentence for the remaining time in a window. */
export function humanizeRemaining(closesAt: Date, now: Date): string {
  const remaining = closesAt.getTime() - now.getTime();
  if (remaining <= 0) return "window closed";
  if (remaining < ONE_MINUTE) return "closing now";
  return `${ms(remaining, { long: true })} remaining`;
}

export function isWithinFreeze(freezeUntil: Date, now: Date): boolean {
  return now.getTime() < freezeUntil.getTime();
}

export function isOpen(plan: WindowPlan, now: Date): boolean {
  return now.getTime() >= plan.opensAt.getTime() && now.getTime() < plan.closesAt.getTime();
}

/** A window is "soon" when it opens within the next hour. */
export function isOpeningSoon(plan: WindowPlan, now: Date, horizon: Millis = ONE_HOUR): boolean {
  const delta = plan.opensAt.getTime() - now.getTime();
  return delta > 0 && delta <= horizon;
}

/** Return the next open window from an unsorted list, if any. */
export function nextOpenWindow(plans: WindowPlan[], now: Date): WindowPlan | undefined {
  const upcoming = plans
    .filter((p) => p.closesAt.getTime() > now.getTime())
    .sort((a, b) => a.opensAt.getTime() - b.opensAt.getTime());
  return upcoming[0];
}

/** Total free (unbooked) time in a day given booked windows. */
export function freeCapacity(plans: WindowPlan[], dayStart: Date): Millis {
  const dayEnd = dayStart.getTime() + ONE_DAY;
  let booked = 0;
  for (const plan of plans) {
    const start = Math.max(plan.opensAt.getTime(), dayStart.getTime());
    const end = Math.min(plan.closesAt.getTime(), dayEnd);
    if (end > start) booked += end - start;
  }
  return Math.max(0, dayEnd - dayStart.getTime() - booked);
}

/** True when two windows overlap in time (open interval intersection). */
export function windowsOverlap(a: WindowPlan, b: WindowPlan): boolean {
  return a.opensAt.getTime() < b.closesAt.getTime() && b.opensAt.getTime() < a.closesAt.getTime();
}

export function summarizePlan(plan: WindowPlan): string {
  const length = ms(plan.durationMs, { long: true });
  return `${plan.service}: ${length} from ${plan.opensAt.toISOString()} to ${plan.closesAt.toISOString()}`;
}
