# Fixtures

Committed trial bundles and scan artifacts produced by `scripts/build-fixtures.ts` (`npm run fixtures`) against `examples/demo-repo` ("pulse-deploy") and the real `ms@2.1.3` / `vitest@4.1.12` installed in its `node_modules`. They let the offline judge path, dashboard, and evals run without API keys or network access.

## Disclosures (read first)

- **Scripted provider.** The trial messages were produced by the deterministic scripted provider in `scripts/lib/scripted-provider.ts` (`scripted-builder-v1` / `scripted-breaker-v1`). It makes **no LLM calls** and needs no API keys. It supports `ms@2.1.3` only.
- **Staged defect (calibration).** The scripted Builder's first candidate intentionally contains a 365-day-year constant (`const YEAR = 365 * DAY`). The deterministic Breaker corpus catches it as **CX-001** at `target("1y")`; the scripted Builder repairs it to 365.25 days in **candidate v2**, and the case becomes a permanent regression case. This is a planted calibration scenario, not an organic model mistake.
- **Everything else is real.** Baseline tests, Watch recording, the frozen contract, the locked oracle, differential comparison, shrinking, Gate G0–G11, in-house mutation calibration, clean-room similarity, repository regression tests and permanent generated tests, typecheck/build, diff whitelist, secret scan, evidence ledger, Ed25519 proof signing, human approval and local patch preparation all run against the real installed packages and the real demo repository. Full replay re-executes them (see `npm run judge-check`).
- **Local shipping path.** Generated without a GitHub token, so approval produced a local reviewable patch (`provider: local`), not a GitHub PR. See `docs/limits.md`.
- **Held-out corpus** is sealed from the agents during the trial (never in prompts/events/trace), and stored in the bundle so replay and judges can verify it.

## `trial-ms` — SHIPPED removal of `ms@2.1.3`

The main proof-carrying trial. Key facts (all re-read by `npm run claims-check`):

| Fact | Value | Artifact |
|---|---|---|
| Trial / proof IDs | `tr_01MAPG87WB8NSTTK6B9V6WDYRS` / `pf_01MAPG9A5YYBZ1483JMSJFN0P7` | `trial.json`, `artifacts/proof.json` |
| Target | `ms@2.1.3` | `trial.json` |
| Outcome | `SHIPPED` after human approval (local patch) | `trial.json`, `artifacts/pr.json` |
| Differential checks | **540 differential checks**, **0 mismatches** | `artifacts/gate-report.json`, `artifacts/differential.json` |
| Tests | **70 → 143** passing, **73 permanent** generated tests, 0 failures | `artifacts/baseline.json`, `artifacts/after-tests.json`, `gate-report.json` |
| Mutation calibration | **0.975**, **39/40** killed over 422 cases (threshold 0.80) | `artifacts/mutation-report.json` |
| Similarity | **0.1593** (< 0.20) | `artifacts/gate-report.json` |
| Gate | **12/12** checks pass → Gate PASS | `artifacts/gate-report.json` |
| Counterexample | **CX-001** `target("1y")` (365 vs 365.25), FIXED in **candidate v2** | `artifacts/counterexamples.json`, `candidate-v1.json`, `candidate-v2.json` |
| Loop | **1 repair round**, **2 Breaker rounds**, **303 breaker inputs** | `artifacts/loop-stats.json` |
| Evidence | proof anchors **37 evidence records**; approval/shipping extend the chain to 39 | `artifacts/proof.json`, `evidence.jsonl` |
| Value | −**6,721** bytes install delta; 54 LOC in 1 file; 1 package removed | `artifacts/gate-report.json` |

### Files

- `trial.json` — trial record/state, phases, budget usage, loop/agent stats, artifact manifest (path, size, sha256), approval/shipping info.
- `evidence.jsonl` — append-only hash-chained ledger (`E-0001`…; 39 records: 37 anchored by the proof at signing, then `approval_recorded` and `pr_opened`/shipped).
- `events.jsonl` — timeline events emitted during the trial (phases, agent calls, counterexample found/fixed, Gate, proof, approval, shipping).
- `fixture.json` — provenance note, provider/solver, IDs, file list.
- `artifacts/policy.json` — frozen policy for the trial.
- `artifacts/baseline.json` — baseline test run (70 tests) and per-test results.
- `artifacts/original-package.json` — the original `ms@2.1.3` package snapshot (source files + hashes) used by replay to restore it in a temp workspace.
- `artifacts/watch-log.jsonl` — recorded usage during Watch.
- `artifacts/contract.json` — frozen behavioral contract (symbols, signatures, public examples, hash).
- `artifacts/public-cases.json`, `public-examples.json` — public corpus and examples visible to agents.
- `artifacts/heldout.json` — sealed held-out corpus generated from the contract; hash bound in the proof.
- `artifacts/candidate-v1.json`, `candidate-v2.json`, `candidate.json` — initial flawed candidate, repaired candidate, and the final candidate used by Gate.
- `artifacts/corpus.json`, `corpus-expected.json` — full verification corpus (540 cases) and oracle outcomes.
- `artifacts/differential.json` — differential comparison results, mismatches, shrink/counterexample references.
- `artifacts/counterexamples.json` — `CX-001` with expected/actual outcomes, shrink steps and status `FIXED`.
- `artifacts/after-tests.json` — repository test run after applying the change set (143 tests).
- `artifacts/mutation-corpus.json`, `mutation-report.json` — cases used, compiled mutants, killed/survived, score 0.975, survivor M-38 (suspected equivalent, counted conservatively).
- `artifacts/gate-input.json`, `gate-report.json` — deterministic Gate inputs and the 12 check results + metrics + verdict PASS.
- `artifacts/loop-stats.json`, `agent-stats.json` — loop rounds/inputs and per-agent call/token stats (scripted provider reports zero-cost deterministic calls).
- `artifacts/proof.json` — Ed25519-signed proof bundle with hashes, bound Gate summary, evidence anchor, replay command, public key.
- `artifacts/changes.json`, `changes.patch` — whitelisted change set (shim file, mechanical import rewrite of `src/lib/format.ts`, `package.json`/lockfile edit, generated behavioral test file `tests/behavioral/ms-contract.test.ts`, proof artifact).
- `artifacts/pr-plan.json`, `pr-body.md`, `pr.json` — PR plan/body and local-shipping record (`provider: local`).
- `artifacts/pr-body.md` lists evidence highlights, change summary, known gaps ("None reported") and verification commands.

### Verify it yourself

```bash
npx cutloose verify-proof evals/fixtures/trial-ms/artifacts/proof.json --bundle evals/fixtures/trial-ms
npx cutloose replay --bundle evals/fixtures/trial-ms --offline --bundle-only
npx cutloose replay --bundle evals/fixtures/trial-ms --offline --require-full   # needs examples/demo-repo deps
```

## `refusal-vitest` — REFUSED `vitest@4.1.12`

Policy refusal fixture: eligibility found side-effect signals (calls `fetch`, `process.cwd`, `process.exit`, `setInterval`) and an oversized source (27,586 LOC), producing `R_SIDE_EFFECT` + `R_LIKELY_TOO_LARGE`. No candidate was ever built and no PR artifacts exist.

Files: `trial.json`, `fixture.json`, `evidence.jsonl`, `events.jsonl`, `artifacts/{policy.json, baseline.json, loop-stats.json, agent-stats.json, proof.json}`. The proof has `outcome: REFUSED`, `gate.failureCode: R_SIDE_EFFECT`, no candidate/PR entries. Verification of this fixture passes as REFUSED; tampering with it fails (judge-check).

> `vitest` is a real devDependency of the demo repo and must stay in `examples/demo-repo` for its tests to run; the refusal fixture is truly recorded.

## `demo-scan.json` — scan snapshot

Output of `cutloose scan` on `examples/demo-repo`: 6 direct packages, 77 total, 2 eligible (`ms`, `classnames`), 4 refused (`vitest` → `R_SIDE_EFFECT` + `R_LIKELY_TOO_LARGE`; `@types/node` and `typescript` → `R_NOT_USED`; `@types/ms` → no removal value), 1 package with an install script (`fsevents` in the transitive tree). Used by the dashboard repo views and E3/E7. The web data layer maps the recorded repo path to the relative `examples/demo-repo` for display.

## Regenerating

```bash
npm run prepare:demo     # ensure examples/demo-repo/node_modules has ms@2.1.3, vitest, etc.
npm run fixtures         # rebuilds fixtures + exports bundles + fixture.json; deterministic scripted provider
npm run judge-check      # verify regenerated fixtures (replay will fail if artifacts changed unexpectedly)
npm run claims-check     # docs must still match the new artifact values
```

`docs/architecture.md` describes fixture build details and bundle layout. If regeneration changes any published number, update `evals/claims.json` and the docs only when the new artifact is committed — never edit docs ahead of artifacts.
