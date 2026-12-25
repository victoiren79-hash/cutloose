import type { SVGProps } from "react";

/** Brand mark: square brackets with a diagonal cut — "keep the behavior, cut the dependency". */
export function Logo({ size = 28, ...rest }: { size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} fill="none" aria-hidden="true" {...rest}>
      <rect x="1" y="1" width="30" height="30" rx="7" fill="var(--surface)" stroke="var(--border-strong)" />
      <g stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
        <path d="M12 8H8v16h4" />
        <path d="M20 8h4v16h-4" />
      </g>
      <path d="M10.5 22.5L21.5 9.5" stroke="var(--bg)" strokeWidth="5.5" strokeLinecap="round" />
      <path d="M10.5 22.5L21.5 9.5" stroke="var(--text)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
