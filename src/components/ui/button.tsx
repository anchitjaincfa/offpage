import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const buttonVariants = {
  default:
    "bg-primary text-primary-foreground shadow-card hover:bg-primary-hover",
  secondary:
    "bg-secondary text-secondary-foreground border border-border hover:bg-surface-muted",
  outline:
    "border border-border bg-surface text-foreground hover:bg-surface-muted",
  ghost: "text-foreground hover:bg-surface-muted",
  destructive:
    "bg-destructive text-destructive-foreground shadow-card hover:bg-destructive-hover",
} as const;

const buttonSizes = {
  sm: "h-8 gap-1.5 rounded-md px-3 text-xs",
  md: "h-9 gap-2 rounded-md px-4 text-sm",
  lg: "h-11 gap-2 rounded-lg px-6 text-sm",
} as const;

export type ButtonVariant = keyof typeof buttonVariants;
export type ButtonSize = keyof typeof buttonSizes;

export interface ButtonProps extends ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Render at icon-only proportions (square, no horizontal padding bias). */
  iconOnly?: boolean;
}

const buttonBase =
  "inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium transition-[background-color,border-color,color,opacity] duration-150 select-none outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0";

const iconOnlySizes = {
  sm: "w-8 px-0",
  md: "w-9 px-0",
  lg: "w-11 px-0",
} as const;

export function Button({
  className,
  variant = "default",
  size = "md",
  iconOnly = false,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      data-variant={variant}
      data-size={size}
      className={cn(
        buttonBase,
        buttonSizes[size],
        iconOnly && iconOnlySizes[size],
        buttonVariants[variant],
        className,
      )}
      {...props}
    />
  );
}

/** Class string for anchors that need to look like a button. */
export function buttonClasses(
  variant: ButtonVariant = "default",
  size: ButtonSize = "md",
  className?: string,
): string {
  return cn(buttonBase, buttonSizes[size], buttonVariants[variant], className);
}
