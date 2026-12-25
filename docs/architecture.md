# Architecture

This document describes how Cutloose is actually built — the packages, the data flow, the formats, and the decisions behind them. It matches the code in `packages/`, `apps/`, `scripts/` and `evals/`.

## 1. Design goals

1. **Deterministic truth.** LLMs (or scripted stand-ins) propose; the oracle, Gate and replay decide. A verdict must be reproducible from artifacts alone.
2. **Fail closed.** Every path that cannot verify ends `UNPROVEN`, `REFUSED`, `FAILED` or `CANCELLED` — never `SHIPPED`.
3. **Tamper-evident.** Evidence is append-only and hash-chained; the proof binds contract, corpora, candidate, Gate and ledger head, and is Ed25519-signed.
4. **Offline-first.** Replay, verification, judge-check and evals need no network and no keys.
5. **Local-first.** A single process owns a local store; no hosted service, no telemetry.
6. **Honest UX.** `UNPROVEN` and `REFUSED` are first-class; the UI never claims a replay ran until it did.

## 2. Package map

| Package | Source | Key exports / files |
|---|---|---|
| `@cutloose/core` | `packages/core/src` | `types.ts` (Trial, ProofBundle, GateReport, ContractSpec, EvidenceRecord, CaseSpec, Outcome…), `canonical.ts` (`canonicalJson`, `compareOutcomes`, `outcomeDiffKey`), `errors.ts`, `ids.ts`, `hash.ts` |
| `@cutloose/policy` | `packages/policy/src` | `defaultPolicy`, `loadPolicy`, `parsePolicyYaml`, `policyToYaml`, `policySnapshot`; Zod schema rejects `approval.requireHuman: false` and `approval.autoMerge: true` |
| `@cutloose/analyzer` | `packages/analyzer/src` | `inspectRepo`, `connectAndScan`, `analyzeUsage`, eligibility rules (`eligibility.ts`), package-source scan, package-info AST helpers |
| `@cutloose/recorder` | `packages/recorder/src` | `detectRunner`, `runTests`, Watch wrappers/loader (`wrappers.ts`, `runtime.ts`), contract assembly, public/held-out corpus generation, runtime bundle at `packages/recorder/runtime/` |
| `@cutloose/oracle` | `packages/oracle/src` | `valuespec.ts` (runtime value AST, comparison/formatting), `cases.ts` (Zod schemas + validation), `runner-main.ts` (child process), `generators.ts` (deterministic + fast-check cases), `shrink.ts`, runtime bundles in `packages/oracle/runtime/` |
| `@cutloose/agents` | `packages/agents/src` | `provider.ts` (OpenAI-compatible/Anthropic/Ollama/injected), `prompts.ts`, `builder.ts`, `breaker.ts`, `similarity.ts` (5-gram clean-room), `mutation.ts` (in-house generated mutants) |
| `@cutloose/sandbox` | `packages/sandbox/src/index.ts` | `runProcess`, `runCommandLine`, `resolveExecutable`, `sanitizedEnv`, `runInDocker` (optional), permission flags, process-tree kill, output caps |
| `@cutloose/gate` | `packages/gate/src` | `evaluateGate` (G0–G11 in `gate.ts`), `static-scan.ts` (purity/forbidden APIs/leak scan), `manifest.ts` (whitelist), `mutation.ts` (mutation corpus/batches), `ship.ts` (patch/branch/GitHub helpers) |
| `@cutloose/engine` | `packages/engine/src` | `trial.ts` (orchestrator), `store.ts` (atomic local store), `ledger.ts` (hash chain), `proof.ts` (bundle + signing), `ship.ts` (approval + local patch/GitHub PR), `repo.ts` (connect/scan/rescan) |
| `@cutloose/replay` | `packages/replay/src` | `bundle.ts`, `verify.ts` (P1–P11, S1–S5), `recompute.ts` (R0–R13), `planted.ts` (calibration), `types.ts` |
| `apps/cli` | `apps/cli/src` | `main.ts` (commander program, all commands), `lib.ts` (exit codes, target/budget parsing, ANSI stripping) |
| `apps/web` | `apps/web/src` | App Router pages, API route handlers, client components, `lib/data.ts`, `lib/crypto.ts` (canonical JSON + sha256 + Ed25519 verification in Node), `lib/server.ts` (script spawning, req validation) |

## 3. Trial state machine and orchestrator

`packages/engine/src/trial.ts` runs one trial synchronously inside a process (the CLI, `scripts/demo-trial.ts`, or a worker), persisting after each step:

```
OPEN ─▶ BASELINE ─▶ ELIGIBILITY ─▶ WATCH ─▶ BUILD ─▶ BREAK ⇄ REPAIR ─▶ GATE ─▶ AWAITING_APPROVAL ─▶ SHIPPED
                                                              │            │
                                                              └─ budgets ──┴─▶ UNPROVEN / REFUSED / FAILED / CANCELLED
```

- **Phases** are recorded in `trial.phases[]` with `status` (`ok`, `refused`, `unproven`, `failed`, `cancelled`), timings and summary. Multiple `BREAK` entries represent rounds.
- **Budgets** (`trial.budgets` / `budgetsUsed`): `wallClockSec`, `maxBreakerRounds`, `maxRepairRounds`, `maxBreakerInputsPerRound`, `maxBreakerInputsTotal`, `maxCostUsd`, `maxCandidateFiles`, `maxCandidateLoc`. CLI/API overrides merge over the policy; every loop iteration checks budgets before doing work.
- **Events** (`events.jsonl`): `trial.opened`, `trial.state_changed`, `phase.started/completed`, `log`, `candidate.created`, `breaker.batch`, `counterexample.found/fixed`, `gate.check`, `gate.completed`, `trial.needs_approval`, `trial.shipped`, `trial.refused/unproven/failed/cancelled`, `evidence.appended`. Every event carries the trial ID; NDJSON `--json` output is these events plus a final `trial.result`. The dashboard streams them over SSE.
- **Evidence** (`evidence.jsonl`): append-only ledger records (see §7). Every important step appends one record referencing artifact hashes.
- **Provider failures** are caught: timeouts, crashes, invalid JSON retries, budget overruns and cancellation each map to a terminal non-shipping outcome (`FAILED`, `UNPROVEN`, `CANCELLED`). E8 exercises six such scenarios.

### Baseline
Copies the repository to a temp workspace (`copyWorkspace`), detects the runner and commands, runs the test suite **twice** (`CUTLOOSE_BASELINE_RUNS`, default 2) to check stability, records:
`baseline.json`: runner/commands, per-test snapshot (passed/failed/skipped/total, exit code), dependency graph totals, direct packages, install-script packages, manifest + lockfile size, file fingerprints. G0 checks re-run reproducibility.

### Eligibility
Analyzer builds the usage map from source files with the TypeScript compiler API and evaluates rules in order. A package is `ELIGIBLE` only if all blocking rules pass; otherwise `REFUSED` with reason codes stored in the candidate and ledger. Refusal happens **before** any provider call or candidate build; the trial ends immediately with a refusal proof (no candidate, no PR). See `docs/limits.md` / `/guide#eligibility` for the 12 codes.

### Watch
The recorder wraps the target package in a Node loader/wrapper during a test run (`CUTLOOSE_WATCH`), capturing call arguments/returns/errors into `watch-log.jsonl`. Captured calls are canonicalized into `public-cases.json`; deterministic generators add boundary cases; the contract (`contract.json`) contains:
version, trialId, repoCommit, target, runtime, runner, module system, usedSymbols (name/kind/callsiteCount/importStyles/observed), signatures (`minArgs/maxArgs/argTypes/returnKinds/throws/async`), importStyles, publicCases, publicExamples, `publicCorpusHash`, `heldoutCorpusHash`, `heldoutCaseCount`, seedsPolicyHash, purity, knownConstraints, knownGapsHints, dynamicAccess, sideEffectSignals, nondeterminismSignals, excludedCapturedCount, `contractHash` (sha256 over canonical body).
The held-out corpus (`heldout.json`) is generated from the same contract and sealed: it is excluded from prompts and events; only the Gate runs it.

### Build → Break ⇄ Repair
- Builder receives the contract, public examples and (on repair rounds) **open counterexamples**; returns `{shim:{entry,files[]}, rationale, knownGaps[]}` validated by Zod. Candidates are versioned (`candidate-v1.json`, `candidate.json`, …); candidate files are hashed.
- Breaker receives the contract and hypotheses; returns batches of `CaseSpec`s validated by the oracle case schema, bounded by `maxBreakerInputsPerRound` and remaining total.
- The oracle runner (`packages/oracle/runtime/oracle-runner.mjs`) executes original package and candidate in **separate child processes** with Node permission flags, purity guards (forbidden APIs), frozen clock/randomness hooks, network-blocking preload and timeouts. It returns canonical `Outcome`s per case; `compareOutcomes` applies strict/non-strict error-message rules.
- Mismatches are classified, assigned IDs (`CX-001`, …), shrunk by `shrink.ts` to a minimal reproducing input, recorded in `counterexamples.json` with expected/actual, diff summary, origin, round, evidence IDs. Fixed counterexamples become permanent regression cases (`regressionCases`) in the corpus. The loop continues while there are new mismatches and budget remains.
- The Breaker corpus cases and regression cases are stored in `corpus.json`; all expected outcomes are in `corpus-expected.json` / differential results in `differential.json`.

### Gate
Runs after the loop. It evaluates G0–G11 over recorded evidence and recomputes threshold metrics:
- **G0** baseline integrity (reproducible snapshot, 0 failures)
- **G1** surface completeness (every used export exists/callable)
- **G2** differential corpus (captured + Breaker + regression + held-out + edge/ deterministic: zero mismatches)
- **G3** purity & constraints (no forbidden APIs, caps respected, deterministic across repeat runs)
- **G4** repository test regression (patched workspace: old tests all pass, no new failures, new permanent tests added)
- **G5** diff whitelist (only allowed paths changed; existing tests byte-identical)
- **G6** typecheck & build (local bins resolved via `node_modules/.bin`)
- **G7** verifier calibration (mutation score ≥ threshold, conservative)
- **G8** clean-room similarity (< threshold)
- **G9** value & metrics (≥1 package removed; value deltas measured)
- **G10** evidence integrity (ledger chain valid; proof anchors head)
- **G11** secret/leak scan (candidate + artifacts)

Outputs `gate-report.json` (`verdict`, `checks[]` with status/message/metrics/details/evidenceIds, `metrics`, optional `mutationReport`, `failureCode`) and `mutation-report.json` (`totalMutants`, `killed`, `survived`, `score`, `threshold`, `survivors[]`, `casesUsed`). Mutation engine: generates compiled mutants from candidate source (operators: arithmetic, comparison, boolean, literal, return value, etc.), batches corpus cases, marks a mutant killed when any case mismatches; `score = killed / totalMutants`. Suspected-equivalent survivors are still counted (M-38 in the fixture).

### Proof & approval
If the Gate ran (PASS or FAIL, including refusal proof), the engine signs a proof bundle (`proof.json`) with the store's Ed25519 key and pauses at `AWAITING_APPROVAL` on PASS (or terminates UNPROVEN/REFUSED on FAIL). Approval (`approveTrial`) appends an approval record to the ledger, prepares the change set (`changes.json`, `changes.patch`, `pr-plan.json`, `pr-body.md`), records the PR/patch:
- **GitHub token present** (`GITHUB_TOKEN`/`GH_TOKEN`): creates a branch/commit and opens a pull request through the GitHub REST API (`ship.ts`), storing `pr.json` with URL/number (`provider: github`).
- **No token**: writes the local reviewable patch and PR body into artifacts and marks the trial `SHIPPED` with `provider: local` (this is what the committed fixture exercises).
Nothing is merged automatically in either path.

## 4. Canonical values, outcomes and hashing

`packages/core/src/canonical.ts` is shared by the engine, oracle, gate, replay and proof signing (and mirrored in `apps/web/src/lib/crypto.ts` for browser/server UI checks):

- `canonicalJson(value)` — deterministic JSON with sorted object keys, `undefined` omitted in objects/null in arrays, special number encodings (`"__NaN__"`, `"__Infinity__"`, `"__-Infinity__"`, `"__-0__"`), BigInt as `"<n>n"`. Records omit the `hash` field before hashing.
- `compareOutcomes(a, b, strictErrorMessages)` — compares canonical outcomes: value kinds (`number` with `-0`/`NaN` distinctions, `string`, `boolean`, `undefined`, `null`, arrays, objects, Map/Set, errors, promises/async, timeouts). Error comparison checks name/class/message/structure; message text differences are `messageOnly` mismatches that count as **matches** when `strictErrorMessages=false` (declared known gaps), and fail when true. Input mutation differences are mismatches.
- `outcomeDiffKey` produces the stable diff key used for deduplication and counterexample identity.
- Evidence record hash: `sha256Ref(prevHash + canonicalJson(recordWithoutHash))`; genesis `prevHash = "genesis"`. Record IDs `E-0001`, `E-0002`, …
- Proof signature: Ed25519 over `canonicalJson(proofWithoutSignature)`; public key is included in `signature.publicKey`; key is generated per store at `.instance-key.json`. Signature and hash helpers are in `packages/engine/src/proof.ts` and `packages/core/src/hash.ts`.

## 5. Store layout

Local store (`CUTLOOSE_STORE_DIR`, `--store`, or `<cwd>/.cutloose/store`):

```
<store>/
  .instance-key.json             Ed25519 key pair for proof signing
  repos.json                     connected repositories
  repos/<repoId>/scan.json       latest scan
  trials/<trialId>/
    trial.json                   Trial record (state, budgets, artifact hashes, phases, pr)
    events.jsonl                 NDJSON events (seq, trialId, type, timestamp, phase, message, data)
    evidence.jsonl               hash-chained ledger records
    artifacts/                   *.json, *.patch, *.md, *.jsonl (hashed in trial.artifacts)
  logs/<trialId>.log             stdout/stderr of dashboard-spawned trials
  tmp/                           temporary workspaces (init/test runs)
```

Writes are atomic (`store.ts` writes a temp file then renames with retries/fallback for Windows file locks). Artifacts are recorded in `trial.artifacts[name] = "sha256:…"`; the proof's `evidence` anchor is `{ headHash, count }` at signing time — later approval/shipping records extend the ledger and the verifier checks that the proof anchors a valid **prefix** (`evidence[n-1].hash === proof.evidence.headHash`).

Committed fixtures are exported bundles in the same layout plus `fixture.json` meta (`writeBundleToDir`), so replay/verification treats fixture and store trials identically (`loadBundleFromDir` vs `loadBundleFromStore`).

## 6. Replay and verification

`packages/replay`:

- **Bundle verification** (`verify.ts`): P1–P11 checks — schema/required artifacts, artifact hashes, ledger chain, proof anchor prefix, signature/standalone checks, contract hash, corpus hashes, candidate hashes, Gate binding, outcome binding (SHIPPED/AWAITING_APPROVAL ↔ proof outcome), counterexample closure. Refusal/unproven bundles have P6–P9 adapted (no candidate/counterexamples expected where appropriate). Missing or extra files fail.
- **Standalone proof verification** (S1–S5): canonical content hash, schema, signature, self-consistency of loop/gate/corpora.
- **Recompute** (`recompute.ts`): R0 hashes-only fast path for non-gate outcomes; R1 restore original package from `original-package.json`; R2 compile candidate files; R3 differential oracle replay with expected-drift distinction (original package restored from snapshot — expected results must match recorded corpus); R4 determinism (repeat); R5 similarity; R6 mutation calibration re-run (recompiles mutants, re-runs corpus; compares score/killed/total); R7 pristine workspace copy; R8 baseline tests; R9 apply recorded change set; R10 after tests; R11 typecheck/build (with local `.bin` on PATH); R12 whitelist + manifest recompute; R13 Gate G0–G11 recompute and drift compare vs recorded Gate/proof (any divergence fails).
- **Modes**: `full-replay` (repository + bundle), `bundle-replay` (bundle only; R7–R11 skipped and reported skipped), `hashes-only` (R0). Skipped checks are never counted as passed. Exit code 12 on failure.
- **Planted-bug calibration** (`planted.ts`): applies generated mutants from `mutation-report`/engine to the candidate, executes the recorded corpus, reports the first detected mutant, mismatch count, first counterexample and shrink result. E2 and judge-check use this.

## 7. Agents and provider abstraction

`packages/agents/src/provider.ts` resolves provider config from policy + environment:

- `CUTLOOSE_MODEL_API_KEY` / `CUTLOOSE_MODEL_BASE_URL` (OpenAI-compatible chat completions),
- `OPENAI_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`,
- `OLLAMA_BASE_URL`,
- or injected providers passed by tests/scripts.

Each call records model, prompt hash, token/cost, duration and attempt in `agent-stats.json` and `trial.evidence`/proof `agents`. The Builder/Breaker prompts include structured output instructions; JSON is parsed and schema-validated; invalid output is retried up to a bounded attempt count and otherwise fails closed (`FAILED`). No tool/file access is given to agents; code and cases are applied by deterministic code paths. Prompt/response text is not stored as chain-of-thought; traces show structured outputs/events only. The scripted provider (`scripts/lib/scripted-provider.ts`) implements the same `ModelProvider` interface for offline demos/fixtures.

## 8. CLI and dashboard

- **CLI** (`apps/cli/src/main.ts`): commands as documented in README; global options before or after subcommands (`optsWithGlobals`); `--json` emits NDJSON events for `trial`, JSON objects for other commands; human output colored only on TTY and not `NO_COLOR`. Exit codes: 0 ok, 1 error, 2 usage/config, 10 UNPROVEN, 11 REFUSED, 12 replay/verify mismatch, 13 cancelled.
- **Dashboard** (`apps/web`): Next.js App Router with `dynamic = "force-dynamic"`; `lib/data.ts` locates the repo root by walking up from `process.cwd()` and reads the local store (`CUTLOOSE_STORE_DIR` or `.cutloose/store`), falling back to committed fixtures (`evals/fixtures/*`) when a trial isn't in the store; `lib/crypto.ts` independently verifies ledger/chain/signature/artifact bindings on every trial view; `lib/server.ts` spawns `tsx` scripts (`scripts/demo-trial.ts` for the demo repo, `apps/cli/src/main.ts` for other repos and replay/approve/cancel) with validated arguments and captures JSON. API routes:
  - `GET/POST /api/trials` — list summaries / start trial (validates repo from local store, target format, limits; demo repo uses the scripted provider; other repos require provider env). Spawns process, waits for first event containing `trialId`, returns immediately; process keeps running and logs under `<store>/logs`.
  - `GET /api/trials/[id]` — light state/integrity snapshot.
  - `GET /api/trials/[id]/events` — SSE stream: tails `events.jsonl`, emits `{kind:"event"}`, `{kind:"state"}` on transitions, `{kind:"done"}` after terminal state is stable; closes on abort.
  - `POST /api/trials/[id]/approve` — CLI approve (store trials only, AWAITING_APPROVAL only).
  - `POST /api/trials/[id]/cancel` — CLI cancel (store trials only).
  - `POST /api/trials/[id]/feedback` — writes `feedback.json` into a live trial's artifacts.
  - `POST /api/trials/[id]/replay` — runs CLI replay (`--bundle` for fixtures, `--require-full` when full replay requested and demo deps exist, else `--bundle-only`); returns the JSON report.
  - `GET /api/trials/[id]/artifacts/[name]` — serves an artifact inline or as attachment with content-type.
  - `POST /api/repos` — runs `cutloose init` on a validated local repo path; `POST /api/repos/[id]/rescan` — runs scan; `GET /api/repos` — list.
  - Trails spawn with `CUTLOOSE_STORE_DIR` set to the same store the dashboard reads.
- The UI state is rendered on the server; client components handle interactivity (theme, command palette, wizard, candidates drawer, evidence drawer, diff viewer, code copy/highlight, replay runner, live SSE bridge, approval modals, rescan/connect forms). Design tokens and components live in `apps/web/src/app/globals.css`; the design follows CUTLOOSE.md §18.

## 9. Fixture generation and demo provider

`npm run fixtures` (`scripts/build-fixtures.ts`) deletes and regenerates `evals/fixtures/trial-ms` and `evals/fixtures/refusal-vitest` using `scriptedProviders()` from `scripts/lib/scripted-provider.ts`:
- ms trial: `runTrial` on examples/demo-repo with the scripted Builder/Breaker → ends `AWAITING_APPROVAL`; then `approveTrial` with GitHub env removed → local patch, `SHIPPED`; `writeBundleToDir` exports the bundle + `fixture.json`.
- vitest trial: real eligibility refusal (`REFUSED`, `R_SIDE_EFFECT`, `R_LIKELY_TOO_LARGE`), exported as a bundle.
Trial IDs, timestamps, signatures and metrics come from actual execution; re-running produces new IDs (claims point at committed fixtures, not regenerated ones). `scripts/demo-trial.ts` runs the same scripted providers for dashboard-started live trials and prints NDJSON events + `trial.result`, matching the CLI JSON contract.

## 10. Failure handling and error model

- `CutlooseError` carries a machine code (e.g., `CONFIG_INVALID`, `TARGET_NOT_FOUND`, `REPO_INVALID`, `USAGE`) and maps to CLI exit 2 for usage/config, else 1.
- Oracle child processes have wall-clock timeouts and output caps; timeouts become outcome `timeout` (a mismatch, never silently equal). Hanging promises/process exits produce structured failures (E8 F1/F2).
- Invalid provider JSON retries then fails closed (E8 F3).
- Budget exhaustion with open work → `UNPROVEN` (`BUDGET_EXHAUSTED`), no PR (E8 F4).
- Cancellation writes a cancel marker and terminal event; the orchestrator checks it between phases/rounds (E8 F5).
- Missing Gate evidence → Gate reports failure / `UNPROVEN` on replay (E8 F6, E5 tamper suite).
- Store writes retry atomic renames on transient Windows locks.

## 11. Rejected / deferred design choices

- **No Postgres/Redis/Docker/gVisor in the MVP.** Local single-tenant store and Node child-process sandboxing keep the submission runnable offline; the optional Docker runner exists in `packages/sandbox` but is not required.
- **No GitHub App.** GitHub PR creation is a direct REST call when a token is configured; approval and PR content are deterministic code.
- **No external mutation framework.** We generate and compile mutants in-house so mutation calibration works offline without Stryker.
- **No Tailwind/Radix.** A token-driven CSS system keeps the UI self-contained and matches the design spec exactly.
- **No hosted sandbox fleet.** Full replay copies the repository to a temp workspace; the dashboard must run on a machine with the repository checkout (and installed demo deps for full replay).
