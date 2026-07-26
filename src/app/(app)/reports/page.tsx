import Link from "next/link";
import { ArrowRight, FileSearch, FileText } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

import { PageHeader, PageShell } from "../_components/page-chrome";
import { formatDate, formatNumber } from "../_data/format";
import { getShellData } from "../_data/view-models";

/** Reads the captured corpus on every request. */
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Reports",
};

/**
 * One report per captured audit.
 *
 * The corpus has no audit UUIDs — it is a file snapshot, not a database — so the
 * site slug IS the audit id, and `/reports/[auditId]` resolves it that way. When
 * this deployment runs against Postgres the same route takes a real
 * `audits.id`; the resolver is the only thing that has to change.
 */
export default async function ReportsPage() {
  const { sites, snapshot } = await getShellData();

  if (sites.length === 0) {
    return (
      <PageShell>
        <EmptyState
          icon={FileSearch}
          title="No captured audit in this corpus"
          description="A report is a rendering of an audit. There are no audits to render."
        />
      </PageShell>
    );
  }

  return (
    <PageShell className="space-y-6">
      <PageHeader
        eyebrow="Reports"
        title="Audit reports"
        description={
          <>
            The full fourteen-section audit, rendered from the snapshot captured{" "}
            {formatDate(snapshot.capturedAt)}. Each one prints to a clean PDF from
            your browser — there is no PDF library in this build, and the printed
            document is the same document you are reading, not an export of it.
          </>
        }
      />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {sites.map((site) => (
          <Card key={site.slug}>
            <CardHeader>
              <div className="flex items-center gap-2">
                <FileText
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <Badge variant="outline">{snapshot.corpusVersion}</Badge>
              </div>
              <CardTitle>{site.name}</CardTitle>
              <CardDescription>
                {site.domain} · {formatNumber(site.postCount)} posts · captured{" "}
                {formatDate(site.capturedAt)}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                href={`/reports/${encodeURIComponent(site.slug)}`}
                className={buttonClasses("default", "md", "w-full")}
              >
                Open the report
                <ArrowRight className="size-4" />
              </Link>
            </CardContent>
          </Card>
        ))}
      </div>

      <p className="text-xs text-muted-foreground">
        Reports are rendered on request from the captured corpus rather than frozen
        at generation time. In a database deployment the rendered payload is
        versioned in <span className="font-mono">reports.payload</span> so a report
        a buyer has already read cannot change under them.
      </p>
    </PageShell>
  );
}
