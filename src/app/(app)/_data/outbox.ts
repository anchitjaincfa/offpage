/**
 * View model for the Approval Outbox.
 *
 * Same ownership boundary as `./view-models.ts`: the queue itself is built in
 * `@/server/outbox/queue` (which the export route also uses, so the two cannot
 * disagree about what a pitch is), and this module is the only place the UI
 * touches it. Server-only. Client components may `import type` from here — types
 * are erased at build time — but must never import a value.
 */
import type { DerivedSiteSummary } from "@/contracts/views";
import { getBylineCoverage } from "@/server/corpus/derive";
import { buildOutboxQueue, type OutboxQueue } from "@/server/outbox/queue";

export type {
  OutboxDraft,
  OutboxOutlet,
  OutboxPitch,
  OutboxQueue,
  OutboxSkippedPost,
  OutboxSpokesperson,
} from "@/server/outbox/queue";

/**
 * Which site's queue to show when the URL does not say.
 *
 * Deliberately not "the first site in the corpus". A pitch needs a byline, and
 * one of the captured blogs publishes none at all — so the default has to be a
 * site that can actually produce a draft, or the buyer's first sight of the
 * Outbox is a column of refusals for a reason that has nothing to do with the
 * Outbox. An explicit `?site=` is always honoured, including when it selects the
 * site with no bylines.
 */
export async function resolveOutboxSlug(
  sites: readonly DerivedSiteSummary[],
  requested: string | undefined,
): Promise<string | null> {
  if (requested && sites.some((site) => site.slug === requested)) return requested;

  const coverage = await getBylineCoverage();
  const draftable = sites.find(
    (site) =>
      (coverage.find((row) => row.slug === site.slug)?.postsWithByline ?? 0) > 0,
  );

  return draftable?.slug ?? sites[0]?.slug ?? null;
}

/** The queue for one site, or null when the slug is not in the corpus. */
export function getOutboxData(siteSlug: string): Promise<OutboxQueue | null> {
  return buildOutboxQueue(siteSlug);
}
