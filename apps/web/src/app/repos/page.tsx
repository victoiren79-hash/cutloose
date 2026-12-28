import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, CheckCircle2, FolderGit2, GitBranch, Plus } from "lucide-react";
import { DEMO_REPO_PATH, getRuntimeInfo, listRepoViews } from "@/lib/data";
import { getWorkspaceMode } from "@/lib/mode";
import { fmtDateShort, fmtNumber, shortHash } from "@/lib/format";
import type { RepoView } from "@/lib/types";
import { RepoConnectForm } from "@/components/RepoConnectForm";
import { CodeBlock } from "@/components/CodeBlock";

export const metadata: Metadata = { title: "Repositories" };

function RepoTable({ repos }: { repos: RepoView[] }) {
  return (
    <div className="table-wrap mb-24">
      <table className="table table--compact">
        <thead>
          <tr>
            <th scope="col">Repository</th>
            <th scope="col">Branch / commit</th>
            <th scope="col" className="num">Packages</th>
            <th scope="col" className="num">Eligible</th>
            <th scope="col" className="num">Shipped</th>
            <th scope="col">Analyzed</th>
            <th scope="col">Status</th>
            <th scope="col"><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody>
          {repos.map((r) => {
            const shipped = r.trials.filter((t) => t.trial.state === "SHIPPED").length;
            const scan = r.scan;
            return (
              <tr key={r.id}>
                <td>
                  <Link href={`/repos/${r.id}`} className="flex gap-8" style={{ minWidth: 0 }}>
                    <span style={{ color: "var(--accent)", display: "inline-flex" }}><FolderGit2 size={17} aria-hidden="true" /></span>
                    <span style={{ minWidth: 0 }}>
                      <span className="cell-strong" style={{ display: "block" }}>{r.fullName}</span>
                      <span className="small faint mono" style={{ display: "block", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.path}>{r.path}</span>
                    </span>
                  </Link>
                </td>
                <td className="nowrap">
                  <span className="flex gap-6"><GitBranch size={13} className="faint" aria-hidden="true" /><span className="mono">{r.defaultBranch ?? "main"}</span></span>
                  <span className="small faint mono">@ {shortHash(r.commitSha, 8, 0)}</span>
                </td>
                <td className="num">{scan ? `${fmtNumber(scan.directPackages)} / ${fmtNumber(scan.totalPackages)}` : "—"}</td>
                <td className="num">{scan ? fmtNumber(scan.eligible) : "—"}</td>
                <td className="num">{shipped}</td>
                <td className="nowrap small muted">{scan ? fmtDateShort(scan.scannedAt) : "—"}</td>
                <td className="nowrap">
                  {r.source === "fixture" ? (
                    <span className="chip chip--sm chip--info"><CheckCircle2 size={11} aria-hidden="true" /> Demo fixture</span>
                  ) : (
                    <span className="chip chip--sm chip--success"><CheckCircle2 size={11} aria-hidden="true" /> Added</span>
                  )}
                </td>
                <td className="nowrap">
                  <Link href={`/repos/${r.id}`} className="btn btn--ghost btn--sm" aria-label={`Open ${r.fullName}`}>
                    Open <ArrowRight size={13} aria-hidden="true" />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default async function ReposPage() {
  const mode = await getWorkspaceMode();
  const repos = listRepoViews(mode);
  const runtime = getRuntimeInfo();
  const demoHref = "/api/mode?mode=demo&next=%2Frepos";

  if (mode === "demo") {
    return (
      <div>
        <div className="page-head">
          <div>
            <div className="page-head__eyebrow">Demo showcase</div>
            <h1 className="page-title">Repositories</h1>
            <p className="page-sub">Read-only committed fixtures — not your workspace.</p>
          </div>
        </div>
        <RepoTable repos={repos} />
      </div>
    );
  }

  if (runtime.hosted) {
    return (
      <div>
        <div className="page-head">
          <div>
            <div className="page-head__eyebrow">Hosted preview</div>
            <h1 className="page-title">Repositories</h1>
            <p className="page-sub">This hosted preview is read-only. Run Cutloose on your machine to add a repository.</p>
          </div>
          <div className="page-head__actions">
            <Link href="/guide#modes" className="btn btn--secondary">Setup guide</Link>
          </div>
        </div>
        <div className="welcome-grid">
          <section className="card">
            <div className="card__head"><div className="card__title">Run Cutloose on your machine</div></div>
            <div className="card__body stack stack--sm">
              <CodeBlock
                code={`git clone https://github.com/victoiren79-hash/cutloose.git\ncd cutloose && npm ci && npm run prepare:demo\nnpm run dev`}
                language="bash"
                lineNumbers={false}
              />
              <div className="small muted">Then add any npm repository on your machine — <span className="mono">examples/demo-repo</span> works with no API keys.</div>
            </div>
          </section>
          <aside className="card">
            <div className="card__body stack stack--sm">
              <div className="card__title">Just looking?</div>
              <p className="small muted">The read-only demo has a complete finished trial and a refusal, ready to inspect.</p>
              <div className="subtle-demo" style={{ marginTop: 4, paddingTop: 0, borderTop: 0 }}>
                <Link href={demoHref} className="subtle-link">Open the demo <ArrowRight size={13} aria-hidden="true" /></Link>
              </div>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">Workspace</div>
          <h1 className="page-title">Repositories</h1>
          <p className="page-sub">
            {repos.length === 0
              ? "Add an npm repository to scan its dependencies and run verified removals."
              : `${repos.length} ${repos.length === 1 ? "repository" : "repositories"} saved on this machine.`}
          </p>
        </div>
        {repos.length > 0 ? (
          <div className="page-head__actions">
            <a href="#connect" className="btn btn--primary"><Plus size={15} aria-hidden="true" /> Add repository</a>
          </div>
        ) : null}
      </div>

      {repos.length === 0 ? (
        <div className="welcome-grid">
          <RepoConnectForm demoPath={DEMO_REPO_PATH} />
          <aside className="card">
            <div className="card__head"><div className="card__title">What happens next</div></div>
            <div className="card__body">
              <ol className="mini-steps">
                <li><span className="mini-steps__num">1</span><div><strong>Scan</strong><span>Tests run; dependencies ranked.</span></div></li>
                <li><span className="mini-steps__num">2</span><div><strong>Start a trial</strong><span>Builder writes. Breaker attacks. Gate decides.</span></div></li>
                <li><span className="mini-steps__num">3</span><div><strong>You approve</strong><span>Signed proof. Nothing auto-merges.</span></div></li>
              </ol>
              <div className="subtle-demo">
                <span className="small faint">Just exploring?</span>{" "}
                <Link href={demoHref} className="subtle-link">Open the demo <ArrowRight size={12} aria-hidden="true" /></Link>
              </div>
            </div>
          </aside>
        </div>
      ) : (
        <>
          <RepoTable repos={repos} />
          <RepoConnectForm demoPath={DEMO_REPO_PATH} compact />
        </>
      )}
    </div>
  );
}
