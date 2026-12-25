# Limits

Cutloose produces **strong evidence, not mathematical proof**. Surviving the Breaker means the replacement agreed with the original package on every check that was executed. Behavior nobody exercised can still differ. This page lists the concrete limits of the current implementation; the dashboard and proof viewer link to it.

## 1. Scope of the MVP

- **npm + JavaScript/TypeScript only.** The analyzer reads `package.json`, lockfiles (npm/yarn/pnpm heuristics) and TS/JS sources. Python, Rust, Go and other ecosystems are not supported.
- **One direct dependency per trial, version-pinned.** Cutloose targets small utility packages. Framework-sized packages, native addons, binary payloads and packages without analyzable entries are refused (`R_UNSUPPORTED_PACKAGE`, `R_LIKELY_TOO_LARGE`).
- **Pure, deterministic packages only.** Source inspection refuses packages that call network, filesystem, process, environment or timers (`R_SIDE_EFFECT`), or depend on randomness/time/environment (`R_NONDETERMINISTIC`), because behavior could not be compared deterministically.
- **Baseline tests are required** (`R_NO_BASELINE_TESTS`). Watch needs the app's tests to witness usage; without tests there is no behavioral contract.
- **No malware detection.** Cutloose does not claim to detect malicious packages. Risk signals only prioritize candidates; the product claim is *verified removal of third-party code*. The Gate runs a secret/leak scan (G11) over candidate and artifacts, which is not an anti-malware system.

## 2. Verification is bounded and corpus-dependent

- **Executed checks are a sample.** Captured calls come from the app's test execution; generated and Breaker cases come from deterministic generators and provider-proposed inputs; the held-out corpus is generated from the contract. Together they are strong evidence, not a proof of equivalence for all inputs.
- **Mutation calibration is a heuristic.** G7 generates compiled mutants and measures how many the corpus kills. A high score means the corpus is relatively strong against those mutants; it does not prove absence of untested behavior. The score is conservative (killed / total); suspected equivalent survivors reduce the score (in the committed fixture M-38 leaves 39/40 = 0.975).
- **Similarity is a heuristic.** Clean-room similarity uses 5-gram comparison against the original package source to flag copy-paste. It is a review aid, not a legal determination.
- **Error-message policy.** With `strictErrorMessages: false` (the demo policy), error message text differences are recorded as *known gaps* while error name/class/code/structure must match. Set it to `true` to require exact messages.
- **Input mutation** is part of outcome comparison; candidates that mutate arguments in ways the original does not are mismatches. Serialization covers NaN, -0, Infinity, BigInt, sparse arrays, Map/Set, getters/errors, async/timers, but exotic host objects (WeakMap internals, symbols with side effects, proxies with custom traps) may compare coarsely or land in declared gaps.
- **Behavior outside the contract** (e.g., new usage patterns added by future code, environment-specific paths) is not verified. That is why every PR lists "behaviors deliberately left behind" and requires human review.

## 3. The committed fixture and the scripted provider

- **Not an LLM.** The committed fixture (`evals/fixtures/trial-ms`) and live trials started from the dashboard's demo mode on the demo repository use a deterministic scripted provider (`scripts/lib/scripted-provider.ts`). The scripted Builder writes an `ms`-compatible shim with a deliberate 365-day-year defect (`const YEAR = 365 * DAY`) and repairs it to 365.25 when shown the open counterexample; the scripted Breaker submits a fixed deterministic list of unit spellings, boundaries and rounding thresholds. This is disclosed in README, SUBMISSION, NOTICE and the UI.
- **Everything else is real** — baseline tests, Watch, contract, oracle, differential corpus, shrinking, Gate, in-house mutation calibration, similarity, repository regression tests, typecheck, diff whitelist, secret scan, ledger, Ed25519 signature, approval, local patch and replay run for real against the installed `ms@2.1.3` and the demo repository.
- **Scripted provider capability is limited to `ms@2.1.3`.** Other packages on the demo repository require a real LLM provider; the wizard disables them with an explanation and the API rejects them.
- **No live LLM trial is claimed.** No model API key was available in the build environment. The provider abstraction supports OpenAI-compatible, Anthropic, Groq and Ollama; live LLM results depend on the chosen model and are not guaranteed to converge. A non-converging trial ends `UNPROVEN` with no PR.

## 4. Human approval, GitHub, and shipping

- **Human approval is mandatory and locked on.** There is no configuration to bypass it. Admin/CLI approval requires an explicit confirmation flag (`--yes`) or interactive prompt; the dashboard confirmation dialog defaults focus to "Not yet".
- **No auto-merge exists.** Cutloose never merges a pull request, never force-pushes, and never resolves human review comments.
- **GitHub PR path requires a token and remote.** When `GITHUB_TOKEN`/`GH_TOKEN` is present and the repo has a GitHub remote, approval creates a branch and opens a pull request through the GitHub REST API. The committed fixture was generated **without** a token, so it exercises the local patch path (`provider: local`); the GitHub PR path is implemented but not demonstrated in the committed artifacts.
- **Local patch path** writes `changes.json`, `changes.patch`, `pr-plan.json`, `pr-body.md` into the trial bundle and marks the trial `SHIPPED` (awaiting human review). It does not push or modify the repository's working tree.
- **Permanent tests** are added as part of the change set and run during the Gate; whether they stay in the PR depends on `shipping.addPermanentTests` (default true).

## 5. Replay and verification limits

- **Full replay needs dependencies installed.** R7–R11 copy the repository to a temp workspace and run baseline tests, patched tests, typecheck/build and whitelist checks. Without installed demo dependencies (or a checkout), replay runs in `bundle-replay` mode and explicitly reports repository-level checks as **skipped, never counted as passed**. `--require-full` fails instead of skipping.
- **Typecheck/binary resolution** prepends the workspace's `node_modules/.bin` to PATH; if the repository relies on globally installed tools that are absent, replay reports the failure and marks the proof invalid rather than ignoring it.
- **Deployment environments** that cannot spawn child processes or access the repository checkout can still list fixtures but cannot start live trials or run full replay; the UI shows explicit errors/skips.
- **The dashboard's local integrity strip** runs Node `crypto` checks (canonical JSON, SHA-256, Ed25519, hashes, bindings) but does **not** itself re-execute the deterministic checks until you press "Run offline replay". The strip never claims "Replay passed" without a run.
- **Bundle-only replay** skips tests/typecheck/whitelist/Gate recomputation; it still verifies hashes, signature, anchor and re-executes differential/similarity/mutation checks from artifacts.

## 6. Dashboard / product limits

- **Local-first, single-tenant, no auth.** The dashboard reads local files and exposes API routes that can spawn local processes. Do not expose it to untrusted networks. There is no account system, org billing, or hosted sandbox fleet.
- **Connected repository paths come from the local store.** Starting a trial requires a repo already registered by `cutloose init`/the connect form; the API does not accept arbitrary paths.
- **Live trial lifecycle** runs inside a spawned local process. Restarting the dashboard/process kills in-flight trials (the trial record keeps its last persisted state; it will not silently be marked SHIPPED). Cancelling writes a marker checked between phases/rounds; a subprocess already executing may finish its current step before cancellation takes effect.
- **SSE is polled from `events.jsonl`** (~400 ms), not a message broker; it is designed for local single-user use.
- **Only ms@2.1.3 has an offline scripted solver.** Other eligible candidates (e.g., classnames) need a configured LLM provider.
- **Windows-first development.** Paths, `.cmd` shims and file locking were tested on Windows 10/11 and Node 25.7; Unix paths are handled with `path.delimiter`/`resolve` and should work, but the committed fixtures' recorded repo path is a Windows path (the dashboard falls back to `examples/demo-repo` when needed).

## 7. Evaluation limits

- E1–E9, E11 run against the committed fixture artifacts and deterministic mutants/poisoned candidates. They measure the system's behavior on this target and these synthetic defects; they are not a benchmark across many packages or repositories.
- E10 (clean-copy) verifies the repository installs and passes tests/judge-check/build from a fresh copy; it depends on npm registry availability for `npm ci` / demo install. Its result is stored in `evals/results/e10-clean-clone.json` and is reported as failed (not passed) if any step fails.
- Evaluation results do not compare Cutloose to other tools; no unverified marketing claims are made.
- The demo repository has 70 baseline tests; numbers like 540 differential checks, 70 → 143 tests, 0.975 mutation score and 0.1593 similarity apply to this fixture and are not universal.

## 8. What would change these limits

- More ecosystems and package shapes (with ecosystem-specific analyzers and runners).
- Larger benchmark corpus across real repositories and multiple providers, reporting success/refusal/unproven rates honestly.
- Stronger sandboxing (microVM/gVisor or hardened containers) for hostile packages; the current child-process sandbox with Node permission flags is a pragmatic local compromise.
- Signed attestations, org policy and audit dashboards, hosted multi-user auth, and queue/worker scaling.
- A formal characterization of the comparison semantics and corpus coverage beyond the current mutation/similarity heuristics.

## 9. Bottom line

We say it in the UI and we repeat it here: **Survived the Breaker. That's strong evidence, not proof of identical behavior.** Cutloose's value is that it makes that evidence explicit, bounded, tamper-evident and re-executable — and refuses or stops rather than guessing when the evidence is insufficient.
