import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * CSS-only tooltip: no portal, no positioning engine, no client boundary.
 * Shows on hover and on keyboard focus within the trigger.
 */

const sides = {
  top: "bottom-full left-1/2 mb-2 -translate-x-1/2",
  bottom: "top-full left-1/2 mt-2 -translate-x-1/2",
  left: "top-1/2 right-full mr-2 -translate-y-1/2",
  right: "top-1/2 left-full ml-2 -translate-y-1/2",
} as const;

export type TooltipSide = keyof typeof sides;

export interface TooltipProps extends Omit<ComponentProps<"span">, "content"> {
  /** Tooltip body. Keep it to a short phrase. */
  content: ReactNode;
  side?: TooltipSide;
  /** Classes for the floating bubble. */
  contentClassName?: string;
}

export function Tooltip({
  content,
  side = "top",
  className,
  contentClassName,
  children,
  ...props
}: TooltipProps) {
  return (
    <span
      className={cn("group/tooltip relative inline-flex", className)}
      {...props}
    >
      {children}
      <span
        role="tooltip"
        className={cn(
          "pointer-events-none absolute z-50 w-max max-w-64 rounded-md border border-border bg-foreground px-2 py-1 text-xs font-medium text-background opacity-0 shadow-pop transition-opacity duration-150",
          "group-hover/tooltip:opacity-100 group-focus-within/tooltip:opacity-100",
          sides[side],
          contentClassName,
        )}
      >
        {content}
      </span>
    </span>
  );
}
