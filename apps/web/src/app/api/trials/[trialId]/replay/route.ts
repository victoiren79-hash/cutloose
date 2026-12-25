import { existsSync } from "node:fs";
import { join } from "node:path";
import { DEMO_REPO_PATH, getRuntimeInfo, getTrialView, storeRoot } from "@/lib/data";
import { HOSTED, HOSTED_READONLY_ERROR, extractJson, jsonResponse, runScript, tail } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ trialId: string }> }) {
  if (HOSTED) return jsonResponse({ ok: false, error: HOSTED_READONLY_ERROR }, 403);
  const { trialId } = await ctx.params;
  const view = getTrialView(trialId);
  if (!view) return jsonResponse({ ok: false, error: "Trial not found." }, 404);
  let body: { full?: boolean; mutation?: boolean } = {};
  try {
    body = (await req.json()) as { full?: boolean; mutation?: boolean };
  } catch {
    /* defaults apply */
  }
  const wantFull = body.full !== false;
  const wantMutation = body.mutation !== false;
  const runtime = getRuntimeInfo();
  const trialRepo = view.trial.repo.path;
  const repoCheckoutOk = existsSync(join(trialRepo, "package.json")) || existsSync(join(DEMO_REPO_PATH, "package.json"));
  const canFull = wantFull && runtime.demoHasDeps && repoCheckoutOk;

  const repoForReplay = existsSync(join(trialRepo, "package.json")) ? trialRepo : DEMO_REPO_PATH;
  const args: string[] = ["-C", repoForReplay, "--store", storeRoot(), "replay"];
  if (view.source === "fixture" && view.dir) {
    args.push("--bundle", view.dir);
  } else {
    args.push(trialId);
  }
  args.push("--json");
  if (canFull) {
    args.push("--require-full");
    if (!wantMutation) args.push("--no-mutation");
  } else {
    args.push("--bundle-only");
  }

  const res = await runScript("apps/cli/src/main.ts", args, { timeoutMs: 240_000 });
  const report = extractJson<Record<string, unknown>>(res.stdout);
  if (!report || typeof report.ok !== "boolean" || !Array.isArray(report.checks)) {
    const detail = res.timedOut ? "Replay timed out after 240 seconds." : tail(res.stderr || res.stdout) || `Replay produced no report (exit ${res.code ?? "?"}).`;
    return jsonResponse({ ok: false, error: detail, checks: [] }, 500);
  }
  return jsonResponse(report);
}
