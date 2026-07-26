import Link from "next/link";
import { FileSearch, Radar } from "lucide-react";

import { PLACEMENT_STAGES } from "@/contracts/placements";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";

import { PageHeader, PageShell, SiteSwitcher } from "../_components/page-chrome";
import { formatDate, formatNumber } from "../_data/format";
import { getPlacementBoardData } from "../_data/placements";
import { getShellData, readParam, resolveSiteSlug } from "../_data/view-models";
import { PlacementBoard } from "./_components/placement-board";

/** Reads the captured corpus and the `?site=` parameter on every request. */
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Placements",
};

export default async function PlacementsPage({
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
          description="A placement is proof about a post. There are no posts."
        />
      </PageShell>
    );
  }

  const data = await getPlacementBoardData(slug);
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

  return (
    <PageShell className="space-y-6">
      <PageHeader
        eyebrow="Placements"
        title={`Tracker and proof — ${data.site.name}`}
        description={
          <>
            {data.site.domain} · verdicts established {formatDate(data.auditCapturedAt)}{" "}
            under <span className="font-mono">{data.probeSetVersion}</span>.{" "}
            {formatNumber(data.seeds.length)} pairings are queued from the matcher, and
            nothing is further along than that: this deployment has never pitched
            anyone.
          </>
        }
        actions={
          <SiteSwitcher sites={sites} activeSlug={slug} basePath="/placements" />
        }
      />

      <section className="rounded-2xl border border-primary/30 bg-primary-soft/25 px-5 py-4">
        <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-primary-soft-foreground">
          <Radar aria-hidden="true" className="size-5 shrink-0" />
          This is the one screen that goes and looks.
        </h2>
        <p className="mt-2 max-w-4xl text-sm text-foreground">
          Everywhere else in Offpage reports what a captured snapshot said. Paste a
          placement URL below and the app fetches that page live through the hardened
          fetcher, parses the HTML, and reports whether an anchor on it really resolves
          to your post — with the anchor text, the{" "}
          <span className="font-mono">rel</span> attributes and the HTTP status it
          actually saw.
        </p>
        <p className="mt-2 max-w-4xl text-sm text-muted-foreground">
          A verified placement does not edit the audit. The audit is immutable: it said
          what it said, on the date it said it. A verification is recorded as an{" "}
          <strong className="font-semibold text-foreground">append-only override</strong>{" "}
          on top, and both are shown together — “the audit said X on this date” and
          “current: OBSERVED, because of this verified placement”.
        </p>
      </section>

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {PLACEMENT_STAGES.map((stage, index) => (
          <span key={stage} className="inline-flex items-center gap-2">
            {index > 0 ? <span aria-hidden="true">→</span> : null}
            <Badge variant="outline">{stage}</Badge>
          </span>
        ))}
        <Link
          href={`/outbox?site=${encodeURIComponent(slug)}`}
          className="font-medium text-primary hover:underline"
        >
          Where a queued placement comes from →
        </Link>
      </div>

      <PlacementBoard data={data} siteSlug={slug} />
    </PageShell>
  );
}
