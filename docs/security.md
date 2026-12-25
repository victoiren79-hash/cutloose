# Security model

Cutloose executes untrusted code (the original npm package, candidate replacements, generated mutants, tests) and makes a security claim about the change it prepares. This document describes the threat model, the controls actually implemented, and what is out of scope.

## 1. Assets and adversaries

**Assets:** the developer's machine and repository; secrets in the environment (API keys, GitHub tokens, canary values); the integrity of trial evidence and proofs; the target repository's tests and unrelated files; the human approval decision.

**Adversaries / hazards:**
- A malicious or compromised npm package (the removal target) or a candidate shim that tries to read env/files, reach the network, spawn processes, hang, or exfiltrate data.
- A misbehaving or prompt-injected model provider (Builder/Breaker) emitting dishonest code, fabricated results, or attempts to influence verification.
- Tampering with artifacts/proofs later (by a user, another process, or a bug).
- Accidental over-trust: a passing trial being merged without review.

## 2. Trust boundaries

1. **Agents never decide truth.** Builder/Breaker outputs are structured JSON validated by Zod; truth comes from the oracle and deterministic Gate/replay. There is no path for model output to set a verdict, modify tests, modify the oracle, or bypass a check.
2. **Untrusted code runs in child processes.** Oracle execution, test runs, candidate compile/run and mutation calibration happen in spawned child processes, never inside the orchestrator or dashboard server. `packages/sandbox` launches processes with:
   - a sanitized environment (`sanitizedEnv`: minimal PATH/PATHEXT/TZ/CI/HOME in a temp dir; no project or provider secrets forwarded),
   - Node permission flags (`--permission`, no fs writes outside allowed temp paths, no child processes) and a network-blocking preload for oracle/test runners,
   - purity guards that forbid network, fs, env, process, timers and dynamic code in candidate shims,
   - wall-clock timeouts, output caps, and process-tree kill (Windows `taskkill /T /F`, POSIX process-group kill on Unix),
   - CWD inside a temp workspace (`copyWorkspace`), never the original checkout.
3. **Secrets stay in the server environment.** `GITHUB_TOKEN`/`GH_TOKEN` and model provider keys are read from `process.env` only when needed (approval shipping, provider calls). They are never written to artifacts, prompts shown to agents, events, the dashboard, or logs. Settings shows only which environment variable names are set, never values. The demo fixtures were generated and verified without any keys.
4. **The human approves.** `approval.requireHuman` is forced true and `approval.autoMerge` is forced false by the policy schema; `AWAITING_APPROVAL` cannot ship without an explicit approval action (`--yes`/confirmation dialog). The confirmation dialog focuses "Not yet" by default. There is no auto-merge, no force-push, and no automatic resolution of review comments.

## 3. Controls by stage

| Stage | Control |
|---|---|
| Connect / init | Accepts only local directories with `package.json` + installed `node_modules`; writes `.cutloose.yml` only if absent; validates policy before running anything. Dashboard API resolves repo paths from the local store rather than accepting arbitrary user paths. |
| Eligibility | Analyzer refuses packages with side-effect or nondeterminism signals, dynamic access, oversized surfaces/packages, missing baseline tests, or no removal value. Refused packages never invoke a provider or build a candidate. |
| Watch/contract | Recording wrappers run in child processes with the sandbox env. Contract freezes used symbols/signatures/cases and hashes them. Held-out corpus is generated and sealed; it is excluded from prompts, events and trace output. |
| Build | Builder sees the contract, public cases/examples and open counterexamples — never the original source and never held-out inputs. Output is schema-validated JSON; files are applied by deterministic code with path checks (POSIX-relative, no `..`, allowed paths only). |
| Break/oracle | Original package and candidate run in separate child processes with timeouts, purity guards, frozen time/randomness hooks and network blocking. Canonical outcome comparison includes input-mutation detection. Hanging promises and process exits become structured outcomes (mismatch), not silent passes. |
| Repair loop | Counterexamples are minimized and stored; fixed counterexamples become permanent regression cases. Budgets are enforced before each round/input batch. Cancellation markers are checked between steps. |
| Gate | G3 static scan forbids network/fs/env/process/timers/dynamic code and enforces file/LOC caps. G5 whitelist rejects any changed path outside shim, mechanical import rewrites, manifest/lockfile, generated tests and proof artifact; existing tests are compared byte-for-byte. G6 runs typecheck/build. G7 mutation calibration tests verifier strength. G8 clean-room similarity flags copying. G10 recomputes the ledger chain. G11 scans candidate and artifacts for credentials, canary values and secret patterns. Any failure means no PR. |
| Proof | Proof bundle binds contract hash, public+held-out corpus hashes, candidate file hashes, Gate report (canonical JSON), counterexamples and the ledger head; signed with Ed25519 over canonical JSON. Public key included in the proof. |
| Approval & shipping | Approval is recorded in the ledger before any patch/PR. Local path writes artifacts only (no push). GitHub path commits only the whitelisted change set on a new branch and opens a PR via REST with the proof summary; requires a token in env. Never merges. |
| Replay/verify | Standalone and bundle verification check signature, hash chain, anchored ledger prefix, artifact/contract/corpus/candidate hashes, Gate binding, outcome binding and required files. Replay recomputes differential results, similarity, mutation calibration, repository tests, whitelist and Gate, failing on any drift. Skipped checks are never counted as passed. |
| Dashboard | Server components read local files only; client code never receives secrets; artifact downloads are restricted to safe filenames (`^[A-Za-z0-9._-]+$`) within a trial's artifact folder; API inputs are validated (limits ranges, target pattern, repo from store, feedback length). Independent integrity checks run in Node (`lib/crypto.ts`) and any mismatch is shown as a red alert. |

## 4. Tamper evidence and replay detection

- **Ledger:** `hash = sha256Ref(prevHash + canonicalJson(record without hash))`, `prevHash` genesis. Record IDs are sequential (`E-0001`…). Editing, reordering, inserting or deleting a record breaks the chain.
- **Proof anchor:** the proof stores `{headHash, count}` at signing time. Later approval/shipping records extend the chain. Verification requires `evidence[count-1].hash === headHash` and a valid prefix chain, so later legitimate records do not invalidate the anchor, while edits within the anchored prefix do.
- **Bound fields:** editing the Gate report, contract, corpora, candidate files or counterexamples changes a hash bound in the proof (or artifacts recorded in `trial.artifacts`), failing verification and/or Gate recomputation.
- **Tamper suite E5 / judge-check T1–T9** exercises: proof field tamper, proof signature tamper, gate-report tamper, evidence record tamper, ledger truncation, candidate file tamper, contract tamper, artifacts mismatch and whitelist/diff tamper; each must be rejected with the violated check identified. 9/9 pass.
- **Gate recomputation replay R13** catches subtle drift: even if hashes are internally consistent (e.g., an attacker regenerates a bundle), recomputed tests/metrics/Gate checks are compared to the recorded values and the proof's bound Gate; divergences fail replay.

## 5. Prompt injection and model-provider risks

- Provider output is untrusted text parsed into strict schemas; unknown keys or malformed JSON are rejected/retried and fail closed.
- Prompts delimit contract data and counterexamples; no secrets or held-out cases are included. Even if a model "tries" to instruct the system, it has no tools to execute anything: the orchestrator applies candidate files under whitelists and runs all checks itself.
- Provider error handling is bounded (retries, timeout, budget caps); failures end `FAILED`/`UNPROVEN` with no PR (E8 F3 invalid JSON, F1 hang, F2 crash).
- The scripted provider is deterministic and only used for the disclosed demo; it cannot be influenced by prompt content.

## 6. Network and data handling

- Offline judge path (`npm test`, `judge-check`, `verify-proof`, `replay`, evals E1–E11) makes **no network calls** and needs no keys.
- Live provider trials contact only the configured provider endpoint (OpenAI-compatible base URL, Anthropic, Groq, or Ollama on localhost).
- GitHub API is contacted only when approving a trial with a token configured.
- npm registry is contacted only when installing dependencies (workspace `npm ci`, `prepare:demo`, or the user's own install for a connected repo).
- The dashboard has no telemetry and uploads nothing. Trial records/artifacts stay under `.cutloose/` (or the configured store) and committed fixtures under `evals/fixtures/`.

## 7. Out of scope / residual risks

- **Local dashboard has no authentication or CSRF protection**; it binds to localhost in normal use and must not be exposed to untrusted networks. API routes can spawn processes (validated to the local store's repos, demo target restrictions, and bounded limits) — treat the dashboard as a local developer tool.
- **Child-process sandboxing is not a VM.** Node permission flags, purity guards, sanitized env, temp workspaces, timeouts and network-blocking preload raise the bar but are not a hardened container/microVM boundary against a determined native exploit. `runInDocker` exists as an optional additional layer (`CUTLOOSE_SANDBOX=docker`, `--network none`, read-only mounts, capability drop) but Docker is not required and was not used in the committed fixtures. Assume host-level isolation (container/devcontainer/VM) for hostile packages.
- **No malware detection.** G11 is a secret/leak scan, not a malware scanner; Cutloose's claim is verified removal of third-party code.
- **Original package snapshot:** replay restores the original package from `original-package.json` inside a temp workspace copy; the host's real repository and `node_modules` are not modified by replay.
- **Per-store signing key** lives in `<store>/.instance-key.json` (file permissions are OS-default). A proof's trust root is distribution of its public key or the store; there is no PKI/attestation service yet. The committed fixture's public key is inside the proof.
- **Signing key rotation/revocation** is not implemented; rotate by using a fresh store and re-running trials.
- **Feedback artifacts** written by the dashboard's "Request changes" action are plain JSON notes in the trial bundle; they do not alter the proof or the trial state.
- **Denial of service on a local machine:** budgets, timeouts and output caps bound trial work, but a connected huge repository can still consume disk/time before refusal. The API validates limit ranges (max rounds 1–10, breaker inputs 10–5,000, wall clock 30–7,200 s, cost 0–100 USD).

## 8. How to verify security claims yourself

- Read `packages/sandbox/src/index.ts`, `packages/gate/src/{static-scan,manifest,gate}.ts`, `packages/engine/src/{ledger,proof,ship}.ts`, `packages/replay/src/{verify,recompute}.ts`.
- Run `npm run judge-check`: tamper suite, refusal fixture, bundle verification, planted-bug calibration and claims check are all part of it.
- Inspect `evals/results/e5-tamper-suite.json` and `e8-fault-injection.json` for the exact attacks/scenarios exercised.
- Run `npx cutloose replay <trial> --offline` and `npx cutloose verify-proof proof.json --bundle <dir>` on a bundle you export yourself, then edit a byte and watch verification fail.
