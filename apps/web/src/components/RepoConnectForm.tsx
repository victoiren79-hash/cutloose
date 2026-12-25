"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowRight, FolderGit2, LoaderCircle } from "lucide-react";

export function RepoConnectForm({ demoPath, hosted = false }: { demoPath: string; compact?: boolean; hosted?: boolean }) {
  const router = useRouter();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    if (!path.trim() || busy || hosted) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/repos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: path.trim() }),
      });
      const data = (await res.json()) as { ok?: boolean; repoId?: string; error?: string };
      if (!res.ok || !data.ok || !data.repoId) {
        setError(data.error ?? `Could not connect repository (HTTP ${res.status}).`);
        setBusy(false);
        return;
      }
      router.push(`/repos/${data.repoId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="card" id="connect">
      <div className="card__head">
        <div>
          <div className="card__title"><FolderGit2 size={16} aria-hidden="true" /> Add a repository</div>
          <div className="card__sub">Cutloose runs your tests and scans direct dependencies. Saved on this machine.</div>
        </div>
      </div>
      <div className="card__body stack stack--sm">
        {error ? (
          <div className="banner banner--danger" role="alert">
            <span className="banner__icon"><AlertTriangle size={17} aria-hidden="true" /></span>
            <div className="banner__body">
              <div className="banner__title">Could not add repository</div>
              <div className="banner__text">{error}</div>
            </div>
          </div>
        ) : null}
        <div className="connect-row">
          <label className="field connect-row__field">
            <span className="field__label">Repository path</span>
            <input
              className="input input--mono"
              placeholder="Path to a repository checkout, or examples/demo-repo"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void connect();
              }}
              disabled={busy || hosted}
              spellCheck={false}
              aria-label="Repository path"
            />
          </label>
          <button type="button" className="btn btn--primary connect-row__btn" onClick={() => void connect()} disabled={busy || hosted || !path.trim()}>
            {busy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <ArrowRight size={14} aria-hidden="true" />}
            {busy ? "Adding…" : "Add repository"}
          </button>
        </div>
        <div className="connect-hint">
          {!hosted ? (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPath(demoPath)} disabled={busy}>
              Use example repo path
            </button>
          ) : null}
          <span className="small faint">
            {busy ? "Running your tests and scanning — up to a minute." : "Needs package.json and installed node_modules. Using GitHub? Clone it on this machine first."}
          </span>
        </div>
      </div>
    </div>
  );
}
