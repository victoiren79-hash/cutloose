import { formatCompact, formatLong, parseDuration, type Millis } from "./durations.js";
import { humanizeRemaining, isOpeningSoon, isOpen, isWithinFreeze, resolveWindow, type DeploymentWindowInput } from "./windows.js";
import { breachSla, formatElapsed, resolveSla } from "./timeline.js";
import { statusBadgeClass, type DeploymentStatus } from "./labels.js";

export interface DeploymentRequest {
  service: string;
  window: DeploymentWindowInput;
  status: DeploymentStatus;
  openedAt: Date;
  now: Date;
  sla?: string;
  acknowledgedAt?: Date | null;
}

export interface DeploymentSummary {
  service: string;
  windowLabel: string;
  phase: "upcoming" | "open" | "frozen" | "closed";
  open: boolean;
  openingSoon: boolean;
  remaining: string;
  elapsed: string;
  slaMs: Millis;
  slaBreached: boolean;
  badgeClass: string;
  humanDuration: string;
  compactDuration: string;
  notes: string[];
}

/** Produce a complete, UI-ready summary for a deployment request. */
export function planDeployment(req: DeploymentRequest): DeploymentSummary {
  const plan = resolveWindow(req.window, req.openedAt);
  const open = isOpen(plan, req.now);
  const closed = req.now.getTime() >= plan.closesAt.getTime();
  const frozen = closed && isWithinFreeze(plan.freezeUntil, req.now);
  const openingSoon = isOpeningSoon(plan, req.now);
  const phase: DeploymentSummary["phase"] = open ? "open" : frozen ? "frozen" : closed ? "closed" : "upcoming";
  const elapsedMs = Math.max(0, req.now.getTime() - req.openedAt.getTime());
  const slaMs = resolveSla(req.sla);
  const notes: string[] = [];

  if (req.status === "running" && closed) notes.push("running after window close");
  if (frozen) notes.push("freeze guard active");
  if (openingSoon && !open) notes.push("opens within the hour");
  if (breachSla(req.openedAt, req.acknowledgedAt ?? null, req.sla)) notes.push("acknowledgement SLA breached");

  return {
    service: req.service,
    windowLabel: plan.label,
    phase,
    open,
    openingSoon,
    remaining: humanizeRemaining(plan.closesAt, req.now),
    elapsed: formatElapsed(elapsedMs),
    slaMs,
    slaBreached: breachSla(req.openedAt, req.acknowledgedAt ?? null, req.sla),
    badgeClass: statusBadgeClass(req.status, { subtle: !open, pulse: req.status === "running" }),
    humanDuration: formatLong(plan.durationMs),
    compactDuration: formatCompact(plan.durationMs),
    notes,
  };
}

/** Estimate how many deploys of `perDeploy` fit in a window described by `window`. */
export function estimateSlots(window: DeploymentWindowInput, perDeploy: string | number): number {
  const plan = resolveWindow(window, new Date(0));
  const each = parseDuration(perDeploy);
  if (each <= 0) return 0;
  return Math.floor(plan.durationMs / each);
}
