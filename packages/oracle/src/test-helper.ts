/**
 * Helper bundled into generated permanent test suites.
 * Runs a stored case against the replacement module and compares with the
 * oracle's recorded outcome. No external dependencies.
 */
import { compareOutcomes, type CaseSpec, type Outcome, type ValueSpec } from "@cutloose/core";
import { invokeCase, resolveSymbol } from "./valuespec.js";

export interface GeneratedTestCase {
  id: string;
  symbol: string;
  args: ValueSpec[];
  input: string;
  expected: Outcome;
}

export interface TestCompareResult {
  match: boolean;
  kind: string;
  summary: string;
}

export async function runAndCompare(
  mod: unknown,
  c: GeneratedTestCase,
  opts: { strictErrorMessages?: boolean; asyncTimeoutMs?: number } = {},
): Promise<TestCompareResult> {
  const res = await invokeCase(mod, { symbol: c.symbol, args: c.args } satisfies CaseSpec, {
    asyncTimeoutMs: opts.asyncTimeoutMs ?? 3000,
  });
  if (res.missingExport) {
    return { match: false, kind: "error", summary: `export "${c.symbol}" is missing or not callable` };
  }
  if (res.timedOut) {
    return { match: false, kind: "async", summary: "call timed out (the original package did not)" };
  }
  if (!res.outcome) {
    return { match: false, kind: "error", summary: res.materializeError ?? "no outcome" };
  }
  const cmp = compareOutcomes(c.expected, res.outcome, { strictErrorMessages: opts.strictErrorMessages });
  return { match: cmp.match, kind: cmp.kind, summary: cmp.summary };
}

export { resolveSymbol };
