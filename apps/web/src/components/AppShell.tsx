"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  ChevronRight,
  CircleHelp,
  FileCheck2,
  FlaskConical,
  FolderGit2,
  LayoutDashboard,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { Logo } from "./Logo";
import { CommandPalette, type PaletteItem } from "./CommandPalette";
import { copyText } from "./CopyButton";
import type { WorkspaceMode } from "@/lib/data";

export interface ShellRepo {
  id: string;
  name: string;
  fullName: string;
  source: string;
  path: string;
}

export interface ShellTrial {
  id: string;
  target: string;
  version: string;
  state: string;
  repo: string;
}

export interface ShellData {
  repos: ShellRepo[];
  trials: ShellTrial[];
  runningCount: number;
  usingFixtures: boolean;
  hosted: boolean;
  mode: WorkspaceMode;
  storeTrialCount: number;
  demoRepoId: string | null;
  latestReplayCommand: string | null;
}

const NAV = [
  { href: "/", key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/repos", key: "repos", label: "Repositories", icon: FolderGit2 },
  { href: "/trials", key: "trials", label: "Trials", icon: FlaskConical },
  { href: "/evidence", key: "evidence", label: "Evidence", icon: ScrollText },
  { href: "/policies", key: "policies", label: "Policies", icon: ShieldCheck },
];

const FOOT_NAV = [
  { href: "/guide", key: "docs", label: "Docs & glossary", icon: BookOpen },
  { href: "/settings", key: "settings", label: "Settings", icon: Settings },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AppShell({ children, shell }: { children: React.ReactNode; shell: ShellData }) {
  const pathname = usePathname() || "/";
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem("cutloose:collapsed") === "1");
      const stored = window.localStorage.getItem("cutloose:theme");
      const current = stored === "light" || stored === "dark" ? stored : (document.documentElement.dataset.theme as "dark" | "light" | undefined) ?? "dark";
      setTheme(current);
    } catch {
      /* ignore storage errors */
    }
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const toggleTheme = useCallback(() => {
    setTheme((cur) => {
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try {
        window.localStorage.setItem("cutloose:theme", next);
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      const next = !c;
      try {
        window.localStorage.setItem("cutloose:collapsed", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (e.key === "Escape") {
        setMobileOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const pages: PaletteItem[] = [
      { group: "Pages", label: "Dashboard", sub: "Overview", href: "/", icon: "page" },
      { group: "Pages", label: "Repositories", sub: "Your repositories", href: "/repos", icon: "page" },
      { group: "Pages", label: "Trials", sub: "Removal trials", href: "/trials", icon: "page" },
      { group: "Pages", label: "Evidence", sub: "Hash-chained ledger", href: "/evidence", icon: "page" },
      { group: "Pages", label: "Policies", sub: "Effective verification policy", href: "/policies", icon: "page" },
      { group: "Pages", label: "Docs", sub: "Glossary, limits, replay guide", href: "/guide", icon: "page" },
      { group: "Pages", label: "Settings", sub: "Workspace and runtime", href: "/settings", icon: "page" },
    ];
    const repos: PaletteItem[] = shell.repos.map((r) => ({
      group: "Repositories",
      label: r.fullName,
      sub: r.source === "fixture" ? "demo" : r.path,
      href: `/repos/${r.id}`,
      icon: "repo",
    }));
    const trials: PaletteItem[] = shell.trials.map((t) => ({
      group: "Trials",
      label: `${t.target}@${t.version}`,
      sub: `${t.state} · ${t.repo}`,
      href: `/trials/${t.id}`,
      icon: "trial",
    }));
    const actions: PaletteItem[] = [
      ...(shell.mode === "live" && !shell.hosted ? [{ group: "Actions" as const, label: "Add repository…", sub: "repositories", href: "/repos#connect", icon: "action" as const }] : []),
      ...(shell.mode === "live" && shell.demoRepoId ? [{ group: "Actions" as const, label: "Start a trial…", sub: "wizard", href: `/repos/${shell.demoRepoId}/trials/new`, icon: "action" as const }] : []),
      { group: "Actions", label: "Toggle theme (Obsidian / Paper)", sub: "appearance", action: "toggle-theme", icon: "action" },
      ...(shell.latestReplayCommand ? [{ group: "Actions" as const, label: "Copy verify command", sub: "replay", action: "copy-replay" as const, icon: "terminal" as const }] : []),
      { group: "Actions", label: "Open docs & glossary", sub: "/guide", action: "open-docs", icon: "action" },
    ];
    return [...pages, ...repos, ...trials, ...actions];
  }, [shell]);

  const onCopyReplay = useCallback(() => {
    if (shell.latestReplayCommand) void copyText(shell.latestReplayCommand);
  }, [shell.latestReplayCommand]);

  // Breadcrumbs
  const crumbs = useMemo(() => {
    const segs = pathname.split("/").filter(Boolean);
    const out: { label: string; href?: string }[] = [{ label: "Dashboard", href: "/" }];
    if (segs.length === 0) return [{ label: "Dashboard" }];
    if (segs[0] === "repos") {
      out.push({ label: "Repositories", href: "/repos" });
      if (segs[1]) {
        const repo = shell.repos.find((r) => r.id === decodeURIComponent(segs[1]));
        out.push({ label: repo?.fullName ?? decodeURIComponent(segs[1]), href: `/repos/${segs[1]}` });
        if (segs[2] === "trials" && segs[3] === "new") out.push({ label: "New trial" });
      }
    } else if (segs[0] === "trials") {
      out.push({ label: "Trials", href: "/trials" });
      if (segs[1]) {
        const t = shell.trials.find((x) => x.id === decodeURIComponent(segs[1]));
        out.push({ label: t ? `${t.target}@${t.version}` : "Trial" });
      }
    } else if (segs[0] === "proofs") {
      out.push({ label: "Proofs", href: "/trials" });
      out.push({ label: decodeURIComponent(segs[1] ?? "proof") });
    } else if (segs[0] === "evidence") {
      out.push({ label: "Evidence", href: "/evidence" });
      if (segs[1]) out.push({ label: decodeURIComponent(segs[1]) });
    } else if (segs[0] === "policies") {
      out.push({ label: "Policies" });
    } else if (segs[0] === "settings") {
      out.push({ label: "Settings" });
    } else if (segs[0] === "guide") {
      out.push({ label: "Docs" });
    }
    return out;
  }, [pathname, shell]);

  return (
    <div className={`app-shell ${mobileOpen ? "app-shell--menu-open" : ""}`}>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      {mobileOpen ? <div className="menu-scrim" onClick={() => setMobileOpen(false)} aria-hidden="true" /> : null}
      <aside className={`sidebar ${collapsed ? "sidebar--collapsed" : ""}`} aria-label="Sidebar">
        <div className="sidebar__head">
          <Link href="/" className="brand" aria-label="Cutloose home">
            <span className="brand__mark">
              <Logo size={22} />
            </span>
            <span className="brand__name">Cutloose</span>
          </Link>
          <button type="button" className="sidebar__collapse" onClick={toggleCollapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
          </button>
        </div>
        {shell.mode === "live" && !shell.hosted ? (
          <div className="sidebar__action">
            <Link href="/repos#connect" className="btn btn--primary btn--sm btn--block sidebar__action-btn" title="Add repository">
              <Plus size={15} aria-hidden="true" />
              <span>Add repository</span>
            </Link>
          </div>
        ) : null}
        <nav className="sidebar__nav" aria-label="Primary">
          <div className="nav-group-label">Menu</div>
          <div className="nav">
            {NAV.map((item) => {
              const Icon = item.icon;
              const active = isActive(pathname, item.href);
              return (
                <Link key={item.key} href={item.href} className={`nav__link ${active ? "nav__link--active" : ""}`} aria-current={active ? "page" : undefined} title={item.label}>
                  <span className="nav__icon"><Icon size={17} strokeWidth={1.75} aria-hidden="true" /></span>
                  <span className="nav__label">{item.label}</span>
                  {item.key === "trials" ? <span className="nav__count">{shell.trials.length}</span> : null}
                  {item.key === "repos" ? <span className="nav__count">{shell.repos.length}</span> : null}
                </Link>
              );
            })}
          </div>
        </nav>
        <div className="sidebar__foot">
          {FOOT_NAV.map((item) => {
            const Icon = item.icon;
            const active = isActive(pathname, item.href);
            return (
              <Link key={item.key} href={item.href} className={`nav__link ${active ? "nav__link--active" : ""}`} aria-current={active ? "page" : undefined} title={item.label}>
                <span className="nav__icon"><Icon size={17} strokeWidth={1.75} aria-hidden="true" /></span>
                <span className="nav__label">{item.label}</span>
              </Link>
            );
          })}
          <div className="user-chip" title="Human reviewer">
            <span className="user-chip__avatar" aria-hidden="true">HR</span>
            <span className="user-chip__meta">
              <span className="user-chip__name" style={{ display: "block" }}>Human reviewer</span>
              <span className="user-chip__role">Approval always required</span>
            </span>
          </div>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" onClick={() => setMobileOpen((o) => !o)} aria-label={mobileOpen ? "Close navigation" : "Open navigation"}>
            {mobileOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          </button>
          <nav className="topbar__crumbs" aria-label="Breadcrumb">
            {crumbs.map((c, i) => (
              <span key={`${c.label}-${i}`} className="flex gap-6">
                {i > 0 ? <span className="crumb__sep" aria-hidden="true"><ChevronRight size={13} /></span> : null}
                {c.href && i < crumbs.length - 1 ? (
                  <Link href={c.href}>{c.label}</Link>
                ) : (
                  <span className={i === crumbs.length - 1 ? "crumb--current" : ""} aria-current={i === crumbs.length - 1 ? "page" : undefined}>{c.label}</span>
                )}
              </span>
            ))}
          </nav>
          <div className="topbar__spacer" />
          <span className="topbar__meta" title={shell.mode === "demo" ? "Demo showcase — committed fixture data, not your workspace." : shell.hosted ? "Hosted preview — read-only." : `${shell.storeTrialCount} saved trial${shell.storeTrialCount === 1 ? "" : "s"} in your workspace.`}>
            <span className={`dot ${shell.mode === "demo" || shell.hosted || shell.usingFixtures ? "dot--fixture" : ""}`} aria-hidden="true" />
            {shell.mode === "demo" ? "Demo data" : shell.hosted ? "Hosted · read-only" : `${shell.storeTrialCount} trial${shell.storeTrialCount === 1 ? "" : "s"}`}
            {shell.runningCount > 0 ? <span className="flex gap-4" style={{ marginLeft: 4 }}><span className="pulse-dot" aria-hidden="true" /> running</span> : null}
          </span>
          <button type="button" className="cmdk-trigger" onClick={() => setPaletteOpen(true)} aria-label="Open command palette">
            <Search size={14} aria-hidden="true" />
            <span className="cmdk-trigger__text">Jump to…</span>
            <span className="kbd">Ctrl K</span>
          </button>
          <Link href="/guide" className="icon-btn" aria-label="Help and docs" title="Help and docs">
            <CircleHelp size={17} aria-hidden="true" />
          </Link>
          <button type="button" className="icon-btn" onClick={toggleTheme} aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} title={theme === "dark" ? "Switch to Paper (light)" : "Switch to Obsidian (dark)"}>
            {theme === "dark" ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
          </button>
          <Link href="/settings" className="user-chip__avatar" aria-label="Workspace settings" title="Workspace settings">
            HR
          </Link>
        </header>
        {shell.mode === "demo" ? (
          <div className="demo-banner" role="status">
            <span className="demo-banner__text">
              <Sparkles size={14} aria-hidden="true" />
              <span><strong>Demo showcase</strong> — these are committed fixture bundles, not your workspace.</span>
            </span>
            <Link href="/api/mode?mode=live&next=%2F" className="btn btn--secondary btn--sm">Exit demo</Link>
          </div>
        ) : null}
        <main id="main-content" className="content" tabIndex={-1}>
          {children}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={paletteItems} onToggleTheme={toggleTheme} onCopyReplay={onCopyReplay} />
    </div>
  );
}

export const SHELL_ICON_REFS = { FileCheck2 };
