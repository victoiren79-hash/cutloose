import { describe, expect, it } from "vitest";
import {
  DurationError,
  ONE_DAY,
  ONE_HOUR,
  ONE_MINUTE,
  ONE_SECOND,
  clampDuration,
  describeDuration,
  formatCompact,
  formatLong,
  parseAmount,
  parseDuration,
  parseRange,
  totalDuration,
} from "../src/durations.js";

describe("duration constants", () => {
  it("exposes the expected millisecond constants", () => {
    expect(ONE_SECOND).toBe(1000);
    expect(ONE_MINUTE).toBe(60_000);
    expect(ONE_HOUR).toBe(3_600_000);
    expect(ONE_DAY).toBe(86_400_000);
  });
});

describe("parseDuration", () => {
  it("parses short unit forms", () => {
    expect(parseDuration("15m")).toBe(900_000);
    expect(parseDuration("500ms")).toBe(500);
    expect(parseDuration("2h")).toBe(7_200_000);
    expect(parseDuration("1d")).toBe(86_400_000);
  });

  it("parses long unit forms case-insensitively", () => {
    expect(parseDuration("2 days")).toBe(172_800_000);
    expect(parseDuration("1.5h")).toBe(5_400_000);
    expect(parseDuration("3 Minutes")).toBe(180_000);
    expect(parseDuration("1 week")).toBe(604_800_000);
    expect(parseDuration("1y")).toBe(31_557_600_000);
  });

  it("treats a bare numeric string as milliseconds", () => {
    expect(parseDuration("100")).toBe(100);
    expect(parseDuration("250.5")).toBe(250.5);
  });

  it("passes finite numbers through", () => {
    expect(parseDuration(0)).toBe(0);
    expect(parseDuration(1234)).toBe(1234);
    expect(parseDuration(-50)).toBe(-50);
  });

  it("keeps negative durations negative when written as strings", () => {
    expect(parseDuration("-5m")).toBe(-300_000);
  });

  it("trims surrounding whitespace before parsing", () => {
    expect(parseDuration("  15m  ")).toBe(900_000);
  });

  it("rejects empty, unparseable and non-finite inputs", () => {
    expect(() => parseDuration("")).toThrow(DurationError);
    expect(() => parseDuration("   ")).toThrow(DurationError);
    expect(() => parseDuration("invalid")).toThrow(DurationError);
    expect(() => parseDuration("1 month")).toThrow(DurationError);
    expect(() => parseDuration("２ days")).toThrow(DurationError);
    expect(() => parseDuration(Number.NaN)).toThrow(DurationError);
    expect(() => parseDuration(Number.POSITIVE_INFINITY)).toThrow(DurationError);
    expect(() => parseDuration("x".repeat(120))).toThrow(DurationError);
  });

  it("records the offending input on the error", () => {
    try {
      parseDuration("nope");
      throw new Error("expected to throw");
    } catch (e) {
      expect(e).toBeInstanceOf(DurationError);
      expect((e as DurationError).input).toBe("nope");
      expect((e as DurationError).name).toBe("DurationError");
    }
  });
});

describe("parseAmount", () => {
  it("combines an amount and an explicit unit", () => {
    expect(parseAmount(5, "m")).toBe(300_000);
    expect(parseAmount(2, "d")).toBe(172_800_000);
    expect(parseAmount(90, "s")).toBe(90_000);
    expect(parseAmount(1.5, "h")).toBe(5_400_000);
  });

  it("normalises unit case and surrounding spaces", () => {
    expect(parseAmount(10, " M ")).toBe(600_000);
  });

  it("rejects unknown units", () => {
    expect(() => parseAmount(2, "x")).toThrow(DurationError);
    expect(() => parseAmount(2, "months")).toThrow(DurationError);
  });
});

describe("formatCompact", () => {
  it("formats sub-minute values in seconds", () => {
    expect(formatCompact(0)).toBe("0s");
    expect(formatCompact(-100)).toBe("0s");
    expect(formatCompact(45_000)).toBe("45s");
    expect(formatCompact(499)).toBe("0s");
  });

  it("formats sub-hour values in minutes", () => {
    expect(formatCompact(60_000)).toBe("1m");
    expect(formatCompact(120_000)).toBe("2m");
    expect(formatCompact(2_700_000)).toBe("45m");
  });

  it("delegates hour-plus values to short formatting", () => {
    expect(formatCompact(3_600_000)).toBe("1h");
    expect(formatCompact(172_800_000)).toBe("2d");
  });

  it("rejects non-finite values", () => {
    expect(() => formatCompact(Number.NaN)).toThrow(DurationError);
  });
});

describe("formatLong", () => {
  it("formats with pluralisation", () => {
    expect(formatLong(500)).toBe("500 ms");
    expect(formatLong(1000)).toBe("1 second");
    expect(formatLong(1500)).toBe("2 seconds");
    expect(formatLong(60_000)).toBe("1 minute");
    expect(formatLong(90_000)).toBe("2 minutes");
    expect(formatLong(3_600_000)).toBe("1 hour");
    expect(formatLong(86_400_000)).toBe("1 day");
    expect(formatLong(172_800_000)).toBe("2 days");
  });

  it("formats zero and negatives through the underlying formatter", () => {
    expect(formatLong(0)).toBe("0 ms");
    expect(formatLong(-1000)).toBe("-1 second");
  });

  it("rejects non-finite values", () => {
    expect(() => formatLong(Number.POSITIVE_INFINITY)).toThrow(DurationError);
  });
});

describe("totalDuration / clampDuration / describeDuration", () => {
  it("sums mixed duration inputs", () => {
    expect(totalDuration("1m", "30s", 1000)).toBe(91_000);
    expect(totalDuration()).toBe(0);
    expect(totalDuration("2 days", "-1h")).toBe(169_200_000);
  });

  it("clamps to bounds", () => {
    expect(clampDuration(-5)).toBe(0);
    expect(clampDuration(2000, 1000, 1500)).toBe(1500);
    expect(clampDuration(30 * 86_400_000 + 1)).toBe(2_592_000_000);
    expect(clampDuration(500)).toBe(500);
  });

  it("describes durations for humans", () => {
    expect(describeDuration(500)).toBe("under a second");
    expect(describeDuration(1000)).toBe("1 second (1s)");
    expect(describeDuration(120_000)).toBe("2 minutes (2m)");
    expect(describeDuration(3_600_000)).toBe("1 hour (1h)");
  });
});

describe("parseRange", () => {
  it("parses inclusive ranges", () => {
    expect(parseRange("10m..1h")).toEqual({ from: 600_000, to: 3_600_000 });
    expect(parseRange("500ms..2s")).toEqual({ from: 500, to: 2000 });
  });

  it("rejects malformed and inverted ranges", () => {
    expect(() => parseRange("10m")).toThrow(DurationError);
    expect(() => parseRange("1h..10m")).toThrow(DurationError);
    expect(() => parseRange("10m..nope")).toThrow(DurationError);
  });
});
