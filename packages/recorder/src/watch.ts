import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import {
  canonicalJson,
  type Canon,
  type CaseSpec,
  type CapturedCall,
  type Outcome,
  type PolicyConfig,
  type TestSnapshot,
} from "@cutloose/core";
import { caseHash, canonArgsToCase } from "@cutloose/oracle";
import { detectRunner } from "./detect.js";
import { generateWatchArtifacts, type GeneratedWatchFiles } from "./wrappers.js";
import { runTests } from "./results.js";
import type { PackageProbe } from "./probe.js";
import type { RunResult } from "@cutloose/sandbox";

export interface WatchResult {
  snapshot: TestSnapshot;
  calls: CapturedCall[];
  accessEvents: { kind: string; prop?: string; target?: string }[];
  runtimeDynamic: { detail: string }[];
  capturedSymbols: string[];
  symbolCallCounts: Record<string, number>;
  publicCases: CaseSpec[];
  publicExamples: { symbol: string; args: Canon[]; outcome: Outcome }[];
  excludedCapturedCount: number;
  duplicateInconsistencies: number;
  testRun: RunResult;
  files: GeneratedWatchFiles;
}

export interface RunWatchArgs {
  workspaceDir: string;
  target: string;
  probe: PackageProbe;
  config: PolicyConfig;
  tmpDir: string;
  logPath: string;
  extraSymbols?: string[];
  timeoutMs?: number;
}

interface RawLogLine {
  t?: string;
  pid?: number;
  seq?: number;
  symbol?: string;
  args?: Canon[];
  outcome?: Outcome;
  kind?: string;
  prop?: string;
  target?: string;
}

function argKindSignature(args: Canon[]): string {
  return args.map((a) => a.t).join(",");
}

function outcomeTag(o: Outcome): string {
  if (o.async) return "async";
  if (!o.ok) return "error";
  return o.value.t;
}

/** Select a small, diverse set of public examples for the Builder prompt. */
function selectExamples(
  entries: Array<{ case: CaseSpec; outcome: Outcome }>,
  cap = 40,
): { symbol: string; args: Canon[]; outcome: Outcome }[] {
  const selected: typeof entries = [];
  const sigSeen = new Set<string>();
  const bySymbol = new Map<string, typeof entries>();
  for (const e of entries) {
    if (!bySymbol.has(e.case.symbol)) bySymbol.set(e.case.symbol, []);
    bySymbol.get(e.case.symbol)!.push(e);
  }
  const symbols = [...bySymbol.keys()].sort();
  const used = new Set<typeof entries[number]>();
  // Pass 1: one representative per (symbol, arg-kind pattern, outcome tag).
  for (const sym of symbols) {
    for (const e of bySymbol.get(sym)!) {
      const sig = `${sym}|${argKindSignature(e.case.args as unknown as Canon[])}|${outcomeTag(e.outcome)}`;
      if (sigSeen.has(sig)) continue;
      sigSeen.add(sig);
      selected.push(e);
      used.add(e);
      if (selected.length >= cap) break;
    }
    if (selected.length >= cap) break;
  }
  // Pass 2: round-robin fill to guarantee every symbol appears.
  let added = true;
  while (selected.length < cap && added) {
    added = false;
    for (const sym of symbols) {
      const next = bySymbol.get(sym)!.find((e) => !used.has(e));
      if (next) {
        selected.push(next);
        used.add(next);
        added = true;
        if (selected.length >= cap) break;
      }
    }
  }
  return selected.sort((a, b) => a.case.symbol.localeCompare(b.case.symbol) || caseHash(a.case).localeCompare(caseHash(b.case))).map((e) => ({
    symbol: e.case.symbol,
    args: e.case.args as unknown as Canon[],
    outcome: e.outcome,
  }));
}

/**
 * WATCH phase: run the repository's test suite with the target package wrapped,
 * record every call and module access, and derive the public behavioral corpus.
 */
export async function runWatch(args: RunWatchArgs): Promise<WatchResult> {
  const { workspaceDir, target, probe, config, tmpDir, logPath } = args;
  const runner = detectRunner(workspaceDir, config).runner;
  const files = generateWatchArtifacts({ workspaceDir, target, probe, runner, extraSymbols: args.extraSymbols });

  mkdirSync(dirname(logPath), { recursive: true });
  if (existsSync(logPath)) rmSync(logPath, { force: true });

  const { snapshot, run } = await runTests(workspaceDir, config, {
    tmpDir,
    timeoutMs: args.timeoutMs ?? 240_000,
    watchConfigPath: files.vitestConfig ?? files.jestConfig,
    nodeHookPath: files.nodeHookRegister,
    env: { CUTLOOSE_WATCH_LOG: logPath },
    runId: "watch",
  });

  const calls: CapturedCall[] = [];
  const accessEvents: WatchResult["accessEvents"] = [];
  if (existsSync(logPath)) {
    let text = "";
    try {
      text = readFileSync(logPath, "utf8");
    } catch {
      text = "";
    }
    let seq = 0;
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim()) continue;
      let line: RawLogLine;
      try {
        line = JSON.parse(raw) as RawLogLine;
      } catch {
        continue;
      }
      if (line.t === "call" && line.outcome && Array.isArray(line.args)) {
        calls.push({
          seq: seq++,
          symbol: typeof line.symbol === "string" && line.symbol.length ? line.symbol : "default",
          args: line.args,
          outcome: line.outcome,
        });
      } else if (line.t === "access") {
        accessEvents.push({ kind: line.kind ?? "get", prop: line.prop, target: line.target });
      }
    }
  }

  // Build the deduplicated public corpus; identical inputs with different
  // outcomes are a nondeterminism signal.
  const byHash = new Map<string, { case: CaseSpec; outcome: Outcome }>();
  let excludedCapturedCount = 0;
  let duplicateInconsistencies = 0;
  for (const call of calls) {
    const c = canonArgsToCase(call.symbol, call.args);
    if (!c) {
      excludedCapturedCount += 1;
      continue;
    }
    const h = caseHash(c);
    const existing = byHash.get(h);
    if (!existing) {
      byHash.set(h, { case: c, outcome: call.outcome });
    } else if (canonicalJson(existing.outcome) !== canonicalJson(call.outcome)) {
      duplicateInconsistencies += 1;
    }
  }

  const MAX_PUBLIC = 400;
  let entries = [...byHash.values()];
  if (entries.length > MAX_PUBLIC) {
    excludedCapturedCount += entries.length - MAX_PUBLIC;
    entries = entries.slice(0, MAX_PUBLIC);
  }
  const publicCases = entries.map((e) => e.case).sort((a, b) => caseHash(a).localeCompare(caseHash(b)));
  const publicExamples = selectExamples(entries, 36);

  const symbolCallCounts: Record<string, number> = {};
  for (const c of calls) symbolCallCounts[c.symbol] = (symbolCallCounts[c.symbol] ?? 0) + 1;
  const capturedSymbols = Object.keys(symbolCallCounts).sort();

  const dynSet = new Set<string>();
  for (const ev of accessEvents) {
    dynSet.add(`runtime ${ev.kind}${ev.prop ? ` on "${ev.prop}"` : " on module object"}`);
  }

  return {
    snapshot,
    calls,
    accessEvents,
    runtimeDynamic: [...dynSet].sort().map((detail) => ({ detail })),
    capturedSymbols,
    symbolCallCounts,
    publicCases,
    publicExamples,
    excludedCapturedCount,
    duplicateInconsistencies,
    testRun: run,
    files,
  };
}
