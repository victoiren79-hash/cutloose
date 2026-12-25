import ms from "ms";

/** Parsed duration in milliseconds. */
export type Millis = number;

export class DurationError extends RangeError {
  readonly input: string | number;
  constructor(input: string | number, message: string) {
    super(message);
    this.name = "DurationError";
    this.input = input;
  }
}

/** Reusable duration constants used across the planner. */
export const ONE_SECOND = ms("1s");
export const ONE_MINUTE = ms("1m");
export const ONE_HOUR = ms("1h");
export const ONE_DAY = ms("1d");

const NUMERIC_UNITS = new Set(["ms", "s", "m", "h", "d", "w", "y"]);

/**
 * Parse a human duration ("15m", "2 days", "1.5h") or a number of milliseconds.
 * Throws DurationError for anything the underlying parser cannot understand.
 */
/**
 * Parse a dynamic string with ms. The published typings only accept literal
 * duration strings, while real inputs arrive at runtime, so this bridge keeps
 * callers type-safe and turns ms throws into `undefined`.
 */
export function parseWithMs(value: string): number | undefined {
  try {
    const parsed = (ms as unknown as (input: string) => number | undefined)(value);
    return typeof parsed === "number" && !Number.isNaN(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function parseDuration(input: string | number): Millis {
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new DurationError(input, `invalid duration: ${input}`);
    return input;
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) throw new DurationError(input, "duration must not be empty");
  const parsed = parseWithMs(trimmed);
  if (parsed === undefined) throw new DurationError(input, `could not parse duration "${input}"`);
  return parsed;
}

/** Parse a numeric amount with an explicit short unit, e.g. (5, "m") → 300000. */
export function parseAmount(amount: number, unit: string): Millis {
  const normalized = unit.trim().toLowerCase();
  if (!NUMERIC_UNITS.has(normalized)) throw new DurationError(`${amount}${unit}`, `unknown unit "${unit}"`);
  return parseDuration(`${amount}${normalized}`);
}

/** Format milliseconds for compact UI ("45s", "15m", "2h", "1d"). */
export function formatCompact(value: Millis): string {
  if (!Number.isFinite(value)) throw new DurationError(value, "cannot format a non-finite duration");
  if (value <= 0) return "0s";
  if (value < ONE_MINUTE) return `${Math.round(value / ONE_SECOND)}s`;
  if (value < ONE_HOUR) return `${Math.round(value / ONE_MINUTE)}m`;
  return ms(value);
}

/** Format milliseconds for prose ("2 hours", "1 minute"). */
export function formatLong(value: Millis): string {
  if (!Number.isFinite(value)) throw new DurationError(value, "cannot format a non-finite duration");
  return ms(value, { long: true });
}

/** Sum any number of duration inputs. */
export function totalDuration(...inputs: Array<string | number>): Millis {
  let total = 0;
  for (const input of inputs) total += parseDuration(input);
  return total;
}

/** Clamp a duration to the [min, max] range (defaults: 0 … 30 days). */
export function clampDuration(value: Millis, min: Millis = 0, max: Millis = ms("30d")): Millis {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Human sentence describing how long a deploy is expected to take. */
export function describeDuration(value: Millis): string {
  if (value < ONE_SECOND) return "under a second";
  const long = ms(value, { long: true });
  return `${long} (${formatCompact(value)})`;
}

/** Parse a duration range written as "10m..1h" and return both endpoints. */
export function parseRange(range: string): { from: Millis; to: Millis } {
  const parts = range.split("..");
  if (parts.length !== 2) throw new DurationError(range, `range must look like "10m..1h", got "${range}"`);
  const from = parseDuration(parts[0]);
  const to = parseDuration(parts[1]);
  if (to < from) throw new DurationError(range, `range end (${to}ms) is before range start (${from}ms)`);
  return { from, to };
}
