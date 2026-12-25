# Glossary

| Term | Meaning |
|---|---|
| **Trial** | One attempt to remove one package version from one repository, bounded by budgets and ending in an outcome. Identified by `tr_…`; all state lives under the local store or a bundle. |
| **Outcome / state** | `OPEN`, `BASELINE`, `ELIGIBILITY`, `WATCH`, `BUILD`, `BREAK`, `REPAIR`, `GATE` (running states); `AWAITING_APPROVAL` (Gate passed, waiting for a human); `SHIPPED` (approved; PR or local patch prepared); `UNPROVEN` (couldn't prove; no PR); `REFUSED` (not eligible; no trial/PR); `FAILED` (infra error; no changes); `CANCELLED`. |
| **Builder** | Agent that writes a clean-room replacement shim and repairs it when shown open counterexamples. Never receives original source; output is structured JSON validated before use. |
| **Breaker** | Adversarial agent that proposes hypotheses and input batches to expose differences between the original package and the replacement. |
| **Scripted provider** | Deterministic non-LLM stand-in used for committed fixtures and live dashboard demo trials (disclosed). Solves `ms@2.1.3` only; not a claim about LLM performance. |
| **Oracle** | Locked runner around the original package. Decides expected behavior by executing the real original package in an isolated child process; never modified by agents. |
| **Baseline** | Repository test run captured before any change (twice for stability), with per-test results and package graph. Also the reference for regression comparison (G4). |
| **Eligibility** | Deterministic policy analysis of a direct dependency: ecosystem, used exports surface, static access, purity, baseline coverage, removal value. Result is `ELIGIBLE` or `REFUSED` with reason codes. |
| **Refusal reason codes** | `R_UNSUPPORTED_ECOSYSTEM`, `R_UNSUPPORTED_PACKAGE`, `R_UNSUPPORTED_RUNTIME`, `R_NOT_USED`, `R_DYNAMIC_ACCESS`, `R_SURFACE_TOO_LARGE`, `R_POLICY_DENIED`, `R_SIDE_EFFECT`, `R_NONDETERMINISTIC`, `R_NO_BASELINE_TESTS`, `R_LIKELY_TOO_LARGE`, `R_NO_VALUE`. |
| **Watch** | Phase that runs the app's tests with the target package wrapped in a recording proxy, capturing how the app actually uses it. |
| **Behavioral contract** | Frozen spec produced by Watch: used symbols, signatures, import styles, public cases/examples, purity constraints, hashes. Sealed before Build. |
| **Public corpus** | Cases visible to Builder/Breaker: captured calls + deterministic generated/edge cases. |
| **Held-out corpus** | Sealed cases generated from the contract, never shown to agents or written to prompts/events; run only by the Gate to estimate generalization. |
| **Differential check** | One oracle comparison: run original and candidate on the same input, compare canonical outcomes. Captured, Breaker, regression, held-out and edge categories make up the corpus (540 checks in the fixture). |
| **Canonical outcome** | Normalized result of a call: ok/throws, value kind/value (`number` with `-0`/`NaN` handling, `string`, `boolean`, `undefined`, `null`, arrays/objects, Map/Set, errors), async/timeout, input mutation. Serialized with `Canon`. |
| **Counterexample** | A minimized input where the original package and the candidate disagree, with expected vs actual outcomes, origin, round, evidence links and status (`OPEN`/`FIXED`). Example: CX-001 at `target("1y")`. |
| **Shrink** | Deterministic minimization of a counterexample input while preserving the mismatch, producing an `inputExpr` and shrink steps. |
| **Regression case** | A counterexample that was fixed; kept permanently in the corpus so the fix cannot regress. |
| **Repair round** | One Builder invocation to fix open counterexamples. The fixture needed 1 repair round over 2 Breaker rounds. |
| **Breaker round** | One Breaker batch proposal + evaluation. The fixture evaluated 2 Breaker rounds (303 breaker inputs total). |
| **Budget** | Hard stop (wall clock, repair/Breaker rounds, Breaker inputs per round/total, cost cap, candidate files/LOC). Hitting a budget with open work ends `UNPROVEN`, no PR. |
| **Gate** | Deterministic checks G0–G11 that compute PASS/FAIL from evidence and metrics. No model judgment. |
| **G0–G11** | G0 baseline integrity · G1 surface completeness · G2 differential corpus · G3 purity & constraints · G4 repository test regression · G5 diff whitelist · G6 typecheck & build · G7 verifier calibration (mutation) · G8 clean-room similarity · G9 value & metrics · G10 evidence integrity · G11 secret/leak scan. |
| **Diff whitelist** | Allowed change paths: candidate shim, mechanical import rewrites, manifest/lockfile, generated behavioral tests, proof artifact. Existing tests and unrelated files are rejected. |
| **Mutation calibration** | G7: generate compiled mutants of the replacement, run the verification corpus against each, count killed/total mutants. Score is conservative; threshold 0.80. Fixture: 0.975 = 39/40 over 422 cases; survivor M-38 is suspected equivalent but still counted. |
| **Clean-room similarity** | G8: 5-gram similarity between candidate and original package source; threshold < 0.20. Fixture: 0.1593. A heuristic, not a legal determination. |
| **Known gaps** | Behaviors deliberately left behind, declared by the Builder, shown on the approval panel and in the proof. Empty in the fixture ("None reported"). |
| **Evidence ledger** | Append-only per-trial list of records (`E-0001`…): trial opened, baseline, eligibility decision, contract frozen, candidate created, Breaker batch, counterexample found/fixed, Gate checks/result, proof signed, approval, PR. Each record hash = `sha256(prevHash + canonicalJson(record without hash))`, starting from `genesis`. |
| **Proof bundle** | Signed JSON (`pf_…`) summarizing schema version, trial ID, outcome, repo/target/runtime, contract hash, corpora hashes, candidate file hashes, agents, loop stats, bound Gate report, known gaps, counterexamples, evidence anchor (`headHash`, `count`), replay command and creation time. |
| **Signature** | Ed25519 signature over `canonicalJson(proof without signature)` using the store's instance key; public key travels in the proof. |
| **Ledger anchor** | `{headHash, count}` recorded in the proof at signing. Verification checks the ledger prefix of length `count` ends at `headHash`; later records extend the chain. |
| **Replay** | Deterministic re-execution from a bundle: integrity checks, restore original package, compile candidate, differential oracle, similarity, mutation calibration, repository tests, apply changes, after tests, typecheck, whitelist, Gate recomputation. No keys, no models; drift fails. |
| **Bundle-only replay** | Replay without a repository checkout; repository-level checks are reported skipped, never counted as passed. |
| **Planted-bug calibration** | Test of the verifier: mutate the replacement after the trial and confirm the corpus catches the mutant and the shrinker reports a minimal counterexample. Used in E2 and judge-check. |
| **Tamper suite** | Tests that mutant/edited proofs, gate reports, ledgers, candidates, artifacts, contracts and diffs fail verification with the right violated check. |
| **SHIPPED** | Gate PASS + human approval recorded; either a GitHub PR was opened (`provider: github`) or a local reviewable patch was prepared (`provider: local`). Nothing auto-merged. |
| **UNPROVEN** | Insufficient evidence (open differences, weak verifier, budget exhausted). No PR. A first-class honest outcome. |
| **REFUSED** | Not eligible. No candidate built; no PR. A neutral policy outcome with reason codes. |
| **AWAITING_APPROVAL** | Pause between Gate PASS/proof signing and human action. No branch, PR or patch exists yet (the change plan may be prepared for review). |
| **Judge check** | `npm run judge-check` — offline path running unit tests, bundle verification, full replay, planted-bug calibration, tamper/refusal checks and claims check; writes `judge-report.json`. |
| **Claims check** | `npm run claims-check` / `scripts/claims-check.ts` — verifies each claim in `evals/claims.json` (artifact value + required doc text) so documentation cannot drift from committed artifacts. |
| **Clean-copy check** | `npm run clean-copy-check` — copies the tree (excluding node_modules/.cutloose/.next/.git), runs `npm ci`, demo install, tests, judge-check and dashboard build; writes `evals/results/e10-clean-clone.json`. |
