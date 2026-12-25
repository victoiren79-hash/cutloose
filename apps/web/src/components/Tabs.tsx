import Link from "next/link";

export interface TabDef {
  key: string;
  label: string;
  count?: number | string;
}

export function Tabs({ basePath, active, tabs, label = "Sections" }: { basePath: string; active: string; tabs: TabDef[]; label?: string }) {
  return (
    <div className="tabs">
      <nav className="tabs__list" aria-label={label}>
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.key === "overview" ? basePath : `${basePath}?tab=${t.key}`}
            className={`tab ${active === t.key ? "tab--active" : ""}`}
            aria-current={active === t.key ? "page" : undefined}
          >
            {t.label}
            {t.count !== undefined ? <span className="tab__count">{t.count}</span> : null}
          </Link>
        ))}
      </nav>
    </div>
  );
}
