import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { Database, ShieldCheck } from "lucide-react";

import { CORPUS_VERSION } from "@/contracts/fixtures";
import { Badge } from "@/components/ui/badge";
import { getShellData } from "./_data/view-models";
import { formatDate, formatNumber } from "./_data/format";
import { SidebarNav, SidebarNavFallback } from "./_components/sidebar-nav";

/** Reads the captured corpus on every request. */
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { snapshot } = await getShellData();

  return (
    // `data-app-shell` is the hook the print stylesheet uses to collapse the two
    // column grid: the rail is hidden on paper, and without this the report would
    // print with an empty 15.5rem gutter down the left of every page.
    <div
      data-app-shell
      className="min-h-dvh lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]"
    >
      {/* Rail — desktop */}
      <aside
        data-print="hide"
        className="sticky top-0 z-30 hidden h-dvh flex-col border-r border-border bg-surface lg:flex"
      >
        <div className="flex items-center gap-2 px-4 pt-5 pb-4">
          <Link
            href="/"
            className="text-sm font-semibold tracking-tight text-foreground"
          >
            Offpage
          </Link>
          <Badge variant="outline" className="ml-auto">
            {CORPUS_VERSION}
          </Badge>
        </div>

        <WorkspaceSwitcher />

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <Suspense fallback={<SidebarNavFallback />}>
            <SidebarNav />
          </Suspense>
        </div>

        <div className="border-t border-border px-4 py-3">
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            Earned placements only. No paid links. No auto-send.
          </p>
          <Link
            href="/methodology"
            className="mt-2 inline-block text-xs font-medium text-primary hover:underline"
          >
            What each probe can and cannot prove →
          </Link>
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        {/* Rail — mobile */}
        <header
          data-print="hide"
          className="sticky top-0 z-30 border-b border-border bg-surface lg:hidden"
        >
          <div className="flex items-center gap-3 px-4 pt-3">
            <Link href="/" className="text-sm font-semibold tracking-tight">
              Offpage
            </Link>
            <Badge variant="outline">Demo workspace</Badge>
          </div>
          <Suspense fallback={<SidebarNavFallback orientation="horizontal" />}>
            <SidebarNav orientation="horizontal" />
          </Suspense>
        </header>

        <CorpusSnapshotBanner
          capturedAt={snapshot.capturedAt}
          generatedAt={snapshot.generatedAt}
          corpusVersion={snapshot.corpusVersion}
          fileCount={snapshot.fileCount}
          recordCount={snapshot.recordCount}
          blockedSources={snapshot.blockedSources}
        />

        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}

/**
 * One workspace ships in this build, and the control says so rather than
 * pretending to be a chooser that does nothing.
 */
function WorkspaceSwitcher() {
  return (
    <div className="mx-2 rounded-lg border border-border bg-surface-muted px-3 py-2.5">
      <p className="text-xs tracking-wide text-muted-foreground uppercase">
        Workspace
      </p>
      <p className="mt-0.5 truncate text-sm font-medium text-foreground">
        Offpage Demo
      </p>
      <p className="mt-0.5 text-xs text-subtle-foreground">
        Single workspace in this build
      </p>
    </div>
  );
}

/**
 * Persistent, not dismissible. Every number on every screen below comes from a
 * captured snapshot rather than a live crawl, and the buyer is told so on every
 * screen — not once during onboarding.
 */
function CorpusSnapshotBanner(props: {
  capturedAt: string | null;
  generatedAt: string;
  corpusVersion: string;
  fileCount: number;
  recordCount: number;
  blockedSources: readonly string[];
}) {
  return (
    <div className="border-b border-border bg-surface-inset">
      <div className="mx-auto flex w-full max-w-[110rem] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-xs sm:px-6">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Database aria-hidden="true" className="size-3.5 shrink-0" />
          Captured snapshot
        </span>
        <span className="text-muted-foreground">
          Crawl and probe results captured{" "}
          <span className="font-medium text-foreground tabular-nums">
            {formatDate(props.capturedAt)}
          </span>
          . Nothing on these screens is being fetched live.
        </span>
        <span className="ml-auto text-subtle-foreground tabular-nums">
          {props.corpusVersion} · {formatNumber(props.recordCount)} records across{" "}
          {formatNumber(props.fileCount)} files · built {formatDate(props.generatedAt)}
        </span>
        {props.blockedSources.length > 0 ? (
          <span className="w-full text-subtle-foreground">
            Sources that could not be captured and are therefore absent from this
            corpus: {props.blockedSources.join(", ")}.
          </span>
        ) : null}
      </div>
    </div>
  );
}
