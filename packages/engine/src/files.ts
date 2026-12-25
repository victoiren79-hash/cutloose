import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { sha256Hex, type FileFingerprint } from "@cutloose/core";

export const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  ".cutloose",
  ".cutloose-watch",
  ".next",
  "dist",
  "build",
  "coverage",
  "out",
  ".turbo",
  ".cache",
  ".vercel",
]);

/** Fingerprint every source/config file in a repository tree (bounded, deterministic order). */
export function snapshotFiles(root: string, opts: { maxFiles?: number; maxBytes?: number } = {}): FileFingerprint[] {
  const maxFiles = opts.maxFiles ?? 4000;
  const maxBytes = opts.maxBytes ?? 2_000_000;
  const out: FileFingerprint[] = [];
  const stack = [root];
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (EXCLUDED_DIRS.has(e.name)) continue;
        stack.push(full);
      } else if (e.isFile()) {
        try {
          const st = statSync(full);
          if (st.size > maxBytes) continue;
          const content = readFileSync(full);
          out.push({
            path: relative(root, full).split(sep).join("/"),
            sha256: sha256Hex(content),
            bytes: content.length,
          });
        } catch {
          /* skip unreadable */
        }
      }
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Copy a repository working tree into a disposable sandbox workspace. */
export function copyWorkspace(src: string, dest: string): void {
  rmSync(dest, { recursive: true, force: true });
  const srcAbs = src;
  cpSync(srcAbs, dest, {
    recursive: true,
    filter: (sourcePath: string) => {
      const rel = relative(srcAbs, sourcePath);
      if (!rel) return true;
      const segments = rel.split(sep);
      // Keep node_modules (tests need installed dependencies); skip VCS and
      // cutloose's own state directories.
      for (const seg of segments) {
        if (seg === ".git" || seg === ".cutloose" || seg === ".cutloose-watch") return false;
      }
      return true;
    },
  });
}

export function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export function pathExists(p: string): boolean {
  return existsSync(p);
}
