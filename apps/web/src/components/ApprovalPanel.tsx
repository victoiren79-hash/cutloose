"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleAlert, ExternalLink, GitPullRequest, LoaderCircle, Lock, MessageSquare, ShieldCheck, X } from "lucide-react";
import { CodeBlock } from "./CodeBlock";

function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? "modal--wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__head">
          <div className="modal__title">{title}</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog">
            <X size={17} aria-hidden="true" />
          </button>
        </div>
        <div className="modal__body">{children}</div>
        <div className="modal__foot">{footer}</div>
      </div>
    </div>
  );
}

export interface ApprovalPanelProps {
  trialId: string;
  source: "store" | "fixture";
  repoName: string;
  target: string;
  branch: string;
  baseBranch: string;
  candidateFiles: number;
  candidateLoc: number;
  filesChanged: number;
  newTests: number;
  differentialCases: number;
  cxFound: number;
  cxFixed: number;
  packagesRemoved: number;
  transitiveRemoved: number;
  installScriptsRemoved: number;
  installBytesDelta: number;
  testsBefore: number;
  testsAfter: number;
  knownGaps: string[];
  replayCommand: string;
  gatePassed: number;
  gateTotal: number;
  githubConfigured: boolean;
  approved?: { provider: "local" | "github"; url?: string; branch: string } | null;
}

function bytes(n: number): string {
  const sign = n < 0 ? "−" : n > 0 ? "+" : "";
  const a = Math.abs(n);
  return a < 1024 ? `${sign}${a} B` : `${sign}${(a / 1024).toFixed(1)} KB`;
}

export function ApprovalPanel(props: ApprovalPanelProps) {
  const router = useRouter();
  const [modal, setModal] = useState<null | "approve" | "changes" | "cancel">(null);
  const [busy, setBusy] = useState<null | "approve" | "changes" | "cancel">(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ provider: "local" | "github"; url?: string; branch: string; state: string } | null>(
    props.approved ? { provider: props.approved.provider, ...(props.approved.url ? { url: props.approved.url } : {}), branch: props.approved.branch, state: "SHIPPED" } : null,
  );
  const [feedback, setFeedback] = useState("");
  const [feedbackSaved, setFeedbackSaved] = useState(false);
  const feedbackRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (modal === "changes") setTimeout(() => feedbackRef.current?.focus(), 30);
  }, [modal]);

  const differenceWord = props.cxFound === 1 ? "difference" : "differences";
  const summary = `Removes ${props.target}; adds ${props.candidateFiles === 1 ? "1 replacement file" : `${props.candidateFiles} replacement files`} (${props.candidateLoc} LOC) and ${props.newTests} permanent tests. ${props.differentialCases} differential checks passed. ${props.cxFound} Breaker ${differenceWord} found and fixed.`;
  const localMode = !props.githubConfigured;

  async function approve() {
    setBusy("approve");
    setError(null);
    try {
      const res = await fetch(`/api/trials/${encodeURIComponent(props.trialId)}/approve`, { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; state?: string; pr?: { provider: "local" | "github"; url?: string; branch: string }; error?: { message?: string } | string };
      if (!res.ok || !data.ok) {
        setError(typeof data.error === "string" ? data.error : data.error?.message ?? `Approval failed (HTTP ${res.status})`);
        setModal(null);
        return;
      }
      setResult({ provider: data.pr?.provider ?? (localMode ? "local" : "github"), ...(data.pr?.url ? { url: data.pr.url } : {}), branch: data.pr?.branch ?? props.branch, state: data.state ?? "SHIPPED" });
      setModal(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setModal(null);
    } finally {
      setBusy(null);
    }
  }

  async function saveFeedback() {
    if (!feedback.trim()) return;
    setBusy("changes");
    setError(null);
    try {
      const res = await fetch(`/api/trials/${encodeURIComponent(props.trialId)}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: feedback.trim() }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? `Could not save feedback (HTTP ${res.status})`);
      } else {
        setFeedbackSaved(true);
        setModal(null);
        setFeedback("");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function cancelTrial() {
    setBusy("cancel");
    setError(null);
    try {
      const res = await fetch(`/api/trials/${encodeURIComponent(props.trialId)}/cancel`, { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      setModal(null);
      if (!res.ok || !data.ok) setError(data.error ?? `Cancel failed (HTTP ${res.status})`);
      else router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setModal(null);
    } finally {
      setBusy(null);
    }
  }

  if (result) {
    return (
      <section className="approval" aria-label="Approval result">
        <div className="approval__head">
          <CheckCircle2 size={16} aria-hidden="true" /> Approved · trial shipped
        </div>
        <div className="approval__body">
          <div className="banner banner--success">
            <span className="banner__icon"><CheckCircle2 size={18} aria-hidden="true" /></span>
            <div className="banner__body">
              <div className="banner__title">
                {result.provider === "github" ? "Pull request opened — awaiting human review" : "Local reviewable patch prepared — awaiting human review"}
              </div>
              <div className="banner__text">
                Branch <strong className="mono">{result.branch}</strong> · state <strong>{result.state}</strong>.{" "}
                {result.provider === "github"
                  ? "Nothing was merged automatically. Review the PR on GitHub and merge it yourself if the evidence holds up."
                  : "No GitHub token was configured on the server, so the patch and PR body were written to the local trial bundle (provider: local). Nothing was merged automatically."}
              </div>
              <div className="banner__actions">
                {result.url ? (
                  <a className="btn btn--secondary btn--sm" href={result.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={13} aria-hidden="true" /> View PR
                  </a>
                ) : null}
                <a className="btn btn--secondary btn--sm" href={`/api/trials/${encodeURIComponent(props.trialId)}/artifacts/changes.patch?download=1`}>
                  Download patch
                </a>
                <a className="btn btn--ghost btn--sm" href={`/api/trials/${encodeURIComponent(props.trialId)}/artifacts/pr-body.md`} target="_blank" rel="noreferrer">
                  View PR body
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="approval" aria-label="Human approval">
      <div className="approval__head">
        <Lock size={15} aria-hidden="true" /> Human approval required · Gate PASS
      </div>
      <div className="approval__body">
        {error ? (
          <div className="banner banner--danger" role="alert">
            <span className="banner__icon"><CircleAlert size={18} aria-hidden="true" /></span>
            <div className="banner__body">
              <div className="banner__title">Approval did not complete</div>
              <div className="banner__text">{error}</div>
            </div>
          </div>
        ) : null}
        {feedbackSaved ? (
          <div className="banner banner--info" role="status">
            <span className="banner__icon"><MessageSquare size={17} aria-hidden="true" /></span>
            <div className="banner__body">
              <div className="banner__title">Feedback saved with the trial bundle</div>
              <div className="banner__text">No PR was opened. The trial stays in AWAITING_APPROVAL until a human approves it.</div>
            </div>
          </div>
        ) : null}
        <p className="approval__summary">{summary}</p>
        <div className="approval__stats">
          <div className="stat">
            <div className="stat__value">{props.filesChanged}</div>
            <div className="stat__label">files changed</div>
          </div>
          <div className="stat">
            <div className="stat__value">−{props.packagesRemoved}<span className="faint small"> pkg</span></div>
            <div className="stat__label">{props.transitiveRemoved} transitive · {props.installScriptsRemoved} scripts</div>
          </div>
          <div className="stat">
            <div className="stat__value">{bytes(props.installBytesDelta)}</div>
            <div className="stat__label">install size delta</div>
          </div>
          <div className="stat">
            <div className="stat__value">{props.testsBefore} → {props.testsAfter}</div>
            <div className="stat__label">tests · +{props.newTests} permanent</div>
          </div>
        </div>

        <div>
          <div className="card__title mb-8">Behaviors deliberately left behind</div>
          {props.knownGaps.length === 0 ? (
            <div className="small muted">None reported.</div>
          ) : (
            <ul className="review-list">
              {props.knownGaps.map((g, i) => (
                <li key={i}><ShieldCheck size={13} aria-hidden="true" /><span>{g}</span></li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <div className="card__title mb-8">Gate checks</div>
          <div className="flex wrap gap-6">
            <span className="chip chip--sm chip--success"><CheckCircle2 size={12} aria-hidden="true" /> {props.gatePassed}/{props.gateTotal} checks passed</span>
            <a className="btn btn--ghost btn--sm" href={`/trials/${encodeURIComponent(props.trialId)}?tab=gate`}>Inspect all checks</a>
          </div>
        </div>

        <div>
          <div className="card__title mb-8">Replay command</div>
          <CodeBlock code={props.replayCommand} language="bash" lineNumbers={false} copyable title="verify locally — no API keys, no model calls" />
        </div>

        <div className="callout">
          <span className="callout__icon"><Lock size={14} aria-hidden="true" /></span>
          <span>
            <strong>No auto-merge.</strong> Cutloose never merges a pull request and never edits unrelated files. Approving{" "}
            {localMode ? "prepares a local reviewable patch (provider: local)" : "opens a pull request in GitHub"} on branch <span className="mono">{props.branch}</span> from <span className="mono">{props.baseBranch}</span>; a human reviews and merges it.
          </span>
        </div>

        <div className="approval__actions">
          <button type="button" className="btn btn--primary btn--lg" onClick={() => setModal("approve")} disabled={busy !== null}>
            <GitPullRequest size={16} aria-hidden="true" /> {localMode ? "Approve & prepare patch" : "Approve & open PR"}
          </button>
          <button type="button" className="btn btn--secondary" onClick={() => setModal("changes")} disabled={busy !== null}>
            <MessageSquare size={15} aria-hidden="true" /> Request changes
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => setModal("cancel")} disabled={busy !== null}>
            Cancel trial
          </button>
        </div>
      </div>

      {modal === "approve" ? (
        <Modal
          title={localMode ? "Approve and prepare the patch?" : `Open a pull request in ${props.repoName}?`}
          onClose={() => { if (busy !== "approve") setModal(null); }}
          footer={
            <>
              <button type="button" className="btn btn--secondary" onClick={() => setModal(null)} disabled={busy === "approve"} autoFocus>
                Not yet
              </button>
              <button type="button" className="btn btn--primary" onClick={() => void approve()} disabled={busy === "approve"}>
                {busy === "approve" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <GitPullRequest size={15} aria-hidden="true" />}
                {busy === "approve" ? (localMode ? "Preparing patch…" : "Opening PR…") : localMode ? "Prepare patch" : "Open PR"}
              </button>
            </>
          }
        >
          <p>
            {localMode ? (
              <>
                No GitHub token is configured on the server. Cutloose will create branch <strong className="mono">{props.branch}</strong> from <strong className="mono">{props.baseBranch}</strong>,
                write the reviewable patch and PR body as artifacts (provider: <strong>local</strong>), record your human approval in the evidence ledger, and mark the trial <strong>SHIPPED</strong>.
              </>
            ) : (
              <>
                Cutloose creates branch <strong className="mono">{props.branch}</strong> from <strong className="mono">{props.baseBranch}</strong> in <strong>{props.repoName}</strong>, commits only the whitelisted
                changes, and opens a pull request with the verification summary, known gaps, proof link and replay command.
              </>
            )}
          </p>
          <p><strong>Nothing is merged automatically.</strong> You review the evidence and merge on your own terms.</p>
        </Modal>
      ) : null}

      {modal === "changes" ? (
        <Modal
          title="Tell us what to change before opening a PR."
          onClose={() => { if (busy !== "changes") setModal(null); }}
          wide
          footer={
            <>
              <button type="button" className="btn btn--secondary" onClick={() => setModal(null)} disabled={busy === "changes"}>
                Cancel
              </button>
              <button type="button" className="btn btn--primary" onClick={() => void saveFeedback()} disabled={busy === "changes" || !feedback.trim()}>
                {busy === "changes" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <MessageSquare size={15} aria-hidden="true" />}
                Save feedback
              </button>
            </>
          }
        >
          <p>
            Your note is stored as a <span className="mono">feedback.json</span> artifact in the trial bundle. The trial stays in <strong>AWAITING_APPROVAL</strong> — no PR is opened and nothing is merged.
            {props.source === "fixture" ? " This is a committed fixture; feedback is stored read-only in the browser view only and is not written to disk." : ""}
          </p>
          <label className="field">
            <span className="field__label">Requested changes</span>
            <textarea
              ref={feedbackRef}
              className="textarea"
              placeholder="e.g. Please explain why the 365.25-day year constant is correct, or add a test for negative zero."
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              maxLength={4000}
            />
            <span className="field__help">Stored with the trial record; a human still decides whether to approve or cancel.</span>
          </label>
        </Modal>
      ) : null}

      {modal === "cancel" ? (
        <Modal
          title="Cancel this trial?"
          onClose={() => { if (busy !== "cancel") setModal(null); }}
          footer={
            <>
              <button type="button" className="btn btn--secondary" onClick={() => setModal(null)} disabled={busy === "cancel"} autoFocus>
                Keep trial
              </button>
              <button type="button" className="btn btn--danger-solid" onClick={() => void cancelTrial()} disabled={busy === "cancel"}>
                {busy === "cancel" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}
                Cancel trial
              </button>
            </>
          }
        >
          <p>The sandbox is destroyed, the trial moves to <strong>CANCELLED</strong>, and no PR will be opened. The evidence ledger stays intact for audit.</p>
        </Modal>
      ) : null}
    </section>
  );
}

export const APPROVAL_ICON_REFS = { ShieldCheck };
