import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen } from "lucide-react";
import { CodeBlock } from "@/components/CodeBlock";

export const metadata: Metadata = { title: "Docs & glossary" };

const SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "modes", label: "Workspace vs demo" },
  { id: "verification", label: "How verification works" },
  { id: "gate", label: "Gate checks G0–G11" },
  { id: "counterexamples", label: "Counterexamples" },
  { id: "fixture", label: "The committed fixture" },
  { id: "eligibility", label: "Eligibility & reason codes" },
  { id: "replay", label: "Replay offline" },
  { id: "security", label: "Security model" },
  { id: "limits", label: "Limits" },
  { id: "glossary", label: "Glossary" },
  { id: "faq", label: "FAQ" },
];

const GLOSSARY: { term: string; meaning: string }[] = [
  { term: "Trial", meaning: "One attempt to remove one package version from one repository, bounded by budgets and ending in an outcome." },
  { term: "Builder", meaning: "Agent that writes a clean-room replacement shim and repairs it when shown open counterexamples." },
  { term: "Breaker", meaning: "Adversarial agent that proposes inputs to expose differences between the original package and the replacement." },
  { term: "Oracle", meaning: "Locked runner around the original package. It decides expected behavior; it is never modified by agents." },
  { term: "Contract", meaning: "Frozen behavioral spec produced by Watch: used symbols, signatures, import styles, captured cases, purity constraints, hashes." },
  { term: "Public corpus", meaning: "Captured calls plus deterministic generated/edge cases visible to Builder and Breaker." },
  { term: "Held-out corpus", meaning: "Sealed inputs generated from the contract, run only by the Gate to estimate generalization." },
  { term: "Counterexample", meaning: "Minimized input where original and candidate disagree, with expected vs actual outcomes and evidence links." },
  { term: "Regression case", meaning: "A counterexample that was fixed, kept permanently in the corpus to prevent reintroduction." },
  { term: "Gate", meaning: "Deterministic checks G0–G11 that compute PASS/FAIL from recorded evidence and metrics." },
  { term: "Evidence ledger", meaning: "Append-only hash-chained records: each hash = sha256(prevHash + canonicalJson(record))." },
  { term: "Proof bundle", meaning: "Signed JSON (Ed25519) summarizing contract, corpora, candidate, loop, Gate, gaps and ledger head." },
  { term: "Mutation calibration", meaning: "G7: mutate the replacement, compile mutants, run the corpus; score = killed / total, conservatively." },
  { term: "Clean-room similarity", meaning: "G8: 5-gram similarity between candidate source and original package source." },
  { term: "Known gaps", meaning: "Behavior deliberately left behind, declared by the Builder and shown in the proof and approval panel." },
  { term: "Replay", meaning: "Deterministic re-execution of stored checks from a bundle; no keys, no models; drift = invalid." },
  { term: "SHIPPED", meaning: "Gate passed, proof signed, human approved; a PR or patch was prepared. Nothing auto-merged." },
  { term: "UNPROVEN", meaning: "The loop stopped without enough evidence to prove behavior. No PR was opened." },
  { term: "REFUSED", meaning: "Policy outcome: the package is not eligible. No candidate was built; no PR exists." },
];

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} style={{ scrollMarginTop: 76 }}>
      {children}
    </h2>
  );
}

export default function DocsPage() {
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">Documentation</div>
          <h1 className="page-title"><BookOpen size={22} aria-hidden="true" /> Docs &amp; glossary</h1>
          <p className="page-sub">
            How Cutloose proves a dependency removal, what each artifact means, how to replay everything offline, and where the limits are. The same content lives in <span className="mono">docs/</span> in the repository.
          </p>
        </div>
      </div>

      <nav className="doc-nav" aria-label="On this page">
        {SECTIONS.map((s) => (
          <a key={s.id} href={`#${s.id}`}>{s.label}</a>
        ))}
      </nav>

      <div className="card">
        <div className="card__body">
          <div className="prose">
            <H2 id="overview">Overview</H2>
            <p>
              Cutloose removes risky npm dependencies by replacing them with clean-room code — and then <strong>attacks its own replacement until the evidence holds</strong>. Two agents propose: a <strong>Builder</strong> writes the replacement, a <strong>Breaker</strong> hunts for behavioral differences. Neither decides truth. A locked <strong>oracle</strong> runs the original package, and a deterministic <strong>Gate</strong> (G0–G11) computes the verdict from recorded evidence.
            </p>
            <p>
              A trial ends in one of five outcomes: <strong>SHIPPED</strong> (Gate passed, proof signed, human approved — PR/patch prepared), <strong>UNPROVEN</strong> (couldn&apos;t prove it: no PR), <strong>REFUSED</strong> (not eligible: no trial, no PR), <strong>FAILED</strong> (infra error, no changes) or <strong>CANCELLED</strong>. <span className="mono">AWAITING_APPROVAL</span> is the pause between a passing Gate and any human action. UNPROVEN and REFUSED are first-class outcomes, never dressed up as success or as errors.
            </p>
            <p>
              The trial state machine is: <span className="mono">OPEN → BASELINE → ELIGIBILITY → WATCH → BUILD → BREAK ⇄ REPAIR → GATE → AWAITING_APPROVAL → SHIPPED | UNPROVEN | REFUSED | FAILED | CANCELLED</span>. Human approval is always required and auto-merge does not exist.
            </p>

            <H2 id="modes">Workspace vs demo showcase</H2>
            <p>
              The dashboard has two strictly separated views. <strong>Workspace</strong> (the default) shows only repositories and trials saved on this machine — no fixture data is mixed in. On a fresh checkout it starts empty: add a repository (the bundled <span className="mono">examples/demo-repo</span> is a real, addable checkout too), then run a trial. <strong>Demo showcase</strong> is an explicit opt-in from the subtle <em>Open the demo</em> link on the empty workspace or repositories page, or from the docs. It shows only the committed fixture bundles — the complete <span className="mono">ms@2.1.3</span> removal and the <span className="mono">vitest@4.1.12</span> refusal — and is read-only: a banner marks it clearly and <strong>Exit demo</strong> returns to your workspace. The choice is a session cookie (<span className="mono">cutloose_view</span>), so a new session starts in the clean workspace.
            </p>
            <p>
              The hosted deployment is read-only: it carries no saved data and disables actions that spawn local processes (trials, repository scans, approvals, feedback, replay). It opens on a clean landing page whose primary action explains how to run Cutloose on your machine, with the demo as a subtle secondary link. To use Cutloose properly — add a repository, run the Builder/Breaker loop, approve, replay — run it on your machine (see the landing page and <span className="mono">README.md</span>).
            </p>

            <H2 id="verification">How verification works</H2>
            <ul>
              <li><strong>Baseline.</strong> The repository&apos;s existing tests run in the sandbox. A package nobody tests cannot be verified, so trials are refused with <span className="mono">R_NO_BASELINE_TESTS</span>.</li>
              <li><strong>Eligibility.</strong> Static analysis finds used exports and call sites, checks access patterns, reads the package source for side-effect and nondeterminism signals, and applies policy rules. Ineligible packages never reach a Build.</li>
              <li><strong>Watch.</strong> The app&apos;s real calls to the package are recorded in-process and reduced to a behavioral contract: exported symbols, signatures, argument/return kinds, import styles, captured public cases, and purity constraints. A sealed <strong>held-out corpus</strong> is generated from the same contract and never shown to the Builder or Breaker.</li>
              <li><strong>Build → Break ⇄ Repair.</strong> The Builder writes a replacement shim (zero runtime dependencies). The Breaker runs the original package and the candidate side by side in isolated child processes over captured, generated, boundary and regression inputs. Any disagreement becomes a <strong>counterexample</strong>, which is shrunk to a minimal reproducing input and sent back to the Builder. The loop ends when a Breaker round finds no new differences or a budget stops it.</li>
              <li><strong>Gate.</strong> Twelve deterministic checks run over the recorded evidence. Nothing is a model judgment. A passing Gate signs a proof bundle and pauses at <span className="mono">AWAITING_APPROVAL</span>; a failing Gate ends UNPROVEN (or REFUSED for eligibility failures) with no PR.</li>
              <li><strong>Approve.</strong> A human records approval. Only then does Cutloose prepare a branch/patch or open a GitHub PR. It never merges.</li>
            </ul>

            <H2 id="gate">Gate checks G0–G11</H2>
            <div className="table-wrap mb-16">
              <table className="table table--compact">
                <thead><tr><th scope="col">Check</th><th scope="col">Name</th><th scope="col">What it verifies</th></tr></thead>
                <tbody>
                  <tr><td className="mono">G0</td><td>Baseline integrity</td><td>Baseline tests were captured and are reproducible (same pass/fail on re-run).</td></tr>
                  <tr><td className="mono">G1</td><td>Surface completeness</td><td>Every used export exists in the replacement and is callable.</td></tr>
                  <tr><td className="mono">G2</td><td>Differential corpus</td><td>Captured, Breaker, regression, held-out and edge cases all match the oracle with zero mismatches.</td></tr>
                  <tr><td className="mono">G3</td><td>Purity &amp; constraints</td><td>Candidate has no forbidden APIs (network, fs, env, timers, process), respects LOC/file caps, and is deterministic across repeat runs.</td></tr>
                  <tr><td className="mono">G4</td><td>Repo test regression</td><td>Existing tests still pass after the change; new failures are zero; permanent tests were added.</td></tr>
                  <tr><td className="mono">G5</td><td>Diff whitelist</td><td>Only whitelisted paths changed: candidate shim, mechanical import rewrites, manifest/lockfile, generated tests, proof artifact. Existing tests are untouched.</td></tr>
                  <tr><td className="mono">G6</td><td>Typecheck &amp; build</td><td>Repository typecheck/build command passes in the patched workspace.</td></tr>
                  <tr><td className="mono">G7</td><td>Verifier calibration</td><td>Generated compiled mutants of the replacement are killed by the corpus at a rate ≥ the mutation threshold (0.80). Conservative score = killed / total.</td></tr>
                  <tr><td className="mono">G8</td><td>Clean-room similarity</td><td>5-gram similarity between candidate source and original package source stays below 0.20 (no copy-paste).</td></tr>
                  <tr><td className="mono">G9</td><td>Value &amp; metrics</td><td>At least one package is removed; transitive, install-script and install-size deltas are measured.</td></tr>
                  <tr><td className="mono">G10</td><td>Evidence integrity</td><td>The hash-chained evidence ledger verifies and the proof anchors its head.</td></tr>
                  <tr><td className="mono">G11</td><td>Secret/leak scan</td><td>No credentials, canary values or secrets appear in the candidate or artifacts.</td></tr>
                </tbody>
              </table>
            </div>

            <H2 id="counterexamples">Counterexamples</H2>
            <p>
              A counterexample is a <strong>minimized input where the original package and the replacement disagree</strong>. The oracle runs the original (<span className="mono">ms@2.1.3</span>) and the candidate on the same input; a mismatch records both outcome values, the input expression, the corpus origin, and the round. The shrinker then minimizes the input before the Builder repairs it.
            </p>
            <p>
              In the committed fixture the scripted Builder deliberately starts with a 365-day year constant (<span className="mono">const YEAR = 365 * DAY</span>). The Breaker corpus catches <span className="mono">CX-001</span> at input <span className="mono">target(&quot;1y&quot;)</span>: original returns <span className="mono">31557600000</span> (365.25 days), candidate returns <span className="mono">31536000000</span> (365 days). The Builder repairs it to 365.25 days in <strong>candidate v2</strong>; the full corpus is re-run and the counterexample is marked FIXED. In total the fixture took <strong>1 repair round</strong>, <strong>2 Breaker rounds</strong> and <strong>303 breaker inputs</strong>.
            </p>

            <H2 id="fixture">The committed fixture (honest disclosure)</H2>
            <p>
              The offline fixture under <span className="mono">evals/fixtures/trial-ms</span> uses a <strong>deterministic scripted model provider</strong> — not an LLM, no API keys, no network. The Builder starts with one intentional defect (365-day year) and repairs it when shown the open counterexample; the Breaker corpus is a fixed list of unit spellings, length boundaries and rounding thresholds. Everything else runs for real and is re-executed by replay and <span className="mono">npm run judge-check</span>: Watch, the locked oracle, the Gate, mutation calibration, repository tests, the evidence ledger, the Ed25519 proof signature and human approval.
            </p>
            <p>
              Headline numbers from the committed artifacts: <strong>540 differential checks</strong> with <strong>0 mismatches</strong>; repository tests <strong>70 → 143</strong> with <strong>73 permanent</strong> tests added; mutation score <strong>0.975</strong> (<strong>39/40</strong> mutants killed over 422 cases; the single suspected-equivalent mutant is counted conservatively); clean-room similarity <strong>0.1593</strong> (&lt; 0.20); Gate <strong>12/12</strong> checks, <strong>Gate PASS</strong>. The signed proof anchors <strong>37 evidence records</strong>; human approval and shipping extend the same chain to 39. Removing <span className="mono">ms@2.1.3</span> reduces the installed tree by <strong>6,721</strong> bytes. A second committed fixture records <span className="mono">vitest@4.1.12</span> correctly <strong>REFUSED</strong> with <span className="mono">R_SIDE_EFFECT</span> and <span className="mono">R_LIKELY_TOO_LARGE</span> — no candidate, no PR.
            </p>
            <p>
              Launching a new trial from the dashboard on the bundled example repository uses the same scripted provider, live: the results are computed fresh, not replayed from the fixture. Trials on other packages or other repositories require a configured LLM provider on the server.
            </p>

            <H2 id="eligibility">Eligibility &amp; reason codes</H2>
            <p>Eligibility is deterministic. Each candidate carries either an ELIGIBLE decision with supporting rule results or a REFUSED decision with binding reason codes:</p>
            <div className="table-wrap mb-16">
              <table className="table table--compact rule-table">
                <thead><tr><th scope="col">Code</th><th scope="col">Meaning</th></tr></thead>
                <tbody>
                  <tr><td><code>R_UNSUPPORTED_ECOSYSTEM</code></td><td>Not an npm package in a supported JS/TS repository.</td></tr>
                  <tr><td><code>R_UNSUPPORTED_PACKAGE</code></td><td>Native/binary/unanalyzable package shape.</td></tr>
                  <tr><td><code>R_UNSUPPORTED_RUNTIME</code></td><td>Needs runtime capabilities beyond Node/JS.</td></tr>
                  <tr><td><code>R_NOT_USED</code></td><td>No static usage in application code.</td></tr>
                  <tr><td><code>R_DYNAMIC_ACCESS</code></td><td>Computed or dynamic access prevents a reliable contract.</td></tr>
                  <tr><td><code>R_SURFACE_TOO_LARGE</code></td><td>More used exports than <span className="mono">scope.maxUsedExports</span>.</td></tr>
                  <tr><td><code>R_POLICY_DENIED</code></td><td>Blocked by allow/deny policy.</td></tr>
                  <tr><td><code>R_SIDE_EFFECT</code></td><td>Package source calls network, filesystem, process, environment or timers.</td></tr>
                  <tr><td><code>R_NONDETERMINISTIC</code></td><td>Package output depends on randomness, time or environment.</td></tr>
                  <tr><td><code>R_NO_BASELINE_TESTS</code></td><td>No baseline tests witness how the app uses the package.</td></tr>
                  <tr><td><code>R_LIKELY_TOO_LARGE</code></td><td>Package source is too large for the replacement LOC cap.</td></tr>
                  <tr><td><code>R_NO_VALUE</code></td><td>Removal would not delete any third-party package.</td></tr>
                </tbody>
              </table>
            </div>

            <H2 id="replay">Replay offline</H2>
            <p>
              Replay re-executes the deterministic checks from stored artifacts. <strong>No API keys. No model calls.</strong> It restores the original package from the recorded artifact, compiles the candidate, re-runs the differential oracle, similarity and mutation calibration, rebuilds an isolated workspace, runs baseline and post-change repository tests, applies changes, checks the whitelist, and recomputes the Gate. Any drift between recomputed and recorded results fails replay (exit code 12) and flags the proof invalid.
            </p>
            <CodeBlock
              code={`npm run judge-check                 # full offline judge path (tests, proofs, replay, planted bug, tamper, claims)\nnpx cutloose replay tr_01MAPG87WB8NSTTK6B9V6WDYRS --offline\nnpx cutloose replay --bundle evals/fixtures/trial-ms --bundle-only\nnpx cutloose verify-proof evals/fixtures/trial-ms/artifacts/proof.json --bundle evals/fixtures/trial-ms`}
              language="bash"
              lineNumbers={false}
              title="replay without the dashboard"
            />
            <p>
              The hosted Replay tab runs the same CLI server-side. If repository dependencies are missing (or you uncheck repository checks), replay runs in bundle-only mode: repository checks are reported as <strong>skipped, never counted as passed</strong>.
            </p>

            <H2 id="security">Security model</H2>
            <ul>
              <li><strong>No model decides truth.</strong> Builder and Breaker only propose structured outputs. The oracle, Gate and replay are deterministic code.</li>
              <li><strong>Untrusted code runs in child processes</strong> with Node&apos;s permission model, frozen time/randomness hooks, network-blocking preload and hard timeouts. Candidate and original package never run inside the orchestrator or dashboard process.</li>
              <li><strong>Prompt isolation.</strong> Held-out inputs never appear in Builder or Breaker prompts or events. The Breaker only sees the contract and public cases.</li>
              <li><strong>Whitelisted changes only.</strong> G5 blocks edits outside the replacement shim, mechanical import rewrites, manifest/lockfile, generated tests and proof artifact.</li>
              <li><strong>Tamper-evident evidence.</strong> Append-only hash chain per trial; the proof binds the contract hash, corpus hashes, candidate hashes, Gate report and ledger head, then is signed with Ed25519. Replay and <span className="mono">verify-proof</span> detect edits to any bound piece.</li>
              <li><strong>Leak scan.</strong> G11 checks the candidate and artifacts for credentials, canary values and secrets.</li>
              <li><strong>Human in the loop.</strong> Approval is required and locked on; auto-merge is locked off. PRs are opened only after approval, only to the target repository, and never merged or force-pushed.</li>
              <li><strong>Single-machine dashboard.</strong> The dashboard is an operations console for repositories checked out on this machine: it reads local files, binds repo paths from the saved workspace, and exposes no account system. Do not expose it to untrusted networks.</li>
            </ul>

            <H2 id="limits">Limits</H2>
            <ul>
              <li><strong>Strong evidence, not mathematical proof.</strong> Surviving the Breaker means the replacement agreed on every executed check. Behavior nobody exercised can still differ.</li>
              <li><strong>Scope.</strong> Currently npm + JavaScript/TypeScript repositories only; one package per trial; no native addons, no network/filesystem/timer side effects, no nondeterministic packages.</li>
              <li><strong>Baseline tests required.</strong> If no test exercises the package, behavior cannot be witnessed and the trial is refused.</li>
              <li><strong>Mutation score is a heuristic</strong> of verifier strength. It uses generated, compiled mutants and counts every survivor against the score, even suspected equivalents (the fixture&apos;s 39/40 includes such a survivor: a literal 1→0 on a regex match index).</li>
              <li><strong>Similarity is a heuristic</strong> (5-gram comparison) for clean-room review, not a legal determination.</li>
              <li><strong>Error messages.</strong> By default message text differences are declared known gaps; error name/class/code/structure must match. Set <span className="mono">strictErrorMessages: true</span> for stricter comparison.</li>
              <li><strong>Scripted fixture.</strong> The committed fixture&apos;s Builder and Breaker are deterministic scripts, not an LLM. Live LLM trials require your own provider and keys; results depend on the model and are not guaranteed to converge.</li>
              <li><strong>Local single-tenant.</strong> There is no multi-user auth, org billing or hosted sandbox fleet. Metadata and artifacts stay under <span className="mono">.cutloose/</span> and the repository checkout.</li>
              <li><strong>Replay needs the checkout for repo-level checks.</strong> Bundle-only replay skips workspace tests/typecheck and says so explicitly.</li>
            </ul>

            <H2 id="glossary">Glossary</H2>
            <div className="glossary-grid">
              {GLOSSARY.map((g) => (
                <div className="glossary-item" key={g.term}>
                  <div className="glossary-term">{g.term}</div>
                  <div className="glossary-meaning">{g.meaning}</div>
                </div>
              ))}
            </div>

            <H2 id="faq">FAQ</H2>
            <h3>Does Cutloose ever merge or auto-approve a PR?</h3>
            <p>No. Human approval is always required and there is no auto-merge feature. Approving opens a PR (when GitHub is configured) or prepares a local reviewable patch. Cutloose never merges, force-pushes, or resolves review comments.</p>
            <h3>Does replay need API keys?</h3>
            <p>No. Replay and <span className="mono">judge-check</span> use only committed artifacts and local code; they make no network calls and no model calls.</p>
            <h3>Is the demo an LLM?</h3>
            <p>The committed fixture and the bundled example repository use a deterministic scripted provider, fully disclosed above. Everything else — oracle, corpus execution, Gate, mutation calibration, repository tests, ledger, signature, replay — is real. Trials on other packages require your own LLM provider.</p>
            <h3>Why is the mutation score 0.975 and not 1.0?</h3>
            <p>One generated mutant survived: <span className="mono">M-38</span> changes the regex match index <span className="mono">1 → 0</span> in the parser. It is suspected equivalent (the capture group is undefined at 0 and falls back to the same default), but Cutloose keeps it in the denominator: 39 of 40 kills = 0.975, above the 0.80 threshold.</p>
            <h3>What happens if the baseline test suite is failing?</h3>
            <p>Baseline integrity (G0) fails and the trial stops without changing anything. Fix the baseline or configure the test command in <span className="mono">.cutloose.yml</span>.</p>
            <h3>Where is my data?</h3>
            <p>Trial records, artifacts, ledgers, logs and exported bundles stay under <span className="mono">.cutloose/</span> in the repository root; added repositories live in <span className="mono">.cutloose/store</span>. Nothing is uploaded. The dashboard reads these files directly.</p>
            <h3>How do I use a real model provider?</h3>
            <p>Set <span className="mono">CUTLOOSE_MODEL_API_KEY</span> (or <span className="mono">OPENAI_API_KEY</span>, <span className="mono">GROQ_API_KEY</span>, <span className="mono">ANTHROPIC_API_KEY</span>; or run Ollama and set <span className="mono">OLLAMA_BASE_URL</span>) in the server/CLI environment, then run a trial on an added repository or via <span className="mono">npx cutloose trial &lt;pkg&gt;</span>.</p>
            <div className="callout mt-16">
              <span className="callout__icon">i</span>
              <span>
                More detail lives in the repository docs: <span className="mono">README.md</span>, <span className="mono">docs/architecture.md</span>, <span className="mono">docs/limits.md</span>, <span className="mono">docs/security.md</span>, <span className="mono">docs/replay.md</span>, <span className="mono">docs/glossary.md</span>. <Link href="/policies">See the effective policy</Link>.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
