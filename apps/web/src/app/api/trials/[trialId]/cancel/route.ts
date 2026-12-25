import { getTrialView, storeRoot } from "@/lib/data";
import { HOSTED, HOSTED_READONLY_ERROR, extractJson, jsonResponse, runScript, tail } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ trialId: string }> }) {
  if (HOSTED) return jsonResponse({ ok: false, error: HOSTED_READONLY_ERROR }, 403);
  const { trialId } = await ctx.params;
  const view = getTrialView(trialId);
  if (!view) return jsonResponse({ ok: false, error: "Trial not found." }, 404);
  if (view.source === "fixture") return jsonResponse({ ok: false, error: "Committed fixture trials are read-only." }, 400);
  const res = await runScript("apps/cli/src/main.ts", ["--store", storeRoot(), "cancel", trialId, "--json"], { timeoutMs: 30_000 });
  const parsed = extractJson<{ ok?: boolean; state?: string; error?: { message?: string } | string }>(res.stdout);
  if (parsed?.ok) return jsonResponse({ ok: true, trialId, state: parsed.state });
  const err = parsed?.error ? (typeof parsed.error === "string" ? parsed.error : parsed.error.message ?? JSON.stringify(parsed.error)) : tail(res.stderr || res.stdout) || `Cancel failed (exit ${res.code ?? "?"}).`;
  return jsonResponse({ ok: false, error: err }, 400);
}
