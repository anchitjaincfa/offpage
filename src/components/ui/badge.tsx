import type { ComponentProps } from "react";

import { VERDICT_PRESENTATION, type Verdict } from "@/contracts/audit";
import { cn } from "@/lib/utils";

const badgeVariants = {
  default: "border-transparent bg-primary text-primary-foreground",
  secondary: "border-border bg-surface-muted text-foreground",
  outline: "border-border bg-transparent text-muted-foreground",
  success: "border-transparent bg-observed-soft text-observed-foreground",
  warning: "border-transparent bg-weak-soft text-weak-foreground",
  danger: "border-transparent bg-noevidence-soft text-noevidence-foreground",
  neutral: "border-transparent bg-incomplete-soft text-incomplete-foreground",
  accent: "border-transparent bg-primary-soft text-primary-soft-foreground",
} as const;

export type BadgeVariant = keyof typeof badgeVariants;

/**
 * The audit verdict ladder, mapped onto the semantic badge variants.
 * Verdict names and labels come from `@/contracts/audit` — never redefine them here.
 */
export const VERDICT_BADGE_VARIANT = {
  OBSERVED: "success",
  WEAK: "warning",
  NO_EVIDENCE_FOUND: "danger",
  INCOMPLETE: "neutral",
} as const satisfies Record<Verdict, BadgeVariant>;

export type { Verdict };

export interface BadgeProps extends ComponentProps<"span"> {
  variant?: BadgeVariant;
  /** Show a leading status dot in the variant colour. */
  dot?: boolean;
}

export function Badge({
  className,
  variant = "default",
  dot = false,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
        badgeVariants[variant],
        className,
      )}
      {...props}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className="size-1.5 rounded-full bg-current opacity-70"
        />
      ) : null}
      {children}
    </span>
  );
}

export interface VerdictBadgeProps extends Omit<BadgeProps, "variant"> {
  verdict: Verdict;
}

export function VerdictBadge({
  verdict,
  children,
  ...props
}: VerdictBadgeProps) {
  return (
    <Badge
      dot
      variant={VERDICT_BADGE_VARIANT[verdict]}
      title={VERDICT_PRESENTATION[verdict].statement}
      {...props}
    >
      {children ?? VERDICT_PRESENTATION[verdict].label}
    </Badge>
  );
}
