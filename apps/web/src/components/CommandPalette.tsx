"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, FolderGit2, FlaskConical, LayoutDashboard, Search, Settings, ShieldCheck, SunMoon, Terminal } from "lucide-react";

export interface PaletteItem {
  group: "Pages" | "Repositories" | "Trials" | "Actions";
  label: string;
  sub?: string;
  href?: string;
  action?: "toggle-theme" | "copy-replay" | "open-docs";
  icon: "page" | "repo" | "trial" | "action" | "terminal";
}

function Icon({ kind }: { kind: PaletteItem["icon"] }) {
  const size = 15;
  switch (kind) {
    case "repo":
      return <FolderGit2 size={size} aria-hidden="true" />;
    case "trial":
      return <FlaskConical size={size} aria-hidden="true" />;
    case "terminal":
      return <Terminal size={size} aria-hidden="true" />;
    case "action":
      return <ShieldCheck size={size} aria-hidden="true" />;
    default:
      return <LayoutDashboard size={size} aria-hidden="true" />;
  }
}

export function CommandPalette({
  open,
  onClose,
  items,
  onToggleTheme,
  onCopyReplay,
}: {
  open: boolean;
  onClose: () => void;
  items: PaletteItem[];
  onToggleTheme: () => void;
  onCopyReplay: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      const t = setTimeout(() => inputRef.current?.focus(), 20);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => `${it.label} ${it.sub ?? ""} ${it.group}`.toLowerCase().includes(q));
  }, [items, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  if (!open) return null;

  function run(item: PaletteItem) {
    onClose();
    if (item.href) {
      router.push(item.href);
      return;
    }
    if (item.action === "toggle-theme") onToggleTheme();
    else if (item.action === "copy-replay") onCopyReplay();
    else if (item.action === "open-docs") router.push("/guide");
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(filtered.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = filtered[active];
      if (item) run(item);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  let lastGroup = "";
  return (
    <div className="palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKeyDown}>
        <div className="palette__head">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            className="palette__input"
            placeholder="Jump to a repository, trial, page or action…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={filtered[active] ? `palette-item-${active}` : undefined}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="palette__list" id="palette-list" role="listbox" ref={listRef}>
          {filtered.length === 0 ? (
            <div className="palette__empty">No matches for “{query}”. Try a package, trial ID, or page name.</div>
          ) : (
            filtered.map((item, idx) => {
              const showGroup = item.group !== lastGroup;
              lastGroup = item.group;
              const activeItem = idx === active;
              return (
                <div key={`${item.group}-${item.label}-${idx}`}>
                  {showGroup ? <div className="palette__group-label">{item.group}</div> : null}
                  <button
                    type="button"
                    id={`palette-item-${idx}`}
                    data-idx={idx}
                    role="option"
                    aria-selected={activeItem}
                    className={`palette__item ${activeItem ? "palette__item--active" : ""}`}
                    onMouseEnter={() => setActive(idx)}
                    onClick={() => run(item)}
                  >
                    <span className="palette__item-icon"><Icon kind={item.icon} /></span>
                    <span className="palette__item-title">{item.label}</span>
                    {item.sub ? <span className="palette__item-hint">{item.sub}</span> : null}
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="palette__foot">
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> navigate</span>
          <span><span className="kbd">↵</span> open</span>
          <span><span className="kbd">Esc</span> close</span>
        </div>
      </div>
    </div>
  );
}

export const PALETTE_ICONS = { FileText, Settings, SunMoon };
