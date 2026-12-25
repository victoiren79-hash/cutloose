/**
 * Shared deterministic "scripted" model provider used by:
 *  - scripts/build-fixtures.ts (committed offline fixtures)
 *  - scripts/demo-trial.ts     (live trials launched from the dashboard on the demo repo)
 *
 * This is NOT an LLM. It is an explicitly disclosed, deterministic stand-in
 * solver used so the full verification loop can run with zero API keys:
 * the scripted Builder writes an ms-compatible shim with one intentional
 * defect (365-day year), the deterministic Breaker corpus catches it as
 * CX-001, and the scripted Builder repairs it to a 365.25-day year. Every
 * other step — Watch, oracle, Gate, mutation calibration, repository tests,
 * evidence ledger, proof signature and shipping — runs for real.
 */
import type { ModelProvider } from "@cutloose/agents";

const HEADER = `const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
`;

const BODY = `
const UNIT_SCALE: Record<string, number> = {
  milliseconds: 1, millisecond: 1, msecs: 1, msec: 1, ms: 1,
  seconds: SECOND, second: SECOND, secs: SECOND, sec: SECOND, s: SECOND,
  minutes: MINUTE, minute: MINUTE, mins: MINUTE, min: MINUTE, m: MINUTE,
  hours: HOUR, hour: HOUR, hrs: HOUR, hr: HOUR, h: HOUR,
  days: DAY, day: DAY, d: DAY,
  weeks: WEEK, week: WEEK, w: WEEK,
  years: YEAR, year: YEAR, yrs: YEAR, yr: YEAR, y: YEAR,
};

const DURATION_RE = /^(-?(?:\\d+)?\\.?\\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i;

function parseDuration(input: string): number | undefined {
  if (input.length > 100) return undefined;
  const match = DURATION_RE.exec(input);
  if (!match) return undefined;
  const amount = parseFloat(match[1]);
  const scale = UNIT_SCALE[(match[2] || "ms").toLowerCase()];
  if (scale === undefined) return undefined;
  return amount * scale;
}

function pluralize(value: number, magnitude: number, unit: number, noun: string): string {
  const suffix = magnitude >= unit * 1.5 ? "s" : "";
  return Math.round(value / unit) + " " + noun + suffix;
}

function formatLong(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= DAY) return pluralize(value, magnitude, DAY, "day");
  if (magnitude >= HOUR) return pluralize(value, magnitude, HOUR, "hour");
  if (magnitude >= MINUTE) return pluralize(value, magnitude, MINUTE, "minute");
  if (magnitude >= SECOND) return pluralize(value, magnitude, SECOND, "second");
  return value + " ms";
}

function formatShort(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= DAY) return Math.round(value / DAY) + "d";
  if (magnitude >= HOUR) return Math.round(value / HOUR) + "h";
  if (magnitude >= MINUTE) return Math.round(value / MINUTE) + "m";
  if (magnitude >= SECOND) return Math.round(value / SECOND) + "s";
  return value + "ms";
}

function ms(value: number, options?: { long: boolean }): string;
function ms(value: string): number;
function ms(value: string | number, options?: { long?: boolean }): string | number | undefined {
  const opts = options ?? {};
  if (typeof value === "string" && value.length > 0) return parseDuration(value);
  if (typeof value === "number" && Number.isFinite(value)) return opts.long ? formatLong(value) : formatShort(value);
  throw new Error("val is not a non-empty string or a valid number. val=" + JSON.stringify(value));
}

export default ms;
`;

const V1 = HEADER + "const YEAR = 365 * DAY;\n" + BODY;
const V2 = HEADER + "const YEAR = 365.25 * DAY;\n" + BODY;

export const SCRIPTED_ENTRY = "src/lib/replacements/ms.ts";

const BREAKER_CASES = [
  ...["1 msec", "1 msecs", "1 millisecond", "1 milliseconds", "1 ms", "500 msecs", "1 sec", "1 secs", "1 second", "1 seconds", "1 s", "1 min", "1 mins", "1 minute", "1 minutes", "1 m", "1 hr", "1 hrs", "1 hour", "1 hours", "1 h", "1 day", "1 days", "1 d", "1 week", "1 weeks", "1 w", "1 yr", "1 yrs", "1 year", "1 years", "1 y"].map((v) => ({
    symbol: "default",
    args: [{ k: "string", v }],
    note: "unit alias coverage",
  })),
  { symbol: "default", args: [{ k: "string", v: "1" + " ".repeat(98) }], note: "99-char valid input" },
  { symbol: "default", args: [{ k: "string", v: "1" + " ".repeat(99) }], note: "100-char valid input (length boundary)" },
  { symbol: "default", args: [{ k: "string", v: "1" + " ".repeat(100) }], note: "101-char input (rejected)" },
  { symbol: "default", args: [{ k: "string", v: "1" + "0".repeat(99) }], note: "100-char numeric string" },
  { symbol: "default", args: [{ k: "string", v: "1" + "0".repeat(100) }], note: "101-char numeric string" },
  ...[1500, -1500, 90000, -90000, 5400000, 1500 * 60 * 60, 129600000, 129600001, 86400000 * 1.5 - 1, 90000, 90001, 60000 * 1.5 - 1].map((n) => ({
    symbol: "default",
    args: [{ k: "number", v: String(n) }],
    note: "rounding/pluralization boundary",
  })),
  { symbol: "default", args: [{ k: "number", v: "60000" }, { k: "object", entries: [["long", { k: "boolean", v: true }]] }], note: "long format" },
  { symbol: "default", args: [{ k: "number", v: "0" }, { k: "object", entries: [["long", { k: "boolean", v: true }]] }], note: "long zero" },
  { symbol: "default", args: [{ k: "number", v: "-0" }, { k: "object", entries: [["long", { k: "boolean", v: true }]] }], note: "long negative zero" },
  { symbol: "default", args: [{ k: "number", v: "NaN" }], note: "NaN throws" },
  { symbol: "default", args: [{ k: "string", v: "" }], note: "empty string throws" },
  { symbol: "default", args: [{ k: "null" }], note: "null throws" },
];

export function scriptedProviders(): { builder: ModelProvider; breaker: ModelProvider } {
  let builderCalls = 0;
  let breakerCalls = 0;
  const builder: ModelProvider = {
    id: "scripted-builder",
    kind: "none",
    model: "scripted-builder-v1",
    async complete(req) {
      builderCalls += 1;
      const repairing = req.user.includes("OPEN COUNTEREXAMPLES");
      const content = repairing ? V2 : V1;
      return {
        text: JSON.stringify({
          shim: { entry: SCRIPTED_ENTRY, files: [{ path: SCRIPTED_ENTRY, content }] },
          rationale: repairing
            ? "Use a 365.25-day year constant to match the original duration scale."
            : "Table-driven reimplementation of duration parsing and formatting.",
          knownGaps: [],
        }),
        model: "scripted-builder-v1",
        tokensIn: 100,
        tokensOut: 200,
        durationMs: 1,
      };
    },
  };
  const breaker: ModelProvider = {
    id: "scripted-breaker",
    kind: "none",
    model: "scripted-breaker-v1",
    async complete() {
      breakerCalls += 1;
      const payload =
        breakerCalls === 1
          ? { hypothesis: "Cover every unit spelling, length boundaries, and rounding/pluralization thresholds.", cases: BREAKER_CASES, done: true }
          : { hypothesis: "No further scripted hypotheses.", cases: [], done: true };
      return { text: JSON.stringify(payload), model: "scripted-breaker-v1", tokensIn: 50, tokensOut: 20, durationMs: 1 };
    },
  };
  return { builder, breaker };
}

export const SCRIPTED_MODEL_INFO = {
  builderModel: "scripted-builder-v1",
  breakerModel: "scripted-breaker-v1",
  description: "Deterministic scripted provider (no LLM calls, no API keys). Supports ms@2.1.3 only.",
};
