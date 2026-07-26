import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export interface LabelProps extends ComponentProps<"label"> {
  /** Append a required marker. */
  required?: boolean;
  /** Right-aligned hint, e.g. "optional" or a character count. */
  hint?: string;
}

export function Label({
  className,
  required = false,
  hint,
  children,
  ...props
}: LabelProps) {
  return (
    <label
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium text-foreground select-none",
        className,
      )}
      {...props}
    >
      <span className="flex items-center gap-1">
        {children}
        {required ? (
          <span aria-hidden="true" className="text-destructive">
            *
          </span>
        ) : null}
      </span>
      {hint ? (
        <span className="ml-auto text-xs font-normal text-muted-foreground">
          {hint}
        </span>
      ) : null}
    </label>
  );
}
