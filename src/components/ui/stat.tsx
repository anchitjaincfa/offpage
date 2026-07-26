import type { ComponentProps, ComponentType, ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";

import { cn } from "@/lib/utils";

const statTones = {
  default: "text-foreground",
  primary: "text-primary",
  OBSERVED: "text-observed-foreground",
  WEAK: "text-weak-foreground",
  NO_EVIDENCE_FOUND: "text-noevidence-foreground",
  INCOMPLETE: "text-incomplete-foreground",
} as const;

export type StatTone = keyof typeof statTones;

export interface StatProps extends ComponentProps<"div"> {
  label: string;
  value: ReactNode;
  /** Small unit or qualifier rendered next to the value, e.g. "/ 100". */
  unit?: string;
  /** Signed period-over-period change. Positive is not automatically "good". */
  delta?: number;
  /** What the delta is measured against, e.g. "vs. last month". */
  deltaLabel?: string;
  /** Set false when a rise is bad (e.g. invisible-post count). Default: true. */
  higherIsBetter?: boolean;
  /** One-line explanation under the value. */
  hint?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  tone?: StatTone;
}

function formatDelta(delta: number): string {
  const rounded = Math.round(Math.abs(delta) * 10) / 10;
  return `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${rounded}%`;
}

export function Stat({
  label,
  value,
  unit,
  delta,
  deltaLabel,
  higherIsBetter = true,
  hint,
  icon: Icon,
  tone = "default",
  className,
  children,
  ...props
}: StatProps) {
  const deltaValue: number | null =
    typeof delta === "number" && Number.isFinite(delta) ? delta : null;
  const direction =
    deltaValue === null ? 0 : deltaValue > 0 ? 1 : deltaValue < 0 ? -1 : 0;
  const isGood = higherIsBetter ? direction > 0 : direction < 0;
  const DeltaIcon =
    direction > 0 ? ArrowUpRight : direction < 0 ? ArrowDownRight : Minus;

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl border border-border bg-surface p-4 shadow-card",
        className,
      )}
      {...props}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {label}
        </span>
        {Icon ? <Icon className="size-4 text-subtle-foreground" /> : null}
      </div>

      <div className="flex items-baseline gap-1.5">
        <span
          className={cn(
            "font-mono text-3xl leading-none font-semibold tracking-tight tabular-nums",
            statTones[tone],
          )}
        >
          {value}
        </span>
        {unit ? (
          <span className="text-sm text-muted-foreground">{unit}</span>
        ) : null}
      </div>

      {deltaValue !== null || hint ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {deltaValue !== null ? (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 font-medium",
                direction === 0
                  ? "text-muted-foreground"
                  : isGood
                    ? "text-observed-foreground"
                    : "text-noevidence-foreground",
              )}
            >
              <DeltaIcon className="size-3.5" aria-hidden="true" />
              <span className="tabular-nums">{formatDelta(deltaValue)}</span>
            </span>
          ) : null}
          {deltaLabel ? (
            <span className="text-muted-foreground">{deltaLabel}</span>
          ) : null}
          {hint ? <span className="text-muted-foreground">{hint}</span> : null}
        </div>
      ) : null}

      {children}
    </div>
  );
}

export function StatGrid({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4",
        className,
      )}
      {...props}
    />
  );
}
