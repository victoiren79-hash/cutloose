import { getRuntimeInfo, isDemoRepo, listRepoViews, listTrialViews, storeRoot, summarizeTrial } from "@/lib/data";
import { getWorkspaceMode, setWorkspaceModeCookie } from "@/lib/mode";
import { HOSTED, HOSTED_READONLY_ERROR, hasModelProviderEnv, jsonResponse, spawnTrialProcess, validateLimits } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const mode = await getWorkspaceMode();
  return jsonResponse({ ok: true, mode, trials: listTrialViews(mode).map(summarizeTrial) });
}

export async function POST(req: Request) {
  if (HOSTED) return jsonResponse({ ok: false, error: HOSTED_READONLY_ERROR }, 403);
  let body: { repoId?: string; target?: string; limits?: unknown };
  try {
    body = (await req.json()) as { repoId?: string; target?: string; limits?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: "Request body must be JSON." }, 400);
  }
  const repoId = typeof body.repoId === "string" ? body.repoId : "";
  const target = typeof body.target === "string" ? body.target.trim() : "";
  if (!repoId || !target) return jsonResponse({ ok: false, error: "repoId and target are required." }, 400);
  if (!/^[@A-Za-z0-9][@A-Za-z0-9._/-]*$/.test(target) || target.length > 120) {
    return jsonResponse({ ok: false, error: `Invalid target "${target}". Use <package>@<version>.` }, 400);
  }
  const mode = await getWorkspaceMode();
  const repo = listRepoViews(mode).find((r) => r.id === repoId);
  if (!repo) {
    return jsonResponse(
      { ok: false, error: mode === "demo" ? "Repository not found in the demo showcase. Exit the demo to trial a repository from your live workspace." : "Repository not found in the local store. Connect it again from Repositories." },
      404,
    );
  }
  const checked = validateLimits(body.limits);
  if (!checked.ok) return jsonResponse({ ok: false, error: checked.error }, 400);
  const limits = checked.limits;

  const runtimeInfo = getRuntimeInfo();
  const demo = isDemoRepo(repo.path) || repo.source === "fixture";
  if (demo) {
    if (target !== "ms@2.1.3") {
      return jsonResponse(
        { ok: false, error: "The offline demo provider is a deterministic scripted solver for ms@2.1.3 only. Configure an LLM provider to trial other packages." },
        400,
      );
    }
  } else if (!hasModelProviderEnv()) {
    return jsonResponse(
      {
        ok: false,
        error:
          "No model provider is configured on the dashboard server. Set CUTLOOSE_MODEL_API_KEY, OPENAI_API_KEY, GROQ_API_KEY or ANTHROPIC_API_KEY (or OLLAMA_BASE_URL) and restart, or use the CLI with your provider.",
      },
      400,
    );
  }

  const store = storeRoot();
  const commonLimitArgs: string[] = [];
  if (limits.maxRounds !== undefined) commonLimitArgs.push("--max-rounds", String(limits.maxRounds));
  if (limits.wallClockSec !== undefined) commonLimitArgs.push("--wall-clock", String(limits.wallClockSec));
  if (limits.maxCostUsd !== undefined) commonLimitArgs.push("--max-cost", String(limits.maxCostUsd));
  if (limits.maxInputs !== undefined) commonLimitArgs.push("--max-breaker-inputs", String(limits.maxInputs));

  if (demo) {
    const args = ["--repo", repo.path === "examples/demo-repo" ? "examples/demo-repo" : repo.path, "--target", target, "--store", store, ...commonLimitArgs];
    const res = await spawnTrialProcess("scripts/demo-trial.ts", args, 30_000);
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, 500);
    // A live trial belongs to the real workspace, even if launched from the demo showcase.
    await setWorkspaceModeCookie("live");
    return jsonResponse({ ok: true, trialId: res.trialId, provider: "scripted-demo" });
  }

  const args = ["-C", repo.path, "--store", store, "--json", "trial", target, ...commonLimitArgs];
  const res = await spawnTrialProcess("apps/cli/src/main.ts", args, 30_000);
  if (!res.ok) return jsonResponse({ ok: false, error: res.error }, 500);
  await setWorkspaceModeCookie("live");
  return jsonResponse({ ok: true, trialId: res.trialId, provider: runtimeInfo.modelProviderEnv.join(",") || "llm" });
}
