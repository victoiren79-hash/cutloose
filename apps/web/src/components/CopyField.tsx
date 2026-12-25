"use client";

import { CopyButton } from "./CopyButton";

export function CopyField({
  value,
  display,
  title,
  ariaLabel,
  className = "",
}: {
  value: string;
  display?: string;
  title?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <span className={`copy-field ${className}`.trim()} title={title ?? value}>
      <span className="copy-field__text">{display ?? value}</span>
      <CopyButton text={value} ariaLabel={ariaLabel ?? `Copy ${display ?? value}`} />
    </span>
  );
}
