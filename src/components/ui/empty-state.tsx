import type { ComponentProps, ComponentType, ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface EmptyStateProps extends ComponentProps<"div"> {
  /** Any icon component that accepts a className — e.g. a lucide icon. */
  icon?: ComponentType<{ className?: string }>;
  title: string;
  description?: ReactNode;
  /** Buttons or links rendered under the copy. */
  action?: ReactNode;
  /** Draw the hairline grid backdrop. Default: true. */
  decorated?: boolean;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  decorated = true,
  className,
  children,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "relative flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border px-6 py-14 text-center",
        decorated && "bg-grid",
        className,
      )}
      {...props}
    >
      {Icon ? (
        <span className="flex size-11 items-center justify-center rounded-full border border-border bg-surface text-muted-foreground">
          <Icon className="size-5" />
        </span>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        {description ? (
          <p className="max-w-prose text-sm text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="mt-2 flex gap-2">{action}</div> : null}
      {children}
    </div>
  );
}
