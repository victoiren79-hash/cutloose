import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, CircleSlash, FileCode2, Lock, Scale, ShieldCheck } from "lucide-react";
import { getPolicyPageData } from "@/lib/data";
import { fmtUsd } from "@/lib/format";
import { CodeBlock } from "@/components/CodeBlock";
import { CopyField } from "@/components/CopyField";
import { EmptyState } from "@/components/Banner";

export const metadata: Metadata = { title: "Policies" };

const REFUSAL_RULES: { code: string; meaning: string }[] = [
  { code: "R_UNSUPPORTED_ECOSYSTEM", meaning: "Not an npm dependency in a JavaScript/TypeScript repository covered by policy.scope." },
  { code: "R_UNSUPPORTED_PACKAGE", meaning: "Package shape is unsupported (native addon, binary payload, no analyzable entry)." },
  { code: "R_UNSUPPORTED_RUNTIME", meaning: "Behavior depends on runtime capabilities outside Node/JS (browser APIs, native bindings, workers)." },
  { code: "R_NOT_USED", meaning: "No static usage of the package was found in application code, so there is nothing to remove." },
  { code: "R_DYNAMIC_ACCESS", meaning: "Dynamic or computed access prevents a reliable behavioral contract." },
  { code: "R_SURFACE_TOO_LARGE", meaning: "More used exports than scope.maxUsedExports; replacement risk is too large for one trial." },
  { code: "R_POLICY_DENIED", meaning: "Blocked by the repository allow/deny policy." },
  { code: "R_SIDE_EFFECT", meaning: "Package source performs side effects (network, filesystem, process, timers)." },
  { code: "R_NONDETERMINISTIC", meaning: "Package source depends on randomness, time or environment so behavior cannot be compared deterministically." },
  { code: "R_NO_BASELINE_TESTS", meaning: "No baseline tests witness how the app uses the package, so behavior cannot be recorded." },
  { code: "R_LIKELY_TOO_LARGE", meaning: "Package source exceeds what fits the replacement budget (LOC cap)." },
  { code: "R_NO_VALUE", meaning: "Removing the package would not delete any third-party package." },
];

function Row({ name, desc, value, rule }: { name: string; desc?: string; value: React.ReactNode; rule?: string }) {
  return (
    <div className="policy-row">
      <div>
        <div className="policy-row__name">
          {name}
          {rule ? <span className="rule-id">{rule}</span> : null}
        </div>
        {desc ? <div className="policy-row__desc">{desc}</div> : null}
      </div>
      <div className="policy-row__value">{value}</div>
    </div>
  );
}

export default function PoliciesPage() {
  const { policy, rawYaml, policyHash, sourceNote } = getPolicyPageData();

  if (!policy) {
    return (
      <div>
        <div className="page-head">
          <div>
            <div className="page-head__eyebrow">Governance</div>
            <h1 className="page-title">Policies</h1>
          </div>
        </div>
        <EmptyState icon={<Scale size={18} aria-hidden="true" />} title="No policy snapshot available" text="Add a repository or run a trial to record an effective policy snapshot." />
      </div>
    );
  }

  const c = policy;
  const refusalCount = REFUSAL_RULES.length;

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">Governance</div>
          <h1 className="page-title">Policies</h1>
          <p className="page-sub">
            The effective policy is read from <span className="mono">.cutloose.yml</span> and hashed into every trial record. Cutloose enforces these rules deterministically; unsafe states cannot be saved, because human approval is always required and auto-merge does not exist.
          </p>
          <div className="page-head__meta">
            <span className="chip chip--sm chip--neutral">version {c.version}</span>
            {policyHash ? <CopyField value={policyHash} display={`snapshot ${policyHash.slice(0, 26)}…`} title={policyHash} ariaLabel="Copy policy snapshot hash" /> : null}
            <span>{sourceNote}</span>
          </div>
        </div>
        <div className="page-head__actions">
          <Link href="/guide#eligibility" className="btn btn--secondary">Eligibility rules</Link>
          <Link href="/repos" className="btn btn--ghost">Per-repo config</Link>
        </div>
      </div>

      <div className="banner banner--success mb-16">
        <span className="banner__icon"><Lock size={18} aria-hidden="true" /></span>
        <div className="banner__body">
          <div className="banner__title">Locked on: human approval required · auto-merge off</div>
          <div className="banner__text">
            There is no auto-merge toggle in Cutloose. A trial can pass the Gate and sign a proof, but no branch is pushed and no pull request opens until a human records approval. Cutloose never merges a PR and never edits unrelated files.
          </div>
        </div>
      </div>

      <div className="grid grid--2 mb-16">
        <section className="card">
          <div className="card__head">
            <div>
              <div className="card__title"><Scale size={15} aria-hidden="true" /> Scope &amp; eligibility</div>
              <div className="card__sub">What Cutloose is allowed to consider, and when a package is refused outright.</div>
            </div>
          </div>
          <div className="card__body">
            <Row name="Ecosystems" desc="Only these package ecosystems are analyzed." value={c.scope.ecosystems.join(", ")} />
            <Row name="Languages" desc="Source languages analyzed for usage and rewrites." value={c.scope.languages.join(", ")} />
            <Row name="Max used exports" desc="If the app uses more exports than this, the replacement surface is too wide for one trial." value={String(c.scope.maxUsedExports)} rule="R_SURFACE_TOO_LARGE" />
            <Row name="Require baseline tests" desc="Trials need witnessed behavior; a package nobody tests cannot be verified." value={c.scope.requireBaselineTests ? "required" : "optional"} rule="R_NO_BASELINE_TESTS" />
            <Row name="Allow impure packages" desc="When off, packages that touch network, filesystem, process, environment or timers are refused." value={c.scope.allowImpurePackages ? "allowed" : "refused"} rule="R_SIDE_EFFECT" />
            <Row name="Allow list" desc="If non-empty, only these packages may be trialed." value={c.eligibility.allow.length ? c.eligibility.allow.join(", ") : "— (all allowed)"} />
            <Row name="Deny list" desc="Explicitly blocked packages." value={c.eligibility.deny.length ? c.eligibility.deny.join(", ") : "— (none denied)"} rule="R_POLICY_DENIED" />
            <Row name="Minimum baseline tests" desc="Below this count, trials are refused." value={String(c.eligibility.minBaselineTests)} rule="R_NO_BASELINE_TESTS" />
          </div>
        </section>

        <div className="stack gap-16">
          <section className="card">
            <div className="card__head">
              <div>
                <div className="card__title">Budgets</div>
                <div className="card__sub">Defaults for new trials. Budgets are hard stops: hitting one with open work ends the trial UNPROVEN with no PR.</div>
              </div>
            </div>
            <div className="card__body">
              <Row name="Wall clock" desc="Maximum wall-clock seconds for a trial." value={`${c.budgets.wallClockSec}s (${Math.round(c.budgets.wallClockSec / 60)} min)`} />
              <Row name="Repair rounds" desc="Maximum Breaker→Builder repair rounds." value={`${c.budgets.maxRepairRounds} (max ${c.budgets.maxBreakerRounds} Breaker rounds)`} />
              <Row name="Breaker inputs per round" value={String(c.budgets.maxBreakerInputsPerRound)} />
              <Row name="Breaker inputs total" desc="Total inputs across all rounds; the trial ends when exhausted." value={String(c.budgets.maxBreakerInputsTotal)} />
              <Row name="Cost cap" desc="Maximum model spend. Scripted demo trials cost $0." value={fmtUsd(c.budgets.maxCostUsd)} />
              <Row name="Candidate files" desc="Maximum files the replacement shim may contain." value={String(c.budgets.maxCandidateFiles)} />
              <Row name="Candidate LOC" desc="Maximum lines of replacement code." value={String(c.budgets.maxCandidateLoc)} />
            </div>
          </section>

          <section className="card">
            <div className="card__head">
              <div>
                <div className="card__title">Verification</div>
                <div className="card__sub">Deterministic thresholds enforced by the Gate.</div>
              </div>
            </div>
            <div className="card__body">
              <Row name="Mutation score threshold" desc="G7: killed / total generated mutants must meet or exceed this. The score is conservative." value={`≥ ${c.verification.mutationScoreThreshold.toFixed(2)}`} />
              <Row name="Similarity threshold" desc="G8: clean-room 5-gram similarity to the original package source must stay below this." value={`< ${c.verification.similarityThreshold.toFixed(2)}`} />
              <Row name="Strict error messages" desc="When false, error message text differences are known gaps while error name/class/code/structure must match." value={c.verification.strictErrorMessages ? "on" : "off"} />
            </div>
          </section>
        </div>
      </div>

      <div className="grid grid--2 mb-16">
        <section className="card">
          <div className="card__head">
            <div>
              <div className="card__title"><Lock size={15} aria-hidden="true" /> Approval &amp; shipping</div>
              <div className="card__sub">The non-negotiable parts.</div>
            </div>
          </div>
          <div className="card__body">
            <div className="switch-row mb-12">
              <div>
                <div className="switch-row__label">Human approval required</div>
                <div className="switch-row__help">Locked ON. No configuration can disable this; an AWAITING_APPROVAL trial never opens a PR on its own.</div>
              </div>
              <button type="button" className="switch switch--on switch--locked" role="switch" aria-checked="true" aria-label="Human approval required (locked on)" disabled>
                <span className="switch__knob" />
              </button>
            </div>
            <div className="switch-row mb-12">
              <div>
                <div className="switch-row__label">Auto-merge</div>
                <div className="switch-row__help">Locked OFF. There is no auto-merge toggle: Cutloose never merges a pull request, never force-pushes, and never resolves human review comments.</div>
              </div>
              <button type="button" className="switch switch--locked" role="switch" aria-checked="false" aria-label="Auto-merge (locked off)" disabled>
                <span className="switch__knob" />
              </button>
            </div>
            <Row name="Branch prefix" desc="New branches are named <prefix><pkg>-<short>." value={c.shipping.branchPrefix} />
            <Row name="Include proof in repo" desc="When true, the signed proof JSON is committed with the change." value={c.shipping.includeProofInRepo ? "yes" : "no"} />
            <Row name="Add permanent tests" desc="Generated behavioral tests stay in the repository after merge." value={c.shipping.addPermanentTests ? "yes" : "no"} />
          </div>
        </section>

        <section className="card">
          <div className="card__head">
            <div>
              <div className="card__title">Models, commands &amp; raw policy</div>
              <div className="card__sub">Non-deterministic agents never decide truth; they only propose. The Gate decides.</div>
            </div>
          </div>
          <div className="card__body">
            <Row name="Provider" desc="auto resolves from environment: CUTLOOSE_MODEL_API_KEY, OPENAI_API_KEY, GROQ_API_KEY, ANTHROPIC_API_KEY, or Ollama." value={c.models.provider ?? "auto"} />
            <Row name="Builder model" value={c.models.builder ?? "default"} />
            <Row name="Breaker model" value={c.models.breaker ?? "default"} />
            <Row name="Base URL" desc="OpenAI-compatible endpoint override, if configured." value={c.models.baseUrl ?? "—"} />
            <Row name="API key env" desc="Name of the environment variable holding the key; values are never stored or shown." value={c.models.apiKeyEnv ?? "—"} />
            <Row name="Test command" value={<span className="mono">{c.commands.test ?? "— (auto-detected)"}</span>} />
            <Row name="Typecheck command" value={<span className="mono">{c.commands.typecheck ?? "—"}</span>} />
            <Row name="Build command" value={<span className="mono">{c.commands.build ?? "— (defaults to typecheck)"}</span>} />
          </div>
        </section>
      </div>

      <div className="grid grid--2">
        <section className="card">
          <div className="card__head">
            <div>
              <div className="card__title"><CircleSlash size={15} aria-hidden="true" /> Refusal rule IDs</div>
              <div className="card__sub">{refusalCount} deterministic rules. A refusal is a neutral policy outcome with explicit codes — not an error, and never a PR.</div>
            </div>
          </div>
          <div className="card__body">
            <div className="table-wrap">
              <table className="table table--compact rule-table">
                <thead><tr><th scope="col">Code</th><th scope="col">Meaning</th></tr></thead>
                <tbody>
                  {REFUSAL_RULES.map((r) => (
                    <tr key={r.code}>
                      <td><code>{r.code}</code></td>
                      <td className="small muted">{r.meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <div className="stack gap-16">
          <section className="card">
            <div className="card__head">
              <div>
                <div className="card__title"><FileCode2 size={15} aria-hidden="true" /> Raw policy (<span className="mono">.cutloose.yml</span>)</div>
                <div className="card__sub">Edit this file in the repository, validate with <span className="mono">npx cutloose config --validate</span>, then re-scan. The new snapshot hash is recorded in subsequent trials.</div>
              </div>
              {rawYaml ? <CopyField value={rawYaml} display="copy YAML" ariaLabel="Copy .cutloose.yml" /> : null}
            </div>
            <div className="card__body">
              {rawYaml ? <CodeBlock code={rawYaml} language="yaml" title=".cutloose.yml" lineNumbers={false} maxHeight={420} /> : <div className="small muted">Raw config not available in this workspace.</div>}
            </div>
          </section>
          <div className="callout">
            <span className="callout__icon"><ShieldCheck size={14} aria-hidden="true" /></span>
            <span>
              <strong>Why unsafe states cannot be saved:</strong> the policy schema rejects <span className="mono">approval.requireHuman: false</span> and <span className="mono">approval.autoMerge: true</span>. Even a fully passing Gate only produces a signed proof and an <span className="mono">AWAITING_APPROVAL</span> trial. <Link href="/guide#security" className="link">Read the security model</Link>.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
