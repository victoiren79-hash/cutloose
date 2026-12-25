import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getTrialView } from "@/lib/data";
import { HOSTED, HOSTED_READONLY_ERROR, jsonResponse } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ trialId: string }> }) {
  if (HOSTED) return jsonResponse({ ok: false, error: HOSTED_READONLY_ERROR }, 403);
  const { trialId } = await ctx.params;
  const view = getTrialView(trialId);
  if (!view) return jsonResponse({ ok: false, error: "Trial not found." }, 404);
  if (view.source === "fixture") return jsonResponse({ ok: false, error: "Feedback applies to live trials in the local store; committed fixtures are read-only." }, 400);
  let body: { message?: string };
  try {
    body = (await req.json()) as { message?: string };
  } catch {
    return jsonResponse({ ok: false, error: "Request body must be JSON." }, 400);
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return jsonResponse({ ok: false, error: "Feedback message is required." }, 400);
  if (message.length > 4000) return jsonResponse({ ok: false, error: "Feedback must be 4,000 characters or fewer." }, 400);
  const dir = join(view.dir ?? "", "artifacts");
  if (!view.dir) return jsonResponse({ ok: false, error: "Trial bundle directory unavailable." }, 400);
  try {
    mkdirSync(dir, { recursive: true });
    const record = { trialId, submittedAt: new Date().toISOString(), submittedBy: "local-operator", message, kind: "request_changes" };
    writeFileSync(join(dir, "feedback.json"), JSON.stringify(record, null, 2) + "\n", "utf8");
  } catch (e) {
    return jsonResponse({ ok: false, error: `Could not write feedback artifact: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
  return jsonResponse({ ok: true, trialId, artifact: "feedback.json" });
}
