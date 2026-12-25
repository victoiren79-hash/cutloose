import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AppShell, type ShellData } from "@/components/AppShell";
import { getRuntimeInfo, listRepoViews, listTrialViews } from "@/lib/data";
import { RUNNING_STATES } from "@/lib/format";
import { getWorkspaceMode } from "@/lib/mode";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    default: "Cutloose — Keep the behavior. Cut the dependency.",
    template: "%s · Cutloose",
  },
  description: "Cutloose removes risky npm dependencies and attacks its own replacement to prove your app still works.",
  applicationName: "Cutloose",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0a0f14" },
    { media: "(prefers-color-scheme: light)", color: "#f6f8fa" },
  ],
  width: "device-width",
  initialScale: 1,
};

const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('cutloose:theme');if(t!=='light'&&t!=='dark'){t='dark';}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme='dark';}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const mode = await getWorkspaceMode();
  const repos = listRepoViews(mode);
  const trials = listTrialViews(mode);
  const runtime = getRuntimeInfo();
  const latestWithReplay = trials.find((t) => t.proof?.replayCommand);
  const demoRepo = repos.find((r) => r.source === "fixture" || r.fullName === "pulse-deploy");
  const shell: ShellData = {
    repos: repos.map((r) => ({ id: r.id, name: r.name, fullName: r.fullName, source: r.source, path: r.path })),
    trials: trials.map((t) => ({ id: t.trial.id, target: t.trial.target.name, version: t.trial.target.version, state: t.trial.state, repo: t.trial.repo.fullName })),
    runningCount: trials.filter((t) => RUNNING_STATES.has(t.trial.state)).length,
    usingFixtures: runtime.usingFixtures,
    hosted: runtime.hosted,
    mode,
    storeTrialCount: runtime.storeTrialCount,
    demoRepoId: demoRepo?.id ?? repos[0]?.id ?? null,
    latestReplayCommand: latestWithReplay?.proof?.replayCommand ?? null,
  };
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <AppShell shell={shell}>{children}</AppShell>
      </body>
    </html>
  );
}
