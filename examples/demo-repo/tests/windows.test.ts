import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEAD,
  FREEZE_GUARD,
  formatSpan,
  freeCapacity,
  humanizeRemaining,
  isOpen,
  isOpeningSoon,
  isWithinFreeze,
  nextOpenWindow,
  resolveWindow,
  summarizePlan,
  windowsOverlap,
} from "../src/windows.js";

const T0 = new Date("2026-03-01T10:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe("window constants", () => {
  it("exposes guard and lead defaults", () => {
    expect(FREEZE_GUARD).toBe(120_000);
    expect(DEFAULT_LEAD).toBe(600_000);
  });
});

describe("resolveWindow", () => {
  it("resolves a fully specified window", () => {
    const plan = resolveWindow({ start: "15m", end: "45m", freeze: "10m", lead: "5m", service: "payments" }, T0);
    expect(plan.service).toBe("payments");
    expect(plan.opensAt.toISOString()).toBe("2026-03-01T10:15:00.000Z");
    expect(plan.closesAt.toISOString()).toBe("2026-03-01T11:00:00.000Z");
    expect(plan.freezeUntil.toISOString()).toBe("2026-03-01T11:10:00.000Z");
    expect(plan.durationMs).toBe(2_700_000);
    expect(plan.leadMs).toBe(300_000);
    expect(plan.label).toBe("payments · 45m");
  });

  it("applies defaults when optional fields are omitted", () => {
    const plan = resolveWindow({ start: "0m", end: "2h" }, T0);
    expect(plan.service).toBe("service");
    expect(plan.leadMs).toBe(DEFAULT_LEAD);
    expect(plan.closesAt.toISOString()).toBe("2026-03-01T12:00:00.000Z");
    expect(plan.freezeUntil.toISOString()).toBe("2026-03-01T12:02:00.000Z");
    expect(plan.label).toBe("service · 2 hours");
  });

  it("accepts long-form offsets", () => {
    const plan = resolveWindow({ start: "30 minutes", end: "1 day", service: "  api-gw  " }, T0);
    expect(plan.opensAt.toISOString()).toBe("2026-03-01T10:30:00.000Z");
    expect(plan.durationMs).toBe(86_400_000);
    expect(plan.service).toBe("api-gw");
    expect(plan.label).toBe("api-gw · 1 day");
  });
});

describe("formatSpan", () => {
  it("formats sub-minute, minute and hour-plus spans", () => {
    expect(formatSpan(30_000)).toBe("30s");
    expect(formatSpan(500)).toBe("1s");
    expect(formatSpan(300)).toBe("0s");
    expect(formatSpan(90_000)).toBe("2m");
    expect(formatSpan(2_700_000)).toBe("45m");
    expect(formatSpan(3_600_000)).toBe("1 hour");
    expect(formatSpan(86_400_000)).toBe("1 day");
  });
});

describe("window state helpers", () => {
  const plan = resolveWindow({ start: "15m", end: "45m", freeze: "10m", service: "payments" }, T0);

  it("reports open state at the boundaries", () => {
    expect(isOpen(plan, at(14.99))).toBe(false);
    expect(isOpen(plan, at(15))).toBe(true);
    expect(isOpen(plan, at(59))).toBe(true);
    expect(isOpen(plan, at(60))).toBe(false);
  });

  it("reports whether a window opens within the next hour", () => {
    expect(isOpeningSoon(plan, at(0))).toBe(true);
    expect(isOpeningSoon(plan, at(10))).toBe(true);
    expect(isOpeningSoon(plan, at(-30))).toBe(true);
    expect(isOpeningSoon(plan, at(-60))).toBe(false);
    expect(isOpeningSoon(plan, at(15))).toBe(false);
    expect(isOpeningSoon(plan, at(10), 4 * 60_000)).toBe(false);
  });

  it("tracks the freeze window", () => {
    expect(isWithinFreeze(plan.freezeUntil, at(59.5))).toBe(true);
    expect(isWithinFreeze(plan.freezeUntil, at(69.9))).toBe(true);
    expect(isWithinFreeze(plan.freezeUntil, at(70))).toBe(false);
  });

  it("humanizes remaining time", () => {
    expect(humanizeRemaining(plan.closesAt, at(0))).toBe("1 hour remaining");
    expect(humanizeRemaining(plan.closesAt, at(10))).toBe("50 minutes remaining");
    expect(humanizeRemaining(plan.closesAt, at(59.5))).toBe("closing now");
    expect(humanizeRemaining(plan.closesAt, at(60))).toBe("window closed");
    expect(humanizeRemaining(plan.closesAt, at(90))).toBe("window closed");
  });
});

describe("planning helpers", () => {
  const early = resolveWindow({ start: "0m", end: "30m", service: "a" }, T0);
  const late = resolveWindow({ start: "45m", end: "60m", service: "b" }, T0);
  const overlapping = resolveWindow({ start: "15m", end: "30m", service: "c" }, T0);

  it("picks the next open window", () => {
    expect(nextOpenWindow([late, early], at(10))?.service).toBe("a");
    expect(nextOpenWindow([late, early], at(31))?.service).toBe("b");
    expect(nextOpenWindow([early], at(120))).toBeUndefined();
    expect(nextOpenWindow([], at(0))).toBeUndefined();
  });

  it("detects overlaps", () => {
    expect(windowsOverlap(early, overlapping)).toBe(true);
    expect(windowsOverlap(early, late)).toBe(false);
    expect(windowsOverlap(early, early)).toBe(true);
  });

  it("computes free capacity in a day", () => {
    expect(freeCapacity([early], T0)).toBe(23.5 * 3_600_000);
    expect(freeCapacity([early, late], T0)).toBe(22.5 * 3_600_000);
    expect(freeCapacity([], T0)).toBe(24 * 3_600_000);
    expect(freeCapacity([early], at(30))).toBe(24 * 3_600_000);
  });

  it("summarizes a plan", () => {
    expect(summarizePlan(early)).toBe(
      "a: 30 minutes from 2026-03-01T10:00:00.000Z to 2026-03-01T10:30:00.000Z",
    );
  });
});
