import { AlertTriangle } from "lucide-react";

import { Stat, StatGrid } from "@/components/ui/stat";

import { PageHeader, PageShell } from "../_components/page-chrome";
import { formatDate, formatNumber } from "../_data/format";
import { getOpportunityCatalogData } from "../_data/view-models";
import { OpportunityExplorer } from "./_components/opportunity-explorer";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Opportunities",
};

export default async function OpportunitiesPage() {
  const data = await getOpportunityCatalogData();

  const byKind = data.kinds.map((kind) => ({
    kind,
    count: data.opportunities.filter((item) => item.kind === kind).length,
  }));
  const withContact = data.opportunities.filter(
    (item) => item.contactEmail !== null || item.contactSourceUrl !== null,
  ).length;

  return (
    <PageShell className="space-y-6">
      <PageHeader
        eyebrow="Opportunity catalog"
        title="Every outlet Offpage can match against"
        description={
          <>
            Captured from public sources — the iTunes Search API for shows, two
            community-curated awesome-lists for newsletters. Contacts are only ever
            editorial addresses the outlet itself published, and every one carries
            the URL that proves where it came from.
            {data.capturedAt
              ? ` Latest capture ${formatDate(data.capturedAt)}.`
              : null}
          </>
        }
      />

      <StatGrid className="lg:grid-cols-3">
        <Stat
          label="Catalog records"
          value={formatNumber(data.opportunities.length)}
          hint={byKind
            .map(({ kind, count }) => `${formatNumber(count)} ${kind}`)
            .join(" · ")}
        />
        <Stat
          label="With a public contact"
          value={formatNumber(withContact)}
          hint="Everything else is matched and shown, but cannot be pitched until a public contact exists"
        />
        <Stat
          label="Illustrative records"
          value={formatNumber(data.syntheticCount)}
          tone="WEAK"
          higherIsBetter={false}
          hint="Quote requests, modelled on real HARO-style queries and labelled in every view"
        />
      </StatGrid>

      {data.syntheticCount > 0 ? (
        <div className="rounded-xl border border-border bg-weak-soft/35 px-4 py-3">
          <p className="flex items-start gap-2 text-sm font-medium text-weak-foreground">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {formatNumber(data.syntheticCount)} records in this catalog are
            illustrative, not live.
          </p>
          <p className="mt-1 pl-6 text-sm text-muted-foreground">
            Every HARO successor — Connectively, Featured, Qwoted, SourceBottle, Help
            a B2B Writer — is email-only, login-gated or bot-blocked, so there is no
            public capture to make. Rather than quietly omit the category or pass off
            invented queries as real, those rows ship flagged{" "}
            <span className="font-mono text-xs">synthetic: true</span> in the data and
            carry a visible label in every row that renders one. The outlet names are
            real publications; the journalists, queries and deadlines are not, and
            must never be pitched.
          </p>
        </div>
      ) : null}

      <OpportunityExplorer
        opportunities={data.opportunities}
        kinds={data.kinds}
      />
    </PageShell>
  );
}
