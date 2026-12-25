import { describe, expect, it } from "vitest";
import {
  CRITICAL_CADENCE,
  DEFAULT_SLA,
  ROUTINE_CADENCE,
  breachSla,
  buildTimeline,
  cadenceFor,
  formatElapsed,
  normalizeEvents,
  parseOffset,
  resolveSla,
  slaRemaining,
  totalElapsed,
} from "../src/timeline.js";

const T0 = new Date("2026-03-01T10:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

describe("timeline constants", () => {
  it("exposes SLA and cadence defaults", () => {
    expect(DEFAULT_SLA).toBe(1_800_000);
    expect(CRITICAL_CADENCE).toBe(60_000);
    expect(ROUTINE_CADENCE).toBe(300_000);
  });
});

describe("parseOffset and cadence", () => {
  it("parses offsets", () => {
    expect(parseOffset("90s")).toBe(90_000);
    expect(parseOffset("2m")).toBe(120_000);
    expect(parseOffset("1 hour")).toBe(3_600_000);
    expect(parseOffset("0")).toBe(0);
  });

  it("rejects unparseable offsets", () => {
    expect(() => parseOffset("soon")).toThrow(RangeError);
    expect(() => parseOffset("")).toThrow(RangeError);
  });

  it("selects cadence by severity", () => {
    expect(cadenceFor("critical")).toBe(60_000);
    expect(cadenceFor("warning")).toBe(120_000);
    expect(cadenceFor("info")).toBe(300_000);
  });
});

describe("normalizeEvents and buildTimeline", () => {
  it("sorts events by offset and defaults severity", () => {
    const events = normalizeEvents([
      { at: "2m", label: "paged on-call", severity: "warning" },
      { at: "30s", label: "alert fired" },
      { at: "5m", label: "mitigated", severity: "critical" },
    ]);
    expect(events).toEqual([
      { offsetMs: 30_000, label: "alert fired", severity: "info" },
      { offsetMs: 120_000, label: "paged on-call", severity: "warning" },
      { offsetMs: 300_000, label: "mitigated", severity: "critical" },
    ]);
  });

  it("attaches absolute timestamps", () => {
    const timeline = buildTimeline({ id: "INC-42", title: "checkout latency", openedAt: T0 }, [
      { at: "90s", label: "cache flushed" },
      { at: "10m", label: "rollback complete", severity: "critical" },
    ]);
    expect(timeline.id).toBe("INC-42");
    expect(timeline.events).toHaveLength(2);
    expect(timeline.absolute.map((d) => d.toISOString())).toEqual([
      "2026-03-01T10:01:30.000Z",
      "2026-03-01T10:10:00.000Z",
    ]);
  });
});

describe("formatElapsed", () => {
  it("formats negative, sub-second and second ranges", () => {
    expect(formatElapsed(-5)).toBe("0s");
    expect(formatElapsed(0)).toBe("0ms");
    expect(formatElapsed(250)).toBe("250ms");
    expect(formatElapsed(5_000)).toBe("5s");
    expect(formatElapsed(59_499)).toBe("59s");
  });

  it("formats minute and hour ranges in long form", () => {
    expect(formatElapsed(60_000)).toBe("1 minute");
    expect(formatElapsed(90_000)).toBe("2 minutes");
    expect(formatElapsed(3_600_000)).toBe("1 hour");
    expect(formatElapsed(86_400_000)).toBe("1 day");
  });
});

describe("SLA helpers", () => {
  it("resolves SLA strings safely", () => {
    expect(resolveSla(undefined)).toBe(1_800_000);
    expect(resolveSla("")).toBe(1_800_000);
    expect(resolveSla("10m")).toBe(600_000);
    expect(resolveSla("2 hours")).toBe(7_200_000);
    expect(resolveSla("gibberish")).toBe(1_800_000);
  });

  it("detects SLA breaches", () => {
    expect(breachSla(T0, at(600), "10m")).toBe(false);
    expect(breachSla(T0, at(601), "10m")).toBe(true);
    expect(breachSla(T0, at(1_500))).toBe(false);
    expect(breachSla(T0, at(1_801))).toBe(true);
    expect(breachSla(T0, null, "10m")).toBe(false);
  });

  it("computes remaining SLA time", () => {
    expect(slaRemaining(T0, at(300), "10m")).toBe(300_000);
    expect(slaRemaining(T0, at(900), "10m")).toBe(-300_000);
    expect(slaRemaining(T0, at(1_000))).toBe(1_800_000 - 1_000_000);
  });
});

describe("totalElapsed", () => {
  const timeline = buildTimeline({ id: "INC-7", title: "queue backlog", openedAt: T0 }, [
    { at: "1m", label: "scaled workers" },
    { at: "4m", label: "backlog drained" },
  ]);

  it("uses resolution time when available", () => {
    expect(totalElapsed(timeline, at(600))).toBe(600_000);
    expect(totalElapsed(timeline, at(120))).toBe(120_000);
  });

  it("falls back to the latest event offset", () => {
    expect(totalElapsed(timeline, null)).toBe(240_000);
    expect(totalElapsed({ ...timeline, events: [] }, null)).toBe(0);
  });
});
