import classNames from "classnames";
import type { Severity } from "./timeline.js";

export type DeploymentStatus =
  | "queued"
  | "running"
  | "paused"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "rolled-back";

/** Badge classes for a deployment status chip. */
export function statusBadgeClass(status: DeploymentStatus, opts: { subtle?: boolean; pulse?: boolean } = {}): string {
  return classNames("badge", `badge--${status}`, {
    "badge--subtle": opts.subtle,
    "badge--pulse": opts.pulse && status === "running",
    "badge--terminal": status === "succeeded" || status === "failed" || status === "cancelled",
  });
}

/** Row classes for the incident timeline list. */
export function timelineRowClass(index: number, severity: Severity, selected = false): string {
  return classNames("timeline-row", {
    "timeline-row--odd": index % 2 === 1,
    "timeline-row--selected": selected,
    "timeline-row--critical": severity === "critical",
    "timeline-row--warning": severity === "warning",
  });
}

/** Chip classes for window tags; accepts arbitrary label lists and conditional extras. */
export function windowChipClasses(labels: string[] | undefined, extras?: Record<string, boolean | undefined>): string {
  return classNames("chip", labels, extras);
}

/** Classes for the deploy button, combining variant flags and extra classes. */
export function deployButtonClass(variant: "primary" | "ghost" | "danger", busy: boolean, ...extra: Array<string | false | null | undefined>): string {
  return classNames("btn", `btn--${variant}`, { "btn--busy": busy, "btn--disabled": busy }, extra);
}

/** Classes for the plan summary panel. */
export function planPanelClass(open: boolean, frozen: boolean, soon: boolean): string {
  return classNames("plan-panel", {
    "plan-panel--open": open,
    "plan-panel--frozen": frozen,
    "plan-panel--soon": soon && !open,
  });
}

/** Severity dot classes used in both tables and legends. */
export function severityDotClass(severity: Severity, opts?: { ring?: boolean }): string {
  return classNames("dot", `dot--${severity}`, opts?.ring ? "dot--ring" : null);
}

/** Accessible label for a status; kept next to the visual class helper. */
export function statusLabel(status: DeploymentStatus): string {
  return status.replace("-", " ");
}

/** Compose a full row descriptor for rendered timelines in one call. */
export function eventRowClass(args: { index: number; severity: Severity; selected?: boolean; muted?: boolean }): string {
  return classNames(
    "event-row",
    args.selected && "event-row--selected",
    args.muted && "event-row--muted",
    timelineRowClass(args.index, args.severity, args.selected),
  );
}
