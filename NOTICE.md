Third-party components, assets and disclosures
===============================================

Cutloose is built for the Zyrelyx Global AI Hackathon (December 2026). This file
lists the third-party open-source components used by the project, the assets
created for the demo, and every staged or scripted element so judges can
separate real execution from planted calibration material.

1. Runtime & development dependencies
-------------------------------------

All dependencies are declared in the repository's package.json / package-lock.json
files. Direct dependencies:

- next 16.5.3 (MIT) — dashboard framework (apps/web)
- react 19.3.1, react-dom 19.3.1 (MIT) — dashboard UI runtime
- lucide-react 1.96.0 (ISC) — dashboard icons
- typescript 5.9.3 (Apache-2.0) — type checking, compiler API used by the analyzer,
  static scanner and AST rewrite tooling
- zod 4.x (MIT) — schema validation for contracts, value specs and cases
- yaml 2.x (ISC) — .cutloose.yml parsing/serialization
- fast-check 5.x (MIT) — deterministic property/edge-case generators (oracle corpus)
- commander 12.x (MIT) — CLI argument parsing
- tsx 4.x (MIT) — TypeScript script runner (CLI, demo runner, scripts)
- esbuild 0.28.x (MIT) — bundling the small browser-side test helper and oracle
  runner used inside child processes
- vitest 4.1.12 (MIT) — unit/integration test runner; also the demo repository's
  test runner and the target of the committed refusal fixture
- @types/node, @types/react (MIT) — type definitions

Transitive dependencies are pinned in package-lock.json and inherit their
upstream licenses. The demo repository (examples/demo-repo) depends on
ms@2.1.3 (MIT) and classnames@2.5.1 (MIT) from the public npm registry; both are
real, unmodified npm packages installed from the registry lockfile. ms@2.1.3 is
the target of the verified-removal fixture; classnames is an eligible candidate
that is never trialed in the committed fixtures.

2. Demo assets created for this submission
------------------------------------------

- examples/demo-repo ("pulse-deploy"): a purpose-built TypeScript application
  (deployment-window planner + incident timeline toolkit) with 70 baseline
  Vitest tests. It was written for this hackathon to exercise ms@2.1.3 across
  realistic duration parsing/formatting call sites. It is not a third-party
  repository.
- evals/fixtures/trial-ms: a committed, self-contained trial bundle produced by
  `npm run fixtures` against examples/demo-repo.
- evals/fixtures/refusal-vitest: a committed refusal bundle produced by the same
  script for vitest@4.1.12.
- evals/fixtures/demo-scan.json: the committed scan of examples/demo-repo.
- CUTLOOSE.md: the product and engineering specification authored for this
  project.

3. Scripted provider (honest disclosure)
----------------------------------------

The committed fixtures and the pre-connected demo repository use a deterministic
SCRIPTED model provider, not an LLM (see scripts/lib/scripted-provider.ts):

- The scripted Builder writes an ms-compatible shim with one intentional
  defect: `const YEAR = 365 * DAY` instead of 365.25 days. On repair it writes
  the corrected constant.
- The scripted Breaker submits a fixed list of unit spellings, length
  boundaries, rounding/pluralization thresholds and error inputs.

Everything else runs for real and is re-executed by replay and judge-check:
the demo repository's baseline tests, import analysis and eligibility, Watch
call capture, the locked oracle process, the differential corpus (captured,
Breaker, regression, held-out, edge), counterexample shrinking, the Gate
(G0–G11), in-house mutation calibration, clean-room similarity, repository test
regression, typecheck, diff whitelist, secret scan, hash-chained evidence
ledger, Ed25519 proof signature, human approval, local patch preparation and
offline replay. No result in the fixtures is hand-written.

Live trials on connected repositories use a real model provider configured via
environment variables (OpenAI-compatible, Anthropic, Groq or Ollama); no LLM
API keys were available in the build environment, so no live LLM trial result
is claimed.

4. Staged calibration elements
------------------------------

- CX-001 in the ms fixture: `target("1y")` returns 31557600000 for the original
  package and 31536000000 for candidate v1, because of the scripted 365-day
  year defect. It is caught by the captured corpus during the trial, shrunk and
  fixed in candidate v2. This is a deliberately planted, disclosed defect used
  to demonstrate the Builder/Breaker/Repair loop; the numbers come from actual
  execution of the oracle, candidate and tests.
- E2 in evals/run.ts applies a generated mutant (M-01, `*` → `/`) to the
  replacement after the trial to verify the corpus and shrinker catch planted
  bugs. This is a calibration experiment, clearly labelled as such in
  evals/results/e2-verifier-calibration.json and the docs.
- E4 applies eight synthetic poisoned candidates with semantic defects to the
  recorded verification corpus; all are detected and shrunk.
- The refusal fixture uses the real vitest@4.1.12 package and is refused by the
  real analyzer rules (`R_SIDE_EFFECT`, `R_LIKELY_TOO_LARGE`) during eligibility.

5. Services and network use
---------------------------

- Offline judge path (tests, judge-check, replay, verify-proof, evals E1–E11)
  makes no network calls and requires no API keys.
- The dashboard and engine contact the npm registry only when the user runs
  package installs (prepare:demo / repo setup), and GitHub's REST API only when
  a human approves a trial in AWAITING_APPROVAL while GITHUB_TOKEN/GH_TOKEN is
  configured. No Cutloose-hosted service exists; nothing is uploaded by default.
- No user data, telemetry or analytics are collected.

6. AI assistance disclosure
---------------------------

Portions of the code and documentation were drafted with AI coding assistance
and reviewed/tested by the author, in line with the hackathon rules. The
system's architecture, verification claims and published numbers are backed by
the committed code, tests, scripts and artifacts in this repository and can be
re-executed offline with `npm run judge-check`.

7. License
----------

Cutloose is released under the MIT License (see LICENSE).
