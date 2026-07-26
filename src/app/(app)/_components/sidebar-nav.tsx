"use client";

/**
 * The app rail. A client component for exactly two reasons: the active-route
 * highlight, and carrying the current `?site=` selection across navigations so
 * switching screens does not silently switch corpora underneath the buyer.
 *
 * It receives plain serializable items — no data access, no server imports.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Activity,
  FileText,
  Grid3x3,
  LayoutDashboard,
  Link2,
  Send,
  Sparkles,
  Target,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: keyof typeof NAV_ICONS;
  /** `planned` routes are rendered inert rather than as links that 404. */
  readonly status: "ready" | "planned";
}

const NAV_ICONS = {
  overview: LayoutDashboard,
  recovery: Sparkles,
  evidence: Grid3x3,
  opportunities: Target,
  outbox: Send,
  placements: Link2,
  reports: FileText,
  ops: Activity,
} satisfies Record<string, LucideIcon>;

export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/app", label: "Overview", icon: "overview", status: "ready" },
  { href: "/recovery", label: "Recovery Plan", icon: "recovery", status: "ready" },
  { href: "/evidence", label: "Evidence Map", icon: "evidence", status: "ready" },
  {
    href: "/opportunities",
    label: "Opportunities",
    icon: "opportunities",
    status: "ready",
  },
  { href: "/outbox", label: "Outbox", icon: "outbox", status: "planned" },
  { href: "/placements", label: "Placements", icon: "placements", status: "planned" },
  { href: "/reports", label: "Reports", icon: "reports", status: "planned" },
  { href: "/ops", label: "Ops", icon: "ops", status: "planned" },
];

const itemBase =
  "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium whitespace-nowrap transition-colors";

export interface SidebarNavProps {
  orientation?: "vertical" | "horizontal";
}

export function SidebarNav({ orientation = "vertical" }: SidebarNavProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const site = searchParams.get("site");

  return (
    <NavShell orientation={orientation}>
      {NAV_ITEMS.map((item) => {
        const Icon = NAV_ICONS[item.icon];
        const active =
          pathname === item.href || pathname.startsWith(`${item.href}/`);

        if (item.status === "planned") {
          return (
            <span
              key={item.href}
              aria-disabled="true"
              title="Not part of this build"
              className={cn(itemBase, "cursor-default text-subtle-foreground")}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              {item.label}
              <span className="ml-auto rounded border border-border px-1 text-[10px] tracking-wide text-subtle-foreground uppercase">
                soon
              </span>
            </span>
          );
        }

        return (
          <Link
            key={item.href}
            href={site ? `${item.href}?site=${encodeURIComponent(site)}` : item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              itemBase,
              active
                ? "bg-primary-soft text-primary-soft-foreground"
                : "text-muted-foreground hover:bg-surface-muted hover:text-foreground",
            )}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            {item.label}
          </Link>
        );
      })}
    </NavShell>
  );
}

/**
 * Rendered while `useSearchParams` suspends. Identical geometry to the live nav,
 * so there is no layout shift — it simply cannot decorate links with `?site=` yet.
 */
export function SidebarNavFallback({ orientation = "vertical" }: SidebarNavProps) {
  return (
    <NavShell orientation={orientation}>
      {NAV_ITEMS.map((item) => {
        const Icon = NAV_ICONS[item.icon];
        return (
          <span
            key={item.href}
            className={cn(itemBase, "text-muted-foreground")}
            aria-hidden="true"
          >
            <Icon className="size-4 shrink-0" />
            {item.label}
          </span>
        );
      })}
    </NavShell>
  );
}

function NavShell({
  orientation,
  children,
}: {
  orientation: "vertical" | "horizontal";
  children: ReactNode;
}) {
  return (
    <nav
      aria-label="Offpage sections"
      className={cn(
        orientation === "vertical"
          ? "flex flex-col gap-0.5"
          : "flex items-center gap-1 overflow-x-auto overscroll-x-contain px-4 py-2",
      )}
    >
      {children}
    </nav>
  );
}
