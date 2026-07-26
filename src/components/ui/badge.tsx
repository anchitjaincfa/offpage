import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const badgeVariants = {
  default: "border-transparent bg-primary text-primary-foreground",
  secondary: "border-border bg-surface-muted text-foreground",
  outline: "border-border bg-transparent text-muted-foreground",
  success: "border-transparent bg-earned-soft text-earned-foreground",
  warning: "border-transparent bg-faint-soft text-faint-foreground",
  danger: "border-transparent bg-invisible-soft text-invisible-foreground",
  neutral: "border-transparent bg-unknown-soft text-unknown-foreground",
  accent: "border-transparent bg-primary-soft text-primary-soft-foreground",
} as const;

export type BadgeVariant = keyof typeof badgeVariants;

/** The audit verdict ladder, mapped onto the semantic badge variants. */
export const VERDICT_BADGE_VARIANT = {
  earned: "success",
  faint: "warning",
  invisible: "danger",
  unknown: "neutral",
} as const satisfies Record<string, BadgeVariant>;

export type Verdict = keyof typeof VERDICT_BADGE_VARIANT;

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

const VERDICT_LABEL: Record<Verdict, string> = {
  earned: "Earned",
  faint: "Faint",
  invisible: "Invisible",
  unknown: "Unknown",
};

export function VerdictBadge({
  verdict,
  children,
  ...props
}: VerdictBadgeProps) {
  return (
    <Badge dot variant={VERDICT_BADGE_VARIANT[verdict]} {...props}>
      {children ?? VERDICT_LABEL[verdict]}
    </Badge>
  );
}
