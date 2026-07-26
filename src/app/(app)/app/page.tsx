import Link from "next/link";
import { AlertTriangle, ArrowRight, CalendarClock, FileSearch } from "lucide-react";

import { VERDICTS, VERDICT_PRESENTATION, type Verdict } from "@/contracts/audit";
import { PROBE_SET_V1, getProbe } from "@/contracts/probes";
import { Badge, VerdictBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Stat, StatGrid } from "@/components/ui/stat";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";

import { PageHeader, PageShell, SiteSwitcher } from "../_components/page-chrome";
import { formatDate, formatNumber, formatPercent } from "../_data/format";
import {
  MIN_MATCH_SCORE,
  getOverviewData,
  getShellData,
  readParam,
  resolveSiteSlug,
} from "../_data/view-models";
import { CadenceChart } from "./_components/cadence-chart";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Overview",
};

export default async function OverviewPage({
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
          description="The demo corpus has no sites. Run the seed capture, or point the app at a corpus snapshot that contains at least one site."
        />
      </PageShell>
    );
  }

  const data = await getOverviewData(slug);
  if (!data) {
    return (
      <PageShell>
        <EmptyState
          icon={FileSearch}
          title={`No audit captured for “${slug}”`}
          description="This site exists in the corpus index but has no derived audit attached to it."
        />
      </PageShell>
    );
  }

  const { audit, site } = data;
  const { scores } = audit;
  const verdictCounts: Record<Verdict, number> = {
    OBSERVED: scores.postsObserved,
    WEAK: scores.postsWeak,
    NO_EVIDENCE_FOUND: scores.postsNoEvidence,
    INCOMPLETE: scores.postsIncomplete,
  };

  return (
    <PageShell className="space-y-6">
      <PageHeader
        eyebrow="Audit overview"
        title={site.name}
        description={
          <>
            {site.domain} · {scores.postsTotal} posts discovered via{" "}
            {audit.discovery.method}{" "}
            <a
              href={audit.discovery.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-primary hover:underline"
            >
              (source)
            </a>{" "}
            · probe set <span className="font-mono">{audit.probeSetVersion}</span> ·
            scoring <span className="font-mono">{audit.scoringPolicyVersion}</span>
          </>
        }
        actions={
          <SiteSwitcher sites={sites} activeSlug={slug} basePath="/app" />
        }
      />

      {audit.warnings.length > 0 ? (
        <div className="rounded-xl border border-border bg-weak-soft/40 px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-medium text-weak-foreground">
            <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
            This audit finished with warnings
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-8 text-sm text-muted-foreground">
            {audit.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <StatGrid>
        <Stat
          label="Posts audited"
          value={formatNumber(scores.postsTotal)}
          hint={`Captured ${formatDate(audit.capturedAt)}`}
        />
        <Stat
          label="No evidence found"
          value={formatPercent(data.noEvidenceShare)}
          tone="NO_EVIDENCE_FOUND"
          higherIsBetter={false}
          hint={`${formatNumber(scores.postsNoEvidence)} posts where every verdict-bearing probe completed and returned nothing`}
        />
        <Stat
          label="Evidence confidence"
          value={formatPercent(scores.evidenceConfidence)}
          hint="Share of the intended probe matrix that actually completed — coverage of the query, not of the internet"
        />
        <Stat
          label="Opportunities matched"
          value={formatNumber(data.opportunitiesMatched)}
          tone="primary"
          hint={`Across ${formatNumber(data.postsWithMatches)} posts · ${MIN_MATCH_SCORE}/100 minimum to pitch`}
        />
      </StatGrid>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Publishing cadence</CardTitle>
            <CardDescription>
              Posts published per month, from the dates in the captured{" "}
              {audit.discovery.method} feed.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CadenceChart
              data={data.cadence}
              changepointLabel={data.changepointBucketLabel}
              rolloutLabel={data.rolloutBucketLabel}
            />

            {/* Two facts. Deliberately not one. */}
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border bg-surface-inset p-3.5">
                <p className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  <span
                    aria-hidden="true"
                    className="h-0.5 w-4 rounded-full bg-chart-5"
                  />
                  Fact 1 — detected cadence changepoint
                </p>
                <p className="mt-1.5 text-sm text-foreground">
                  {data.changepointHeadline}
                </p>
                {!data.changepointIsDated ? (
                  <p className="mt-1.5 text-xs text-subtle-foreground">
                    A fitted date below the statistical gates is noise, so no date is
                    shown.
                  </p>
                ) : null}
              </div>

              <div className="rounded-lg border border-border bg-surface-inset p-3.5">
                <p className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  <span
                    aria-hidden="true"
                    className="h-0.5 w-4 rounded-full bg-chart-2"
                  />
                  Fact 2 — confirmed AI rollout date
                </p>
                {audit.aiRolloutDate ? (
                  <p className="mt-1.5 text-sm text-foreground tabular-nums">
                    {formatDate(audit.aiRolloutDate)}
                    <span className="ml-1.5 text-muted-foreground">
                      — supplied and confirmed by you.
                    </span>
                  </p>
                ) : (
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    Not confirmed. Offpage does not infer one from the cadence
                    changepoint, so this stays empty until you enter the real date.
                  </p>
                )}
              </div>
            </div>

            <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
              <CalendarClock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              A publishing-cadence changepoint is a change in how often you posted. It
              is not evidence of when an AI stack went live, and the two are never
              merged into one number here.
            </p>
          </CardContent>
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Verdict mix</CardTitle>
              <CardDescription>
                Every post lands in exactly one of the four verdicts.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div
                className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-surface-inset"
                role="img"
                aria-label={VERDICTS.map(
                  (verdict) =>
                    `${VERDICT_PRESENTATION[verdict].label}: ${verdictCounts[verdict]}`,
                ).join(", ")}
              >
                {VERDICTS.map((verdict) => {
                  const share =
                    scores.postsTotal > 0
                      ? (verdictCounts[verdict] / scores.postsTotal) * 100
                      : 0;
                  if (share <= 0) return null;
                  return (
                    <span
                      key={verdict}
                      className={VERDICT_BAR_CLASS[verdict]}
                      style={{ width: `${share}%` }}
                    />
                  );
                })}
              </div>

              <ul className="space-y-2.5">
                {VERDICTS.map((verdict) => (
                  <li
                    key={verdict}
                    className="flex items-start justify-between gap-3 text-sm"
                  >
                    <span className="min-w-0">
                      <VerdictBadge verdict={verdict} />
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {VERDICT_PRESENTATION[verdict].statement}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-sm font-semibold tabular-nums">
                      {formatNumber(verdictCounts[verdict])}
                    </span>
                  </li>
                ))}
              </ul>

              <Link
                href={`/recovery?site=${encodeURIComponent(slug)}`}
                className={buttonClasses("default", "md", "w-full")}
              >
                Open the Content Recovery Plan
                <ArrowRight className="size-4" />
              </Link>
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Probe completion</CardTitle>
          <CardDescription>
            What each probe managed to do across {formatNumber(scores.postsTotal)}{" "}
            posts. A probe that errored or was rate-limited is counted as incomplete,
            never as an absence of evidence.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <THead>
              <TR>
                <TH>Probe</TH>
                <TH>Role</TH>
                <TH align="right">Attempted</TH>
                <TH align="right">Completed</TH>
                <TH align="right">Hits</TH>
                <TH align="right">Errors</TH>
                <TH align="right">Unsupported</TH>
              </TR>
            </THead>
            <TBody>
              {audit.probeCoverage.map((row) => {
                const probe = getProbe(row.probeId);
                return (
                  <TR key={row.probeId}>
                    <TD>
                      <span className="font-medium">{probe.displayName}</span>
                      <span className="mt-0.5 block max-w-prose text-xs text-muted-foreground">
                        {probe.limitation}
                      </span>
                    </TD>
                    <TD>
                      {probe.verdictBearing ? (
                        <Badge variant="secondary">verdict-bearing</Badge>
                      ) : (
                        <Badge variant="outline">contextual</Badge>
                      )}
                    </TD>
                    <TD align="right" numeric>
                      {formatNumber(row.attempted)}
                    </TD>
                    <TD align="right" numeric>
                      {formatNumber(row.completed)}
                    </TD>
                    <TD align="right" numeric className="font-semibold">
                      {formatNumber(row.hits)}
                    </TD>
                    <TD
                      align="right"
                      numeric
                      className={row.errors > 0 ? "text-weak-foreground" : undefined}
                    >
                      {formatNumber(row.errors)}
                    </TD>
                    <TD align="right" numeric>
                      {formatNumber(row.unsupported)}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>

          <p className="mt-4 text-xs text-muted-foreground">
            {PROBE_SET_V1.length} probes are defined in{" "}
            <span className="font-mono">{audit.probeSetVersion}</span>.{" "}
            <Link href="/methodology" className="font-medium text-primary hover:underline">
              What each one checks, and what it cannot prove →
            </Link>
          </p>
        </CardContent>
      </Card>
    </PageShell>
  );
}

const VERDICT_BAR_CLASS: Record<Verdict, string> = {
  OBSERVED: "bg-observed",
  WEAK: "bg-weak",
  NO_EVIDENCE_FOUND: "bg-noevidence",
  INCOMPLETE: "bg-incomplete",
};
