import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export const fieldBaseClasses =
  "w-full rounded-md border border-input bg-surface text-sm text-foreground transition-[border-color,box-shadow] outline-none placeholder:text-subtle-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/35";

export interface InputProps extends ComponentProps<"input"> {
  /** Render numeric-friendly (monospace, tabular) text. */
  numeric?: boolean;
}

export function Input({ className, numeric = false, ...props }: InputProps) {
  return (
    <input
      className={cn(
        fieldBaseClasses,
        "h-9 px-3 py-1.5",
        "file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-medium",
        numeric && "font-mono tabular-nums",
        className,
      )}
      {...props}
    />
  );
}
