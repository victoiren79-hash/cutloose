import { NextResponse } from "next/server";
import { MODE_COOKIE, normalizeMode } from "@/lib/mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Switch workspace mode via a normal link: sets the session cookie
 * `cutloose_view` and redirects to an internal path. Only same-site relative
 * `next` values are allowed.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = normalizeMode(url.searchParams.get("mode"));
  const rawNext = url.searchParams.get("next") ?? "/";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
  // Use a relative Location header so the redirect keeps whatever scheme/host
  // the visitor used (the hosted proxy terminates HTTPS in front of the app).
  const res = NextResponse.redirect(new URL(next, url.origin), 303);
  res.headers.set("location", next);
  res.cookies.set(MODE_COOKIE, mode, {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
  });
  res.headers.set("cache-control", "no-store");
  return res;
}
