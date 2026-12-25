import { getTrialView, storeRoot } from "@/lib/data";
import { HOSTED, HOSTED_READONLY_ERROR, extractJson, jsonResponse, runScript, tail } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ApproveOut {
  ok?: boolean;
  state?: string;
  pr?: { provider: "local" | "github"; url?: string; branch: string; number?: number };
  error?: { message?: string } | string;
}

export async function POST(_req: Request, ctx: { params: Promise<{ trialId: string }> }) {
  if (HOSTED) return jsonResponse({ ok: false, error: HOSTED_READONLY_ERROR }, 403);
  const { trialId } = await ctx.params;
  const view = getTrialView(trialId);
  if (!view) return jsonResponse({ ok: false, error: "Trial not found." }, 404);
  if (view.source === "fixture") return jsonResponse({ ok: false, error: "This is a committed fixture bundle and is read-only. Run a new trial on the demo repository to exercise live approval." }, 400);
  if (view.trial.state !== "AWAITING_APPROVAL") {
    return jsonResponse({ ok: false, error: `Trial ${trialId} is ${view.trial.state}; only trials in AWAITING_APPROVAL can be approved.` }, 409);
  }
  const res = await runScript("apps/cli/src/main.ts", ["--store", storeRoot(), "approve", trialId, "--yes", "--json"], { timeoutMs: 120_000 });
  const parsed = extractJson<ApproveOut>(res.stdout);
  if (parsed?.ok) {
    return jsonResponse({ ok: true, trialId, state: parsed.state, pr: parsed.pr });
  }
  const err = parsed?.error ? (typeof parsed.error === "string" ? parsed.error : parsed.error.message ?? JSON.stringify(parsed.error)) : tail(res.stderr || res.stdout) || `Approval failed (exit ${res.code ?? "?"}).`;
  return jsonResponse({ ok: false, error: err }, 400);
}
