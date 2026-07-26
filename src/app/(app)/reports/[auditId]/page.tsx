import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowRight, Check, ExternalLink, Minus } from "lucide-react";

import { VERDICTS, VERDICT_PRESENTATION } from "@/contracts/audit";
import { getProbe } from "@/contracts/probes";
import type { DerivedProbeCell, ProbeCellStatus } from "@/contracts/views";
import { Badge, VerdictBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import {
  CONTACT_SOURCE_LABELS,
  OPPORTUNITY_KIND_LABELS,
} from "../../_data/labels";
import { cn } from "@/lib/utils";

import { PageShell } from "../../_components/page-chrome";
import { formatDate, formatNumber, hostOf, shortenUrl } from "../../_data/format";
import { getAuditReportData, type AuditReportData } from "../../_data/report";
import { PrintButton } from "../_components/print-button";

/** Reads the captured corpus and the route parameter on every request. */
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ auditId: string }>;
}) {
  const { auditId } = await params;
  const data = await getAuditReportData(auditId);
  return {
    title: data ? `Offpage audit — ${data.site.name}` : "Audit report",
  };
}

export default async function AuditReportPage({
  params,
}: {
  params: Promise<{ auditId: string }>;
}) {
  // Next.js 16: `params` is a Promise and must be awaited before it is read.
  const { auditId } = await params;
  const data = await getAuditReportData(auditId);
  if (!data) notFound();

  const { audit, site, headline } = data;

  return (
    <PageShell className="report-document space-y-8 print:space-y-6">
      {/* ── Cover ───────────────────────────────────────────────────────── */}
      <header className="border-b border-border pb-6">
        <div
          className="flex flex-wrap items-start justify-between gap-4"
          data-print="hide"
        >
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Offpage audit report · {data.generatedFromCorpusVersion}
          </p>
          <div className="flex flex-wrap gap-2">
            <PrintButton />
            <Link
              href={`/recovery?site=${encodeURIComponent(site.slug)}`}
              className={buttonClasses("default", "md")}
            >
              Open the recovery plan
              <ArrowRight className="size-4" />
            </Link>
          </div>
        </div>

        <h1 className="mt-4 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          {site.name}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {site.domain} · {formatNumber(audit.scores.postsTotal)} posts audited ·
          snapshot captured {formatDate(audit.capturedAt)} · probe set{" "}
          <span className="font-mono">{audit.probeSetVersion}</span> · scoring{" "}
          <span className="font-mono">{audit.scoringPolicyVersion}</span>
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          Every number in this document is as at the capture instant above. Nothing
          in it was fetched live, and nothing in it is modelled unless the section
          says so in as many words.
        </p>
      </header>

      <SectionOne data={data} />
      <SectionTwo data={data} />
      <SectionThree data={data} />
      <SectionFour data={data} />
      <SectionFive data={data} />
      <SectionSix data={data} />
      <SectionSeven data={data} />
      <SectionEight data={data} />
      <SectionNine data={data} />
      <SectionTen data={data} />
      <SectionEleven data={data} />
      <SectionTwelve data={data} />
      <SectionThirteen data={data} />
      <SectionFourteen data={data} />

      <footer className="border-t border-border pt-4 text-xs text-muted-foreground">
        Offpage · earned placements only, human-approved outreach, verifiable
        proof. This report never claims a post has zero backlinks, because no free
        source can establish that. {headline.probesCompleted} verdict-bearing
        probes completed for this audit; section 13 lists what they cannot see.
      </footer>
    </PageShell>
  );
}

/* ========================================================================== */
/* Section frame                                                              */
/* ========================================================================== */

function Section({
  index,
  title,
  lede,
  children,
}: {
  index: number;
  title: string;
  lede?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={`section-${index}`}
      className="report-section scroll-mt-8 break-inside-avoid"
    >
      <h2 className="flex items-baseline gap-3 text-xl font-semibold tracking-tight">
        <span className="font-mono text-sm text-muted-foreground tabular-nums">
          {String(index).padStart(2, "0")}
        </span>
        {title}
      </h2>
      {lede ? (
        <div className="mt-2 max-w-4xl text-sm text-muted-foreground">{lede}</div>
      ) : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/* ========================================================================== */
/* 1 — Your Offpage Verdict                                                   */
/* ========================================================================== */

function SectionOne({ data }: { data: AuditReportData }) {
  const { headline, verdictCounts, audit } = data;
  return (
    <Section
      index={1}
      title="Your Offpage Verdict"
      lede="One sentence, with its denominator attached. It is written once, in one place, and never shortened."
    >
      <blockquote className="rounded-2xl border-2 border-noevidence/45 bg-noevidence-soft/30 px-5 py-6">
        <p className="text-xl leading-snug font-semibold text-balance sm:text-2xl">
          {headline.sentence}
        </p>
      </blockquote>

      {headline.windowIsDated ? (
        <p className="mt-3 text-sm text-muted-foreground">
          The window above is the detected publishing changepoint, and the counts
          are restricted to posts published on or after it —{" "}
          {formatNumber(headline.postsInScope)} of the{" "}
          {formatNumber(headline.postsTotalCaptured)} posts captured. Section 3
          explains what that date is and, just as importantly, what it is not.
        </p>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          No publishing changepoint met the statistical gates, so this sentence is
          scoped to the whole captured inventory rather than to a date we would
          have had to invent. Section 3 sets out the fallback.
        </p>
      )}

      <dl className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {VERDICTS.map((verdict) => (
          <div
            key={verdict}
            className="rounded-xl border border-border bg-surface p-4"
          >
            <dt>
              <VerdictBadge verdict={verdict} />
            </dt>
            <dd className="mt-2 font-mono text-3xl leading-none font-semibold tabular-nums">
              {formatNumber(verdictCounts[verdict])}
            </dd>
            <dd className="mt-1.5 text-xs text-muted-foreground">
              {VERDICT_PRESENTATION[verdict].statement}
            </dd>
          </div>
        ))}
      </dl>

      <p className="mt-4 text-sm text-muted-foreground">
        Invisibility score:{" "}
        <strong className="font-semibold text-foreground">
          {audit.scores.invisibilityScore === null
            ? "—"
            : `${audit.scores.invisibilityScore}%`}
        </strong>{" "}
        across the {formatNumber(audit.scores.determinatePosts)} posts that reached
        a determinate verdict. Evidence confidence:{" "}
        <strong className="font-semibold text-foreground">
          {audit.scores.evidenceConfidence}%
        </strong>{" "}
        — how much of the intended probe matrix completed, which is coverage of the
        query and not coverage of the internet.
      </p>
    </Section>
  );
}

/* ========================================================================== */
/* 2 — What We Inspected                                                      */
/* ========================================================================== */

function SectionTwo({ data }: { data: AuditReportData }) {
  const { audit } = data;
  return (
    <Section
      index={2}
      title="What We Inspected"
      lede="The inventory, the sources, and how much of each one answered."
    >
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Fact label="Discovery method" value={audit.discovery.method} />
        <Fact
          label="Source"
          value={shortenUrl(audit.discovery.sourceUrl, 48)}
          href={audit.discovery.sourceUrl}
        />
        <Fact
          label="robots.txt consulted"
          value={
            audit.discovery.robotsUrl
              ? shortenUrl(audit.discovery.robotsUrl, 48)
              : "Not recorded"
          }
          href={audit.discovery.robotsUrl ?? undefined}
        />
        <Fact label="Posts audited" value={formatNumber(audit.scores.postsTotal)} />
        <Fact label="Audit state" value={audit.state} />
        <Fact label="Captured" value={formatDate(audit.capturedAt)} />
      </dl>

      <div className="mt-5">
        <Table>
          <THead>
            <TR>
              <TH>Probe</TH>
              <TH>Role</TH>
              <TH align="right">Attempted</TH>
              <TH align="right">Completed</TH>
              <TH align="right">Hits</TH>
              <TH align="right">Errors</TH>
              <TH align="right">Unavailable</TH>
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
                    <Badge variant={probe.verdictBearing ? "secondary" : "outline"}>
                      {probe.verdictBearing ? "verdict-bearing" : "contextual"}
                    </Badge>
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
                  <TD align="right" numeric>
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
      </div>
    </Section>
  );
}

/* ========================================================================== */
/* 3 — Your Publishing Inflection Point                                       */
/* ========================================================================== */

function SectionThree({ data }: { data: AuditReportData }) {
  const { changepoint, changepointSentence, aiRolloutDate, audit } = data;
  const peak = audit.cadence.reduce((max, bucket) => Math.max(max, bucket.posts), 0);

  return (
    <Section
      index={3}
      title="Your Publishing Inflection Point"
      lede="Two separate facts. They are printed apart because merging them would be the most quotable false claim this document could make."
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-surface p-4">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Fact 1 — detected cadence changepoint
          </p>
          <p className="mt-2 text-sm">{changepointSentence}</p>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
            <Micro label="Status" value={changepoint.status} />
            <Micro
              label="Date"
              value={
                changepoint.status === "detected" && changepoint.date
                  ? formatDate(changepoint.date)
                  : "not printed"
              }
            />
            <Micro
              label="Ratio"
              value={changepoint.ratio === null ? "—" : `${changepoint.ratio.toFixed(2)}×`}
            />
            <Micro
              label="BIC improvement"
              value={
                changepoint.bicDelta === null
                  ? "—"
                  : changepoint.bicDelta.toFixed(1)
              }
            />
            <Micro label="Posts, last 90 days" value={String(changepoint.cadenceLast90)} />
            <Micro label="Posts, prior 90 days" value={String(changepoint.cadencePrior90)} />
          </dl>
          {changepoint.status !== "detected" ? (
            <p className="mt-3 rounded-lg border border-border bg-surface-inset px-3 py-2 text-xs text-muted-foreground">
              No date is printed here. A fitted changepoint that fails the gates is
              noise with a calendar attached, and the fallback above reports the two
              cadence windows we actually measured instead.
            </p>
          ) : null}
        </div>

        <div className="rounded-xl border border-border bg-surface p-4">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Fact 2 — confirmed AI-rollout date
          </p>
          {aiRolloutDate ? (
            <p className="mt-2 text-sm tabular-nums">
              {formatDate(aiRolloutDate)}
              <span className="ml-1.5 text-muted-foreground">
                — supplied and confirmed by you.
              </span>
            </p>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              Not confirmed, and therefore not stated. A publishing-cadence
              changepoint is a change in how often you published; it is not evidence
              of when an AI stack went live. Offpage does not infer one from the
              other, so this stays empty until you enter the real date.
            </p>
          )}
        </div>
      </div>

      {/* A print-safe cadence chart: bars as CSS, no chart library, no client JS. */}
      {audit.cadence.length > 0 ? (
        <figure className="mt-5">
          <div className="w-full overflow-x-auto overscroll-x-contain">
            <div className="flex min-w-max items-end gap-1 border-b border-border pb-1">
              {audit.cadence.map((bucket) => {
                const height =
                  peak > 0 ? Math.max(2, Math.round((bucket.posts / peak) * 96)) : 2;
                const onOrAfter =
                  changepoint.status === "detected" &&
                  changepoint.date !== null &&
                  bucket.monthStart >= changepoint.date;
                return (
                  <span
                    key={bucket.monthStart}
                    title={`${formatDate(bucket.monthStart)}: ${bucket.posts} posts`}
                    style={{ height: `${height}px` } satisfies CSSProperties}
                    className={cn(
                      "w-3 shrink-0 rounded-t-sm",
                      onOrAfter ? "bg-chart-5" : "bg-chart-1",
                    )}
                  />
                );
              })}
            </div>
          </div>
          <figcaption className="mt-2 text-xs text-muted-foreground">
            Posts published per month, from the dates in the captured{" "}
            {audit.discovery.method} feed. Months with no posts are drawn as empty
            columns rather than skipped, so a publishing gap stays visible.
            {changepoint.status === "detected" && changepoint.date
              ? " Bars from the detected changepoint onward are drawn in the second colour."
              : ""}
          </figcaption>
        </figure>
      ) : null}
    </Section>
  );
}

/* ========================================================================== */
/* 4 — The Evidence Map                                                       */
/* ========================================================================== */

const CELL_GLYPH: Record<ProbeCellStatus, { label: string; className: string }> = {
  hit: { label: "hit", className: "bg-observed-soft text-observed-foreground" },
  miss: { label: "empty", className: "bg-surface text-subtle-foreground" },
  error: { label: "failed", className: "bg-weak-soft text-weak-foreground" },
  unsupported: {
    label: "not available",
    className: "bg-surface-inset text-subtle-foreground",
  },
};

function SectionFour({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={4}
      title="The Evidence Map"
      lede={
        <>
          Every post against every probe, with the raw query behind each cell.
          &ldquo;Empty&rdquo; means the query completed and returned nothing —
          which is a fact about that source, not about the internet.
          &ldquo;Failed&rdquo; and &ldquo;not available&rdquo; are kept separate
          from it and are never counted as absence.
        </>
      }
    >
      <div className="w-full overflow-x-auto overscroll-x-contain rounded-xl border border-border">
        <table className="w-full min-w-[46rem] border-collapse text-sm">
          <caption className="sr-only">
            Post by probe evidence matrix for {data.site.domain}
          </caption>
          <thead>
            <tr className="bg-surface-muted">
              <th
                scope="col"
                className="min-w-[18rem] border-b border-border px-3 py-2 text-left text-xs font-medium tracking-wide text-muted-foreground uppercase"
              >
                Post
              </th>
              {data.probeColumns.map((probeId) => {
                const probe = getProbe(probeId);
                return (
                  <th
                    key={probeId}
                    scope="col"
                    title={`${probe.description} — ${probe.limitation}`}
                    className={cn(
                      "w-24 border-b border-border px-2 py-2 text-center text-[11px] leading-tight font-medium",
                      probe.verdictBearing
                        ? "text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {probe.displayName}
                    <span className="mt-0.5 block text-[10px] font-normal">
                      {probe.verdictBearing ? "verdict-bearing" : "contextual"}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {data.heatmapPosts.map((post) => {
              const byProbe = new Map<string, DerivedProbeCell>(
                post.cells.map((cell) => [cell.probeId, cell]),
              );
              return (
                <tr key={post.postUrl}>
                  <th
                    scope="row"
                    className="border-b border-border px-3 py-2 text-left align-top font-normal"
                  >
                    <a
                      href={post.postUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="line-clamp-2 text-sm leading-snug font-medium hover:underline"
                    >
                      {post.title}
                    </a>
                    <span className="mt-1 flex flex-wrap items-center gap-2">
                      <VerdictBadge verdict={post.verdict} />
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {formatDate(post.publishedAt)}
                      </span>
                    </span>
                  </th>
                  {data.probeColumns.map((probeId) => {
                    const cell = byProbe.get(probeId);
                    const status: ProbeCellStatus = cell?.status ?? "unsupported";
                    const style = CELL_GLYPH[status];
                    const label = `${getProbe(probeId).displayName}: ${style.label}${
                      cell?.note ? ` — ${cell.note}` : ""
                    }`;
                    const inner = (
                      <>
                        <CellGlyph status={status} hitCount={cell?.hitCount ?? 0} />
                        <span className="sr-only">{label}</span>
                      </>
                    );
                    return (
                      <td
                        key={probeId}
                        title={label}
                        className={cn(
                          "h-10 w-24 border-b border-border p-0 text-center align-middle",
                          style.className,
                        )}
                      >
                        {cell?.queryUrl ? (
                          <a
                            href={cell.queryUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="flex size-full items-center justify-center gap-1 font-mono text-xs font-semibold hover:opacity-70"
                          >
                            {inner}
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

      {data.heatmapTruncated > 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {formatNumber(data.heatmapTruncated)} further posts are omitted from this
          grid to keep the printed document readable. They are ordered last because
          no verdict-bearing probe completed for them — the full matrix is on the
          Evidence Map screen, and their verdicts are INCOMPLETE for exactly that
          reason.
        </p>
      ) : null}
    </Section>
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

/* ========================================================================== */
/* 5 — How You Compare                                                        */
/* ========================================================================== */

function SectionFive({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={5}
      title="How You Compare"
      lede={
        <>
          The comparison set is{" "}
          <strong className="font-semibold text-foreground">
            the other sites in the shipped Offpage corpus
          </strong>
          , measured with the identical probe set on the identical dates. They are{" "}
          <strong className="font-semibold text-foreground">
            not your competitors
          </strong>
          : nobody has told Offpage who your competitors are, and it will not guess.
          Read this as a scale for the metric, not as a market position.
        </>
      }
    >
      <Table>
        <THead>
          <TR>
            <TH>Site</TH>
            <TH align="right">Posts</TH>
            <TH align="right">Observed</TH>
            <TH align="right">Observed per 100 published</TH>
            <TH align="right">Invisibility</TH>
            <TH align="right">Evidence confidence</TH>
          </TR>
        </THead>
        <TBody>
          {data.comparison.map((row) => (
            <TR
              key={row.slug}
              className={row.isSubject ? "bg-primary-soft/30" : undefined}
            >
              <TD>
                <span className="font-medium">{row.name}</span>
                {row.isSubject ? (
                  <Badge variant="accent" className="ml-2">
                    This report
                  </Badge>
                ) : (
                  <Badge variant="outline" className="ml-2">
                    Corpus reference site
                  </Badge>
                )}
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {row.domain}
                </span>
              </TD>
              <TD align="right" numeric>
                {formatNumber(row.postsTotal)}
              </TD>
              <TD align="right" numeric>
                {formatNumber(row.postsObserved)}
              </TD>
              <TD align="right" numeric className="font-semibold">
                {row.observedPer100}
              </TD>
              <TD align="right" numeric>
                {row.invisibilityScore === null ? "—" : `${row.invisibilityScore}%`}
              </TD>
              <TD align="right" numeric>
                {row.evidenceConfidence}%
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <p className="mt-3 text-xs text-muted-foreground">
        &ldquo;Observed per 100 published&rdquo; is the only comparison worth making
        here: raw counts reward whoever published more. Invisibility is computed
        over determinate posts only, so a site with a lot of INCOMPLETE rows shows a
        dash rather than a flattering zero.
      </p>
    </Section>
  );
}

/* ========================================================================== */
/* 6 — What Already Earned Attention                                          */
/* ========================================================================== */

function SectionSix({ data }: { data: AuditReportData }) {
  const { earnedEvidence, disqualifiedEvidence, domainSignals } = data;

  return (
    <Section
      index={6}
      title="What Already Earned Attention"
      lede="The signals that did land, the ones that were found and deliberately not counted, and the whole-domain hits that belong to the site rather than to any one post."
    >
      {earnedEvidence.length === 0 ? (
        <EmptyState
          decorated={false}
          title="No high-confidence third-party signal was found for any post"
          description="That is what these sources returned. It is not a finding that nothing links to this site — section 13 sets out exactly what they cannot see."
        />
      ) : (
        <Table>
          <THead>
            <TR>
              <TH>Post</TH>
              <TH>Probe</TH>
              <TH>Referring domain</TH>
              <TH>Record</TH>
            </TR>
          </THead>
          <TBody>
            {earnedEvidence.slice(0, 30).map((item, index) => (
              <TR key={`${item.postUrl}-${item.probeId}-${index}`}>
                <TD>
                  <a
                    href={item.postUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="line-clamp-1 font-medium hover:underline"
                  >
                    {item.postTitle}
                  </a>
                </TD>
                <TD>{getProbe(item.probeId).displayName}</TD>
                <TD className="font-mono text-xs">
                  {item.referringDomain ?? "—"}
                </TD>
                <TD>
                  <a
                    href={item.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    {shortenUrl(item.sourceUrl, 40)}
                    <ExternalLink aria-hidden="true" className="size-3" />
                  </a>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      {domainSignals.length > 0 ? (
        <div className="mt-6">
          <h3 className="text-sm font-semibold tracking-tight">
            Whole-domain signals
          </h3>
          <p className="mt-1 max-w-4xl text-sm text-muted-foreground">
            These probes were queried once for the domain rather than per post. A
            hit says somebody linked the site — not that they linked a particular
            post — so they are reported here and excluded from every per-post
            receipt.
          </p>
          <ul className="mt-3 space-y-2">
            {domainSignals.map((signal) => (
              <li
                key={`${signal.probeId}-${signal.target}`}
                className="rounded-lg border border-border bg-surface-inset px-3 py-2.5 text-sm"
              >
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {getProbe(signal.probeId).displayName}
                  </span>
                  <Badge variant="outline">{signal.status}</Badge>
                  <span className="font-mono text-xs text-muted-foreground">
                    {signal.evidenceCount} records
                  </span>
                </p>
                {signal.referringDomains.length > 0 ? (
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    {signal.referringDomains.slice(0, 8).join(", ")}
                  </p>
                ) : null}
                <a
                  href={signal.queryUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  The exact query we ran
                  <ExternalLink aria-hidden="true" className="size-3" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {disqualifiedEvidence.length > 0 ? (
        <div className="mt-6 rounded-xl border border-weak/40 bg-weak-soft/25 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-weak-foreground">
            <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
            {formatNumber(disqualifiedEvidence.length)} signals were found and not
            counted
          </h3>
          <p className="mt-1.5 max-w-4xl text-sm text-muted-foreground">
            Evidence that exists but cannot carry a post to OBSERVED: signals
            pointing back at this site&rsquo;s own domain, matches from
            low-confidence sources, and cases where a source claimed a hit and
            returned no inspectable record. They are listed rather than dropped,
            because a post with visible hits and a non-OBSERVED verdict has to be
            explainable.
          </p>
          <ul className="mt-3 grid gap-1.5 text-xs sm:grid-cols-2">
            {disqualifiedEvidence.slice(0, 12).map((item, index) => (
              <li key={`${item.postUrl}-${index}`} className="flex flex-wrap gap-x-2">
                <span className="font-medium">
                  {getProbe(item.probeId).displayName}
                </span>
                <span className="text-muted-foreground">
                  {item.selfCreated
                    ? "points back at this site"
                    : item.synthesized
                      ? "no inspectable record"
                      : "low-confidence source"}
                </span>
                <a
                  href={item.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary hover:underline"
                >
                  {hostOf(item.sourceUrl)}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Section>
  );
}

/* ========================================================================== */
/* 7 — The Content Graveyard                                                  */
/* ========================================================================== */

function SectionSeven({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={7}
      title="The Content Graveyard"
      lede="Every audited post triaged into one bucket, from the shipped scoring policy rather than from an opinion. The bucket is about whether an outside editor could be interested — not about whether the post is good."
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {data.graveyard.map((bucket) => (
          <div
            key={bucket.bucket}
            className="rounded-xl border border-border bg-surface p-4"
          >
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {bucket.label}
            </p>
            <p className="mt-2 font-mono text-3xl leading-none font-semibold tabular-nums">
              {formatNumber(bucket.posts.length)}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-5 space-y-5">
        {data.graveyard
          .filter((bucket) => bucket.posts.length > 0)
          .map((bucket) => (
            <div key={bucket.bucket}>
              <h3 className="text-sm font-semibold tracking-tight">
                {bucket.label}{" "}
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {bucket.posts.length}
                </span>
              </h3>
              <ul className="mt-2 grid gap-1.5 text-sm sm:grid-cols-2">
                {bucket.posts.slice(0, 10).map((post) => (
                  <li key={post.postUrl} className="flex items-baseline gap-2">
                    <VerdictBadge verdict={post.verdict} />
                    <a
                      href={post.postUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="line-clamp-1 hover:underline"
                    >
                      {post.title}
                    </a>
                  </li>
                ))}
              </ul>
              {bucket.posts.length > 10 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  and {formatNumber(bucket.posts.length - 10)} more.
                </p>
              ) : null}
            </div>
          ))}
      </div>
    </Section>
  );
}

/* ========================================================================== */
/* 8 — Your Five Rescue Candidates                                            */
/* ========================================================================== */

function SectionEight({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={8}
      title="Your Five Rescue Candidates"
      lede="Ranked on promotion-readiness and commercial value, restricted to posts the audit could not verify externally. A post that already earned pickup does not need rescuing."
    >
      {data.rescueCandidates.length === 0 ? (
        <EmptyState
          decorated={false}
          title="No post qualifies as a rescue candidate"
          description="Either every audited post already shows outside pickup, or none scored high enough on promotion-readiness to be worth an editor's attention."
        />
      ) : (
        <ol className="space-y-4">
          {data.rescueCandidates.map((candidate, index) => (
            <li
              key={candidate.post.postUrl}
              className="rounded-xl border border-border bg-surface p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <VerdictBadge verdict={candidate.post.verdict} />
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {formatDate(candidate.post.publishedAt)}
                    </span>
                  </p>
                  <a
                    href={candidate.post.postUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 block text-base font-semibold tracking-tight hover:underline"
                  >
                    {candidate.post.title}
                  </a>
                </div>
                <dl className="flex gap-4 text-right">
                  <div>
                    <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">
                      Promotion
                    </dt>
                    <dd className="font-mono text-lg font-semibold tabular-nums">
                      {candidate.post.promotionReadiness ?? "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">
                      Commercial
                    </dt>
                    <dd className="font-mono text-lg font-semibold tabular-nums">
                      {candidate.post.commercialValue ?? "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">
                      Pitchable
                    </dt>
                    <dd className="font-mono text-lg font-semibold tabular-nums">
                      {candidate.pitchableMatches}
                    </dd>
                  </div>
                </dl>
              </div>

              {candidate.post.pitchableInsight ? (
                <p className="mt-3 border-l-2 border-primary pl-3 text-sm">
                  {candidate.post.pitchableInsight}
                </p>
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">
                  No single-sentence insight could be extracted from this post, so
                  it needs a human angle before it is worth pitching. Offpage will
                  not write one.
                </p>
              )}

              <p className="mt-2 font-mono text-xs text-muted-foreground">
                Evidence receipt: {candidate.receipt}
              </p>

              {candidate.matches.length > 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Best-matched outlets:{" "}
                  {candidate.matches
                    .map((match) => `${match.opportunity.name} (${match.score})`)
                    .join(" · ")}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/* ========================================================================== */
/* 9 — Named Placement Opportunities                                          */
/* ========================================================================== */

function SectionNine({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={9}
      title="Named Placement Opportunities"
      lede={
        <>
          {formatNumber(data.namedOpportunities.length)} named outlets, deduplicated
          across the rescue candidates.{" "}
          {formatNumber(data.namedWithPublicContact)} of them carry a public
          editorial address together with the URL that proves where it came from —
          and only those can actually be pitched.
        </>
      }
    >
      <Table containerClassName="max-h-none">
        <THead>
          <TR>
            <TH>Outlet</TH>
            <TH>Type</TH>
            <TH align="right">Fit</TH>
            <TH>Why it matches</TH>
            <TH>Contact provenance</TH>
          </TR>
        </THead>
        <TBody>
          {data.namedOpportunities.map((entry) => (
            <TR key={entry.matchId}>
              <TD>
                {entry.opportunity.homepageUrl ? (
                  <a
                    href={entry.opportunity.homepageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium hover:underline"
                  >
                    {entry.opportunity.name}
                  </a>
                ) : (
                  <span className="font-medium">{entry.opportunity.name}</span>
                )}
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  for “{entry.postTitle}”
                </span>
                {entry.opportunity.isSynthetic ? (
                  <Badge variant="warning" className="mt-1">
                    Illustrative record — never pitch this
                  </Badge>
                ) : null}
              </TD>
              <TD>
                <Badge variant="outline">
                  {OPPORTUNITY_KIND_LABELS[entry.opportunity.kind]}
                </Badge>
              </TD>
              <TD align="right" numeric className="font-semibold">
                {entry.score}
                {entry.meetsPitchFloor ? null : (
                  <span className="ml-1 text-xs font-normal text-weak-foreground">
                    below floor
                  </span>
                )}
              </TD>
              <TD className="max-w-sm text-xs text-muted-foreground">
                {entry.rationale}
              </TD>
              <TD className="text-xs">
                {entry.opportunity.contactEmail &&
                entry.opportunity.contactSourceUrl ? (
                  <>
                    <span className="font-mono">
                      {entry.opportunity.contactEmail}
                    </span>
                    <a
                      href={entry.opportunity.contactSourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-0.5 block text-primary hover:underline"
                    >
                      {entry.opportunity.contactSourceKind
                        ? CONTACT_SOURCE_LABELS[entry.opportunity.contactSourceKind]
                        : "public source"}
                      : {hostOf(entry.opportunity.contactSourceUrl)}
                    </a>
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    No published address found. Offpage does not guess, enrich or
                    buy one, so this outlet cannot be pitched until someone finds a
                    public editorial contact for it.
                  </span>
                )}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Section>
  );
}

/* ========================================================================== */
/* 10 — Three Pitches Ready Today                                             */
/* ========================================================================== */

function SectionTen({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={10}
      title="Three Pitches Ready Today"
      lede="Assembled from facts in the snapshot by slot-filling templates, with no model in the loop. Every fact each one stands on is listed under it, so a reviewer can check the specifics before anybody approves anything."
    >
      {data.pitchesReady.length === 0 ? (
        <EmptyState
          decorated={false}
          title="No pitch could be grounded from this capture"
          description="A pitch needs a byline the source itself published, a complete pitchable sentence, and a matched outlet. Where the capture is missing one of those, Offpage writes nothing rather than filling the gap."
        />
      ) : (
        <ol className="space-y-5">
          {data.pitchesReady.map((pitch) => {
            const draft = pitch.drafts[0];
            if (!draft) return null;
            return (
              <li
                key={pitch.id}
                className="rounded-xl border border-border bg-surface p-4 break-inside-avoid"
              >
                <p className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">
                    {OPPORTUNITY_KIND_LABELS[pitch.outlet.kind]}
                  </Badge>
                  <Badge variant="outline">{draft.angleLabel}</Badge>
                  <Badge variant="outline">{pitch.matchScore} fit</Badge>
                  <span className="text-sm font-semibold">{pitch.outlet.name}</span>
                </p>
                <p className="mt-2 text-sm">
                  <span className="text-muted-foreground">Subject: </span>
                  <span className="font-medium">{draft.subject}</span>
                </p>
                <pre className="mt-2 max-w-none overflow-x-auto rounded-lg border border-border bg-surface-inset p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
                  {draft.body}
                </pre>
                <div className="mt-3">
                  <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    Facts this pitch stands on
                  </p>
                  <ul className="mt-1.5 space-y-1 text-xs">
                    {draft.factsUsed.map((fact) => (
                      <li key={fact.id} className="flex flex-wrap gap-x-2">
                        <span className="font-medium">{fact.label}:</span>
                        <span>{fact.value}</span>
                        <span className="text-muted-foreground">
                          ({fact.provenance})
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  Nothing here has been sent. Offpage has no sending capability; the
                  Approval Outbox produces a file that a named human approves and
                  then sends from their own mailbox.
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}

/* ========================================================================== */
/* 11 — Your 90-Day Recovery Plan                                             */
/* ========================================================================== */

function SectionEleven({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={11}
      title="Your 90-Day Recovery Plan"
      lede="Measured numbers and modelled numbers are printed in separate blocks, and the modelled ones name the assumption they came from. Offpage models no reply rate, no placement rate and no traffic figure anywhere in this report."
    >
      <ol className="space-y-4">
        {data.plan.map((phase) => (
          <li
            key={phase.window}
            className="rounded-xl border border-border bg-surface p-4 break-inside-avoid"
          >
            <p className="flex flex-wrap items-baseline gap-3">
              <span className="font-mono text-xs text-muted-foreground">
                {phase.window}
              </span>
              <span className="text-base font-semibold tracking-tight">
                {phase.title}
              </span>
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              {phase.actions.map((action) => (
                <li key={action}>{action}</li>
              ))}
            </ul>

            {phase.measured.length > 0 ? (
              <div className="mt-3 rounded-lg border border-border bg-surface-inset px-3 py-2">
                <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  Measured — from the corpus or from an enforced constant
                </p>
                <ul className="mt-1 space-y-1 text-xs">
                  {phase.measured.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {phase.assumptions.length > 0 ? (
              <div className="mt-2 rounded-lg border-2 border-dashed border-weak/50 bg-weak-soft/25 px-3 py-2">
                <p className="text-xs font-semibold tracking-wide text-weak-foreground uppercase">
                  Assumption — not a measurement
                </p>
                <ul className="mt-1 space-y-1 text-xs">
                  {phase.assumptions.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </Section>
  );
}

/* ========================================================================== */
/* 12 — Measurement Baseline                                                  */
/* ========================================================================== */

function SectionTwelve({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={12}
      title="Measurement Baseline"
      lede="The exact numbers to re-measure against in 90 days. Re-run on the same probe set and the same scoring policy, or the comparison is meaningless — a policy change moves the score without anything changing on the internet."
    >
      <Table>
        <THead>
          <TR>
            <TH>Measure</TH>
            <TH>Value at capture</TH>
            <TH>What it means, and what it does not</TH>
          </TR>
        </THead>
        <TBody>
          {data.baseline.map((row) => (
            <TR key={row.label}>
              <TD className="font-medium">{row.label}</TD>
              <TD numeric className="font-semibold">
                {row.value}
              </TD>
              <TD className="max-w-lg text-xs text-muted-foreground">{row.note}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Section>
  );
}

/* ========================================================================== */
/* 13 — Evidence and Limitations                                              */
/* ========================================================================== */

function SectionThirteen({ data }: { data: AuditReportData }) {
  return (
    <Section
      index={13}
      title="Evidence and Limitations"
      lede="Not an appendix. This section is the reason the rest of the document can be trusted, and it is as long as it needs to be."
    >
      <div className="space-y-3">
        {data.limitations.map((limitation) => (
          <div
            key={limitation.title}
            className="rounded-xl border border-border bg-surface p-4 break-inside-avoid"
          >
            <h3 className="text-sm font-semibold tracking-tight">
              {limitation.title}
            </h3>
            <p className="mt-1.5 max-w-4xl text-sm text-muted-foreground">
              {limitation.body}
            </p>
          </div>
        ))}
      </div>
    </Section>
  );
}

/* ========================================================================== */
/* 14 — Start the Recovery                                                    */
/* ========================================================================== */

function SectionFourteen({ data }: { data: AuditReportData }) {
  const slug = encodeURIComponent(data.site.slug);
  return (
    <Section
      index={14}
      title="Start the Recovery"
      lede="Three screens, in the order they are useful."
    >
      <div className="grid gap-3 md:grid-cols-3">
        <NextStep
          href={`/recovery?site=${slug}`}
          title="Content Recovery Plan"
          body="The ranked posts and the named outlets they should go to, with the evidence receipt beside each one."
        />
        <NextStep
          href={`/outbox?site=${slug}`}
          title="Approval Outbox"
          body="Read each draft against the facts it stands on, approve it by name, then take the .eml and send it yourself. Offpage never sends email."
        />
        <NextStep
          href={`/placements?site=${slug}`}
          title="Placements"
          body="Paste a placement URL and Offpage fetches the page, parses it, and records what it actually found — as an append-only override on this audit, never as an edit to it."
        />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="outline">Earned placements only</Badge>
        <Badge variant="outline">Human approval before every send</Badge>
        <Badge variant="outline">Public editorial contacts only</Badge>
        <Badge variant="outline">No paid links, no PBNs, no link exchanges</Badge>
        <Link
          href="/methodology"
          className="font-medium text-primary hover:underline"
        >
          What each probe can and cannot prove →
        </Link>
      </div>
    </Section>
  );
}

function NextStep({
  href,
  title,
  body,
}: {
  href: string;
  title: string;
  body: string;
}) {
  return (
    <Link
      href={href}
      className="rounded-xl border border-border bg-surface p-4 transition-colors hover:border-border-strong"
    >
      <p className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        {title}
        <ArrowRight aria-hidden="true" className="size-4" />
      </p>
      <p className="mt-1.5 text-sm text-muted-foreground">{body}</p>
    </Link>
  );
}

/* ========================================================================== */
/* Small shared pieces                                                        */
/* ========================================================================== */

function Fact({
  label,
  value,
  href,
}: {
  label: string;
  value: string;
  href?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-surface-inset px-3 py-2.5">
      <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="mt-0.5 text-sm break-words">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            {value}
            <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
          </a>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

function Micro({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono font-medium">{value}</dd>
    </div>
  );
}
