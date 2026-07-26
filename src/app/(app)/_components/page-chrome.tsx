import type { ReactNode } from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import type { DerivedSiteSummary } from "../_data/view-models";

/** Shared page frame. Keeps the gutter and max width identical on every screen. */
export function PageShell({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mx-auto w-full max-w-[110rem] px-4 py-6 sm:px-6 lg:py-8",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-balance">
          {title}
        </h1>
        {description ? (
          <div className="mt-2 max-w-3xl text-sm text-muted-foreground">
            {description}
          </div>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

/**
 * Site selector. Plain links rather than a controlled widget, so the selection
 * survives a refresh, is shareable, and needs no client bundle.
 */
export function SiteSwitcher({
  sites,
  activeSlug,
  basePath,
  extraParams,
}: {
  sites: readonly DerivedSiteSummary[];
  activeSlug: string;
  basePath: string;
  extraParams?: Readonly<Record<string, string>>;
}) {
  if (sites.length <= 1) return null;

  return (
    <div
      role="group"
      aria-label="Audited site"
      className="inline-flex w-fit max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-border bg-surface-muted p-1"
    >
      {sites.map((site) => {
        const params = new URLSearchParams({ ...extraParams, site: site.slug });
        const active = site.slug === activeSlug;
        return (
          <Link
            key={site.slug}
            href={`${basePath}?${params.toString()}`}
            aria-current={active ? "true" : undefined}
            className={cn(
              "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors",
              active
                ? "bg-surface text-foreground shadow-card"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {site.domain}
            <span className="text-xs text-subtle-foreground tabular-nums">
              {site.postCount}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
