/**
 * Dashboard demo-trial runner.
 *
 * Runs a real Cutloose trial on the demo repository using the deterministic
 * scripted provider (no API keys, no LLM calls — see scripts/lib/scripted-provider.ts).
 * Every verification step (Watch, oracle, Breaker corpus, Gate, mutation
 * calibration, repository tests, evidence ledger, proof, signature) executes
 * for real. Output is NDJSON events ending with a `trial.result` line, like
 * `cutloose trial --json`.
 *
 * Usage: tsx scripts/demo-trial.ts --repo <path> --target ms@2.1.3 --store <dir>
 *          [--max-rounds N] [--wall-clock SEC] [--max-cost USD]
 */
import { resolve } from "node:path";
import { runTrial, Store } from "@cutloose/engine";
import { scriptedProviders, SCRIPTED_MODEL_INFO } from "./lib/scripted-provider.js";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  return process.argv[i + 1];
}

function parseTarget(spec: string): { name: string; version?: string } {
  const idx = spec.lastIndexOf("@");
  if (idx > 0) return { name: spec.slice(0, idx), version: spec.slice(idx + 1) };
  return { name: spec };
}

function exitCodeFor(state: string): number {
  switch (state) {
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

async function main(): Promise<void> {
  const repo = resolve(flag("repo") ?? "examples/demo-repo");
  const targetSpec = flag("target") ?? "ms@2.1.3";
  const storeRoot = resolve(flag("store") ?? ".cutloose/store");
  const { name, version } = parseTarget(targetSpec);
  const maxRoundsFlag = flag("max-rounds");
  const wallClockFlag = flag("wall-clock");
  const maxCostFlag = flag("max-cost");
  const maxInputsFlag = flag("max-breaker-inputs");
  const maxRounds = maxRoundsFlag !== undefined ? Number(maxRoundsFlag) : undefined;
  const wallClockSec = wallClockFlag !== undefined ? Number(wallClockFlag) : undefined;
  const maxCostUsd = maxCostFlag !== undefined ? Number(maxCostFlag) : undefined;
  const maxInputs = maxInputsFlag !== undefined ? Number(maxInputsFlag) : undefined;
  if (maxRounds !== undefined && (!Number.isFinite(maxRounds) || maxRounds <= 0)) {
    process.stderr.write(`Invalid --max-rounds "${maxRoundsFlag}"\n`);
    process.exit(2);
  }
  if (wallClockSec !== undefined && (!Number.isFinite(wallClockSec) || wallClockSec <= 0)) {
    process.stderr.write(`Invalid --wall-clock "${wallClockFlag}"\n`);
    process.exit(2);
  }
  if (maxCostUsd !== undefined && (!Number.isFinite(maxCostUsd) || maxCostUsd < 0)) {
    process.stderr.write(`Invalid --max-cost "${maxCostFlag}"\n`);
    process.exit(2);
  }
  if (maxInputs !== undefined && (!Number.isFinite(maxInputs) || maxInputs <= 0)) {
    process.stderr.write(`Invalid --max-breaker-inputs "${maxInputsFlag}"\n`);
    process.exit(2);
  }

  const budgetsOverride = {
    ...(maxRounds !== undefined ? { maxBreakerRounds: Math.round(maxRounds), maxRepairRounds: Math.round(maxRounds) } : {}),
    ...(wallClockSec !== undefined ? { wallClockSec: Math.round(wallClockSec) } : {}),
    ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
    ...(maxInputs !== undefined ? { maxBreakerInputsTotal: Math.round(maxInputs) } : {}),
  };

  const store = new Store(storeRoot);
  const providers = scriptedProviders();
  const res = await runTrial({
    store,
    repoPath: repo,
    target: name,
    ...(version ? { version } : {}),
    ...(Object.keys(budgetsOverride).length ? { budgetsOverride } : {}),
    providers: {
      builder: providers.builder,
      breaker: providers.breaker,
      builderModel: SCRIPTED_MODEL_INFO.builderModel,
      breakerModel: SCRIPTED_MODEL_INFO.breakerModel,
    },
    onEvent: (ev) => {
      process.stdout.write(JSON.stringify(ev) + "\n");
    },
  });
  const code = exitCodeFor(res.trial.state);
  process.stdout.write(
    JSON.stringify({
      type: "trial.result",
      ok: res.trial.state === "AWAITING_APPROVAL" || res.trial.state === "SHIPPED",
      outcome: res.trial.state,
      code: res.code ?? null,
      reason: res.reason ?? null,
      trialId: res.trial.id,
      exitCode: code,
      gateVerdict: res.gateReport?.verdict ?? null,
      proofId: res.proof?.proofId ?? null,
      trial: res.trial,
    }) + "\n",
  );
  process.exitCode = code;
}

main().catch((e) => {
  process.stderr.write(`demo-trial failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
  process.exit(1);
});
