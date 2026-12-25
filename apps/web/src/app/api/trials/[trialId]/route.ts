import { getTrialView } from "@/lib/data";
import { jsonResponse } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ trialId: string }> }) {
  const { trialId } = await ctx.params;
  const view = getTrialView(trialId);
  if (!view) return jsonResponse({ ok: false, error: "Trial not found." }, 404);
  return jsonResponse({
    ok: true,
    trialId: view.trial.id,
    source: view.source,
    state: view.trial.state,
    outcomeCode: view.trial.outcomeCode ?? null,
    outcomeReason: view.trial.outcomeReason ?? null,
    updatedAt: view.trial.updatedAt,
    proofId: view.proof?.proofId ?? view.trial.proofId ?? null,
    gateVerdict: view.gate?.verdict ?? null,
    eventsCount: view.events.length,
    evidenceCount: view.evidence.length,
    integrity: view.integrity,
  });
}
