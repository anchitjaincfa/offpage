import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export interface TableProps extends ComponentProps<"table"> {
  /** Classes for the scroll container that wraps the table. */
  containerClassName?: string;
}

export function Table({ className, containerClassName, ...props }: TableProps) {
  return (
    <div
      className={cn(
        "w-full overflow-x-auto overscroll-x-contain",
        containerClassName,
      )}
    >
      <table
        className={cn(
          "w-full caption-bottom border-collapse text-sm",
          className,
        )}
        {...props}
      />
    </div>
  );
}

export function THead({ className, ...props }: ComponentProps<"thead">) {
  return (
    <thead
      className={cn("border-b border-border bg-surface-muted/60", className)}
      {...props}
    />
  );
}

export function TBody({ className, ...props }: ComponentProps<"tbody">) {
  return (
    <tbody
      className={cn("divide-y divide-border [&_tr:last-child]:border-0", className)}
      {...props}
    />
  );
}

export function TFoot({ className, ...props }: ComponentProps<"tfoot">) {
  return (
    <tfoot
      className={cn(
        "border-t border-border bg-surface-muted/60 font-medium",
        className,
      )}
      {...props}
    />
  );
}

export function TR({ className, ...props }: ComponentProps<"tr">) {
  return (
    <tr
      className={cn(
        "transition-colors hover:bg-surface-muted/50 data-[state=selected]:bg-primary-soft/50",
        className,
      )}
      {...props}
    />
  );
}

export interface THProps extends ComponentProps<"th"> {
  align?: "left" | "center" | "right";
}

export function TH({ className, align = "left", ...props }: THProps) {
  return (
    <th
      scope="col"
      className={cn(
        "h-10 px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase",
        align === "left" && "text-left",
        align === "center" && "text-center",
        align === "right" && "text-right",
        className,
      )}
      {...props}
    />
  );
}

export interface TDProps extends ComponentProps<"td"> {
  align?: "left" | "center" | "right";
  /** Monospace + tabular numerals for data columns. */
  numeric?: boolean;
}

export function TD({
  className,
  align = "left",
  numeric = false,
  ...props
}: TDProps) {
  return (
    <td
      className={cn(
        "px-3 py-2.5 align-middle",
        align === "left" && "text-left",
        align === "center" && "text-center",
        align === "right" && "text-right",
        numeric && "font-mono tabular-nums",
        className,
      )}
      {...props}
    />
  );
}

export function TCaption({ className, ...props }: ComponentProps<"caption">) {
  return (
    <caption
      className={cn("mt-3 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}
