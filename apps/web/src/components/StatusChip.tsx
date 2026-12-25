import { CheckCircle2, CircleDot, CircleSlash, LoaderCircle, MinusCircle, ShieldQuestion, TriangleAlert } from "lucide-react";
import { stateMeta } from "@/lib/format";

export function StatusChip({ state, size = "md", showLabel = true }: { state: string; size?: "sm" | "md"; showLabel?: boolean }) {
  const meta = stateMeta(state);
  const iconSize = size === "sm" ? 12 : 13;
  let icon: React.ReactNode;
  if (["OPEN", "BASELINE", "ELIGIBILITY", "WATCH", "BUILD", "BREAK", "REPAIR", "GATE"].includes(state)) {
    icon = <LoaderCircle size={iconSize} className="spin" aria-hidden="true" />;
  } else if (state === "SHIPPED") {
    icon = <CheckCircle2 size={iconSize} aria-hidden="true" />;
  } else if (state === "AWAITING_APPROVAL") {
    icon = <CircleDot size={iconSize} aria-hidden="true" />;
  } else if (state === "UNPROVEN") {
    icon = <ShieldQuestion size={iconSize} aria-hidden="true" />;
  } else if (state === "REFUSED") {
    icon = <CircleSlash size={iconSize} aria-hidden="true" />;
  } else if (state === "FAILED") {
    icon = <TriangleAlert size={iconSize} aria-hidden="true" />;
  } else if (state === "CANCELLED") {
    icon = <MinusCircle size={iconSize} aria-hidden="true" />;
  } else {
    icon = <CircleDot size={iconSize} aria-hidden="true" />;
  }
  const label = state === "SHIPPED" ? "Shipped" : state === "AWAITING_APPROVAL" ? "Awaiting approval" : meta.label;
  return (
    <span className={`chip chip--${size === "sm" ? "sm " : ""}chip--${meta.tone}`} title={meta.description}>
      {icon}
      {showLabel ? <span>{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}
