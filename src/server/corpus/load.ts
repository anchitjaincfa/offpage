import "server-only";

/**
 * The cached read of the shipped corpus.
 *
 * Two layers of memoisation, because they solve different problems:
 *
 *  - React `cache()` dedupes within a single render pass, so a layout and three
 *    server components asking for the corpus produce one read, not four.
 *  - A module-level promise survives *between* requests on a warm Lambda, so a
 *    hot function never re-reads ~730 KB of JSON from disk per request.
 *
 * The snapshot is immutable by construction — nothing hands out a mutable
 * reference — so sharing it across requests is safe. It is also process-wide
 * data, not per-user data: there is nothing tenant-specific in `seed/`.
 *
 * Vercel note: `seed/**` is not statically imported, so the bundler cannot see
 * it. `next.config.ts` declares `outputFileTracingIncludes` for the seed JSON so
 * the files ship with the function. See the comment there for why that beat
 * generating a TypeScript module.
 */

import { cache } from "react";

import { readCorpus, type CorpusSnapshot, type LoadedSite } from "./read";

let snapshotPromise: Promise<CorpusSnapshot> | null = null;

/**
 * Cross-request memo. On failure the memo is cleared so the next request
 * retries rather than serving a permanently poisoned rejected promise.
 */
function readOnce(): Promise<CorpusSnapshot> {
  if (!snapshotPromise) {
    snapshotPromise = readCorpus().catch((error: unknown) => {
      snapshotPromise = null;
      throw error;
    });
  }
  return snapshotPromise;
}

/** The whole snapshot. Deduped per render pass and cached across requests. */
export const loadCorpus = cache(async (): Promise<CorpusSnapshot> => readOnce());

/** Every captured site inventory, in file order. */
export async function loadSites(): Promise<readonly LoadedSite[]> {
  return (await loadCorpus()).sites;
}

/** One site by its corpus slug, or `null` when the snapshot has no such site. */
export async function loadSite(slug: string): Promise<LoadedSite | null> {
  const sites = await loadSites();
  return sites.find((site) => site.slug === slug) ?? null;
}

/**
 * Drops the cross-request memo. Only useful in a long-running dev process after
 * the seed files change on disk; production never needs it.
 */
export function invalidateCorpusCache(): void {
  snapshotPromise = null;
}
