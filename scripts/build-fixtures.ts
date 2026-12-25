/**
 * Regenerate the committed offline fixtures under evals/fixtures/.
 *
 * These fixtures use a deterministic SCRIPTED model provider (no API keys, no
 * network, no LLM calls). The scripted Builder writes a small ms-compatible
 * shim with one intentional defect (a 365-day year instead of 365.25), which the
 * deterministic Breaker corpus catches and repairs. Everything else — Watch,
 * oracle, Gate, mutation calibration, repository tests, evidence ledger, proof
 * signature and shipping — executes for real against the installed ms@2.1.3
 * and the demo repository.
 *
 * A second fixture records a real refusal (vitest is correctly refused during
 * eligibility) to exercise the refusal path offline.
 *
 * Usage: npm run fixtures
 */
import { rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { approveTrial, runTrial, Store } from "@cutloose/engine";
import { writeBundleToDir } from "@cutloose/replay";

import { scriptedProviders } from "./lib/scripted-provider.js";

async function main(): Promise<void> {
  const demoRepo = resolve("examples/demo-repo");
  const storeRoot = resolve(".cutloose/tmp/fixture-store");
  rmSync(storeRoot, { recursive: true, force: true });
  rmSync(resolve("evals/fixtures/trial-ms"), { recursive: true, force: true });
  rmSync(resolve("evals/fixtures/refusal-vitest"), { recursive: true, force: true });
  const store = new Store(storeRoot);

  // ---- fixture 1: complete verified removal, approved (local patch provider) ----
  console.log("Running scripted ms removal trial…");
  const providers = scriptedProviders();
  const msRes = await runTrial({
    store,
    repoPath: demoRepo,
    target: "ms",
    providers: { builder: providers.builder, breaker: providers.breaker, builderModel: "scripted-builder-v1", breakerModel: "scripted-breaker-v1" },
  });
  console.log(`  outcome: ${msRes.trial.state}${msRes.code ? ` (${msRes.code})` : ""} · gate ${msRes.gateReport?.verdict ?? "n/a"} · proof ${msRes.proof?.proofId ?? "n/a"}`);
  if (msRes.trial.state !== "AWAITING_APPROVAL") {
    console.error(`Fixture trial did not reach AWAITING_APPROVAL: ${msRes.code} — ${msRes.reason}`);
    process.exit(1);
  }
  // Exercise the human approval + local ship path (no GitHub token in fixture generation).
  const previousToken = process.env.GITHUB_TOKEN;
  const previousGh = process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
  const shipped = await approveTrial(store, msRes.trial.id);
  if (previousToken !== undefined) process.env.GITHUB_TOKEN = previousToken;
  if (previousGh !== undefined) process.env.GH_TOKEN = previousGh;
  console.log(`  approved and shipped: provider=${shipped.pr.provider} branch=${shipped.pr.branch}`);
  const msBundle = writeBundleToDir(store, msRes.trial.id, resolve("evals/fixtures/trial-ms"));
  writeFileSync(
    resolve("evals/fixtures/trial-ms/fixture.json"),
    JSON.stringify(
      {
        trialId: msRes.trial.id,
        proofId: msRes.proof?.proofId ?? null,
        target: "ms@2.1.3",
        repo: "examples/demo-repo",
        provider: "scripted (deterministic, no LLM calls, no API keys)",
        solver: "scripted-builder-v1 / scripted-breaker-v1",
        note: "The Builder deliberately starts with a 365-day year constant; the deterministic Breaker corpus catches it as CX-001 and the scripted Builder repairs it. All verification is real and re-executed by judge-check.",
        files: msBundle.files,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  console.log(`  exported ${msBundle.files.length} files → evals/fixtures/trial-ms`);

  // ---- fixture 2: genuine refusal (vitest) ----
  console.log("Running scripted refusal trial for vitest@4.1.12…");
  const refusalProviders = scriptedProviders();
  const refusalRes = await runTrial({
    store,
    repoPath: demoRepo,
    target: "vitest",
    providers: {
      builder: refusalProviders.builder,
      breaker: refusalProviders.breaker,
      builderModel: "scripted-builder-v1",
      breakerModel: "scripted-breaker-v1",
    },
  });
  console.log(`  outcome: ${refusalRes.trial.state}${refusalRes.code ? ` (${refusalRes.code})` : ""} — ${refusalRes.reason ?? ""}`);
  if (refusalRes.trial.state !== "REFUSED") {
    console.error("Refusal fixture did not end REFUSED");
    process.exit(1);
  }
  const refusalBundle = writeBundleToDir(store, refusalRes.trial.id, resolve("evals/fixtures/refusal-vitest"));
  writeFileSync(
    resolve("evals/fixtures/refusal-vitest/fixture.json"),
    JSON.stringify(
      {
        trialId: refusalRes.trial.id,
        outcome: refusalRes.trial.state,
        code: refusalRes.code ?? null,
        reason: refusalRes.reason ?? null,
        target: "vitest@4.1.12",
        repo: "examples/demo-repo",
        provider: "scripted (deterministic, no LLM calls, no API keys)",
        note: "vitest is correctly refused during eligibility (side-effect/nondeterminism/large surface signals); no candidate is ever built and no PR can exist.",
        files: refusalBundle.files,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  console.log(`  exported ${refusalBundle.files.length} files → evals/fixtures/refusal-vitest`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
