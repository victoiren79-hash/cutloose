import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleSlash,
  Download,
  FileCheck2,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { getTrialViewByProofId } from "@/lib/data";
import { fmtBytes, fmtDate, fmtDurationMs, fmtNumber, fmtUsd, shortHash } from "@/lib/format";
import { StatusChip } from "@/components/StatusChip";
import { CopyField } from "@/components/CopyField";
import { CodeBlock } from "@/components/CodeBlock";
import { GateChecklist } from "@/components/GateChecklist";
import { CopyButton } from "@/components/CopyButton";

export async function generateMetadata({ params }: { params: Promise<{ proofId: string }> }): Promise<Metadata> {
  const { proofId } = await params;
  const view = getTrialViewByProofId(decodeURIComponent(proofId));
  if (!view?.proof) return { title: "Proof not found" };
  return { title: `Proof · ${view.proof.target.name}@${view.proof.target.version} · ${view.proof.outcome}` };
}

const PRIORITY_ARTIFACTS = ["proof.json", "gate-report.json", "changes.patch", "candidate.json", "contract.json", "counterexamples.json", "mutation-report.json", "pr-body.md", "evidence.jsonl"];

export default async function ProofViewerPage({ params }: { params: Promise<{ proofId: string }> }) {
  const { proofId } = await params;
  const view = getTrialViewByProofId(decodeURIComponent(proofId));
  if (!view || !view.proof) notFound();
  const proof = view.proof;
  const trial = view.trial;
  const gate = view.gate ?? proof.gate;
  const m = proof.gate.metrics;
  const integrity = view.integrity;
  const anchored = proof.evidence.count > 0 && proof.evidence.count <= view.evidence.length && view.evidence[proof.evidence.count - 1]?.hash === proof.evidence.headHash;
  const isRefused = proof.outcome === "REFUSED";
  const replayCommand = proof.replayCommand || `npx cutloose replay ${trial.id} --offline`;
  const checks = [
    { key: "chain", ok: integrity.chainOk, label: `Chain verified · ${view.evidence.length} exhibits` },
    { key: "anchor", ok: anchored, label: `Ledger anchor verified · first ${proof.evidence.count}` },
    { key: "sig", ok: integrity.signatureOk, label: "Signature verified · Ed25519" },
    { key: "artifacts", ok: integrity.artifactsOk, label: `Artifact hashes match · ${integrity.artifactsChecked}` },
    { key: "binding", ok: integrity.outcomeBindingOk && integrity.gateBindingOk, label: "Outcome & Gate bound" },
    { key: "hashes", ok: integrity.contractHashOk && integrity.corpusHashOk && integrity.candidateHashOk, label: "Contract, corpus & candidate hashes" },
  ];
  const allOk = checks.every((c) => c.ok);

  const title = isRefused
    ? `Proof · ${proof.target.name}@${proof.target.version} refused for ${proof.repo.fullName}`
    : proof.outcome === "SHIPPED"
      ? `Proof · ${proof.target.name}@${proof.target.version} removed from ${proof.repo.fullName}`
      : `Proof · ${proof.target.name}@${proof.target.version} — ${proof.outcome} on ${proof.repo.fullName}`;

  return (
    <div>
      <Link href={`/trials/${trial.id}`} className="back-link"><ArrowLeft size={14} aria-hidden="true" /> Back to trial</Link>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">Proof · read-only viewer {view.source === "fixture" ? <span className="chip chip--sm chip--outline">committed fixture</span> : null}</div>
          <h1 className="page-title" style={{ letterSpacing: "-0.015em" }}>{title} <StatusChip state={proof.outcome} /></h1>
          <div className="page-head__meta">
            <CopyField value={proof.proofId} display={proof.proofId} ariaLabel="Copy proof ID" />
            <span>Signed {fmtDate(proof.createdAt)}</span>
            <span>schema {proof.schemaVersion}</span>
            <span>Repo commit <span className="mono">@{shortHash(proof.repo.commitSha, 8, 0)}</span></span>
            <Link href={`/trials/${trial.id}`} className="link">Trial {trial.id}</Link>
          </div>
        </div>
        <div className="page-head__actions">
          <a href={`/api/trials/${encodeURIComponent(trial.id)}/artifacts/proof.json?download=1`} className="btn btn--primary"><Download size={15} aria-hidden="true" /> Download proof JSON</a>
          <Link href={`/trials/${trial.id}?tab=replay`} className="btn btn--secondary"><RotateCcw size={15} aria-hidden="true" /> Run hosted replay</Link>
        </div>
      </div>

      <div className="verify-strip" aria-label="Verification strip">
        {checks.map((c) => (
          <span key={c.key} className={`verify-strip__item ${c.ok ? "verify-strip__item--ok" : "verify-strip__item--bad"}`}>
            {c.ok ? <CheckCircle2 size={14} aria-hidden="true" /> : <XCircle size={14} aria-hidden="true" />} {c.label}
          </span>
        ))}
        <span className="grow" />
        <Link href={`/trials/${trial.id}?tab=replay`} className="chip chip--sm chip--accent"><RotateCcw size={11} aria-hidden="true" /> Replay re-executes checks — run it to verify</Link>
      </div>

      {!allOk ? (
        <div className="banner banner--danger mb-16" role="alert">
          <span className="banner__icon"><XCircle size={18} aria-hidden="true" /></span>
          <div className="banner__body">
            <div className="banner__title">This proof failed local integrity verification</div>
            <div className="banner__text">
              {!integrity.chainOk ? `Evidence chain: ${integrity.chainError ?? "invalid"}. ` : ""}
              {!anchored ? "Proof does not anchor the recorded ledger head. " : ""}
              {!integrity.signatureOk ? `Signature: ${integrity.signatureError ?? "invalid"}. ` : ""}
              {!integrity.artifactsOk ? `Artifacts: ${integrity.artifactProblems.join("; ")}. ` : ""}
              {!integrity.gateBindingOk ? "Gate report differs from the proof's bound gate. " : ""}
              {!integrity.outcomeBindingOk ? "Outcome does not match the trial state. " : ""}
              Do not trust this bundle; re-export it from the store and re-run the CLI verifier.
            </div>
          </div>
        </div>
      ) : null}

      {isRefused ? (
        <div className="banner banner--slate mb-16">
          <span className="banner__icon"><CircleSlash size={18} aria-hidden="true" /></span>
          <div className="banner__body">
            <div className="banner__title">Refused during eligibility — no candidate, no tests changed, no PR.</div>
            <div className="banner__text">{gate.checks[0]?.message ?? trial.outcomeReason ?? "The package did not pass eligibility rules."}</div>
            <div className="banner__actions">
              <Link href={`/trials/${trial.id}?tab=gate`} className="btn btn--secondary btn--sm">Gate record</Link>
              <Link href="/guide#eligibility" className="btn btn--ghost btn--sm">Reason codes</Link>
            </div>
          </div>
        </div>
      ) : null}

      <div className="grid grid--2 mb-16">
        <section className="card">
          <div className="card__head"><div className="card__title"><FileCheck2 size={15} aria-hidden="true" /> Loop</div></div>
          <div className="card__body">
            <div className="kv">
              <div className="kv__row"><div className="kv__key">Repair rounds</div><div className="kv__val">{proof.loop.repairRounds} of {trial.budgets.maxRepairRounds}</div></div>
              <div className="kv__row"><div className="kv__key">Breaker rounds</div><div className="kv__val">{proof.loop.breakerRounds} of {trial.budgets.maxBreakerRounds}</div></div>
              <div className="kv__row"><div className="kv__key">Inputs evaluated</div><div className="kv__val">{fmtNumber(proof.loop.breakerInputsEvaluated)} Breaker · {fmtNumber(proof.loop.generatorCasesEvaluated)} generator · {fmtNumber(proof.loop.regressionCases)} regression · {fmtNumber(proof.loop.heldoutCasesEvaluated)} held-out</div></div>
              <div className="kv__row"><div className="kv__key">Counterexamples</div><div className="kv__val">{proof.loop.counterexamplesFound} found · {proof.loop.counterexamplesFixed} fixed · {proof.counterexamples.filter((c) => c.status !== "FIXED").length} open</div></div>
              <div className="kv__row"><div className="kv__key">Loop work</div><div className="kv__val">{fmtDurationMs(proof.loop.wallClockMs)} · {proof.loop.tokens} tokens · {fmtUsd(proof.loop.costUsd)}</div></div>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card__head"><div className="card__title"><ShieldCheck size={15} aria-hidden="true" /> Verification</div></div>
          <div className="card__body">
            <div className="kv">
              <div className="kv__row"><div className="kv__key">Differential</div><div className="kv__val">{fmtNumber(m.differentialCases)} checks · {m.mismatches} mismatches (captured {m.capturedCases}, breaker {m.breakerCases}, held-out {m.heldoutCases}, regression {m.regressionCases})</div></div>
              <div className="kv__row"><div className="kv__key">Repository tests</div><div className="kv__val">{m.baselineTestsBefore.passed} → {m.baselineTestsAfter.passed} passed ({m.baselineTestsAfter.failed} failed) · +{m.newTestsAdded} permanent tests</div></div>
              <div className="kv__row"><div className="kv__key">Mutation score</div><div className="kv__val">{m.mutationScore.toFixed(3)} ≥ 0.80 (G7) · {gate.mutationReport ? `${gate.mutationReport.killed}/${gate.mutationReport.totalMutants} mutants over ${gate.mutationReport.casesUsed} cases` : "conservative killed/total"}</div></div>
              <div className="kv__row"><div className="kv__key">Clean-room similarity</div><div className="kv__val">{m.similarityScore.toFixed(4)} &lt; 0.20 (G8)</div></div>
              <div className="kv__row"><div className="kv__key">Gate</div><div className="kv__val"><span className={`chip chip--sm chip--${gate.verdict === "PASS" ? "success" : "danger"}`}>Gate {gate.verdict}</span> {gate.checks.filter((c) => c.status === "PASS").length}/{gate.checks.length} checks PASS</div></div>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card__head"><div className="card__title">Value</div></div>
          <div className="card__body">
            <div className="kv">
              <div className="kv__row"><div className="kv__key">Removed</div><div className="kv__val">{m.packagesRemoved} package(s) · {m.transitiveRemoved} transitive · {m.installScriptsRemoved} install script(s)</div></div>
              <div className="kv__row"><div className="kv__key">Install size</div><div className="kv__val">{fmtBytes(m.installBytesDelta)}</div></div>
              <div className="kv__row"><div className="kv__key">Replacement</div><div className="kv__val">{m.candidateFiles} file · {m.candidateLoc} LOC · {proof.candidate.model}</div></div>
              <div className="kv__row"><div className="kv__key">Target</div><div className="kv__val"><span className="mono">{proof.target.name}@{proof.target.version}</span>{proof.target.license ? ` · ${proof.target.license}` : ""}</div></div>
              <div className="kv__row"><div className="kv__key">Runtime</div><div className="kv__val">Node {proof.runtime.node} on {proof.runtime.platform} · {proof.runtime.packageManager}</div></div>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card__head"><div className="card__title">Evidence</div></div>
          <div className="card__body">
            <div className="kv">
              <div className="kv__row"><div className="kv__key">Anchored head</div><div className="kv__val"><CopyField value={proof.evidence.headHash} display={shortHash(proof.evidence.headHash, 22, 10)} /></div></div>
              <div className="kv__row"><div className="kv__key">Records anchored</div><div className="kv__val">{proof.evidence.count} at signing · {view.evidence.length} in ledger now</div></div>
              <div className="kv__row"><div className="kv__key">Ledger head now</div><div className="kv__val"><CopyField value={integrity.chainHead} display={shortHash(integrity.chainHead, 22, 10)} /></div></div>
              <div className="kv__row"><div className="kv__key">Signature</div><div className="kv__val">{proof.signature ? `${proof.signature.algorithm} · ${proof.signature.signature.slice(0, 24)}…` : "unsigned"}</div></div>
              <div className="kv__row"><div className="kv__key">Signing key</div><div className="kv__val"><CopyField value={proof.signature?.publicKey ?? ""} display={proof.signature ? `${proof.signature.publicKey.slice(0, 26)}…` : "—"} ariaLabel="Copy public key" /></div></div>
            </div>
          </div>
        </section>
      </div>

      <div className="stack gap-16">
        <section>
          <h2 className="card__title mb-8">Gate checks</h2>
          <GateChecklist gate={gate} trialId={trial.id} />
        </section>

        {!isRefused ? (
          <section className="card">
            <div className="card__head"><div className="card__title">Behaviors deliberately left behind</div></div>
            <div className="card__body">
              {proof.knownGaps.length === 0 ? (
                <div className="small muted">None reported.</div>
              ) : (
                <ul className="review-list">
                  {proof.knownGaps.map((g, i) => <li key={i}><ShieldCheck size={13} aria-hidden="true" /><span>{g}</span></li>)}
                </ul>
              )}
            </div>
          </section>
        ) : null}

        <section className="card">
          <div className="card__head">
            <div>
              <div className="card__title">Verify offline</div>
              <div className="card__sub">No API keys. No model calls. No Cutloose service — everything below runs on your machine.</div>
            </div>
            <CopyButton text={replayCommand} label="Copy replay command" />
          </div>
          <div className="card__body stack stack--sm">
            <CodeBlock code={replayCommand} language="bash" lineNumbers={false} title="replay from stored artifacts" />
            <CodeBlock
              code={`npx cutloose verify-proof proof.json\nnpx cutloose replay ${trial.id} --offline            # full repository replay\nnpx cutloose replay --bundle ./bundle --bundle-only   # bundle-only replay\nnpm run judge-check                                   # the whole offline judge path`}
              language="bash"
              lineNumbers={false}
              title="other verification commands"
            />
            <div className="small faint">
              The proof is signed with a per-store Ed25519 key generated on first use; the public key travels in the proof. Replay re-executes differential checks, repository tests, typecheck, mutation calibration and recomputes the Gate — a drift marks the proof invalid.
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card__head">
            <div className="card__title">Artifacts <span className="tab__count">{view.artifactFiles.length}</span></div>
            <Link href={`/trials/${trial.id}`} className="btn btn--ghost btn--sm">Open full trial <ArrowRight size={13} aria-hidden="true" /></Link>
          </div>
          <div className="card__body">
            <div className="artifact-list">
              {[...view.artifactFiles]
                .sort((a, b) => {
                  const ia = PRIORITY_ARTIFACTS.indexOf(a.name);
                  const ib = PRIORITY_ARTIFACTS.indexOf(b.name);
                  return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || a.name.localeCompare(b.name);
                })
                .map((f) => (
                  <a key={f.name} className="artifact-link" href={`/api/trials/${encodeURIComponent(trial.id)}/artifacts/${encodeURIComponent(f.name)}?download=1`} title={`Download ${f.name}`}>
                    <Download size={13} aria-hidden="true" />
                    <span className="artifact-link__name">{f.name}</span>
                    <span className="artifact-link__size">{f.bytes < 1024 ? `${f.bytes} B` : `${(f.bytes / 1024).toFixed(f.bytes < 10240 ? 1 : 0)} KB`}</span>
                  </a>
                ))}
            </div>
          </div>
        </section>

        <details className="card">
          <summary style={{ padding: "14px 18px", cursor: "pointer", fontWeight: 600, fontSize: 13.5 }}>Raw proof JSON</summary>
          <div className="card__body" style={{ paddingTop: 0 }}>
            <CodeBlock code={JSON.stringify(proof, null, 2)} language="json" title={`${proof.proofId}.json`} lineNumbers={false} maxHeight={460} />
          </div>
        </details>
      </div>

      <div className="small faint mt-24">
        Strong evidence, not mathematical proof. A replacement can agree with the original on every executed check and still differ on behavior nobody exercised. <Link href="/guide#limits" className="link">Read the limits</Link>.
      </div>
    </div>
  );
}
