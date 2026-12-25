# Judge Q&A — anticipated questions and direct answers

Short, evidence-backed answers to the questions a technical judge is likely to ask. Every number points at a committed artifact or evaluation result.

## 1. "Is this just an LLM writing a replacement?"

No. Agents only *propose*: the Builder writes candidate files as schema-validated JSON; the Breaker proposes adversarial inputs. They cannot set a verdict, edit tests, touch the oracle, or bypass a check. Truth is decided by executing the real original package and the candidate in isolated child processes (differential oracle), then by twelve deterministic Gate checks and offline replay. The Builder never sees the original package source or the held-out corpus. Prompt-injected or malformed model output fails closed (E8 F3).

## 2. "Is the committed fixture a real trial, or staged?"

It is a real trial with one disclosed stand-in. The **scripted provider** (`scripts/lib/scripted-provider.ts`) deterministically plays Builder and Breaker for `ms@2.1.3`: it writes a shim that initially uses a 365-day year, and the deterministic Breaker corpus catches `target("1y")` (CX-001); it then repairs to 365.25 in candidate v2. Everything else — baseline tests, Watch recording, frozen contract, oracle execution, corpus generation, shrinking, Gate G0–G11, in-house mutation calibration, clean-room similarity, repository tests, typecheck, whitelist, ledger, Ed25519 signature, approval, local patch, and full replay — runs for real against the installed `ms@2.1.3` and `examples/demo-repo`. The disclosure appears in README, SUBMISSION, NOTICE, every fixture's `fixture.json`, and in the UI. No LLM API key was available in the build environment, so we do not claim a live LLM trial; the provider abstraction supports OpenAI-compatible, Anthropic, Groq and Ollama endpoints.

## 3. "Why remove dependencies instead of updating them like Dependabot/Renovate?"

Updaters keep the dependency and reduce version risk. Cutloose asks whether the dependency is needed at all and removes the supply-chain surface: one fewer package, fewer transitive packages, fewer install scripts, smaller install. The demo removes `ms@2.1.3` from `pulse-deploy`: install delta −6,721 bytes, 54 LOC replacement in one file, 0 transitive packages and 0 install scripts for this target (the metrics report those deltas honestly rather than inflating them). For packages actually used by an app, "it's only 50 lines" is not a safe argument — that is exactly why verification, not code generation, is the product.

## 4. "How do you know the replacement behaves the same?"

We don't claim mathematical equivalence; we claim **the replacement agreed with the original on every executed check**, and we make the strength of that evidence measurable:

- **540 differential checks, 0 mismatches** across captured calls (72 public cases from Watch), Breaker inputs, regression cases, deterministic generated cases and a sealed held-out corpus. Each check executes the original package and the candidate in separate child processes and compares canonical outcomes (return shape, values, special numbers, errors, async/timers, input mutation).
- **Held-out corpus** is generated from the contract and withheld from Builder/Breaker prompts, events and trace during the trial, so passing it is not training on the test.
- **Mutation calibration**: we mutate the candidate, compile the mutants, and run the corpus — 0.975 = 39/40 mutants killed over 422 cases (threshold 0.80). A weak corpus would score lower.
- **Repository regression**: the app's suite goes 70 → 143 tests with 0 failures; 73 permanent behavioral tests are generated and added; existing tests are byte-for-byte unchanged (Gate G4/G5).
- **Clean-room similarity** 0.1593 (< 0.20) against the original source flags copy-paste.

The UI calls out the residual limits: behavior nobody exercised can still differ. Surviving the Breaker is strong evidence, not proof.

## 5. "How does the verifier avoid being gamed by the agents?"

- **Locked oracle.** The original package is executed to produce expected outcomes; the model never supplies expected values.
- **Arm's-length corpus.** Held-out inputs are sealed. Public cases are derived from runtime observation, not from code reading. E1 (ablation) shows the public captured corpus alone killed 15/16 mutants while the full Gate corpus killed 16/16 — one mutant is caught only by Breaker/held-out coverage. That is evidence the full arm adds real verification value.
- **Gate recomputation.** Replay R13 recomputes G0–G11 from re-executed evidence and compares every verdict and metric with the recorded Gate and the proof's bound Gate; any divergence fails (e.g. this caught a real PATH bug during the build, which we fixed in engine and replay).
- **Tamper suite.** Nine attacks (E5 / judge-check T1–T9) — altered proof fields, signature, Gate report, ledger payload, ledger truncation, candidate file, contract, artifact hash and whitelist/diff — are all rejected with the violated check identified (9/9).
- **Planted-bug calibration.** E2 applies a known mutant (`*` → `/`) after the trial; the recorded corpus detects it in 232/540 cases and reports a shrunk counterexample. This calibrates the detector, not the product.
- **Poisoned candidates.** E4 feeds eight deliberately defective candidates to the verification pipeline and detects 8/8.

## 6. "What stops a bad replacement from shipping if the LLM fails, hangs, or lies?"

Deterministic fail-closed behavior, tested in E8 (`evals/results/e8-fault-injection.json`): F1 provider hang, F2 provider crash, F3 invalid JSON, F4 budget exhaustion, F5 cancellation, F6 missing Gate evidence — 6/6 end without a PR (FAILED/UNPROVEN/CANCELLED). Budgets are enforced before rounds/batches; output is schema-validated; a non-converging trial ends UNPROVEN. And Gate PASS still only reaches AWAITING_APPROVAL: a human must approve.

## 7. "Is it safe to run untrusted packages and generated code?"

We describe this honestly as layered mitigation, not a VM:

- Child processes only, with a temp workspace copy as CWD and a sanitized environment (no developer/provider/GitHub secrets).
- Node permission flags, purity guards (network/fs/env/process/timers/dynamic code forbidden in candidate shims), a network-blocking preload for oracle/test runners, timeouts, output caps, and process-tree kill (Windows `taskkill /T /F`; POSIX process groups).
- Static scan (G3) refuses side-effect imports or calls in candidate source; manifest/path checks restrict writes to whitelisted paths; G11 scans for secrets/leaks.
- Policy requires purity for eligibility in the first place, so packages like `vitest` are refused before execution (REFUSED, R_SIDE_EFFECT).
- Optional `CUTLOOSE_SANDBOX=docker` adds a container layer (`--network none`, read-only mounts, capability drop), but it is not required and was not used for the fixtures. For hostile targets, run the tool inside a VM/container. The dashboard is a local developer tool with no auth; don't expose it to untrusted networks. Both points are in `docs/security.md` and `/guide`.

## 8. "How is the proof verified, and could someone forge it?"

A proof is canonical JSON signed with Ed25519; the public key is included. It binds the contract hash, public/held-out corpus hashes, candidate file hashes, counterexample list, Gate report (canonical JSON) and an anchor `{headHash, count}` into the evidence ledger (`sha256(prevHash + canonicalJson(record))`, genesis). `verify-proof` checks signature, hash chain, anchored prefix, artifact hashes, contract/corpus/candidate hashes, Gate binding and outcome binding offline. Approval/shipping records extend the chain after the anchor without invalidating it.

Forgery limits, stated plainly: there is no PKI/attestation service — the trust root is the public key distribution and the local store (`<store>/.instance-key.json`). Someone who controls the signing key could sign a false statement. That is why replay exists: R1–R13 re-execute the work from artifacts and fail on drift, independent of signatures. And verification checks the receipt; it does not prove the signer's honesty without re-execution. Tamper tests show post-hoc edits are caught; replay tests show re-executed results must match.

## 9. "Why is the fixture's shipping provider 'local' instead of a GitHub PR?"

No GitHub token existed in the build environment, and we do not fabricate a PR. The local path writes `changes.json`, `changes.patch`, `pr-plan.json` and `pr-body.md` into the bundle and marks the trial SHIPPED after human approval — a reviewable patch, no push. The GitHub path (branch + commit + PR via REST on a fresh branch, never merge) is implemented in `packages/engine/src/ship.ts` behind token configuration; we explicitly do not claim it is demonstrated in the committed artifacts. This is disclosed in README, SUBMISSION, limits and the UI.

## 10. "Why 12/12 Gate checks — isn't that checklist theater?"

Each check is deterministic and has a failure path tested by evals: baseline integrity (G0/E6 contamination), surface completeness (G1), differential mismatch count (G2/E4), purity/constraints (G3), repository test regression (G4/E6, includes pre-existing failures and status changes), diff whitelist (G5/T9), typecheck/build (G6), verifier calibration (G7/E2), clean-room similarity (G8), value/metrics (G9), evidence chain (G10/T4–T5), secret/leak scan (G11). A failure blocks the PR. Removing any check weakens a specific demonstrated attack, not just a checklist item.

## 11. "What are the biggest weaknesses?"

1. **Scope**: one direct npm package version per trial; pure deterministic utilities only; target package size/surface caps. Not a general refactoring engine.
2. **Evidence is bounded** by the corpus; mutation calibration and similarity are heuristics; non-strict error-message matching is declared as known gaps; held-out corpus is contract-derived, not a proof of all inputs.
3. **LLM path not demonstrated live** in committed artifacts; provider abstraction is implemented, the loop is provider-agnostic, but live model trials depend on a model and were not run here (no key). We label this everywhere rather than hiding it.
4. **Sandbox** is child-process + Node permissions/purity guards, not a hardened VM; optional Docker layer exists.
5. **Single-user local dashboard**, no auth/queue/multi-tenant scaling; GitHub PR path untested against live GitHub in this environment.
6. **One fixture target** (`ms@2.1.3`): no broad benchmark across many packages yet; we report success on this calibration target and honest refusals (`vitest`, `@types/node`, `typescript`, `@types/ms`) rather than aggregate claims.

## 12. "How does it scale to a real repo / many repos?"

Architecturally: analyzer + policy are generic over npm repos; providers are pluggable; the store is file-based per workspace; budgets bound each trial; the CLI runs anywhere Node runs; the dashboard reads any store/repo view. The next steps are a queue/worker pool, more ecosystems (each with its own runner/analyzer), stronger sandbox isolation, org policy/signing, and a real benchmark across repositories and providers reporting SHIPPED/UNPROVEN/REFUSED rates honestly. We deliberately don't claim those exist today.

## 13. "Why build a custom dashboard and custom CSS instead of Tailwind/shadcn?"

The dashboard is a local-first Next.js App Router app with a small custom token-based CSS design system (Obsidian dark default / Paper light). It reads files directly on the server and spawns validated CLI scripts for live actions, so the core engine stays the single implementation of truth (no duplicated rules in UI code). Avoiding a UI framework kept the build lean and the diff auditable, and every panel had to show real artifact data — no mock numbers. The cost is fewer ready-made components; the benefit is full control over the honest-outcome UX.

## 14. "What is genuinely novel here?"

The combination: **proof-carrying autonomous code change**. Adversarial Builder/Breaker agents whose only job is to find or repair differences; a locked oracle and deterministic Gate that decide truth; counterexample shrinking into permanent tests; held-out verification and in-house mutation calibration to measure the verifier itself; a hash-chained evidence ledger and Ed25519 proof bundle; and offline replay that re-executes everything and fails on drift. Most "AI coding" tools optimize the diff; Cutloose optimizes the *evidence that the diff is safe to delete code with*, and stops for a human.

## 15. "What was built during the hackathon, and what is third-party?"

All Cutloose code (packages, CLI, dashboard, fixtures, evals, scripts, docs) was built during the submission window for this hackathon. Third-party runtime/dev components are listed in `NOTICE.md` (Next.js/React, lucide-react, TypeScript, zod, yaml, fast-check, commander, Vitest, tsx, esbuild). `examples/demo-repo` is a small staged app that depends on real packages from npm; `ms@2.1.3` is the real removal target; `vitest@4.1.12` is a real package refused by policy. The scripted provider and the staged calibration elements (CX-001's 365-day defect, E2's M-01 mutant, E4's poisoned candidates, baseline-contamination scenarios) are disclosed in NOTICE and the fixture README. No code was copied from another project, and no benchmark or user numbers were fabricated.

## 16. "Can I verify your numbers right now, offline?"

Yes:

```bash
npm ci
npm run prepare:demo
npm test                          # 85 unit tests
npm run judge-check               # tests, proofs, full replay, planted bug, tamper, claims
npm run claims-check              # 21/21 claims re-read from artifacts
npm run eval                      # E1–E11 → evals/results/summary.md
```

`npm run judge-check` writes `judge-report.json` and exits non-zero on any mismatch. `npm run eval` marks E10 (clean copy) pending/attention unless `npm run clean-copy-check` has actually succeeded and written its artifact — pending is never reported as passed.

## 17. "What was the hardest bug during the build?"

Replay initially failed typecheck in R11 with `executable not found: tsc` when the CLI/replay was launched outside npm scripts, because the temp workspace's `node_modules/.bin` wasn't on PATH; then G6 diverged (recorded PASS, recomputed FAIL). The fix was to prepend the workspace's `node_modules/.bin` using `path.delimiter` in both `packages/engine/src/trial.ts` and `packages/replay/src/recompute.ts`. Full replay then passed 24/24 checks. It is a good example of R13 drift detection doing its job. We also fixed an eval merge bug that duplicated E1–E9 rows when `--only` merged prior results.

## 18. "Where would this fail in production?"

- A repo with no/failing baseline tests: refused (`R_NO_BASELINE_TESTS`) or fails Gate; no PR.
- A dynamic or impure package (fs/network/env/time/randomness): refused; we don't attempt unverifiable behavior.
- A huge API surface or framework: refused or budget-exhausted → UNPROVEN.
- A seed-dependent test suite: baseline instability is detected/refused or ends UNPROVEN (E6 covers contamination).
- A model that never converges: budgets exhaust → UNPROVEN, no PR; cost is capped.
- A hostile package sandbox-escape attempt: child-process isolation is not a VM; use host isolation for hostile packages (documented).
- Merging: never automatic; a human can always decline or request changes, and the dashboard supports feedback notes without altering proofs.

## 19. "How do refusals work, and why show them at all?"

Refusal is a first-class, neutral outcome: deterministic policy rules produce explicit reason codes (`R_SIDE_EFFECT`, `R_NOT_USED`, `R_LIKELY_TOO_LARGE`, `R_DYNAMIC_ACCESS`, `R_SURFACE_TOO_LARGE`, `R_NONDETERMINISTIC`, `R_NO_BASELINE_TESTS`, `R_NO_VALUE`, `R_POLICY_DENIED`, `R_UNSUPPORTED_*`). In the demo `vitest@4.1.12` ends REFUSED with `R_SIDE_EFFECT` and `R_LIKELY_TOO_LARGE`; `@types/node` and `typescript` are `R_NOT_USED`; `@types/ms` has no removal value. The refusal fixture has no candidate and no PR artifacts, and verification of it passes. E7 independently checks 12/12 refusal rules and zero false ships. Showing refusals is how we demonstrate the system doesn't just do "something" for every input.

## 20. "What's the one thing to remember?"

**Keep the behavior. Cut the dependency.** Every passing trial is proof-carrying, replayable, tamper-evident evidence — and a human decides.
