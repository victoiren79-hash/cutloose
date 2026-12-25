"use client";

import { useMemo, useState } from "react";
import { Download, FileCode2, FileDiff } from "lucide-react";
import type { ChangesArtifact } from "@/lib/types";
import { CopyButton } from "./CopyButton";

interface PatchLine {
  kind: "add" | "del" | "ctx" | "hunk" | "meta";
  text: string;
  num?: number;
}

interface PatchFile {
  path: string;
  change: "added" | "modified" | "deleted";
  adds: number;
  dels: number;
  lines: PatchLine[];
}

export function parsePatch(patch: string, changes: ChangesArtifact | null): PatchFile[] {
  const changeMap = new Map<string, "added" | "modified" | "deleted">();
  for (const c of changes?.changes ?? []) changeMap.set(c.path.replace(/\\/g, "/"), c.change);
  const files: PatchFile[] = [];
  let cur: (PatchFile & { explicitChange?: boolean }) | null = null;
  let oldLn = 0;
  let newLn = 0;
  let inHunk = false;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      const path = (m ? m[2] : "").replace(/\\/g, "/");
      cur = { path, change: changeMap.get(path) ?? "modified", adds: 0, dels: 0, lines: [] };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("new file mode")) {
      cur.change = "added";
      cur.explicitChange = true;
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      cur.change = "deleted";
      cur.explicitChange = true;
      continue;
    }
    if (line.startsWith("--- ")) continue;
    if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim();
      if (p !== "/dev/null") {
        cur.path = p.replace(/^b\//, "").replace(/\\/g, "/");
        if (changeMap.has(cur.path) && !cur.explicitChange && cur.adds === 0) cur.change = changeMap.get(cur.path) as "added" | "modified" | "deleted";
      }
      continue;
    }
    if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldLn = Number(m[1]);
        newLn = Number(m[2]);
      }
      cur.lines.push({ kind: "hunk", text: line });
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+")) {
      cur.adds++;
      cur.lines.push({ kind: "add", text: line.slice(1), num: newLn++ });
    } else if (line.startsWith("-")) {
      cur.dels++;
      cur.lines.push({ kind: "del", text: line.slice(1), num: oldLn++ });
    } else if (line.startsWith(" ")) {
      cur.lines.push({ kind: "ctx", text: line.slice(1), num: newLn });
      oldLn++;
      newLn++;
    } else if (line.startsWith("\\")) {
      cur.lines.push({ kind: "meta", text: line });
    } else if (line.length > 0) {
      cur.lines.push({ kind: "ctx", text: line, num: newLn });
      newLn++;
    }
  }
  return files;
}

const CHANGE_LABEL: Record<string, string> = { added: "A", modified: "M", deleted: "D" };

export function DiffViewer({ patchText, changes, trialId }: { patchText: string; changes: ChangesArtifact | null; trialId: string }) {
  const files = useMemo(() => parsePatch(patchText, changes), [patchText, changes]);
  const defaultIdx = useMemo(() => {
    const shim = files.findIndex((f) => f.change === "added" && /replacement/i.test(f.path));
    if (shim >= 0) return shim;
    const added = files.findIndex((f) => f.change === "added");
    return added >= 0 ? added : 0;
  }, [files]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const selected = files.find((f) => f.path === selectedPath) ?? files[defaultIdx] ?? files[0] ?? null;
  const totals = useMemo(() => files.reduce((acc, f) => ({ adds: acc.adds + f.adds, dels: acc.dels + f.dels }), { adds: 0, dels: 0 }), [files]);
  const changedPaths = useMemo(() => new Set((changes?.changes ?? []).map((c) => c.path.replace(/\\/g, "/"))), [changes]);
  const unlisted = files.filter((f) => !changedPaths.has(f.path) && changedPaths.size > 0);

  if (files.length === 0) {
    return (
      <div className="empty">
        <span className="empty__icon"><FileDiff size={18} aria-hidden="true" /></span>
        <div className="empty__title">No changes recorded yet</div>
        <div className="empty__text">The unified diff appears after the Builder produces a candidate and the change set is assembled.</div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex-between mb-12 wrap gap-8">
        <div className="flex wrap gap-8">
          <span className="chip chip--sm chip--neutral"><FileDiff size={12} aria-hidden="true" /> {files.length} files changed</span>
          <span className="small"><span style={{ color: "var(--diff-add-text)" }}>+{totals.adds} added</span> <span className="faint">·</span> <span style={{ color: "var(--diff-del-text)" }}>−{totals.dels} removed</span></span>
          {changes ? <span className="chip chip--sm chip--outline">whitelist: {changes.changes.length} path(s)</span> : null}
        </div>
        <a className="btn btn--secondary btn--sm" href={`/api/trials/${encodeURIComponent(trialId)}/artifacts/changes.patch?download=1`}>
          <Download size={13} aria-hidden="true" /> Download patch
        </a>
      </div>
      <div className="diff">
        <div className="diff__side" role="tablist" aria-label="Changed files" aria-orientation="vertical">
          <div className="diff__side-title">
            <span>Changed files</span>
            <span>{files.length}</span>
          </div>
          {files.map((f) => {
            const active = selected?.path === f.path;
            return (
              <button
                key={f.path}
                type="button"
                role="tab"
                aria-selected={active}
                className={`diff__file ${active ? "diff__file--active" : ""}`}
                onClick={() => setSelectedPath(f.path)}
                title={f.path}
              >
                <span className="diff__file-change">{CHANGE_LABEL[f.change] ?? "M"}</span>
                <span className="diff__file-path">{f.path}</span>
                <span className="diff__stats">
                  {f.adds > 0 ? <span className="add">+{f.adds}</span> : null}
                  {f.dels > 0 ? <span className="del"> −{f.dels}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
        <div className="diff__main">
          {selected ? (
            <>
              <div className="diff__head">
                <span className="flex gap-6 truncate" title={selected.path}>
                  <FileCode2 size={14} aria-hidden="true" />
                  <span className="truncate">{selected.path}</span>
                </span>
                <span className="flex gap-6 nowrap">
                  <span className={`chip chip--sm ${selected.change === "added" ? "chip--success" : selected.change === "deleted" ? "chip--danger" : "chip--info"}`}>{selected.change}</span>
                  <CopyButton text={selected.path} ariaLabel={`Copy path ${selected.path}`} />
                </span>
              </div>
              <div className="diff__lines" tabIndex={0} aria-label={`Diff for ${selected.path}`}>
                {selected.lines.map((ln, i) => {
                  if (ln.kind === "hunk") {
                    return (
                      <div key={i} className="diff-line diff-line--hunk">
                        <span className="diff-line__num" aria-hidden="true" />
                        <span className="diff-line__sign" aria-hidden="true" />
                        <span className="diff-line__text">{ln.text}</span>
                      </div>
                    );
                  }
                  if (ln.kind === "meta") {
                    return (
                      <div key={i} className="diff-line diff-line--meta">
                        <span className="diff-line__num" aria-hidden="true" />
                        <span className="diff-line__sign" aria-hidden="true" />
                        <span className="diff-line__text">{ln.text}</span>
                      </div>
                    );
                  }
                  const sign = ln.kind === "add" ? "+" : ln.kind === "del" ? "−" : " ";
                  const cls = ln.kind === "add" ? "diff-line--add" : ln.kind === "del" ? "diff-line--del" : "";
                  const sr = ln.kind === "add" ? "added: " : ln.kind === "del" ? "removed: " : "";
                  return (
                    <div key={i} className={`diff-line ${cls}`} aria-label={sr ? `${sr}${ln.text}` : undefined}>
                      <span className="diff-line__num" aria-hidden="true">{ln.num ?? ""}</span>
                      <span className="diff-line__sign" aria-hidden="true">{sign}</span>
                      <span className="diff-line__text">{sr ? <span className="sr-only">{sr}</span> : null}{ln.text || "\u00a0"}</span>
                    </div>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>
      </div>
      <div className="callout mt-12">
        <span className="callout__icon"><FileDiff size={14} aria-hidden="true" /></span>
        <span>
          Gate check <strong>G5 (diff whitelist)</strong> rejects any change outside the candidate shim, mechanical import rewrites, dependency manifest/lockfile, generated behavioral tests and the proof artifact.{" "}
          {unlisted.length > 0 ? `${unlisted.length} file(s) in the patch are not listed in changes.json.` : "Every patched path in this bundle is listed in the whitelist."}
        </span>
      </div>
    </div>
  );
}
