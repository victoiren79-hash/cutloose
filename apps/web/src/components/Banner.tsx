import type { ReactNode } from "react";

export type BannerTone = "success" | "warning" | "danger" | "info" | "accent" | "slate";

export function Banner({
  tone = "info",
  icon,
  title,
  children,
  actions,
  role,
}: {
  tone?: BannerTone;
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  role?: "alert" | "status";
}) {
  return (
    <div className={`banner banner--${tone}`} role={role ?? (tone === "danger" || tone === "warning" ? "alert" : "status")}>
      {icon ? <span className="banner__icon" aria-hidden="true">{icon}</span> : null}
      <div className="banner__body">
        <div className="banner__title">{title}</div>
        {children ? <div className="banner__text">{children}</div> : null}
        {actions ? <div className="banner__actions">{actions}</div> : null}
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  actions,
}: {
  icon?: ReactNode;
  title: string;
  text?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="empty">
      {icon ? <span className="empty__icon" aria-hidden="true">{icon}</span> : null}
      <div className="empty__title">{title}</div>
      {text ? <div className="empty__text">{text}</div> : null}
      {actions ? <div className="empty__actions">{actions}</div> : null}
    </div>
  );
}
