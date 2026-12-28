# Cutloose

**Keep the behavior. Cut the dependency.**

Cutloose is an autonomous dependency-removal system for npm repositories. It replaces a used third-party package with a clean-room, zero-dependency implementation — then **attacks its own replacement** until a deterministic Gate is satisfied. Builder and Breaker agents propose; a locked oracle and deterministic Gate decide truth. A human always approves before any PR or patch leaves the machine.

Built for the **Zyrelyx Global AI Hackathon** (December 2026).

- **Live dashboard (Vercel):** [https://cutloose-alpha.vercel.app](https://cutloose-alpha.vercel.app) — opens on a clean landing page (no demo data preloaded). The primary action explains how to run Cutloose on your machine; the demo is an optional subtle **Open the demo** link showing the committed fixture trials and proofs. The hosted instance is read-only (trials, scans, approvals and replay spawn local processes and run on your machine); see [Quickstart](#quickstart) for the full experience.
- **Alternate hosted mirror (ZCode Sites):** [https://cutloose-s36b.zai-ai.site](https://cutloose-s36b.zai-ai.site) — same read-only showcase.
- **Repository:** this repository
- **Demo video:** see the Devpost submission
- **Spec & design record:** [`CUTLOOSE.md`](./CUTLOOSE.md)
- **Offline everything:** `npm run judge-check` — no API keys, no network

---

## The problem

On 4 August 2026, attackers poisoned **444 npm packages with 2,212 malicious versions in under four hours** — and every release carried valid SLSA provenance. Scanners can flag a package like that; bots can bump its version; **nothing removes it from your app and proves the app still works.** That is the gap Cutloose fills. Security scanners tell you a package is risky, then leave it in your `package.json`. The real fix is to remove the dependency — but nobody has time to rewrite a utility, re-test everything, and prove behavior did not change. Cutloose converts "fewer third-party dependencies" into a reviewable, proof-carrying pull request. The key insight: **don't just flag risky code — remove it, and test the removal adversarially.**

The stakes, from primary sources (accessed 28 December 2026):

- **454,600+** new malicious packages in 2025; **over 99%** of open-source malware on npm; **1.233M+** cumulative since 2019 — [Sonatype, *2026 State of the Software Supply Chain*](https://www.sonatype.com/state-of-the-software-supply-chain/2026/open-source-malware).
- ChainDrop: **444 packages / 2,212 versions in under 4 hours**, with valid SLSA provenance; first target `keyv` had **153.7M weekly downloads** — [StepSecurity, 4 Aug 2026](https://www.stepsecurity.io/blog/chaindrop-npm-worm).
- Supply-chain compromise is IBM's **#2 initial attack vector**: **$4.96M** average breach cost and **258 days** to identify and contain — [IBM, *Cost of a Data Breach Report 2026*](https://www.ibm.com/reports/data-breach).
- Updating is not free: unmanaged "latest" upgrades cost **$29,516 and 314 developer hours per application**, and LLM-only upgrade recommendations referenced non-existent versions **27.76%** of the time — [Sonatype, *2026 State of the Software Supply Chain*](https://www.sonatype.com/state-of-the-software-supply-chain/2026/ai-agents). Unused-dependency updates caused **55.88%** of dependency-update CI build time, and a median **85.50%** of billable CI time for teams past free minutes — [FSE 2024](https://doi.org/10.1145/3660823); removing bloated dependencies cut installed dependencies by a median **44.8%** — [arXiv:2405.17939](https://arxiv.org/abs/2405.17939).

Cutloose is deliberately narrow: npm + JavaScript/TypeScript, one small pure direct utility per trial. Packages with side effects, dynamic access, large surfaces or no baseline test witness are refused with explicit codes; anything it cannot prove ends `UNPROVEN`, with no PR.

## What you can do in the dashboard

| Page | What is there |
|---|---|
| **Dashboard** `/` | **Workspace by default** (saved data only; clean "Add a repository." onboarding when empty). An **Add repository** button is always available in the sidebar and page header. Demo fixtures only appear after opening the read-only demo. Repository metrics, eligible targets with **Start trial**, latest signed proof, honest-outcome counts |
| **Repositories** `/repos` | Workspace lists only repositories you added (`cutloose init` via the add form); demo mode shows the fixture-backed `pulse-deploy` repository separately |
| **Repository detail** `/repos/[id]` | Overview, ranked Candidates table with a detail drawer, Trials, History, effective config (`.cutloose.yml`) |
| **New trial** `/repos/[id]/trials/new` | Three-step wizard: Target → Limits (hard-stop budgets) → Review, then a real background trial with live SSE streaming |
| **Trial detail** `/trials/[id]` | Overview, Evidence ledger (with drawer), Counterexamples, Trace timeline, Diff viewer, Gate checklist + mutation report, Proof viewer, hosted Replay |
| **Proof viewer** `/proofs/[id]` | Read-only, shareable proof with local integrity checks (chain, anchor, Ed25519 signature, artifact/contract/corpus/candidate hashes, gate/outcome binding) |
| **Evidence** `/evidence` | Cross-trial audit ledger with filters and deep-linkable exhibits |
| **Policies** `/policies` | Effective policy, refusal reason codes, locked approval settings (human required ON, auto-merge OFF) |
| **Settings** `/settings` | Local store paths, provider/GitHub env detection (never values), verification toolchain commands |
| **Docs** `/guide` | How verification works, Gate checks, limits, glossary, replay guide, FAQ |

Dark ("Obsidian") and light ("Paper") themes, keyboard-navigable command palette (`Ctrl/⌘ K`), responsive layout, focus rings, semantic landmarks and skip link.

## The loop

```
OPEN → BASELINE → ELIGIBILITY → WATCH → BUILD → BREAK ⇄ REPAIR → GATE → AWAITING_APPROVAL → SHIPPED
                                                                        └───────────────→ UNPROVEN | REFUSED | FAILED | CANCELLED
```

1. **Baseline** — runs the repository's tests in an isolated workspace copy; records per-test results and package graph.
2. **Eligibility** — static analysis of every direct dependency (import graph, call sites, access patterns, source scan for side effects/nondeterminism, baseline coverage, removal value). Ineligible packages are refused with explicit codes — they never reach a Build.
3. **Watch** — loads the app's tests with a recording proxy around the target package, capturing real calls into a frozen behavioral contract (symbols, signatures, import styles, public corpus, purity constraints). A sealed **held-out corpus** is generated and never shown to the agents.
4. **Build → Break ⇄ Repair** — the Builder writes a replacement shim; the Breaker proposes captured/generated/boundary inputs; the oracle runs the original package and the candidate side by side in isolated child processes. Any disagreement becomes a shrunk **counterexample** and goes back to the Builder until a Breaker round finds nothing new or a budget stops the loop.
5. **Gate** — twelve deterministic checks (G0–G11) compute PASS/FAIL from recorded evidence, then sign a proof bundle and pause at `AWAITING_APPROVAL`.
6. **Human approval** — required, locked on. Only an explicit approval prepares the local reviewable patch (no GitHub token) or opens a GitHub pull request (token configured). **Nothing is ever auto-merged.**

## Headline results (committed fixture, real execution)

`evals/fixtures/trial-ms` is produced by `npm run fixtures` against `examples/demo-repo` (`pulse-deploy`) with a **scripted provider** (disclosed below). Every check is re-executed by `npm run judge-check`. Numbers below are verified against the artifacts by `npm run claims-check`:

| Metric | Result | Artifact |
|---|---|---|
| Differential corpus | **540 differential checks**, **0 mismatches** (captured 71 · Breaker 76 · held-out 392 · regression 1) | `gate-report.json` |
| Repository tests | **70 → 143** passed, 0 failed; **73 permanent** behavioral tests added | `gate-report.json` |
| Gate checks | **12/12** PASS · **Gate PASS** | `gate-report.json` |
| Mutation calibration | **0.975** (**39/40** mutants killed over 422 cases; threshold 0.80) | `mutation-report.json` |
| Clean-room similarity | **0.1593** (< 0.20 threshold) | `gate-report.json` |
| Counterexample | **CX-001** at `target("1y")`: original 31557600000 vs candidate v1 31536000000; fixed in **candidate v2** | `counterexamples.json` |
| Loop work | **1 repair round**, **2 Breaker rounds**, **303 breaker inputs** (plus 271 generator cases and 392 held-out cases) | `loop-stats.json` |
| Evidence | Signed proof anchors **37 evidence records**; human approval + shipping extend the chain to 39 | `proof.json`, `evidence.jsonl` |
| Value | 1 package removed · 0 transitive · 0 install scripts · **−6,721** bytes install delta · replacement 54 LOC in 1 file | `gate-report.json` |
| Refusal fixture | `vitest@4.1.12` ends **REFUSED** with `R_SIDE_EFFECT` and `R_LIKELY_TOO_LARGE`; no candidate, no PR | `evals/fixtures/refusal-vitest/` |

> **Why is the mutation score 39/40 and not 40/40?** One generated mutant (M-38, literal `1 → 0` on a regex capture index) survived and is suspected equivalent. Cutloose keeps every survivor in the denominator: conservative score = killed / total.

### Honest disclosure: what is scripted and what is real

The committed fixture (and the demo repository when you launch a live trial from the dashboard's demo mode) uses a **deterministic scripted model provider — not an LLM**, no API keys, no network (`scripts/lib/scripted-provider.ts`):

- The scripted Builder writes an `ms`-compatible shim whose first version deliberately contains a 365-day year constant (`365 * DAY`); on repair it writes 365.25 days.
- The scripted Breaker submits a fixed deterministic list of unit spellings, length boundaries and rounding/pluralization thresholds.

**Everything else executes for real:** repository baseline tests, usage analysis, eligibility, Watch call capture, the locked oracle, the differential corpus, counterexample shrinking, the Gate, in-house mutation calibration, clean-room similarity, repository test regression, typecheck, diff whitelist, secret scan, hash-chained evidence ledger, Ed25519 proof signature, human approval, local patch preparation and offline replay. No result is hand-written. No live LLM API key was available in the build environment, so no LLM-generated removal is claimed. Live trials on connected repositories use whichever provider you configure (OpenAI-compatible, Anthropic, Groq or Ollama) — the provider is pluggable behind one interface.

## Architecture at a glance

```
                     ┌──────────────────────────────────────────────────────────────┐
                     │ apps/web — Next.js dashboard (App Router, RSC + SSE)         │
                     │  pages: dashboard · repos · wizard · trial (8 tabs) · proof  │
                     │  API: /api/trials (spawn) · /events (SSE) · /approve ·       │
                     │       /replay · /artifacts · /api/repos (init / rescan)      │
                     └───────────────┬──────────────────────────────────────────────┘
                                     │ spawns tsx, reads local store
                     ┌───────────────▼──────────────┐        ┌──────────────────────┐
                     │ apps/cli — cutloose          │        │ packages/replay      │
                     │ init scan trial status       │◄──────►│ verify · replay ·    │
                     │ approve cancel replay export │        │ planted-bug calibr.  │
                     └───────────────┬──────────────┘        └──────────┬───────────┘
                                     │                                  │
   ┌─────────────────────────────────▼──────────────────────────────────▼───────────────┐
   │ packages/engine — state machine, budgets, evidence ledger, proof signing, ship     │
   └───┬──────────┬──────────┬──────────┬──────────┬──────────┬──────────┬──────────────┘
       │          │          │          │          │          │          │
  analyzer    recorder    oracle     agents     gate      sandbox     policy
  usage +     Watch/       locked     Builder/   G0–G11    child      .cutloose.yml
  eligibility test hook   differential  Breaker   mutation process    + snapshot
              contract    corpus+shrink           similarity permissions
```

| Package | Responsibility |
|---|---|
| `packages/core` | Shared types, canonical JSON (`Canon`), outcome comparison rules, errors, IDs, hashing helpers |
| `packages/policy` | `.cutloose.yml` schema, defaults, validation, snapshot hash, YAML round-trip. Unsafe states (no human approval, auto-merge) are rejected by schema |
| `packages/analyzer` | npm dependency graph, import/call-site analysis via the TypeScript compiler API, static access/dynamic-access detection, package source purity/nondeterminism signals, install-size delta, eligibility rules and ranked candidates |
| `packages/recorder` | Watch: Node loader/wrapper recording calls during the app's tests, deterministic generation of public cases, behavioral contract assembly, sealed held-out corpus, test runner adapters |
| `packages/oracle` | ValueSpec AST + runtime, child-process oracle runner with Node permission model and purity guards, canonical value serialization (NaN, -0, BigInt, sparse arrays, Map/Set, errors, mutation), corpus batching, input shrinking, fast-check boundary generation |
| `packages/agents` | Provider abstraction (openai-compatible, anthropic, ollama, injected), structured output prompts and validation, Builder/Breaker loops, in-house clean-room 5-gram similarity check, in-house mutation engine (generated compiled mutants, conservative score) |
| `packages/sandbox` | Child-process runner with sanitized env, timeout + process-tree kill, output caps, Node permission flags, PATH/PATHEXT resolution, Windows `.cmd` handling, optional Docker runner |
| `packages/gate` | Deterministic checks G0–G11, diff whitelist, static candidate scan, leak scan, Gate report, Git helpers for branch/patch |
| `packages/engine` | Trial orchestrator/state machine, budgets, loop, evidence ledger (append-only hash chain), store (atomic writes), proof bundle assembly + Ed25519 signing, approval/shipping (local patch or GitHub PR via REST), repo scan + connect |
| `packages/replay` | Bundle loader/writer, integrity checks P1–P11 + standalone S1–S5, recompute R0–R13 (restore original, recompile candidate, re-run differential oracle, similarity, mutation calibration, repository tests, apply changes, typecheck, whitelist, Gate recompute + drift compare), planted-bug calibration |
| `apps/cli` | `cutloose init / scan / candidates / trial / status / approve / cancel / replay / verify-proof / export / config / judge-check`; JSON NDJSON streaming, exit codes 0/1/2/10/11/12/13 |
| `apps/web` | Dashboard UI + API routes; local-first store reader with independent client-side integrity verification |

### Verification doesn't trust the agents

- **Oracle is locked.** The original package runs in a separate child process; the Builder never sees the original source, only the contract and public cases.
- **Held-out corpus is sealed.** Generated from the contract before Build; used only by the Gate. It never appears in prompts, events or traces.
- **Gate is deterministic code.** No model decides PASS/FAIL. The Gate checks dependencies, hashes and metrics, not opinions.
- **The verifier tests itself.** G7 mutates the replacement, compiles mutants and requires the corpus to kill them; a weak corpus ends `UNPROVEN`.
- **Everything is re-executable.** Replay re-runs the deterministic checks from artifacts, with no keys and no model calls. A mismatch flags the proof invalid.
- **Human approval is mandatory.** `AWAITING_APPROVAL` never opens a PR on its own; auto-merge is not implemented.

See [`docs/architecture.md`](./docs/architecture.md) for the detailed data flow, file formats, canonicalization rules and design decisions.

## Quickstart

Requirements: Node.js ≥ 22 (developed on Node 25.7), npm, Git. The demo repository's dependencies install from the npm registry. No API keys are needed for anything below.

```bash
npm ci                        # install workspace dependencies from the lockfile
npm run prepare:demo          # install examples/demo-repo dependencies (ms, classnames, vitest, typescript)
npm test                      # 85 unit/integration tests (Vitest)
npm run judge-check           # full offline judge path (~2 min; writes judge-report.json)
npm run claims-check          # verifies every published number against committed artifacts
npm run eval                  # E1–E11 offline experiments -> evals/results/
```

### Run the dashboard

```bash
npm run dev                   # http://localhost:3000  (or: npm run build:web && npm run start:web)
```

The dashboard has two strictly separated views:

- **Workspace (default).** Only repositories and trials saved on this machine are shown — no fixture data. On a fresh checkout it opens on a clean onboarding page: click **Add repository** (always available in the sidebar and page header), paste the path to a repository checkout on this machine (clone a GitHub repo first), and click **Add repository**. The bundled `examples/demo-repo` is a real, addable checkout and works with no API keys through the disclosed scripted provider for `ms@2.1.3`. Pick an eligible target and click **Start trial**, watch it stream (Baseline → Eligibility → Watch → Build → Break → Repair → Gate → AWAITING_APPROVAL), review the Approval panel, and approve to record human approval and prepare the patch (or open a GitHub PR when a token is configured). Trials are written under `.cutloose/store`; nothing is preloaded.
- **Demo showcase (opt-in, read-only).** Open it from the subtle **Open the demo** link on the empty workspace/repositories/evidence/trials pages (or `/api/mode?mode=demo&next=%2F`). It shows only the committed fixture bundles — the complete `ms@2.1.3` removal and the `vitest@4.1.12` refusal, with every artifact, ledger and proof. A sticky banner marks it as committed fixture data, and **Exit demo** returns to your workspace. The choice is a session cookie (`cutloose_view`), so a new browser session starts in the clean workspace; demo fixtures never enter your store.

Connected repositories and trials persist in the local server-side store (`.cutloose/store`, or `$CUTLOOSE_STORE_DIR`), not in browser localStorage: reloading or restarting the dashboard — or returning later from another browser — brings your repositories, trials, ledgers, proofs and artifacts back. Demo fixtures never enter that store.

Hosted showcase: [https://cutloose-alpha.vercel.app](https://cutloose-alpha.vercel.app) is built by Vercel from this GitHub repository with root directory `apps/web`, `CUTLOOSE_HOSTED=1`, and source files outside the root directory enabled (so the committed fixtures are traced into the serverless functions); pushes to `main` redeploy production automatically. `npm run build:hosted` also builds a read-only Next.js standalone stage (`.zcode-site/stage/`, ~19 MB) from the compiled dashboard plus the committed fixtures for the ZCode Sites mirror at [https://cutloose-s36b.zai-ai.site](https://cutloose-s36b.zai-ai.site). Both open on the same clean landing page (nothing preloaded) with a primary **Run Cutloose on your machine** action and an optional subtle **Open the demo** link. Setting `CUTLOOSE_HOSTED=1` turns off every action that spawns a subprocess (trials, repository add/scan, approvals, feedback, replay) and labels the UI read-only; the local build keeps all actions enabled.

To add another npm repository: **Repositories → Add repository** (or `npx cutloose init -C <path>`). The path must be a repository checkout on this machine with `package.json` and installed `node_modules` (clone a GitHub repo first). Trials on repositories other than the bundled example require a configured model provider (below); repositories without installed dependencies or tests are handled honestly (baseline errors / `R_NO_BASELINE_TESTS`).

### CLI

```bash
npx cutloose init -C examples/demo-repo          # detect, write .cutloose.yml if absent, baseline, scan
npx cutloose scan -C examples/demo-repo --json   # dependency surface + ranked candidates
npx cutloose trial ms@2.1.3 -C examples/demo-repo --json
npx cutloose status <trial-id>
npx cutloose approve <trial-id> --yes            # human approval -> local patch or GitHub PR
npx cutloose cancel <trial-id>
npx cutloose replay <trial-id> --offline         # deterministic replay (no keys, no models)
npx cutloose verify-proof <proof.json> --bundle <dir>
npx cutloose export <trial-id> ./my-bundle
npx cutloose config -C examples/demo-repo --explain
npx cutloose judge-check                         # offline judge path
```

Global flags: `-C/--repo`, `--config`, `--store`, `--json`, `--no-color`, `--quiet`, `--verbose`. Exit codes: `0` ok · `1` error · `2` usage/config · `10` UNPROVEN · `11` REFUSED · `12` replay/verify mismatch · `13` cancelled.

### Using a real LLM provider

Set provider environment variables on the server/CLI (never stored in artifacts, never shown in the dashboard):

- `CUTLOOSE_MODEL_API_KEY` + optional `CUTLOOSE_MODEL_BASE_URL` (OpenAI-compatible), or
- `OPENAI_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`, or
- run Ollama and set `OLLAMA_BASE_URL`.

Then run a trial on a connected repository from the dashboard wizard or via `npx cutloose trial <pkg> -C <repo>`. The provider abstraction streams structured Builder/Breaker outputs; all verification remains deterministic and provider-independent. **The offline scripted demo provider only solves `ms@2.1.3`; other packages require an LLM provider.**

## The committed fixtures

- **`evals/fixtures/trial-ms`** — `ms@2.1.3` removed from `pulse-deploy` (examples/demo-repo): 31 files (~1.1 MB) — trial record, 39-record hash-chained ledger, 89 events, and 28 artifacts (policy, baseline, original package snapshot, watch log, contract, public/held-out corpora, candidate v1/v2, differential results, gate input/report, mutation report, counterexamples, proof, changes, patch, PR body, PR record). Final state `SHIPPED` via local provider (no GitHub token during fixture generation); proof signed with the per-store Ed25519 key.
- **`evals/fixtures/refusal-vitest`** — `vitest@4.1.12` refused during eligibility (`R_SIDE_EFFECT`, `R_LIKELY_TOO_LARGE`), with proof, baseline, loop/agent stats. No candidate, no PR.
- **`evals/fixtures/demo-scan.json`** — committed scan of examples/demo-repo: 6 direct dependencies, 77 installed packages, 2 eligible (`ms`, `classnames`), 4 refused with codes.

Regenerate with `npm run fixtures` (deterministic; new trial IDs and signatures each run). See [`evals/fixtures/README.md`](./evals/fixtures/README.md).

## Evaluation experiments

`npm run eval` runs eleven offline experiments against committed fixtures and writes `evals/results/*.json`, `results.json` and `summary.md`. None require API keys or network. Headline outcomes (committed results):

| ID | Experiment | Outcome |
|---|---|---|
| E1 | Verifier-arm ablation: public captured corpus vs full Gate corpus over 16 generated mutants | Public corpus killed 15/16, full corpus 16/16; 1 mutant caught only by the full arm (false accept for public-only) |
| E2 | Verifier calibration: mutation score + judge-planted bug | Mutation score 0.975 (39/40 killed over 422 cases); planted mutant M-01 detected by 232/540 cases and shrunk |
| E3 | Healthy control: ineligible packages, no-tests repo, refusal fixture | 2 eligible / 4 refused on demo scan; 0 proposals for refused; 0 with baselineTestCount=0; refusal fixture REFUSED (R_SIDE_EFFECT) |
| E4 | 8 poisoned candidates with semantic defects | 8/8 detected; 8 counterexamples shrunk |
| E5 | Tamper suite (artifact/proof/ledger/candidate/whitelist) | 9/9 tamper attempts rejected with the violated check identified |
| E6 | Baseline contamination scenarios | 4/4 behaved as required (patched stored Gate inputs re-evaluated) |
| E7 | Missing evidence & refusal rules | 12/12 refusal rules returned expected code; clean input eligible; refusal fixture verified |
| E8 | Fault injection (hang, crash, invalid JSON, budget exhaustion, cancel, missing gate evidence) | 6/6 failed closed correctly |
| E9 | Replay determinism | Two bundle replays byte-identical: 540 cases, 0 mismatches, similarity 0.1593 |
| E10 | Clean-copy test (`npm run clean-copy-check`) | `evals/results/e10-clean-clone.json` — copy tree, `npm ci`, demo install, tests, judge-check, dashboard build |
| E11 | Value metrics + claims check | 21/21 claims verified against artifacts across README, SUBMISSION and docs |

Details and caveats for each experiment are in [`evals/README.md`](./evals/README.md) and [`evals/results/summary.md`](./evals/results/summary.md).

## Offline judge path

```bash
npm run judge-check                 # or: npx cutloose judge-check --json
```

`scripts/judge-check.ts` runs six checks with no API keys and no network calls of its own:

1. **Unit tests** — the Vitest suite (85 tests).
2. **Proof & bundle verification** — the committed `trial-ms` and `refusal-vitest` bundles: schema, signature, hash chain, artifact hashes, contract/corpus hashes, candidate hashes, gate/outcome binding, missing/extra files.
3. **Offline replay** — full replay of `trial-ms` against `examples/demo-repo` (differential corpus, similarity, mutation calibration, baseline tests, applying the change, after tests, typecheck, diff whitelist, Gate recomputation) and hashes-only replay of the refusal fixture.
4. **Planted-bug calibration** — plants generated mutants into the replacement and confirms the corpus catches one and the shrinker minimizes the counterexample.
5. **Tamper & refusal checks** — T1–T9 tampering attempts must fail verification with the right violated check; the refusal fixture must stay REFUSED with no candidate/PR.
6. **Claims check** — every number in README, SUBMISSION and docs matches the artifacts in `evals/claims.json`.

It writes `judge-report.json` with a `PASS`/`FAIL` verdict; skipped checks are reported as `SKIPPED`, never counted as passed. `npm run judge-check` can also install `examples/demo-repo` dependencies automatically if they are missing; if dependencies still cannot be installed, repository-level replay is reported as skipped rather than passed.

## Repository layout

```
apps/
  cli/                     cutloose CLI (commander) + JSON output + exit codes
  web/                     Next.js 16 dashboard + API routes (App Router, SSE, node:fs data layer)
packages/
  core/ policy/ analyzer/ recorder/ oracle/ agents/ sandbox/ gate/ engine/ replay/
examples/
  demo-repo/               pulse-deploy: purpose-built TS demo app (70 baseline Vitest tests)
evals/
  claims.json              claim -> artifact -> expected value + required doc patterns
  run.ts                   E1–E11 offline experiments
  fixtures/                committed trial bundles + demo scan
  results/                 committed eval outputs and summary.md
scripts/
  build-fixtures.ts        regenerates committed fixtures (scripted provider)
  demo-trial.ts            live demo trial runner used by the dashboard
  lib/scripted-provider.ts deterministic scripted Builder/Breaker (disclosed)
  judge-check.ts           offline judge path
  claims-check.ts          claims/guard against stale docs
  clean-copy-check.ts      E10 clean-copy verification
  bundle-runtimes.ts       esbuild bundles for oracle runner/test helper/recorder runtime
tests/                     85 unit/integration tests (core, policy, agents, gate, oracle, replay, cli)
docs/                      architecture, limits, security, replay, glossary, demo script, judge Q&A
CUTLOOSE.md                full product/engineering specification authored for the project
NOTICE.md                  third-party components and disclosures
```

## Limits (read these)

Cutloose produces **strong evidence, not mathematical proof**. A replacement can match every executed check and still differ on behavior nobody exercised. Specifically:

- Only npm + JavaScript/TypeScript repositories, one small pure utility package per trial.
- No native addons; packages with network/filesystem/process/timer side effects or nondeterministic behavior are refused.
- Baseline tests must witness usage; otherwise `R_NO_BASELINE_TESTS`.
- The committed fixture uses the disclosed scripted provider, not an LLM; live LLM trials require your provider and may fail to converge (that ends `UNPROVEN`, with no PR).
- GitHub PR creation requires `GITHUB_TOKEN`/`GH_TOKEN` and a reachable GitHub remote; the committed fixture exercised the local patch path (`provider: local`) because no token was available.
- The dashboard is a local single-tenant operations console with no user authentication; do not expose it to untrusted networks.
- Full repository replay requires installed dependencies; bundle-only replay skips repository-level checks and says so explicitly.

Full list: [`docs/limits.md`](./docs/limits.md). Security model: [`docs/security.md`](./docs/security.md). Replay guide: [`docs/replay.md`](./docs/replay.md). Glossary: [`docs/glossary.md`](./docs/glossary.md).

## Disclosures

- All application code, agent prompts, orchestration logic, UI and demo assets were built during the submission window (December 2026). AI coding assistance was used for drafting and reviewed/tested by the author.
- `examples/demo-repo` is a purpose-built demo application, not a third-party repository. `ms@2.1.3` and `classnames@2.5.1` are real npm packages installed from the public registry; `vitest@4.1.12` is the real package used for the refusal fixture.
- The committed fixtures and the dashboard demo provider use the deterministic scripted provider described above; the planted 365-day-year defect and the E2/E4 calibration mutants are explicitly labelled staging/calibration elements.
- Third-party open-source libraries and their licenses are listed in [`NOTICE.md`](./NOTICE.md).
- No benchmarks or results are hand-written: every published number is generated by committed scripts from committed artifacts and checked by `npm run claims-check`.

## License

MIT — see [`LICENSE`](./LICENSE).
