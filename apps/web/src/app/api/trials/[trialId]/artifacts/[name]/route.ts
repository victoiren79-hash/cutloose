import { readArtifact } from "@/lib/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  json: "application/json; charset=utf-8",
  jsonl: "application/x-ndjson; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  patch: "text/x-diff; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
};

export async function GET(req: Request, ctx: { params: Promise<{ trialId: string; name: string }> }) {
  const { trialId, name } = await ctx.params;
  const decoded = decodeURIComponent(name);
  if (!/^[A-Za-z0-9._-]+$/.test(decoded)) return new Response("Invalid artifact name", { status: 400 });
  const buf = readArtifact(trialId, decoded);
  if (!buf) return new Response("Artifact not found", { status: 404 });
  const ext = decoded.includes(".") ? decoded.slice(decoded.lastIndexOf(".") + 1).toLowerCase() : "";
  const url = new URL(req.url);
  const download = url.searchParams.get("download") === "1";
  const headers = new Headers();
  headers.set("content-type", TYPES[ext] ?? "application/octet-stream");
  headers.set("content-length", String(buf.length));
  headers.set("cache-control", "no-store");
  headers.set("content-disposition", `${download ? "attachment" : "inline"}; filename="${decoded}"`);
  return new Response(new Uint8Array(buf), { status: 200, headers });
}
