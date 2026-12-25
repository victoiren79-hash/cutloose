import { describe, expect, it } from "vitest";
import { exitCodeForOutcome, parseBudget, parseTargetSpec, stripAnsi } from "../apps/cli/src/lib.js";

describe("CLI argument parsing", () => {
  it("parses package specs including scoped names and versions", () => {
    expect(parseTargetSpec("ms")).toEqual({ name: "ms" });
    expect(parseTargetSpec("ms@2.1.3")).toEqual({ name: "ms", version: "2.1.3" });
    expect(parseTargetSpec("@scope/pkg")).toEqual({ name: "@scope/pkg" });
    expect(parseTargetSpec("@scope/pkg@1.2.3")).toEqual({ name: "@scope/pkg", version: "1.2.3" });
    expect(() => parseTargetSpec("   ")).toThrow();
  });

  it("parses budgets in USD, seconds and minutes", () => {
    expect(parseBudget(undefined)).toEqual({});
    expect(parseBudget("5")).toEqual({ maxCostUsd: 5 });
    expect(parseBudget("$2.50")).toEqual({ maxCostUsd: 2.5 });
    expect(parseBudget("300s")).toEqual({ wallClockSec: 300 });
    expect(parseBudget("20m")).toEqual({ wallClockSec: 1200 });
    expect(() => parseBudget("abc")).toThrow();
    expect(() => parseBudget("-3")).toThrow();
    expect(() => parseBudget("0s")).toThrow();
  });

  it("maps trial outcomes to the documented exit codes", () => {
    expect(exitCodeForOutcome("SHIPPED")).toBe(0);
    expect(exitCodeForOutcome("AWAITING_APPROVAL")).toBe(0);
    expect(exitCodeForOutcome("UNPROVEN")).toBe(10);
    expect(exitCodeForOutcome("REFUSED")).toBe(11);
    expect(exitCodeForOutcome("CANCELLED")).toBe(13);
    expect(exitCodeForOutcome("FAILED")).toBe(1);
    expect(exitCodeForOutcome("OPEN")).toBe(1);
  });

  it("strips ANSI escapes for plain-text logs", () => {
    expect(stripAnsi("\x1b[32m✔\x1b[0m ok")).toBe("✔ ok");
  });
});
