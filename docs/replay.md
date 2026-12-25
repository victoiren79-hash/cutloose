# Replay & offline verification guide

Replay re-executes the deterministic checks from stored artifacts. It needs **no API keys**, makes **no network calls**, and calls **no models**. If recomputed results drift from the recorded proof, replay fails (exit code 12) and the proof is flagged invalid.

## Quick commands

```bash
# Everything at once (tests, proofs, full replay, planted bug, tamper suite, claims)
npm run judge-check

# Replay a store trial or a committed fixture bundle
npx cutloose replay tr_01MAPG87WB8NSTTK6B9V6WDYRS --offline
npx cutloose replay --bundle evals/fixtures/trial-ms --offline
npx cutloose replay tr_01MAPG87WB8NSTTK6B9V6WDYRS --offline --require-full
npx cutloose replay tr_01MAPG87WB8NSTTK6B9V6WDYRS --offline --bundle-only
npx cutloose replay tr_01MAPG87WB8NSTTK6B9V6WDYRS --offline --no-mutation

# Verify a proof alone or with a bundle
npx cutloose verify-proof evals/fixtures/trial-ms/artifacts/proof.json --bundle evals/fixtures/trial-ms

# Export a self-contained bundle from the store
npx cutloose export <trial-id> ./my-bundle

# JSON output (machine-readable report)
npx cutloose replay --bundle evals/fixtures/trial-ms --json
```

CLI flags: `--bundle <dir>`, `--require-full`, `--bundle-only`, `--no-mutation`, `--fast` (skip mutation), `--keep-work-dir`, `--timeout <seconds>`, `--json`. Global flags include `-C/--repo` (repository checkout for repository-level replay), `--store`.

Exit codes: `0` replay passed · `12` replay/verify mismatch or failure · `2` usage/config · `1` other error.

## Modes

| Mode | What runs | When |
|---|---|---|
| `full-replay` | R0–R6 (bundle checks) **and** R7–R13 (copy repo to temp workspace, restore original package, baseline tests, apply changes, after tests, typecheck/build, whitelist, Gate recompute) | Repository checkout and installed dependencies available and `full` requested (`--require-full` / default) |
| `bundle-replay` | R0–R6 only; repository checks R7–R11 are **skipped** (reported `SKIPPED`, never counted as passed) | `--bundle-only`, or dependencies/checkout unavailable, or `full: false` from the dashboard |
| `hashes-only` | Integrity checks only (used for refused/non-candidate outcomes) | Non-gate outcomes (e.g., `REFUSED`) |

The dashboard's Replay tab runs the same CLI server-side. By default it offers full replay when the demo repository dependencies are installed (typically 30–90 seconds) and bundle-only otherwise; the toggles let you disable repository checks or mutation calibration. The result table shows every check ID with Pass/Fail/Skipped and detail.

## What replay checks

### Bundle integrity (P1–P11) and standalone (S1–S5)

- Required files exist and parse (trial, proof, gate report, evidence ledger, artifacts, contract, corpora, candidate, counterexamples).
- Every artifact hash in `trial.artifacts` matches the file bytes; `proof.json` matches its recorded hash.
- Evidence ledger chain is valid (`hash = sha256(prevHash + canonicalJson(recordWithoutHash))`), IDs are sequential, and the proof anchors a **valid prefix**: `evidence[proof.evidence.count - 1].hash === proof.evidence.headHash`. Later records (human approval, shipping) may extend the chain without invalidating the anchor.
- Proof signature is valid Ed25519 over canonical JSON; standalone content hash is computed from canonical proof fields.
- Contract hash matches its body and the proof; public and held-out corpus hashes match the proof; candidate files match the proof's SHA-256 hashes; Gate report equals the proof's bound Gate; counterexamples are all closed (no OPEN) and equal the proof's counterexamples; outcome/target/trial binding matches the trial record (SHIPPED/AWAITING_APPROVAL ↔ proof outcome SHIPPED; refused/unproven/etc. ↔ proof outcome).
- Missing or extra files are detected.

### Recompute (R0–R13)

- **R0** non-gate outcomes: hashes/integrity only.
- **R1** restore the original package from `original-package.json` and verify its file hashes/SHA-256; any mismatch fails.
- **R2** compile the candidate shim files (TypeScript transpile / module load in a sandboxed helper).
- **R3** differential replay: re-execute the recorded corpus against the restored original package and the compiled candidate in isolated child processes. Expected outcomes must match the recorded corpus (expected-drift is flagged separately), and candidate outcomes must match the oracle with 0 mismatches over all captured, Breaker, regression, held-out and deterministic cases. Non-strict message-only differences are reported as known gaps per policy.
- **R4** determinism: repeat a sample/re-run and ensure stable outcomes.
- **R5** similarity: recompute clean-room 5-gram similarity vs the original source snapshot and compare with the recorded Gate metric.
- **R6** mutation calibration: re-generate mutants from the candidate, recompile them, run the verification corpus and recompute score/killed/total; compare with recorded mutation report/Gate. (`--no-mutation`/`--fast` skip this; the check is reported skipped.)
- **R7** pristine workspace: copy the repository checkout to a temp workspace and overlay the recorded original package into `node_modules/<target>`.
- **R8** baseline tests: run the repository's test suite on the pristine workspace and compare per-test pass/fail/skip totals and names with the recorded baseline.
- **R9** apply changes: write the recorded `changes.json` change set into a fresh copy of the workspace (whitelisted paths only).
- **R10** after tests: run tests again and compare with recorded after-change snapshot; require 0 failures, no new failures, no missing/status-changed tests, and matching counts; count new tests added.
- **R11** typecheck & build: re-run the configured commands in the patched workspace (local `node_modules/.bin` prepended to PATH so behavior is independent of how replay was launched). `--no-mutation` does not affect this.
- **R12** whitelist + manifest: recompute changed-file fingerprints, check allowed paths and manifest/lockfile edits, existing tests unchanged.
- **R13** Gate recompute: evaluate G0–G11 from the re-executed evidence and compare every check status/metric with the recorded Gate and the proof's bound Gate. Any divergence is reported with the specific check IDs and fails replay.

Skipped checks (e.g., R7–R11 in bundle-only mode) are listed as skipped and never counted toward "passed". `--require-full` turns missing repository prerequisites into a failure instead of a skip.

### `verify-proof` (offline proof check)

`cutloose verify-proof <proof.json> [--bundle <dir>]` runs standalone checks S1–S5 and, when the proof's trial is in the local store or `--bundle` is supplied, also runs the full bundle integrity checks (B-P1…B-P11) and checks that the proof matches the recorded proof/trial. Exit 0 if all executed checks pass, 12 otherwise.

## Determinism

E9 runs two independent bundle-only replays of `trial-ms` and compares canonical JSON reports: both produce 540 differential cases, 0 mismatches, similarity 0.1593, and byte-identical canonical reports (timestamps/durations excluded from the canonical comparison). The dashboard's Replay panel displays the recomputed-vs-recorded summary and flags any mismatch in red.

## Tamper & calibration in the judge path

`npm run judge-check` includes:

- **T1–T9 tamper attempts** against a cloned fixture bundle:
  1. alter a proof outcome/field,
  2. corrupt the Ed25519 signature,
  3. alter the Gate report verdict/metrics,
  4. alter an evidence ledger record payload,
  5. truncate/remove a ledger record,
  6. alter a candidate file,
  7. alter the contract (or corpus hash source),
  8. remove/tamper an artifact hash,
  9. whitelist/diff violation.
  Each must fail bundle verification with the violated check identified.
- **Planted-bug calibration:** applies generated mutants to the candidate and runs the recorded corpus. It must detect a mutant (non-equivalent), report mismatch count, first counterexample and a shrunk input. In the committed run, mutant M-01 (`binary operator * -> /`) is detected by 232/540 cases and shrunk. This is explicitly a calibration experiment, not a product result.
- **Refusal fixture checks:** `refusal-vitest` must verify as REFUSED with `R_SIDE_EFFECT`, no candidate and no PR artifacts; tampering with it must fail verification.

## Replay limitations

- Full replay requires the repository checkout and installed dependencies. Without them, bundle-only replay skips R7–R11 and says so; it still verifies integrity and re-executes R1–R6.
- R3/R6 rely on compiling candidate/mutants with the same TypeScript/new Function environment available on the machine; exotic host-dependent code may fail to compile and therefore fail replay (fail closed).
- Replay uses temporary directories under the OS temp dir or `.cutloose/tmp`; `--keep-work-dir` retains them for debugging.
- Replay never modifies the original repository checkout or the trial bundle; it works on copies and temp dirs.

## Reading a replay report

The JSON report (`--json`) contains:

```jsonc
{
  "schemaVersion": "1.0",
  "trialId": "tr_…",
  "proofId": "pf_…",
  "outcome": "SHIPPED",
  "ok": true,
  "mode": "full-replay",            // or "bundle-replay" | "hashes-only"
  "durationMs": 88541,
  "checks": [
    { "id": "R1", "name": "Original package restored", "ok": true, "message": "…" },
    { "id": "R11", "name": "Typecheck & build re-executed", "ok": true, "message": "typecheck passed; build not configured" }
  ],
  "recomputed": {
    "totalCases": 540, "matched": 540, "mismatches": 0,
    "baselineTests": { "passed": 70, "failed": 0, "skipped": 0, "total": 70 },
    "afterTests": { "passed": 143, "failed": 0, "skipped": 0, "total": 143 },
    "newTests": 73, "typecheckOk": true,
    "mutationRecomputed": true, "mutationScore": 0.975, "mutationKilled": 39, "mutationTotal": 40,
    "similarityScore": 0.1593, "gateVerdict": "PASS",
    "gateChecks": [{ "id": "G0", "status": "PASS" }, …],
    "gateMetricDrift": []
  },
  "notes": ["…"]
}
```

A failure sets `ok: false` and includes the failing check messages (e.g., drift details like `G6: recorded PASS → recomputed FAIL`). The CLI prints `REPLAY PASSED`/`REPLAY FAILED` and exits accordingly.
