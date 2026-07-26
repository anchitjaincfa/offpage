import Link from "next/link";
import { FileSearch, MailX, ShieldCheck } from "lucide-react";

import { NO_SEND_NOTICE } from "@/contracts/outbox";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Stat, StatGrid } from "@/components/ui/stat";
import { DEMO_WORKSPACE_ID } from "@/lib/env";
import {
  MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY,
  MIN_MATCH_SCORE,
} from "@/lib/pitch/guardrails";

import { PageHeader, PageShell, SiteSwitcher } from "../_components/page-chrome";
import { formatDate, formatNumber } from "../_data/format";
import { getOutboxData, resolveOutboxSlug } from "../_data/outbox";
import { getShellData, readParam } from "../_data/view-models";
import { OutboxWorkspace } from "./_components/outbox-workspace";

/** Reads the captured corpus and the `?site=` parameter on every request. */
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Approval Outbox",
};

export default async function OutboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const { sites } = await getShellData();
  const slug = await resolveOutboxSlug(sites, readParam(params, "site"));

  if (!slug) {
    return (
      <PageShell>
        <EmptyState
          icon={FileSearch}
          title="No captured audit in this corpus"
          description="The outbox drafts pitches for posts an audit could not verify externally. There are no audits."
        />
      </PageShell>
    );
  }

  const queue = await getOutboxData(slug);
  if (!queue) {
    return (
      <PageShell>
        <EmptyState
          icon={FileSearch}
          title={`No audit captured for “${slug}”`}
          description="This site exists in the corpus index but has no derived audit attached to it, so there is nothing to draft from."
        />
      </PageShell>
    );
  }

  const draftable = queue.pitches.filter(
    (pitch) => pitch.ungeneratableReason === null,
  ).length;

  return (
    <PageShell className="space-y-6">
      <PageHeader
        eyebrow="Approval outbox"
        title={`Pitches waiting on a human — ${queue.site.name}`}
        description={
          <>
            {queue.site.domain} · queue derived from the snapshot captured{" "}
            {formatDate(queue.capturedAt)}. Every draft below was assembled from
            facts in that snapshot by slot-filling templates, with no model in the
            loop — so every sentence can be traced to a source you can open.
          </>
        }
        actions={<SiteSwitcher sites={sites} activeSlug={slug} basePath="/outbox" />}
      />

      {/* ── The notice that is the product. Permanent, undismissible. ─────── */}
      <section
        aria-label="Sending policy"
        className="rounded-2xl border-2 border-noevidence/50 bg-noevidence-soft/35 px-5 py-4"
      >
        <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-noevidence-foreground">
          <MailX aria-hidden="true" className="size-5 shrink-0" />
          Offpage does not send email.
        </h2>
        <p className="mt-2 max-w-4xl text-sm text-foreground">{NO_SEND_NOTICE}</p>
        <p className="mt-2 max-w-4xl text-sm text-muted-foreground">
          The queue below ends at <span className="font-mono">exported</span> and{" "}
          <span className="font-mono">handed_off</span>. There is no{" "}
          <span className="font-mono">sent</span> state in the database schema, in
          the export library, or on this screen, and one must not be added:
          recording a send we did not perform would be a lie told by software. If
          you send a pitch yourself, the separate control on each pitch records
          that as <span className="font-mono">marked_sent</span> — your assertion,
          attributed to you, marked <span className="font-mono">appSent: false</span>.
        </p>
      </section>

      <StatGrid>
        <Stat
          label="Drafts in the queue"
          value={formatNumber(queue.pitches.length)}
          hint={`${formatNumber(draftable)} carry generated copy · ${formatNumber(
            queue.pitches.length - draftable,
          )} could not be drafted at all`}
        />
        <Stat
          label="Outlets with a captured contact"
          value={formatNumber(queue.outletsWithCapturedContact)}
          hint="A public editorial address with the URL that proves where it came from. Everything else needs one before it can be exported."
        />
        <Stat
          label="Posts carrying a byline"
          value={`${formatNumber(queue.postsWithByline)} / ${formatNumber(queue.postsTotal)}`}
          hint="A pitch must name a real person. Offpage will not invent one, so a post without a byline yields no draft."
        />
        <Stat
          label="Daily cap"
          value={formatNumber(MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY)}
          tone="primary"
          hint="New pitches per sender per business day. Anything beyond it is blocked, not queued quietly."
        />
      </StatGrid>

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="outline">
          <ShieldCheck aria-hidden="true" className="size-3" />
          Human approval before every export
        </Badge>
        <Badge variant="outline">{MIN_MATCH_SCORE}/100 minimum match score</Badge>
        <Badge variant="outline">Public editorial contacts only</Badge>
        <Link
          href={`/recovery?site=${encodeURIComponent(slug)}`}
          className="font-medium text-primary hover:underline"
        >
          Where these pairings came from →
        </Link>
      </div>

      {/* The workspace id is chosen by the server and never read from a request —
          it is written into every manual "I sent this" assertion. */}
      <OutboxWorkspace queue={queue} workspaceId={DEMO_WORKSPACE_ID} />
    </PageShell>
  );
}
