import { describe, expect, it } from "vitest";
import {
  deployButtonClass,
  eventRowClass,
  planPanelClass,
  severityDotClass,
  statusBadgeClass,
  statusLabel,
  timelineRowClass,
  windowChipClasses,
} from "../src/labels.js";

describe("statusBadgeClass", () => {
  it("builds base status classes", () => {
    expect(statusBadgeClass("queued")).toBe("badge badge--queued");
    expect(statusBadgeClass("running", { pulse: true })).toBe("badge badge--running badge--pulse");
    expect(statusBadgeClass("running", { pulse: true, subtle: true })).toBe(
      "badge badge--running badge--subtle badge--pulse",
    );
  });

  it("marks terminal statuses", () => {
    expect(statusBadgeClass("succeeded")).toBe("badge badge--succeeded badge--terminal");
    expect(statusBadgeClass("failed", { subtle: true })).toBe("badge badge--failed badge--subtle badge--terminal");
    expect(statusBadgeClass("rolled-back")).toBe("badge badge--rolled-back");
  });

  it("only pulses running deployments", () => {
    expect(statusBadgeClass("paused", { pulse: true })).toBe("badge badge--paused");
  });
});

describe("timelineRowClass", () => {
  it("combines index parity, selection and severity", () => {
    expect(timelineRowClass(0, "info")).toBe("timeline-row");
    expect(timelineRowClass(1, "info")).toBe("timeline-row timeline-row--odd");
    expect(timelineRowClass(3, "critical", true)).toBe(
      "timeline-row timeline-row--odd timeline-row--selected timeline-row--critical",
    );
    expect(timelineRowClass(2, "warning")).toBe("timeline-row timeline-row--warning");
  });
});

describe("windowChipClasses", () => {
  it("accepts label arrays and extra flags", () => {
    expect(windowChipClasses(["prod", "eu-west"])).toBe("chip prod eu-west");
    expect(windowChipClasses(["prod"], { frozen: true, hidden: false })).toBe("chip prod frozen");
    expect(windowChipClasses(["a", "b"], { c: true })).toBe("chip a b c");
  });

  it("handles empty and missing label lists", () => {
    expect(windowChipClasses(undefined)).toBe("chip");
    expect(windowChipClasses([])).toBe("chip");
    expect(windowChipClasses([], { active: true })).toBe("chip active");
  });
});

describe("deployButtonClass", () => {
  it("handles variants, busy state and extra classes", () => {
    expect(deployButtonClass("primary", false)).toBe("btn btn--primary");
    expect(deployButtonClass("danger", true)).toBe("btn btn--danger btn--busy btn--disabled");
    expect(deployButtonClass("ghost", false, "extra", null, undefined, false, "more")).toBe("btn btn--ghost extra more");
  });
});

describe("planPanelClass", () => {
  it("reflects open, frozen and soon states", () => {
    expect(planPanelClass(true, false, true)).toBe("plan-panel plan-panel--open");
    expect(planPanelClass(false, true, false)).toBe("plan-panel plan-panel--frozen");
    expect(planPanelClass(false, false, true)).toBe("plan-panel plan-panel--soon");
    expect(planPanelClass(false, false, false)).toBe("plan-panel");
    expect(planPanelClass(true, true, true)).toBe("plan-panel plan-panel--open plan-panel--frozen");
  });
});

describe("severityDotClass and labels", () => {
  it("builds dot classes", () => {
    expect(severityDotClass("info")).toBe("dot dot--info");
    expect(severityDotClass("critical", { ring: true })).toBe("dot dot--critical dot--ring");
  });

  it("humanizes statuses", () => {
    expect(statusLabel("running")).toBe("running");
    expect(statusLabel("rolled-back")).toBe("rolled back");
  });

  it("composes full event rows", () => {
    expect(eventRowClass({ index: 1, severity: "warning", selected: true, muted: true })).toBe(
      "event-row event-row--selected event-row--muted timeline-row timeline-row--odd timeline-row--selected timeline-row--warning",
    );
    expect(eventRowClass({ index: 0, severity: "info" })).toBe("event-row timeline-row");
  });
});
