import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const progressTones = {
  primary: "bg-primary",
  OBSERVED: "bg-observed",
  WEAK: "bg-weak",
  NO_EVIDENCE_FOUND: "bg-noevidence",
  INCOMPLETE: "bg-incomplete",
} as const;

export type ProgressTone = keyof typeof progressTones;

export interface ProgressProps extends ComponentProps<"div"> {
  /** Current value, clamped to `[0, max]`. */
  value: number;
  max?: number;
  tone?: ProgressTone;
  /** Track height. Default: "md". */
  thickness?: "sm" | "md" | "lg";
  /** Accessible name for the bar. */
  label?: string;
}

const thicknesses = {
  sm: "h-1",
  md: "h-2",
  lg: "h-3",
} as const;

export function Progress({
  className,
  value,
  max = 100,
  tone = "primary",
  thickness = "md",
  label,
  ...props
}: ProgressProps) {
  const safeMax = max > 0 ? max : 100;
  const clamped = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), safeMax);
  const percent = (clamped / safeMax) * 100;

  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-label={label}
      className={cn(
        "w-full overflow-hidden rounded-full bg-surface-inset",
        thicknesses[thickness],
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-500 ease-out",
          progressTones[tone],
        )}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
