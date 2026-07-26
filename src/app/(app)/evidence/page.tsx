import type { CSSProperties } from "react";
import Link from "next/link";
import { AlertTriangle, Check, ExternalLink, FileSearch, Minus } from "lucide-react";

import { CONTEXTUAL_PROBES, VERDICT_BEARING_PROBES } from "@/contracts/probes";
import { Badge, VerdictBadge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Stat, StatGrid } from "@/components/ui/stat";
import { cn } from "@/lib/utils";

import { PageHeader, PageShell, SiteSwitcher } from "../_components/page-chrome";
import { formatDate, formatNumber, formatPercent } from "../_data/format";
import {
  getEvidenceMapData,
  getShellData,
  readParam,
  resolveSiteSlug,
  type DerivedProbeCell,
  type ProbeCellStatus,
} from "../_data/view-models";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Evidence Map",
};

/** Columns, in probe-set order: verdict-bearing first, then contextual. */
const COLUMNS = [...VERDICT_BEARING_PROBES, ...CONTEXTUAL_PROBES];

const CELL_STYLE: Record<
  ProbeCellStatus,
  { className: string; legend: string; description: string }
> = {
  hit: {
    className: "bg-observed-soft text-observed-foreground",
    legend: "Hit",
    description: "The source returned at least one reference to this exact URL.",
  },
  miss: {
    className: "bg-surface text-subtle-foreground",
    legend: "Empty",
    description:
      "The query completed and returned nothing. This is a fact about that source, not about the internet.",
  },
  error: {
    className: "bg-weak-soft text-weak-foreground",
    legend: "Failed",
    description:
      "The probe errored, timed out or was rate-limited. Absence was never established, and this cell is never counted as empty.",
  },
  unsupported: {
    className: "text-subtle-foreground",
    legend: "Not available",
    description:
      "The probe could not run here — usually a credential that is not connected. It is excluded from every denominator.",
  },
};

/** Hatch fill for `unsupported`, so it is distinguishable without relying on hue. */
const HATCH: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(45deg, var(--border) 0 1px, transparent 1px 6px)",
};

export default async function EvidencePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const { sites } = await getShellData();
  const slug = resolveSiteSlug(sites, readParam(params, "site"));

  if (!slug) {
    return (
      <PageShell>
        <EmptyState
          icon={FileSearch}
          title="No captured audit in this corpus"
          description="The evidence map is built from probe runs. There are none."
        />
      </PageShell>
    );
  }

  const data = await getEvidenceMapData(slug);
  if (!data) {
    return (
      <PageShell>
        <EmptyState
          icon={FileSearch}
          title={`No audit captured for “${slug}”`}
          description="This site exists in the corpus index but has no derived probe matrix attached to it."
        />
      </PageShell>
    );
  }

  const cellCount =
    data.totals.hit + data.totals.miss + data.totals.error + data.totals.unsupported;

  return (
    <PageShell className="space-y-6">
      <PageHeader
        eyebrow="Evidence map"
        title={`${data.site.name} — every post against every probe`}
        description={
          <>
            {formatNumber(data.posts.length)} posts ×{" "}
            {formatNumber(COLUMNS.length)} probes ={" "}
            {formatNumber(cellCount)} cells, captured{" "}
            {formatDate(data.capturedAt)} under probe set{" "}
            <span className="font-mono">{data.probeSetVersion}</span>. Every cell
            links to the exact query that produced it.
          </>
        }
        actions={
          <SiteSwitcher sites={sites} activeSlug={slug} basePath="/evidence" />
        }
      />

      {/* The disclaimer that is actually the product. */}
      <div className="rounded-xl border border-noevidence/40 bg-noevidence-soft/40 px-4 py-3">
        <p className="flex items-start gap-2 text-sm font-medium text-noevidence-foreground">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          An empty row is not proof of absence.
        </p>
        <p className="mt-1 pl-6 text-sm text-muted-foreground">
          No free source provides a complete backlink index, so nobody can honestly
          prove a post has zero inbound links — and Offpage will not pretend
          otherwise. A row of empty cells means these named public sources returned
          nothing for this URL, at the moment we asked. That is all it means.
        </p>
      </div>

      <StatGrid>
        <Stat
          label="Hits"
          value={formatNumber(data.totals.hit)}
          tone="OBSERVED"
          hint="Cells where a source returned a reference"
        />
        <Stat
          label="Completed and empty"
          value={formatNumber(data.totals.miss)}
          tone="NO_EVIDENCE_FOUND"
          higherIsBetter={false}
          hint="The query ran and returned nothing"
        />
        <Stat
          label="Failed or rate-limited"
          value={formatNumber(data.totals.error)}
          tone="WEAK"
          higherIsBetter={false}
          hint="Never counted as absence"
        />
        <Stat
          label="Evidence confidence"
          value={formatPercent(data.evidenceConfidence)}
          hint={`${formatNumber(data.totals.unsupported)} cells unsupported and excluded from every denominator`}
        />
      </StatGrid>

      {/* ── Legend ───────────────────────────────────────────────────────── */}
      <div className="rounded-xl border border-border bg-surface p-4 shadow-card">
        <h2 className="text-sm font-semibold tracking-tight">Reading a cell</h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {(Object.keys(CELL_STYLE) as ProbeCellStatus[]).map((status) => (
            <div key={status} className="flex items-start gap-2.5">
              <span
                aria-hidden="true"
                style={status === "unsupported" ? HATCH : undefined}
                className={cn(
                  "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded border border-border font-mono text-xs font-semibold",
                  CELL_STYLE[status].className,
                )}
              >
                <CellGlyph status={status} hitCount={2} />
              </span>
              <div className="min-w-0">
                <dt className="text-sm font-medium">{CELL_STYLE[status].legend}</dt>
                <dd className="text-xs text-muted-foreground">
                  {CELL_STYLE[status].description}
                </dd>
              </div>
            </div>
          ))}
        </dl>
      </div>

      {/* ── The matrix ───────────────────────────────────────────────────── */}
      <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-card">
        <div className="max-h-[min(72vh,50rem)] w-full overflow-auto overscroll-contain">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <caption className="sr-only">
              Post by probe evidence matrix for {data.site.domain}
            </caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  rowSpan={2}
                  className="sticky top-0 left-0 z-40 h-16 min-w-[20rem] border-r border-b border-border bg-surface-muted px-3 text-left text-xs font-medium tracking-wide text-muted-foreground uppercase"
                >
                  Post
                </th>
                <th
                  scope="colgroup"
                  colSpan={VERDICT_BEARING_PROBES.length}
                  className="sticky top-0 z-30 h-8 border-r border-b border-border bg-surface-muted px-3 text-center text-xs font-semibold tracking-wide text-foreground uppercase"
                >
                  Verdict-bearing ({VERDICT_BEARING_PROBES.length})
                </th>
                <th
                  scope="colgroup"
                  colSpan={CONTEXTUAL_PROBES.length}
                  className="sticky top-0 z-30 h-8 border-b border-border bg-surface-inset px-3 text-center text-xs font-medium tracking-wide text-muted-foreground uppercase"
                >
                  Contextual — never moves a verdict ({CONTEXTUAL_PROBES.length})
                </th>
              </tr>
              <tr>
                {COLUMNS.map((probe, index) => {
                  const isLastVerdictBearing =
                    index === VERDICT_BEARING_PROBES.length - 1;
                  return (
                    <th
                      key={probe.id}
                      scope="col"
                      title={`${probe.description} — ${probe.limitation}`}
                      className={cn(
                        "sticky top-8 z-30 h-8 w-24 min-w-24 border-b border-border px-2 text-center align-middle text-[11px] leading-tight font-medium",
                        probe.verdictBearing
                          ? "bg-surface-muted text-foreground"
                          : "bg-surface-inset text-muted-foreground",
                        isLastVerdictBearing && "border-r border-border",
                      )}
                    >
                      <span className="line-clamp-2">{probe.displayName}</span>
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody>
              {data.posts.map((post) => {
                const byProbe = new Map<string, DerivedProbeCell>(
                  post.cells.map((cell) => [cell.probeId, cell]),
                );
                return (
                  <tr key={post.postUrl} className="group">
                    <th
                      scope="row"
                      className="sticky left-0 z-20 max-w-[28rem] min-w-[20rem] border-r border-b border-border bg-surface px-3 py-2 text-left align-top font-normal group-hover:bg-surface-muted/60"
                    >
                      <a
                        href={post.postUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="line-clamp-2 text-sm leading-snug font-medium hover:underline"
                      >
                        {post.title}
                      </a>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <VerdictBadge verdict={post.verdict} />
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatDate(post.publishedAt)}
                        </span>
                      </span>
                    </th>

                    {COLUMNS.map((probe, index) => {
                      const cell = byProbe.get(probe.id);
                      const status: ProbeCellStatus = cell?.status ?? "unsupported";
                      const style = CELL_STYLE[status];
                      const isLastVerdictBearing =
                        index === VERDICT_BEARING_PROBES.length - 1;
                      const label = `${probe.displayName}: ${style.legend}${
                        status === "hit" ? ` (${cell?.hitCount ?? 0})` : ""
                      }${cell?.note ? ` — ${cell.note}` : ""}`;

                      const inner = (
                        <>
                          <CellGlyph
                            status={status}
                            hitCount={cell?.hitCount ?? 0}
                          />
                          <span className="sr-only">{label}</span>
                        </>
                      );

                      return (
                        <td
                          key={probe.id}
                          title={label}
                          style={status === "unsupported" ? HATCH : undefined}
                          className={cn(
                            "h-12 w-24 border-b border-border p-0 text-center align-middle",
                            style.className,
                            isLastVerdictBearing && "border-r border-border",
                          )}
                        >
                          {cell?.queryUrl ? (
                            <a
                              href={cell.queryUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="flex size-full items-center justify-center gap-1 font-mono text-xs font-semibold transition-opacity hover:opacity-70 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
                            >
                              {inner}
                              <ExternalLink
                                aria-hidden="true"
                                className="size-2.5 opacity-0 transition-opacity group-hover:opacity-50"
                              />
                            </a>
                          ) : (
                            <span className="flex size-full items-center justify-center font-mono text-xs font-semibold">
                              {inner}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <Badge variant="outline">{data.probeSetVersion}</Badge>
        <span>
          Scroll horizontally inside the matrix; the post column and both header rows
          stay pinned.
        </span>
        <Link
          href="/methodology"
          className="font-medium text-primary hover:underline"
        >
          What each probe checks, and what it cannot prove →
        </Link>
      </div>
    </PageShell>
  );
}

function CellGlyph({
  status,
  hitCount,
}: {
  status: ProbeCellStatus;
  hitCount: number;
}) {
  if (status === "hit") {
    return (
      <>
        <Check aria-hidden="true" className="size-3.5" />
        <span aria-hidden="true">{hitCount}</span>
      </>
    );
  }
  if (status === "error") return <span aria-hidden="true">!</span>;
  if (status === "unsupported") {
    return <Minus aria-hidden="true" className="size-3.5" />;
  }
  return <span aria-hidden="true">·</span>;
}
