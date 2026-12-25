# Cutloose — Devpost submission copy

**Title:** Cutloose — Autonomous Dependency Removal
**Tagline:** Keep the behavior. Cut the dependency.
**Elevator pitch (≤ 200 chars):** Cutloose removes risky npm dependencies and attacks its own replacement to prove your app still behaves the same — then opens a PR with the evidence for your approval.

**Links**

- Repository: this repository (the commit submitted on Devpost)
- Live dashboard (Vercel): https://cutloose-alpha.vercel.app — opens on a clean landing page with no demo data; the primary action explains how to run Cutloose on your machine, and a subtle **Open the demo** link shows the read-only committed fixtures with live integrity checks. Trials, repository scans, approvals and replay spawn real local processes, so they run on your machine via `npm run dev` (Quickstart in README); the hosted UI labels itself read-only and disables those actions. Alternate mirror: https://cutloose-s36b.zai-ai.site.
- Demo video: see the video URL on the Devpost submission page
- Architecture & setup summary: [`README.md`](./README.md) and [`docs/architecture.md`](./docs/architecture.md)
- Offline judge path: `npm run judge-check` (no API keys, no network)

**Team:** Victoire

---

## Inspiration

Security scanners tell us a dependency is risky, then leave it in our `package.json`. Everyone knows the real fix is to remove the dependency — and nobody has time to rewrite, re-test, and prove that a tiny utility package is safe to delete. We wanted to turn "fewer third-party dependencies" from a policy slide into a pull request.

The insight: **don't just flag risky code. Remove it, and test the removal hard.** Cutloose deletes the dependency, then attacks its own replacement to make sure the app still works.

## What it does

Cutloose is an autonomous agentic system that:

1. **Selects** a small, risky npm utility package in a JavaScript/TypeScript repository using deterministic eligibility rules (used surface, static access, purity, baseline test coverage, removal value).
2. **Watches** the app's tests with a recording proxy around the package, capturing how the app actually calls it (symbols, inputs, outputs, errors) into a frozen behavioral contract. A sealed held-out corpus is generated and never shown to the agents.
3. **Builds** a minimal, dependency-free, in-repo replacement with a Builder agent. The Builder never sees the original source — only the contract and public cases.
4. **Breaks** the replacement with an adversarial Breaker agent that submits captured, generated and boundary inputs. The locked oracle runs the original package and the candidate in separate child processes and compares actual behavior.
5. **Repairs** in a loop: every difference is shrunk to a minimal counterexample and sent back to the Builder until a Breaker round finds nothing new or a budget stops the loop.
6. **Verifies** with a deterministic Gate (G0–G11): 540 differential checks, baseline test regression, typecheck, diff whitelist, mutation calibration, clean-room similarity, value metrics, evidence integrity and a secret/leak scan. No model declares correctness.
7. **Waits for a human.** Gate PASS signs a proof bundle and pauses at `AWAITING_APPROVAL`. Only explicit human approval prepares a reviewable patch (or opens a GitHub PR when a token is configured). Nothing is auto-merged.
8. **Ends honestly.** If the Breaker leaves differences, budgets run out, the verifier is too weak, or the package is ineligible, the trial ends `UNPROVEN` or `REFUSED` with explicit reason codes — and no PR.

The dashboard is a full verification instrument: dashboard with dependency surface and eligible targets; repository detail with a candidates table and drawer; a three-step trial wizard; a trial screen streaming phases over SSE with eight tabs (Overview, Evidence ledger, Counterexamples, Trace, Diff, Gate, Proof, Replay); a shareable read-only proof viewer; and an evidence ledger. Dark ("Obsidian") and light ("Paper") themes, keyboard command palette, responsive layout.

## The committed proof (all numbers re-executed offline)

The repository ships a complete trial bundle for removing `ms@2.1.3` from the demo repository `pulse-deploy`, plus a refusal bundle for `vitest@4.1.12`:

| Metric | Result |
|---|---|
| Differential corpus | **540 differential checks**, **0 mismatches** (captured 71 · Breaker 76 · held-out 392 · regression 1) |
| Repository tests | **70 → 143** passed, 0 failed; **73 permanent** behavioral tests added |
| Gate | **12/12** checks · **Gate PASS** |
| Mutation calibration | **0.975** (**39/40** mutants killed over 422 cases; threshold 0.80) |
| Clean-room similarity | **0.1593** (< 0.20) |
| Counterexample | **CX-001** at `target("1y")`: original 31557600000 vs candidate v1 31536000000; fixed in **candidate v2** |
| Loop | **1 repair round**, **2 Breaker rounds**, **303 breaker inputs** |
| Evidence | Signed proof anchors **37 evidence records**; approval and shipping extend the chain to 39 |
| Value | 1 package removed · 0 transitive · 0 install scripts · **−6,721** bytes install delta · 54 LOC replacement |
| Refusal fixture | `vitest@4.1.12` **REFUSED** with `R_SIDE_EFFECT` and `R_LIKELY_TOO_LARGE`; no candidate, no PR |

Every number is generated by committed scripts from committed artifacts. `npm run claims-check` verifies the numbers in README, SUBMISSION and docs against the artifacts (21/21 claims). `npm run judge-check` runs the unit tests, verifies both bundles, executes a full offline replay against the demo repository (differential oracle, mutation calibration, repository tests, typecheck, whitelist, Gate recomputation), runs planted-bug calibration, a nine-case tamper suite, and the claims check. Nothing in the fixture is hand-written.

## How we built it

- **Language/runtime:** TypeScript 5.9 (strict), Node.js ≥ 22, npm workspaces.
- **Explicit state machine:** `OPEN → BASELINE → ELIGIBILITY → WATCH → BUILD → BREAK ⇄ REPAIR → GATE → AWAITING_APPROVAL → SHIPPED | UNPROVEN | REFUSED | FAILED | CANCELLED`, with hard budgets (wall clock, rounds, Breaker inputs, cost cap, candidate files/LOC) and fail-closed semantics.
- **Analyzer:** npm dependency graph, TypeScript compiler API import/call-site analysis, static vs dynamic access detection, package-source side-effect and nondeterminism signals, install-size delta, ranked eligibility rules with 12 explicit refusal codes.
- **Recorder / Watch:** Node loader/wrapper hook capturing real calls during the app's tests; canonical value serialization; contract locking with hashes; deterministic public corpus and sealed held-out corpus.
- **Oracle:** our own canonical value-spec AST and child-process runner with Node permission flags, purity guards, timeouts, canonical comparison (NaN, -0, BigInt, sparse arrays, Map/Set, errors, input mutation), corpus batching, shrinking and fast-check boundary generation.
- **Agents:** one provider interface supporting OpenAI-compatible, Anthropic, Groq, Ollama and an injected provider. The Builder emits structured JSON `{shim, rationale, knownGaps}`; the Breaker emits structured hypotheses/cases. Prompts are hashed. Neither agent can edit tests, lockfiles, or decide truth. No LLM API key was available during the build, so the committed fixtures and the live demo use a disclosed deterministic scripted provider.
- **Gate:** deterministic checks G0–G11 including a whitelist of allowed changed paths, static candidate scan, leak scan, and an in-house mutation engine (generated compiled mutants, conservative killed/total score) plus a 5-gram clean-room similarity check.
- **Evidence & proof:** append-only per-trial hash chain (`hash = sha256(prevHash + canonicalJson(record))`), canonical proof bundle bound to contract/corpus/candidate hashes, Gate report and ledger head, signed with a per-store Ed25519 key. `verify-proof` and the dashboard check the signature, hashes and anchored ledger prefix independently.
- **Replay:** self-contained bundles; replay restores the original package from artifacts, recompiles the candidate, re-runs the differential oracle, similarity and mutation calibration, rebuilds a temp workspace, runs baseline and post-change tests, applies the recorded changes, recomputes the whitelist and Gate, and fails on any drift. No API keys, no model calls.
- **CLI & dashboard:** commander CLI with NDJSON streaming and exit codes (0/1/2/10/11/12/13); Next.js 16 App Router dashboard with React 19 and a custom CSS design system (design tokens, light/dark themes, accessible components). API routes spawn the CLI/scripts and streams trial events over SSE. The dashboard reads the local store directly and verifies bundles in-process.
- **Solver runtime bundles:** esbuild bundles the oracle runner, test helper and recorder runtime (~20 KB) so child processes do not need to import the monorepo.

What we deliberately did **not** build for the MVP: hosted multi-tenant auth, Postgres/Redis queues, a GitHub App, a Docker/gVisor fleet, or Tailwind/Radix. The dashboard is a local-first single-tenant operations console with no telemetry.

## Challenges

- **Defining a behavioral contract that is faithful yet small.** Watch records real calls and derives signatures and value kinds; dynamic or namespace access is refused rather than guessed.
- **Making the verifier test itself.** Generated mutants of the replacement are compiled and run against the corpus; a weak corpus fails G7 and ends `UNPROVEN`. In the fixture, one mutant (M-38, literal `1 → 0` on a regex capture index) survived and is counted against the score — 39/40 = 0.975, conservatively, even though it looks equivalent.
- **Clean-room enforcement.** The Builder never receives the original source; similarity is checked post hoc; the Gate's diff whitelist allows only the shim, mechanical import rewrites, manifest/lockfile, generated tests and proof artifact.
- **Windows + cross-platform process sandboxing.** Oracle/test child processes resolve local binaries, quote `.cmd` shims safely, kill process trees on timeout, and run with Node permission flags and purity guards.
- **Deterministic replay.** Replay had to reproduce tests, typecheck and Gate recomputation from artifacts alone; we added local `node_modules/.bin` resolution so replay behaves identically whether launched by npm, a dashboard server, or CI.
- **Honest UX.** `UNPROVEN` and `REFUSED` are first-class states with the same care as `SHIPPED`; the dashboard never claims a replay passed until you run it.

## Accomplishments we're proud of

- A complete end-to-end path from a real repository to a proof-carrying local patch with human approval, plus a committed self-contained bundle that anyone can verify offline.
- A measurable ablation (E1): over 16 generated mutants, the public captured corpus killed 15/16 while the full Gate corpus killed 16/16 — the Breaker + held-out arm caught one mutant that public tests alone accepted.
- A verifier that tests itself: mutation calibration (E2, 0.975), 8/8 poisoned candidates detected and shrunk (E4), 9/9 tamper attempts rejected (E5), 6/6 fault-injection scenarios failed closed (E8), 12/12 refusal rules returning explicit codes (E7), byte-identical replay determinism (E9).
- An explicit refusal fixture: `vitest@4.1.12` refused with `R_SIDE_EFFECT` and `R_LIKELY_TOO_LARGE`, no candidate and no PR.
- An offline, zero-key judge path and a claims checker that fails when documentation numbers drift from artifacts.

## What we learned

- The hard part of AI code generation isn't writing code; it's earning trust in it. Deterministic verification and adversarial probing turn "an agent wrote it" into evidence.
- Opposing agents are a practical design pattern: a dedicated Breaker finds gaps a Builder's own tests miss — and we measured that gap instead of asserting it.
- Refusal is a feature. A system that knows when it cannot prove something is more trustworthy than one that always ships.
- Locking the oracle before generation and holding out inputs avoids self-grading. The Gate, not the model, is the product.
- Honest disclosures (scripted fixture provider, local-first dashboard, no live LLM trial) make the submission stronger, not weaker.

## What's next

- Verified dependency **upgrades** with the same oracle/Breaker/Gate.
- More ecosystems (Python, Rust, Go) and richer package shapes.
- An MCP/agent-native surface so coding agents can request verified removals before adding dependencies.
- Hosted multi-user dashboard with org policy, audit exports and a runner fleet (Postgres/queue/sandboxes).
- Signed public attestations and a proof gallery; live LLM benchmark corpus across providers.

## Built with

TypeScript · Node.js · Next.js 16 · React 19 · custom CSS design system (Obsidian/Paper tokens) · zod · yaml · commander · fast-check · Vitest · tsx · esbuild · Node permission model + child-process sandbox · Ed25519 signatures · SHA-256 hash chains · OpenAI-compatible / Anthropic / Groq / Ollama provider abstraction · Lucide icons.

## Try it out / judge instructions

```bash
npm ci
npm run prepare:demo
npm test             # 85 unit/integration tests
npm run judge-check  # offline judge path (tests, proofs, full replay, planted bug, tamper suite, claims)
npm run claims-check # 21/21 claims vs artifacts
npm run eval         # E1–E11 offline experiments
npm run dev          # dashboard at http://localhost:3000
```

In the dashboard, the **workspace** is the default and contains no demo data: on a fresh checkout it shows clean onboarding with an always-visible **Add repository** button. Paste the path to a repository checkout on this machine (clone a GitHub repo first; `examples/demo-repo` works, or any npm repo with installed dependencies) and click **Add repository**; then pick a target and click **Start trial** to launch a fresh trial (scripted provider for `ms@2.1.3`, no keys) that streams phases. Approve at the approval panel to prepare the patch (or open a GitHub PR when a token is configured); open **Offline replay** to re-execute checks; open **Proof** to inspect integrity checks and raw JSON. If you don't have time to run a trial, click the subtle **Open the demo** link on the empty workspace/repositories/evidence/trials views: that switches to the separate read-only showcase of committed fixtures with a sticky demo banner, and **Exit demo** returns to your workspace. Demo mode is a session cookie (`cutloose_view`), so a new browser session starts clean. The hosted link starts on the clean landing page (read-only) with the same subtle **Open the demo** link.

## Disclosures

- **Scripted provider:** The committed fixture and the dashboard demo use a deterministic scripted Builder/Breaker (no LLM calls, no API keys). The scripted Builder deliberately starts with a 365-day-year defect that the Breaker corpus catches as CX-001 and repairs in candidate v2. All verification, repository tests, mutation calibration, ledger, signature, approval and replay run for real. The scripted provider only solves `ms@2.1.3`; other packages require a configured LLM provider. No live LLM trial result is claimed.
- **Demo repository:** `examples/demo-repo` ("pulse-deploy") was purpose-built for this submission. `ms@2.1.3`, `classnames@2.5.1` and `vitest@4.1.12` are real npm packages installed from the public registry.
- **Local patch provider:** no GitHub token was available during fixture generation, so approval exercised the local patch path (`provider: local`). The GitHub PR path is implemented via the REST API and used when `GITHUB_TOKEN`/`GH_TOKEN` is configured.
- **Calibration elements:** E2 plants a generated mutant (M-01, `*` → `/`) after the trial; E4 uses eight synthetic poisoned candidates; both are labelled calibration experiments, not product results.
- **AI assistance:** AI coding assistance was used for drafting; all code and numbers were reviewed, tested and re-executed by the author.
- **Third-party components:** listed with licenses in [`NOTICE.md`](./NOTICE.md).
- **Build window:** all project code, prompts, UI and assets were authored during the December 2026 submission window.

## Line to remember

> Cutloose deletes the dependency, then attacks its own replacement to make sure your app still works.
