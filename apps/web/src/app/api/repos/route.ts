import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { listRepoViews, REPO_ROOT, storeRoot } from "@/lib/data";
import { getWorkspaceMode, setWorkspaceModeCookie } from "@/lib/mode";
import { HOSTED, HOSTED_READONLY_ERROR, extractJson, jsonResponse, runScript, tail } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const mode = await getWorkspaceMode();
  return jsonResponse({
    ok: true,
    mode,
    repos: listRepoViews(mode).map((r) => ({ id: r.id, name: r.name, fullName: r.fullName, path: r.path, source: r.source, commitSha: r.commitSha, packageManager: r.packageManager })),
  });
}

export async function POST(req: Request) {
  if (HOSTED) return jsonResponse({ ok: false, error: HOSTED_READONLY_ERROR }, 403);
  let body: { path?: string };
  try {
    body = (await req.json()) as { path?: string };
  } catch {
    return jsonResponse({ ok: false, error: "Request body must be JSON." }, 400);
  }
  const rawPath = typeof body.path === "string" ? body.path.trim().replace(/^["']|["']$/g, "") : "";
  if (!rawPath) return jsonResponse({ ok: false, error: "Repository path is required." }, 400);
  if (rawPath.length > 500) return jsonResponse({ ok: false, error: "Repository path is too long." }, 400);
  const repoPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(REPO_ROOT, rawPath);
  if (!existsSync(repoPath) || !statSync(repoPath).isDirectory()) {
    return jsonResponse({ ok: false, error: `Directory not found: ${repoPath}` }, 400);
  }
  if (!existsSync(join(repoPath, "package.json"))) {
    return jsonResponse({ ok: false, error: `No package.json found in ${repoPath}. Cutloose currently supports npm repositories with a package.json.` }, 400);
  }
  if (!existsSync(join(repoPath, "node_modules"))) {
    return jsonResponse({ ok: false, error: `Dependencies are not installed in ${repoPath} (node_modules missing). Run npm install there first.` }, 400);
  }

  const res = await runScript("apps/cli/src/main.ts", ["--store", storeRoot(), "--json", "init", "--repo", repoPath, "--yes"], { timeoutMs: 300_000 });
  const parsed = extractJson<{
    ok?: boolean;
    repoId?: string;
    scan?: { scannedAt?: string; totalPackages?: number; directPackages?: number; eligibleCount?: number; refusedCount?: number };
    error?: { message?: string; code?: string } | string;
  }>(res.stdout);
  if (parsed?.ok && parsed.repoId) {
    await setWorkspaceModeCookie("live");
    return jsonResponse({ ok: true, repoId: parsed.repoId, scan: parsed.scan ?? null });
  }
  const err = parsed?.error ? (typeof parsed.error === "string" ? parsed.error : parsed.error.message ?? JSON.stringify(parsed.error)) : tail(res.stderr || res.stdout) || `Repository init failed (exit ${res.code ?? "?"}).`;
  return jsonResponse({ ok: false, error: res.timedOut ? "Baseline and scan timed out after 300 seconds." : err }, 400);
}
