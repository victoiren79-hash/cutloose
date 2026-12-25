import { getRepoView, storeRoot } from "@/lib/data";
import { HOSTED, HOSTED_READONLY_ERROR, extractJson, jsonResponse, runScript, tail } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ repoId: string }> }) {
  if (HOSTED) return jsonResponse({ ok: false, error: HOSTED_READONLY_ERROR }, 403);
  const { repoId } = await ctx.params;
  const repo = getRepoView(repoId);
  if (!repo) return jsonResponse({ ok: false, error: "Repository not found." }, 404);
  if (repo.source === "fixture") {
    return jsonResponse({ ok: false, error: "This repository is fixture-backed. Connect its local checkout via 'Connect a local repository' to enable live re-scans." }, 400);
  }
  const res = await runScript("apps/cli/src/main.ts", ["--store", storeRoot(), "--json", "scan", "--repo", repo.path], { timeoutMs: 180_000 });
  const parsed = extractJson<{ ok?: boolean; scannedAt?: string; totalPackages?: number; directPackages?: number; eligibleCount?: number; refusedCount?: number; error?: { message?: string } | string }>(res.stdout);
  if (parsed?.ok) {
    return jsonResponse({ ok: true, repoId, scan: { scannedAt: parsed.scannedAt, totalPackages: parsed.totalPackages, directPackages: parsed.directPackages, eligibleCount: parsed.eligibleCount, refusedCount: parsed.refusedCount } });
  }
  const err = parsed?.error ? (typeof parsed.error === "string" ? parsed.error : parsed.error.message ?? JSON.stringify(parsed.error)) : tail(res.stderr || res.stdout) || `Re-scan failed (exit ${res.code ?? "?"}).`;
  return jsonResponse({ ok: false, error: err }, 400);
}
