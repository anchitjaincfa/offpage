import Link from "next/link";
import { FileSearch } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Stat } from "@/components/ui/stat";

import { PageHeader, PageShell, SiteSwitcher } from "../_components/page-chrome";
import { formatDate, formatNumber, formatPercent, formatUsdFromCents } from "../_data/format";
import {
  getRecoveryPlanData,
  getShellData,
  readParam,
  resolveSiteSlug,
} from "../_data/view-models";
import { CostPerPostControl } from "./_components/cost-per-post";
import { RecoveryWorkspace } from "./_components/recovery-workspace";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Content Recovery Plan",
};

const BASE_PATH = "/recovery";

export default async function RecoveryPage({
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
          description="There is nothing to rescue until a site has been crawled and probed."
        />
      </PageShell>
    );
  }

  const costPerPostDollars = parseCostPerPost(readParam(params, "cpp"));
  const data = await getRecoveryPlanData({
    siteSlug: slug,
    costPerPostCents: costPerPostDollars === null ? null : costPerPostDollars * 100,
  });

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

  const { headline, site } = data;
  const spend = formatUsdFromCents(headline.invisibleSpendCents);
  const switcherParams =
    costPerPostDollars === null ? undefined : { cpp: String(costPerPostDollars) };

  return (
    <PageShell className="space-y-6">
      <PageHeader
        eyebrow="Content Recovery Plan"
        title={site.name}
        description={
          <>
            {site.domain} · snapshot captured {formatDate(data.capturedAt)} · scoring{" "}
            <span className="font-mono">{data.scoringPolicyVersion}</span>
          </>
        }
        actions={
          <SiteSwitcher
            sites={sites}
            activeSlug={slug}
            basePath={BASE_PATH}
            extraParams={switcherParams}
          />
        }
      />

      {/* ── The number, first. Then the way out. ──────────────────────────── */}
      <section className="rounded-2xl border border-border bg-surface shadow-card">
        <div className="border-b border-border px-5 py-6 sm:px-6">
          <p className="text-3xl leading-tight font-semibold tracking-tight text-balance sm:text-4xl">
            <span className="font-mono tabular-nums">
              {formatNumber(headline.postsUnverified)}
            </span>{" "}
            of{" "}
            <span className="font-mono tabular-nums">
              {formatNumber(headline.postsTotal)}
            </span>{" "}
            posts unverified externally
          </p>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            No probe that can move a verdict returned a third-party signal for these
            posts. That is what we observed — not a claim that no link exists. The
            plan below names where the best of them should go.
          </p>
        </div>

        <div className="grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <Stat
            label="Invisibility score"
            value={formatPercent(headline.invisibilityScore)}
            tone="NO_EVIDENCE_FOUND"
            higherIsBetter={false}
            hint={
              headline.invisibilityScore === null
                ? "No post reached a determinate verdict, so there is no share to report"
                : `Share of the ${headline.determinatePosts} posts with a determinate verdict where every completed probe came back empty — posts we could not check are excluded`
            }
            className="rounded-none border-0 shadow-none"
          />

          <div className="flex flex-col gap-2 border-border p-4">
            <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Estimated invisible content spend
            </span>
            {spend ? (
              <>
                <span className="font-mono text-3xl leading-none font-semibold tracking-tight tabular-nums">
                  {spend}
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatNumber(headline.postsUnverified)} unverified posts ×{" "}
                  {formatUsdFromCents(headline.costPerPostCents)} you entered per post
                </span>
                <CostPerPostControl
                  siteSlug={slug}
                  basePath={BASE_PATH}
                  currentDollars={costPerPostDollars}
                />
              </>
            ) : (
              <>
                <span className="text-sm text-muted-foreground">
                  Not shown. Offpage does not know what a post costs you, and will
                  not invent a figure to make this number bigger.
                </span>
                <CostPerPostControl
                  siteSlug={slug}
                  basePath={BASE_PATH}
                  currentDollars={null}
                />
              </>
            )}
          </div>

          <Stat
            label="Evidence confidence"
            value={formatPercent(headline.evidenceConfidence)}
            hint="How much of the intended probe matrix completed. Coverage of the query, not of the internet."
            className="rounded-none border-0 shadow-none"
          />
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="outline">Earned placements only</Badge>
        <Badge variant="outline">Human approval before any send</Badge>
        <Badge variant="outline">Public editorial contacts only</Badge>
        <Link href="/methodology" className="font-medium text-primary hover:underline">
          How each probe works, and what it cannot prove →
        </Link>
      </div>

      <RecoveryWorkspace
        posts={data.posts}
        cardsByPost={data.cardsByPost}
        siteDomain={site.domain}
      />
    </PageShell>
  );
}

/** Whole dollars, positive, capped at a sane ceiling. Anything else is discarded. */
function parseCostPerPost(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000_000) return null;
  return Math.round(parsed);
}
