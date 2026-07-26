"use client";

/**
 * The opportunity catalog. Deliberately a plain table — the round-2 review killed
 * the force-directed graph ("it looks impressive and communicates nothing"). The
 * value here is the data: real captured outlets, with provenance, and illustrative
 * records marked as such in every row that contains one.
 */

import { useMemo, useState } from "react";
import { ExternalLink, Search, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { cn } from "@/lib/utils";

import {
  CONTACT_SOURCE_LABELS,
  OPPORTUNITY_KIND_LABELS,
} from "../../_data/labels";
import { formatCompact, formatDate, formatNumber, hostOf } from "../../_data/format";
import type { DerivedOpportunity } from "../../_data/view-models";
import type { OpportunityKind } from "@/db/schema/growth";

type SortKey = "authority" | "audience" | "recent" | "name";

/** Header cells pin themselves rather than the `<thead>`: collapsed-border tables
 *  drop the header rule when the row element is the sticky one. */
const STICKY_HEAD =
  "sticky top-0 z-10 bg-surface-muted shadow-[inset_0_-1px_0_0_var(--border)]";

const SORT_OPTIONS: readonly { value: SortKey; label: string }[] = [
  { value: "authority", label: "Authority (high → low)" },
  { value: "audience", label: "Audience (high → low)" },
  { value: "recent", label: "Last published (newest)" },
  { value: "name", label: "Name (A → Z)" },
];

export interface OpportunityExplorerProps {
  opportunities: readonly DerivedOpportunity[];
  kinds: readonly OpportunityKind[];
}

export function OpportunityExplorer({
  opportunities,
  kinds,
}: OpportunityExplorerProps) {
  const [kind, setKind] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("authority");

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();

    const filtered = opportunities.filter((item) => {
      if (kind !== "all" && item.kind !== kind) return false;
      if (!needle) return true;
      const haystack = [
        item.name,
        item.publisher ?? "",
        item.description ?? "",
        ...item.topics,
        ...item.categories,
        ...item.recentTitles,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });

    return [...filtered].sort((a, b) => {
      switch (sort) {
        case "audience":
          return (b.audienceEstimate ?? -1) - (a.audienceEstimate ?? -1);
        case "recent":
          return (b.lastPublishedAt ?? "").localeCompare(a.lastPublishedAt ?? "");
        case "name":
          return a.name.localeCompare(b.name);
        case "authority":
        default:
          return (b.authorityScore ?? -1) - (a.authorityScore ?? -1);
      }
    });
  }, [opportunities, kind, query, sort]);

  const syntheticShown = rows.filter((row) => row.isSynthetic).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <Label htmlFor="catalog-search" className="text-xs">
            Search name, topic, description or a recent title
          </Label>
          <div className="relative mt-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              id="catalog-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="e.g. developer experience"
              className="pl-9"
            />
          </div>
        </div>

        <div className="w-52">
          <Label htmlFor="catalog-kind" className="text-xs">
            Kind
          </Label>
          <Select
            id="catalog-kind"
            wrapperClassName="mt-1"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            <option value="all">All kinds</option>
            {kinds.map((value) => (
              <option key={value} value={value}>
                {OPPORTUNITY_KIND_LABELS[value]}
              </option>
            ))}
          </Select>
        </div>

        <div className="w-56">
          <Label htmlFor="catalog-sort" className="text-xs">
            Sort by
          </Label>
          <Select
            id="catalog-sort"
            wrapperClassName="mt-1"
            value={sort}
            options={SORT_OPTIONS}
            onChange={(event) => setSort(event.target.value as SortKey)}
          />
        </div>
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        Showing {formatNumber(rows.length)} of {formatNumber(opportunities.length)}{" "}
        catalog records
        {syntheticShown > 0
          ? ` · ${formatNumber(syntheticShown)} illustrative`
          : ""}
        .
      </p>

      {rows.length === 0 ? (
        <EmptyState
          icon={Search}
          title="Nothing in the catalog matches that"
          description="Try a broader term, or clear the kind filter. The catalog only contains outlets that were actually captured — it is not padded."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-card">
          <Table containerClassName="max-h-[min(70vh,48rem)] overflow-y-auto overscroll-contain">
            <THead>
              <TR className="hover:bg-transparent">
                <TH className={cn(STICKY_HEAD, "min-w-[18rem]")}>Outlet</TH>
                <TH className={STICKY_HEAD}>Kind</TH>
                <TH className={cn(STICKY_HEAD, "min-w-[14rem]")}>Topics</TH>
                <TH align="right" className={STICKY_HEAD}>
                  Audience
                </TH>
                <TH align="right" className={STICKY_HEAD}>
                  Authority
                </TH>
                <TH align="right" className={STICKY_HEAD}>
                  Guest likelihood
                </TH>
                <TH align="right" className={STICKY_HEAD}>
                  Last published
                </TH>
                <TH className={cn(STICKY_HEAD, "min-w-[16rem]")}>
                  Contact provenance
                </TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((row) => (
                <TR key={row.id}>
                  <TD className="align-top">
                    <div className="flex flex-wrap items-center gap-2">
                      {row.homepageUrl ? (
                        <a
                          href={row.homepageUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium hover:underline"
                        >
                          {row.name}
                          <ExternalLink
                            aria-hidden="true"
                            className="ml-1 inline size-3 align-baseline opacity-60"
                          />
                        </a>
                      ) : (
                        <span className="font-medium">{row.name}</span>
                      )}
                      {row.isSynthetic ? (
                        <Badge
                          variant="warning"
                          title={row.syntheticNote ?? undefined}
                        >
                          Illustrative — not a live opportunity
                        </Badge>
                      ) : null}
                    </div>
                    {row.publisher ? (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {row.publisher}
                      </p>
                    ) : null}
                    {row.description ? (
                      <p className="mt-1 line-clamp-2 max-w-prose text-xs text-muted-foreground">
                        {row.description}
                      </p>
                    ) : null}
                  </TD>

                  <TD className="align-top">
                    <Badge variant="secondary">
                      {OPPORTUNITY_KIND_LABELS[row.kind]}
                    </Badge>
                  </TD>

                  <TD className="align-top">
                    {row.topics.length === 0 ? (
                      <span className="text-xs text-subtle-foreground">—</span>
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {row.topics.slice(0, 4).map((topic) => (
                          <span
                            key={topic}
                            className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {topic}
                          </span>
                        ))}
                        {row.topics.length > 4 ? (
                          <span className="text-[11px] text-subtle-foreground">
                            +{row.topics.length - 4}
                          </span>
                        ) : null}
                      </span>
                    )}
                  </TD>

                  <TD align="right" numeric className="align-top">
                    {row.audienceEstimate === null
                      ? "—"
                      : formatCompact(row.audienceEstimate)}
                  </TD>
                  <TD align="right" numeric className="align-top">
                    {row.authorityScore ?? "—"}
                  </TD>
                  <TD align="right" numeric className="align-top">
                    {row.guestLikelihood === null ? "—" : `${row.guestLikelihood}%`}
                  </TD>
                  <TD align="right" numeric className="align-top whitespace-nowrap">
                    {formatDate(row.lastPublishedAt)}
                  </TD>

                  <TD className="align-top">
                    {row.contactEmail || row.contactSourceUrl ? (
                      <div className="space-y-0.5 text-xs">
                        {row.contactEmail ? (
                          <p className="flex items-center gap-1.5 font-mono">
                            <ShieldCheck
                              aria-hidden="true"
                              className="size-3 shrink-0 text-observed"
                            />
                            {row.contactEmail}
                          </p>
                        ) : null}
                        <p className="text-muted-foreground">
                          {row.contactSourceKind
                            ? CONTACT_SOURCE_LABELS[row.contactSourceKind]
                            : "Public source"}
                        </p>
                        {row.contactSourceUrl ? (
                          <a
                            href={row.contactSourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
                          >
                            {hostOf(row.contactSourceUrl)}
                            <ExternalLink aria-hidden="true" className="size-3" />
                          </a>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        No public editorial contact captured
                      </span>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </div>
  );
}
