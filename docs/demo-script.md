# Demo script — 4½ minute technical walkthrough

Target length: **3–5 minutes** (this script is ~4:30 spoken). Record at 1440×900 or 1080p with the dashboard on `http://localhost:3000` (dark theme by default). The dashboard opens in the **workspace** — only repositories and trials saved on this machine, no demo data. For this walkthrough, open the demo from the subtle **Open the demo** link on the clean onboarding page (or `/api/mode?mode=demo&next=%2F`); a sticky banner marks the demo as committed fixture data, and **Exit demo** returns to your workspace.

**Before recording**

```bash
npm ci
npm run prepare:demo        # installs examples/demo-repo (incl. ms@2.1.3, vitest)
npm run judge-check         # optional: pre-warm and confirm everything is green
npm run dev                 # http://localhost:3000
```

Optional second terminal for CLI shots: `npx cutloose --help`, `npx cutloose judge-check` (or `npm run claims-check`). Have `evals/results/summary.md` and the `docs/` folder available in tabs.

**Hard rule:** say out loud that the committed fixture was produced with a disclosed deterministic scripted provider (no LLM calls, no keys), while baseline, Watch, differential oracle, shrinking, Gate, mutation calibration, similarity, ledger, Ed25519 proof, approval, patch and replay are real. Do not imply a live LLM trial is shown unless you actually run one with a configured provider.

---

## 0:00–0:20 — The problem

**Screen:** title slide or dashboard home.

**Say:**
"Every codebase carries dependencies it barely uses. Dependabot and Renovate help you *update* them; they never ask whether the dependency should exist at all. Cutloose asks the harder question — can we delete this package and prove the behavior stayed the same? — and it only ships a change after adversarial verification and a human approval."

## 0:20–0:40 — The product in one view

**Screen:** Dashboard (`/`). Point at the honest-outcomes card and the metric cards.

**Say:**
"Cutloose is an autonomous dependency-removal loop with a deterministic core. Agents propose; a locked oracle, a twelve-check Gate and offline replay decide truth. Every run ends in one of five honest outcomes: SHIPPED after approval, AWAITING_APPROVAL, UNPROVEN, REFUSED, or FAILED — never a silent merge. The dashboard you see is reading committed fixture bundles in the demo view; it runs on this machine and reads its data from local files."

## 0:40–1:10 — Pick a target and see refusals are first-class

**Screen:** Repos → `pulse-deploy` (`examples/demo-repo`) → Candidates.

**Say:**
"The demo app is a small deploy-status CLI with six direct dependencies and seventy tests. Cutloose scanned seventy-seven packages in the tree. Two are eligible: `ms` and `classnames`. Four are refused with explicit codes — `vitest` is refused with `R_SIDE_EFFECT` and `R_LIKELY_TOO_LARGE` because it touches the network, process and timers and is far too large for a clean-room shim. Refused packages never reach an agent and never produce a proposal. That refusal fixture is committed and verified too."

**Do:** open the `vitest` refusal drawer / refusal trial, briefly show the reason string.

## 1:10–2:20 — The loop, live or on the fixture

**Screen:** Trial `tr_01MAPG87WB8NSTTK6B9V6WDYRS` (ms@2.1.3) — Overview / Trace. Or, in the workspace, add `examples/demo-repo` and start a fresh trial from the wizard: New trial → `ms@2.1.3` → Review → Start trial.

**Say:**
"Here is the whole loop on `ms@2.1.3`. Watch: the app's tests run with the real package wrapped in a recorder, producing the behavioral contract and seventy-two public cases. Build: the Builder — here the disclosed scripted provider — writes a clean-room shim from that contract only, never seeing the original source. Break: the Breaker proposes adversarial inputs. With 303 breaker inputs over 2 Breaker rounds, it finds CX-001: `target("1y")` returns 365 days in candidate v1 but 365.25 days — a Julian-year bug. The input is shrunk and stored as a counterexample. Repair: the Builder receives the open counterexample, produces candidate v2, and the case becomes a permanent regression."

**Do:** click the counterexample card, show expected vs actual, then the Trace timeline.

**Say:**
"Then Gate runs. Twelve deterministic checks, 12/12 pass: 540 differential checks with 0 mismatches across captured, Breaker, regression and held-out corpora; tests go 70 → 143 with 73 permanent behavioral tests added; mutation calibration scores 0.975, killing 39/40 mutants over 422 cases; clean-room similarity is 0.1593 against a 0.20 limit. That's Gate PASS."

## 2:20–3:00 — Proof and tamper evidence

**Screen:** Gate tab, then Proof tab. Scroll the verify strip and the evidence ledger.

**Say:**
"Nothing is trusted because a model said so. The proof bundle is signed with Ed25519 and anchors a hash-chained ledger — 37 evidence records at signing, with approval and shipping extending the same chain. Every artifact, the contract, the corpora, the candidate files and the Gate report are bound by hash. The dashboard re-verifies the chain and signature in the browser-adjacent server runtime, and the CLI `verify-proof` does the same offline."

**Do (optional, strong):** in a terminal, edit one byte of a copy of `proof.json` or an evidence line, run `npx cutloose verify-proof <copy> --bundle <copy-dir>`, show it fail with the violated check (tamper suite T1–T9 covers these nine attacks; 9/9 blocked).

## 3:00–3:40 — Human approval, never auto-merge

**Screen:** Approval panel (if recording a fresh live trial, it pauses at AWAITING_APPROVAL; otherwise show the shipped fixture's approval evidence and PR plan).

**Say:**
"When Gate passes, Cutloose stops. `AWAITING_APPROVAL` means no branch, no PR, no patch has been applied. The approval panel shows the change, the known gaps — none reported here — the generated tests, the replay command, and the honesty note. Human approval is locked on in the policy schema and auto-merge does not exist. Approve, and only then does it prepare a local reviewable patch — or open a PR on a new branch when a GitHub token is configured. The diff is whitelisted: the shim, mechanical import rewrites, manifest/lockfile, generated tests and the proof artifact only. Existing tests cannot be touched."

**Do:** show the Diff tab whitelist callout and `changes.patch`; then show the approval evidence chip on the Overview.

## 3:40–4:15 — Replay is the mic drop

**Screen:** Replay tab. Toggle full replay on (demo dependencies installed), press Run; or play the pre-run result for time.

**Say:**
"The last line of defense is re-execution. Replay needs no keys and no models. It restores the original package in a temp copy of the repo, recompiles the candidate, re-runs every differential case, re-runs baseline tests, applies the change set, re-runs the tests and typecheck, re-checks the whitelist, regenerates mutants and recomputes the Gate. If a single recorded metric drifts, replay fails. In full mode that's twenty-four checks passing here; in bundle-only mode repository checks are marked skipped and never counted as passed."

**Do:** show the check table (`Pass` chips), and optionally run `npm run judge-check` in the terminal to show tests + proofs + replay + planted bug + tamper suite + claims check.

## 4:15–4:35 — Honest limits and close

**Screen:** docs Limits page (`/guide`) or README results table.

**Say:**
"What Cutloose does not claim: surviving the Breaker is strong evidence, not mathematical proof; verification is bounded to the exercised corpus; it handles one pure npm package at a time; the child-process sandbox is not a VM; and the committed fixture used a scripted provider, clearly labeled everywhere. Every number on screen comes from a committed artifact and is checked by the claims checker — 21 claims, with the exact numbers re-read from JSON on every judge run."

**Close:**
"Keep the behavior. Cut the dependency. Cutloose makes deleting code the safe, provable path — with a human always on the button."

---

## Shot list summary

| Time | Screen | Beat |
|---|---|---|
| 0:00 | Title | Problem: updating vs removing |
| 0:20 | `/` Dashboard | Honest outcomes, workspace |
| 0:40 | `/repos/…/candidates` + refusal | Eligibility, explicit refusal codes, no proposals for refused |
| 1:10 | Trial overview / Trace / wizard | Watch → Build → Break → Repair, CX-001, budgets |
| 2:20 | Gate + Proof tabs | 12/12 Gate PASS, mutation 0.975, proof, ledger 37 evidence records |
| 3:00 | Approval / Diff | Human gate, no auto-merge, whitelist |
| 3:40 | Replay tab / terminal | Offline full replay, skipped ≠ passed, judge-check |
| 4:15 | Docs limits | Bounded claims, scripted disclosure, close |

## Fallback clips (if time is short)

- **CLI-only path (30 s):** `npx cutloose scan`, `npx cutloose trial ms@2.1.3`, `npx cutloose approve <trial> --yes`, `npx cutloose replay <trial> --offline`, `npx cutloose verify-proof ...`.
- **Tamper failure (15 s):** T1–T9 in `npm run judge-check` output.
- **Planted-bug calibration (15 s):** E2/judge-check shows M-01 (`*` → `/`) detected by 232/540 cases and shrunk to `target(1234)`.
- **Refusal fixture (10 s):** `refusal-vitest` proof outcome REFUSED, code R_SIDE_EFFECT, no candidate/PR artifacts.

## Words to avoid

- Don't say "proves identical behavior" — say "agreed on every executed check" / "strong evidence".
- Don't call the fixture "an LLM run" — say "deterministic scripted provider, disclosed".
- Don't say "auto-merges" — it never merges; approval is mandatory.
- Don't quote any number that is not in `evals/claims.json` or a committed result artifact.
