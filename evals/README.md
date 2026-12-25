# Evaluations (E1–E11)

Every evaluation is **offline and deterministic**: no API keys, no network calls, no model calls. They run against the committed fixture bundles and deterministic local generators. Results are written to `evals/results/<id>.json` plus a combined `evals/results/results.json` and `evals/results/summary.md`.

```bash
npm run eval                          # all experiments E1–E11
npm run eval -- --only e1,e2,e9       # subset (merges with previous results)
npm run clean-copy-check              # produces the E10 artifact, then re-run eval
```

`npm run eval` exits 0 when everything is `ok`, 2 if any experiment needs attention, and prints a table. `pending` is never counted as passed.

## Results at a glance

| ID | Experiment | What it establishes | Recorded result |
|---|---|---|---|
| **E1** | Verifier-arm ablation over deterministic mutants | The full Gate corpus catches more than the public captured corpus alone | Arm A (public captured corpus, 72 cases) killed 15/16 mutants; Arm B (full corpus, 540 differential checks incl. Breaker/held-out) killed 16/16; 1 mutant caught only by the full arm |
| **E2** | Verifier calibration: mutation score + judge-planted bug | The verification corpus is non-trivial and sensitive to a planted defect | Mutation score **0.975** (39/40 killed over 422 cases; threshold 0.8); planted mutant M-01 (`*` → `/`) detected by 232/540 cases and shrunk/reported |
| **E3** | Healthy control: ineligible packages yield zero proposals; no-tests repo yields zero proposals | The system doesn't propose work where it shouldn't | Demo scan: 2 eligible (`ms`, `classnames`), 4 refused with explicit reason codes; 0 proposals for refused; with `baselineTestCount=0` scan proposes 0 candidates; refusal fixture `vitest@4.1.12` → REFUSED (`R_SIDE_EFFECT`) |
| **E4** | Poisoned candidates vs recorded corpus | Known semantic defects are caught and minimized | 8/8 poisoned candidates detected (100%); 8 counterexamples shrunk to a smaller input |
| **E5** | Tamper suite: proof, signature, Gate, ledger, candidate, contract, artifacts, whitelist | Historical edits to evidence are detectable | 9/9 tamper attempts blocked/rejected; each rejection identifies the violated check |
| **E6** | Baseline contamination | Test regressions, pre-existing failures, removed/renamed tests, status changes are handled correctly | 4/4 baseline-contamination scenarios behaved as required |
| **E7** | Missing evidence & refusals | Every refusal reason is explicit; no false ships | 12/12 refusal rules returned the expected code; clean input stays ELIGIBLE; refusal fixture verified (REFUSED, no candidate/PR artifacts) |
| **E8** | Fault injection | The loop fails closed on hangs, crashes, invalid model output, budget exhaustion, cancellation, missing Gate evidence | 6/6 fault scenarios (F1–F6) failed closed correctly |
| **E9** | Replay determinism | Replay is reproducible offline | Two independent bundle replays produced byte-identical canonical reports: 540 differential cases, 0 mismatches, similarity 0.1593; exit codes 0/0 |
| **E10** | Clean-copy test | The repo works from a fresh copy: `npm ci`, demo install, `npm test`, `npm run judge-check`, `npm run build:web` | Produced by `npm run clean-copy-check` → `evals/results/e10-clean-clone.json`; reported `pending` until that artifact exists. Not counted as passed otherwise |
| **E11** | Value & claims | Removal deltas are real; every published number matches an artifact | Value from Gate report (1 package removed, 0 transitive, 0 install scripts, install bytes delta −6,721, replacement 54 LOC in 1 file) and claims check: **21/21 verified** across the shipped docs |

Latest raw results: `evals/results/summary.md` and `evals/results/results.json`.

## Fixture anchors used by the evals

From `evals/fixtures/trial-ms` (ms@2.1.3, committed, scripted provider disclosed):

- **540 differential checks**, **0 mismatches** across captured, Breaker, regression and held-out corpora.
- Repository tests **70 → 143** with **73 permanent** behavioral tests added, 0 failures.
- Mutation calibration **0.975** = **39/40** compiled mutants killed over 422 cases (threshold 0.80; survivor M-38 is noted as suspected-equivalent and still counted).
- Clean-room similarity **0.1593** (threshold < 0.20).
- Gate **12/12** checks pass → Gate PASS.
- One counterexample **CX-001** `target("1y")` found and fixed in **candidate v2**; loop stats: **1 repair round**, **2 Breaker rounds**, **303 breaker inputs**.
- Proof anchors **37 evidence records**; approval and shipping append two more to the same chain (39 total).
- Install delta **6,721** bytes removed for this target; 54 LOC replacement.
- Refusal fixture `vitest@4.1.12`: **REFUSED**, code **R_SIDE_EFFECT** (+ `R_LIKELY_TOO_LARGE`), no candidate, no PR.

All of the above are re-read from JSON artifacts on every `npm run claims-check`; the patterns must also appear verbatim in the shipped docs (README.md, SUBMISSION.md, docs/*.md, evals/README.md).

## What each experiment does

### E1 — Verifier-arm ablation (`e1-ablation.json`)

Generates deterministic mutants of the ms candidate (in-house mutation engine), compiles them, and runs two verification arms against the same mutants:

- **Arm A**: public captured corpus only (72 cases).
- **Arm B**: full Gate verification corpus (540 cases — captured, Breaker, regression, deterministic generators, held-out).

Compares killed sets. Result: 15/16 vs 16/16; one mutant is caught only by the full arm. This is an offline ablation of verification arms — not a live LLM-vs-single-agent benchmark (no LLM is used anywhere in the evals).

### E2 — Verifier calibration (`e2-verifier-calibration.json`)

Reads the recorded mutation report (score 0.975, 39/40, 422 cases) and independently plants mutant M-01 (`*` → `/`) into the candidate, runs the recorded corpus and shrinker. Confirms the mutant is detected by 232/540 cases and the shrinker returns a reduced input expression.

### E3 — Healthy control (`e3-healthy-control.json`)

Runs the analyzer/policy scan over the demo repo and checks that only eligible packages get proposals (2 eligible, 4 refused, 0 proposals for refused); runs the same scan with `baselineTestCount=0` and requires 0 candidates; verifies the recorded vitest refusal fixture as REFUSED (`R_SIDE_EFFECT`).

### E4 — Poisoned candidates (`e4-poisoned-candidates.json`)

Applies eight targeted semantic defects to the candidate (off-by-one, rounding, unit handling, etc.), compiles each, runs the recorded verification corpus through the oracle/differential comparison, and requires detection + a shrunk counterexample. 8/8 detected.

### E5 — Tamper suite (`e5-tamper-suite.json`)

Clones the fixture bundle and performs nine tampering scenarios: altered proof field, corrupted signature, altered Gate report, altered ledger record, truncated ledger, altered candidate file, altered contract, artifact/hash mismatch, and whitelist/diff violation. Each must fail verification with the violated check identified. 9/9 blocked.

### E6 — Baseline contamination (`e6-baseline-contamination.json`)

Patches stored Gate inputs to simulate contaminated baselines: newly failing test, pre-existing failure, removed/renamed test, status change — plus the clean control. Re-evaluates the Gate deterministically; 4/4 behave as required.

### E7 — Missing evidence & refusals (`e7-missing-evidence-refusals.json`)

Exercises all 12 refusal rules with targeted synthetic inputs and checks each returns its expected reason code; the clean control stays ELIGIBLE; the recorded refusal fixture verifies as REFUSED with no candidate/PR artifacts; zero false ships.

### E8 — Fault injection (`e8-fault-injection.json`)

Runs the loop/provider edge cases:

- F1 provider hang (timeout),
- F2 provider crash,
- F3 invalid model JSON,
- F4 budget exhaustion,
- F5 cancellation,
- F6 missing Gate evidence.

All six must fail closed: no SHIPPED, no PR artifacts, explicit outcome/error. 6/6.

### E9 — Replay determinism (`e9-replay-determinism.json`)

Runs two independent offline bundle replays of `trial-ms` in clean temp directories and compares canonicalized reports (excluding timestamps/durations). Both must be ok, exit 0, and byte-identical: 540 differential cases, 0 mismatches, similarity 0.1593.

### E10 — Clean-copy test (`e10-clean-clone.json`)

`npm run clean-copy-check` copies the repository (excluding `node_modules`, `.git`, `.cutloose`, `.next`, `dist`, `out`, `coverage`, `*.tsbuildinfo`, `judge-report.json`) into a fresh temp directory and runs with `CI=1`:

1. `npm ci --no-audit --no-fund --prefer-offline`
2. `npm run prepare:demo` (installs `examples/demo-repo`)
3. `npm test`
4. `npm run judge-check` (which itself runs tests, proofs, full replay, planted-bug, tamper/refusal, claims)
5. `npm run build:web`

Writes `evals/results/e10-clean-clone.json` with each step's name, command, exit code, duration, timeout flag and output tail. `ok` is true only if every step exited 0. The temp copy is removed on success unless `--keep`; `--dir <path>` chooses the copy location. If the artifact is absent, E10 is reported as `pending`; if present and failed, `attention` — never `ok`.

### E11 — Value & claims (`e11-value-claims.json`)

Reads the Gate report's value metrics (packages removed, transitive removed, install scripts removed, install bytes delta, candidate files/LOC, dependency count before/after) and runs the claims checker over `evals/claims.json` and the shipped docs. Every claimed number must re-read equal from its artifact, and each required doc pattern must appear in the docs. 21/21 claims pass. `[claim:<id>]` markers in docs are validated against the manifest (unknown IDs fail).

## Claims manifest (`evals/claims.json`)

Each entry names:

- `artifact` — committed JSON file,
- `jsonPath` — minimal JSONPath into it (`$.metrics.differentialCases`, `$[0].inputExpr`, …),
- `equals` / `min` / `max` — expected value/bounds,
- `docPatterns` — exact substrings that must appear in shipped docs (so prose cannot drift from artifacts),
- optional `retired: true` — the text must be absent.

The checker reads these doc files: `README.md`, `SUBMISSION.md`, `docs/*.md`, `evals/README.md`. Run it alone with `npm run claims-check` (add `-- --json` for machine output, `--only <ids>` for a subset, `--root <path>` for another checkout).

## Reproducing from scratch

```bash
npm ci
npm run prepare:demo
npm run fixtures              # regenerate committed fixtures (deterministic scripted provider)
npm run clean-copy-check      # E10 artifact
npm run eval                  # E1–E11 + summary
npm run judge-check           # full offline judge path incl. full replay and tamper suite
```

Fixture regeneration uses the real installed `ms@2.1.3` in `examples/demo-repo` and the deterministic scripted provider (`scripts/lib/scripted-provider.ts`); it takes a few minutes and rewrites `evals/fixtures/*`. Numbers may only change if the demo dependency tree or the scripted provider changes — in which case `claims-check` fails until docs/claims are updated to the new artifacts.

## Honest limitations of the evals

- E1–E9, E11 are experiments on one target (`ms@2.1.3`) and synthetic defects generated in-house; they are not a cross-package or cross-repository benchmark. E3 covers scan/refusal behavior on the demo repo's six direct dependencies.
- E10 depends on npm registry availability for `npm ci` and demo install; its artifact records exactly what ran, including failures.
- No evaluation compares Cutloose to another tool, and none uses a live LLM.
