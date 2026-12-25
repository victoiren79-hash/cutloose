import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getPolicyPageData, getRepoView, getRuntimeInfo, isDemoRepo } from "@/lib/data";
import { NewTrialWizard } from "@/components/NewTrialWizard";
import type { Budgets } from "@/lib/types";

export const metadata: Metadata = { title: "New trial" };

const DEFAULT_BUDGETS: Budgets = {
  wallClockSec: 1200,
  maxRepairRounds: 3,
  maxBreakerInputsPerRound: 300,
  maxBreakerInputsTotal: 1000,
  maxCostUsd: 5,
  maxCandidateFiles: 4,
  maxCandidateLoc: 400,
  maxBreakerRounds: 3,
};

export default async function NewTrialPage({
  params,
  searchParams,
}: {
  params: Promise<{ repoId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { repoId } = await params;
  const sp = await searchParams;
  const repo = getRepoView(decodeURIComponent(repoId));
  if (!repo) notFound();

  const runtime = getRuntimeInfo();
  const policyData = getPolicyPageData();
  const budgets = policyData.policy?.budgets ?? DEFAULT_BUDGETS;
  const candidates = repo.scan?.candidates ?? [];
  const demoMode = repo.source === "fixture" || isDemoRepo(repo.path);
  const canRunNonDemo = runtime.modelProviderEnv.length > 0;
  const providerNote = demoMode
    ? "Deterministic scripted provider (no LLM calls, no API keys). Supports ms@2.1.3 only — Watch, oracle, Gate, mutation calibration, tests, proof and approval all run for real."
    : canRunNonDemo
      ? `LLM provider configured via ${runtime.modelProviderEnv.join(", ")}. Model calls run on the server's provider; no keys are shown in the browser.`
      : "No model provider configured. Set CUTLOOSE_MODEL_API_KEY, OPENAI_API_KEY, GROQ_API_KEY or ANTHROPIC_API_KEY (or OLLAMA_BASE_URL) on the dashboard server to run trials on added repositories.";

  return (
    <div>
      <Link href={`/repos/${repo.id}?tab=candidates`} className="back-link"><ArrowLeft size={14} aria-hidden="true" /> Back to candidates</Link>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">New trial · <span className="mono">{repo.fullName}</span></div>
          <h1 className="page-title">Choose a package to cut</h1>
          <p className="page-sub">
            Pick an eligible target, set hard limits, then review what Cutloose will do. The trial runs in the background and stops at a signed proof or an honest UNPROVEN/REFUSED outcome.
          </p>
        </div>
      </div>
      <NewTrialWizard
        repoId={repo.id}
        repoName={repo.fullName}
        candidates={candidates}
        budgets={budgets}
        initialCandidate={typeof sp.candidate === "string" ? sp.candidate : undefined}
        demoMode={demoMode}
        canRunNonDemo={canRunNonDemo}
        providerNote={providerNote}
        hosted={runtime.hosted}
      />
    </div>
  );
}
