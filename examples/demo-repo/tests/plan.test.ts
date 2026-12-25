import { describe, expect, it } from "vitest";
import { estimateSlots, planDeployment } from "../src/plan.js";

const OPENED_AT = new Date("2026-03-01T10:00:00.000Z");
const at = (minutes: number) => new Date(OPENED_AT.getTime() + minutes * 60_000);

const WINDOW = { start: "15m", end: "45m", freeze: "10m", lead: "5m", service: "payments" };

describe("planDeployment", () => {
  it("describes an open, healthy deployment", () => {
    const summary = planDeployment({
      service: "payments",
      window: WINDOW,
      status: "running",
      openedAt: OPENED_AT,
      now: at(20),
      sla: "30m",
      acknowledgedAt: at(25),
    });
    expect(summary.phase).toBe("open");
    expect(summary.open).toBe(true);
    expect(summary.openingSoon).toBe(false);
    expect(summary.remaining).toBe("40 minutes remaining");
    expect(summary.elapsed).toBe("20 minutes");
    expect(summary.slaMs).toBe(1_800_000);
    expect(summary.slaBreached).toBe(false);
    expect(summary.badgeClass).toBe("badge badge--running badge--pulse");
    expect(summary.humanDuration).toBe("45 minutes");
    expect(summary.compactDuration).toBe("45m");
    expect(summary.notes).toEqual([]);
  });

  it("flags a window that opens within the hour", () => {
    const summary = planDeployment({
      service: "payments",
      window: WINDOW,
      status: "queued",
      openedAt: OPENED_AT,
      now: at(5),
    });
    expect(summary.phase).toBe("upcoming");
    expect(summary.open).toBe(false);
    expect(summary.openingSoon).toBe(true);
    expect(summary.remaining).toBe("55 minutes remaining");
    expect(summary.notes).toEqual(["opens within the hour"]);
    expect(summary.badgeClass).toBe("badge badge--queued badge--subtle");
  });

  it("flags the post-close freeze guard", () => {
    const summary = planDeployment({
      service: "payments",
      window: WINDOW,
      status: "running",
      openedAt: OPENED_AT,
      now: at(61),
    });
    expect(summary.phase).toBe("frozen");
    expect(summary.open).toBe(false);
    expect(summary.notes).toEqual(["running after window close", "freeze guard active"]);
    expect(summary.elapsed).toBe("1 hour");
  });

  it("reports a fully closed window", () => {
    const summary = planDeployment({
      service: "payments",
      window: WINDOW,
      status: "succeeded",
      openedAt: OPENED_AT,
      now: at(90),
    });
    expect(summary.phase).toBe("closed");
    expect(summary.remaining).toBe("window closed");
    expect(summary.notes).toEqual([]);
    expect(summary.badgeClass).toBe("badge badge--succeeded badge--subtle badge--terminal");
  });

  it("records SLA breaches", () => {
    const summary = planDeployment({
      service: "payments",
      window: WINDOW,
      status: "running",
      openedAt: OPENED_AT,
      now: at(40),
      sla: "15m",
      acknowledgedAt: at(20),
    });
    expect(summary.slaMs).toBe(900_000);
    expect(summary.slaBreached).toBe(true);
    expect(summary.notes).toContain("acknowledgement SLA breached");
  });

  it("falls back to the default SLA when the configured one is invalid", () => {
    const summary = planDeployment({
      service: "payments",
      window: WINDOW,
      status: "queued",
      openedAt: OPENED_AT,
      now: at(1),
      sla: "not-a-duration",
    });
    expect(summary.slaMs).toBe(1_800_000);
    expect(summary.slaBreached).toBe(false);
  });

  it("handles long windows and multi-day labels", () => {
    const summary = planDeployment({
      service: "data-pipeline",
      window: { start: "0m", end: "2 days", service: "data-pipeline" },
      status: "paused",
      openedAt: OPENED_AT,
      now: at(60),
    });
    expect(summary.phase).toBe("open");
    expect(summary.humanDuration).toBe("2 days");
    expect(summary.remaining).toBe("2 days remaining");
    expect(summary.elapsed).toBe("1 hour");
  });
});

describe("estimateSlots", () => {
  it("computes how many deploys fit into a window", () => {
    expect(estimateSlots({ start: "0m", end: "2h" }, "25m")).toBe(4);
    expect(estimateSlots({ start: "0m", end: "45m" }, 600_000)).toBe(4);
    expect(estimateSlots({ start: "0m", end: "1h" }, "2h")).toBe(0);
  });

  it("returns zero for non-positive deploy durations", () => {
    expect(estimateSlots({ start: "0m", end: "1h" }, 0)).toBe(0);
    expect(estimateSlots({ start: "0m", end: "1h" }, -600_000)).toBe(0);
  });
});
