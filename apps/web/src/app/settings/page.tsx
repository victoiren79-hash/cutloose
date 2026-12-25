import type { Metadata } from "next";
import Link from "next/link";
import { Cpu, Database, GitBranch, KeyRound, Palette, ShieldCheck, Terminal } from "lucide-react";
import { DEMO_REPO_PATH, getRuntimeInfo, listRepoViews, listTrialViews, storeRoot } from "@/lib/data";
import { getWorkspaceMode } from "@/lib/mode";
import { CodeBlock } from "@/components/CodeBlock";
import { CopyField } from "@/components/CopyField";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const mode = await getWorkspaceMode();
  const runtime = getRuntimeInfo();
  const repos = listRepoViews(mode);
  const trials = listTrialViews(mode);
  const store = storeRoot();
  const providerNames = ["CUTLOOSE_MODEL_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "OLLAMA_BASE_URL", "CUTLOOSE_MODEL_BASE_URL"];

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-head__eyebrow">Workspace</div>
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">
            Cutloose runs on your machine: it reads trials from <span className="mono">.cutloose/store</span> and repositories checked out here. No account, no telemetry, no Cutloose-hosted backend.
          </p>
        </div>
        <div className="page-head__actions">
          <Link href="/policies" className="btn btn--secondary">Verification policy</Link>
          <Link href="/guide" className="btn btn--ghost">Docs</Link>
        </div>
      </div>

      <div className="grid grid--2 mb-16">
        <section className="card">
          <div className="card__head"><div className="card__title"><Database size={15} aria-hidden="true" /> Workspace &amp; storage</div></div>
          <div className="card__body">
            <div className="kv">
              <div className="kv__row"><div className="kv__key">Trial store</div><div className="kv__val"><CopyField value={store} display={store} title={store} ariaLabel="Copy store path" /></div></div>
              <div className="kv__row"><div className="kv__key">Store contents</div><div className="kv__val">{runtime.storeTrialCount} trial{runtime.storeTrialCount === 1 ? "" : "s"} · {repos.filter((r) => r.source === "store").length} {repos.filter((r) => r.source === "store").length === 1 ? "repository" : "repositories"}</div></div>
              <div className="kv__row"><div className="kv__key">Committed fixtures</div><div className="kv__val">{runtime.fixtureNames.length ? runtime.fixtureNames.join(", ") : "none"}</div></div>
              <div className="kv__row"><div className="kv__key">View</div><div className="kv__val">{mode === "demo" ? "Demo showcase — committed fixture data only (your workspace is hidden)" : runtime.hosted ? "Hosted preview — read-only (no saved data on this instance)" : "Workspace — repositories and trials saved on this machine (demo fixtures hidden)"}</div></div>
              <div className="kv__row"><div className="kv__key">Repository root</div><div className="kv__val"><CopyField value={runtime.repoRoot} display={runtime.repoRoot} title={runtime.repoRoot} ariaLabel="Copy repository root" /></div></div>
              <div className="kv__row"><div className="kv__key">Example repository</div><div className="kv__val"><span className="mono small">{DEMO_REPO_PATH}</span> {runtime.demoRepoPresent ? <span className="chip chip--sm chip--success" style={{ marginLeft: 6 }}>present</span> : <span className="chip chip--sm chip--danger" style={{ marginLeft: 6 }}>missing</span>}</div></div>
              <div className="kv__row"><div className="kv__key">Example dependencies</div><div className="kv__val">{runtime.demoHasDeps ? "installed (vitest available for full replay)" : "not installed — run `npm run prepare:demo` for full repository replay"}</div></div>
              <div className="kv__row"><div className="kv__key">Trials visible ({mode === "demo" ? "demo" : "workspace"})</div><div className="kv__val">{trials.length} ({trials.filter((t) => t.source === "fixture").length} fixture · {trials.filter((t) => t.source === "store").length} saved)</div></div>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card__head"><div className="card__title"><KeyRound size={15} aria-hidden="true" /> Providers, GitHub &amp; secrets</div></div>
          <div className="card__body stack stack--sm">
            <div className="kv">
              <div className="kv__row"><div className="kv__key">GitHub token</div><div className="kv__val">{runtime.hasGithubToken ? <span className="chip chip--sm chip--success">configured on server</span> : <><span className="chip chip--sm chip--neutral">not configured</span> <span className="small muted">— approval prepares a reviewable patch on this machine (provider: local).</span></>}</div></div>
              <div className="kv__row"><div className="kv__key">GitHub env vars</div><div className="kv__val"><span className="mono small">GITHUB_TOKEN</span> or <span className="mono small">GH_TOKEN</span> — read only from the server environment. Values are never sent to the browser or written to artifacts.</div></div>
              <div className="kv__row"><div className="kv__key">Model provider</div><div className="kv__val">{runtime.modelProviderEnv.length ? <span className="flex wrap gap-4">{runtime.modelProviderEnv.map((n) => <span key={n} className="chip chip--sm chip--success mono">{n}</span>)}</span> : <><span className="chip chip--sm chip--warning">none configured</span> <span className="small muted">— the bundled example uses the scripted provider for <span className="mono">ms@2.1.3</span>.</span></>}</div></div>
              <div className="kv__row"><div className="kv__key">Provider env vars</div><div className="kv__val flex wrap gap-4">{providerNames.map((n) => <span key={n} className={`chip chip--sm mono ${runtime.modelProviderEnv.includes(n) ? "chip--success" : "chip--outline"}`}>{n}</span>)}</div></div>
            </div>
            <div className="callout">
              <span className="callout__icon"><ShieldCheck size={14} aria-hidden="true" /></span>
              <span>
                <strong>Trials on your repositories</strong> require a model provider on the dashboard server (or use the CLI with your own environment). The bundled example repository uses the disclosed deterministic scripted provider for <span className="mono">ms@2.1.3</span>, so a full trial runs with zero keys. <Link href="/guide#fixture" className="link">Disclosure</Link>.
              </span>
            </div>
          </div>
        </section>
      </div>

      <div className="grid grid--2 mb-16">
        <section className="card">
          <div className="card__head"><div className="card__title"><Terminal size={15} aria-hidden="true" /> Verification toolchain</div></div>
          <div className="card__body stack stack--sm">
            <div className="kv">
              <div className="kv__row"><div className="kv__key">Node runtime</div><div className="kv__val mono">{runtime.nodeVersion}</div></div>
              <div className="kv__row"><div className="kv__key">Script runner</div><div className="kv__val">tsx (workspace) · Next.js App Router · TypeScript strict</div></div>
              <div className="kv__row"><div className="kv__key">Offline judge path</div><div className="kv__val"><span className="mono">npm run judge-check</span> — unit tests, fixture integrity, full replay, planted-bug calibration, tamper suite, claims check</div></div>
              <div className="kv__row"><div className="kv__key">Claims guard</div><div className="kv__val"><span className="mono">npm run claims-check</span> — every published number traced to a committed script + artifact</div></div>
              <div className="kv__row"><div className="kv__key">Experiments</div><div className="kv__val"><span className="mono">npm run eval</span> — E1–E11 offline experiments with committed results</div></div>
            </div>
            <CodeBlock
              code={`npm test                 # 85 unit tests (core, agents, gate, oracle, replay, cli…)\nnpm run judge-check      # the whole offline judge path (~1 min incl. full replay)\nnpm run claims-check     # docs numbers vs committed artifacts\nnpm run eval             # E1–E11 experiments\nnpx cutloose replay tr_01MAPG87WB8NSTTK6B9V6WDYRS --offline`}
              language="bash"
              lineNumbers={false}
              title="verify everything yourself"
            />
          </div>
        </section>

        <div className="stack gap-16">
          <section className="card">
            <div className="card__head"><div className="card__title"><Cpu size={15} aria-hidden="true" /> Sandbox &amp; isolation</div></div>
            <div className="card__body stack stack--sm">
              <div className="kv">
                <div className="kv__row"><div className="kv__key">Untrusted code</div><div className="kv__val">Original packages and candidate shims run only in child processes with Node&apos;s permission model, frozen time/randomness hooks and a network-blocking preload. The Gate and oracle never execute inside the dashboard process.</div></div>
                <div className="kv__row"><div className="kv__key">Replay workspace</div><div className="kv__val">Full replay copies the repository into a temporary workspace; your checkout is never modified.</div></div>
                <div className="kv__row"><div className="kv__key">Network</div><div className="kv__val">Verification, replay and judge-check make no network calls. Trials call only the model provider you configure.</div></div>
              </div>
            </div>
          </section>
          <section className="card">
            <div className="card__head"><div className="card__title"><Palette size={15} aria-hidden="true" /> Appearance &amp; data</div></div>
            <div className="card__body stack stack--sm">
              <div className="flex gap-8 wrap">
                <span className="chip chip--sm chip--neutral">Obsidian (dark, default)</span>
                <span className="chip chip--sm chip--outline">Paper (light)</span>
                <span className="small muted">Switch with the sun/moon button in the top bar or the command palette (Ctrl/⌘ K → “Toggle theme”). Your choice is stored in localStorage only.</span>
              </div>
              <div className="small muted">
                <strong>Retention:</strong> nothing is uploaded and nothing expires automatically. Trial records, artifacts, ledgers and exported bundles live under <span className="mono">.cutloose/</span> (and the committed fixtures under <span className="mono">evals/fixtures/</span>). Delete those directories yourself to remove data; the committed fixtures are read-only sample evidence.
              </div>
              <div className="flex wrap gap-8">
                <Link href="/repos" className="btn btn--secondary btn--sm"><GitBranch size={13} aria-hidden="true" /> Manage repositories</Link>
                <Link href="/policies" className="btn btn--ghost btn--sm">View policy</Link>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
