/** Pure CLI helpers (kept separate from the commander entry point so they are unit-testable). */

export function exitCodeForOutcome(outcome: string): number {
  switch (outcome) {
    case "SHIPPED":
    case "AWAITING_APPROVAL":
      return 0;
    case "UNPROVEN":
      return 10;
    case "REFUSED":
      return 11;
    case "CANCELLED":
      return 13;
    default:
      return 1;
  }
}

export function parseTargetSpec(spec: string): { name: string; version?: string } {
  const s = spec.trim();
  if (!s) throw new Error("Missing package name (e.g. ms or ms@2.1.3).");
  if (s.startsWith("@")) {
    const at = s.indexOf("@", 1);
    if (at > 0) return { name: s.slice(0, at), version: s.slice(at + 1) };
    return { name: s };
  }
  const at = s.indexOf("@");
  if (at > 0) return { name: s.slice(0, at), version: s.slice(at + 1) };
  return { name: s };
}

export function parseBudget(budget: string | undefined): { maxCostUsd?: number; wallClockSec?: number } {
  if (!budget) return {};
  const b = budget.trim().toLowerCase();
  if (b.endsWith("s")) {
    const n = Number(b.slice(0, -1));
    if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid --budget value "${budget}". Use e.g. 5 (USD), 300s or 20m.`);
    return { wallClockSec: Math.max(1, Math.round(n)) };
  }
  if (b.endsWith("m")) {
    const n = Number(b.slice(0, -1));
    if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid --budget value "${budget}". Use e.g. 5 (USD), 300s or 20m.`);
    return { wallClockSec: Math.max(1, Math.round(n * 60)) };
  }
  const n = Number(b.replace(/^\$/, ""));
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid --budget value "${budget}". Use e.g. 5 (USD), 300s or 20m.`);
  return { maxCostUsd: n };
}

/** Minimal ANSI stripper for tests/log parsing. */
export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}
