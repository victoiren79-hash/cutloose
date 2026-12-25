import { cookies } from "next/headers";
import type { WorkspaceMode } from "./data";

/**
 * Workspace view preference (session cookie `cutloose_view`):
 *   live (default) — the user's workspace: only repositories and trials saved on this machine.
 *   demo           — read-only walkthrough of the committed fixture bundles.
 *
 * The cookie is session-scoped (no maxAge/expires) and uses a distinct name from
 * older builds, so a new browser session or an existing visitor starts in the
 * clean workspace and only sees demo fixtures after explicitly choosing the demo.
 *
 * Switching is a plain link to `/api/mode?mode=demo|live&next=...` so it works
 * with or without JavaScript and is visible in the URL-less cookie state.
 */
export const MODE_COOKIE = "cutloose_view";

export function normalizeMode(value: unknown): WorkspaceMode {
  return value === "demo" ? "demo" : "live";
}

export async function getWorkspaceMode(): Promise<WorkspaceMode> {
  try {
    const jar = await cookies();
    return normalizeMode(jar.get(MODE_COOKIE)?.value);
  } catch {
    return "live";
  }
}

export async function setWorkspaceModeCookie(mode: WorkspaceMode): Promise<void> {
  try {
    const jar = await cookies();
    // Session cookie: persists while the browser stays open, resets on a new session.
    jar.set(MODE_COOKIE, mode, { path: "/", sameSite: "lax", httpOnly: true });
  } catch {
    /* cookie writes are best-effort in non-request contexts */
  }
}

export function modeSwitchHref(mode: WorkspaceMode, next = "/"): string {
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
  return `/api/mode?mode=${mode}&next=${encodeURIComponent(safeNext)}`;
}
