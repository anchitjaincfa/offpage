import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export interface CardProps extends ComponentProps<"div"> {
  /** `raised` lifts the card off the page; `flat` removes the shadow. */
  elevation?: "flat" | "card" | "raised";
}

export function Card({ className, elevation = "card", ...props }: CardProps) {
  return (
    <div
      className={cn(
        "flex flex-col rounded-xl border border-border bg-surface text-foreground",
        elevation === "card" && "shadow-card",
        elevation === "raised" && "shadow-raised",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex flex-col gap-1.5 px-5 pt-5 pb-4", className)}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: ComponentProps<"h3">) {
  return (
    <h3
      className={cn(
        "text-base leading-none font-semibold tracking-tight",
        className,
      )}
      {...props}
    />
  );
}

export function CardDescription({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      className={cn("text-sm leading-relaxed text-muted-foreground", className)}
      {...props}
    />
  );
}

export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("px-5 pb-5", className)} {...props} />;
}

export function CardFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "mt-auto flex items-center gap-3 border-t border-border px-5 py-4",
        className,
      )}
      {...props}
    />
  );
}
