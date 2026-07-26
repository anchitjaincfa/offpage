import "server-only";

/**
 * The cached read of the shipped corpus, for app code.
 *
 * Two layers of memoisation, because they solve different problems:
 *
 *  - React `cache()` dedupes within a single render pass, so a layout and three
 *    server components asking for the corpus produce one read, not four.
 *  - `readCorpusCached()` (in `./read.ts`) survives *between* requests on a warm
 *    Lambda, so a hot function never re-reads ~1.6 MB of JSON per request.
 *
 * The cross-request layer deliberately lives in `./read.ts` rather than here:
 * `./derive.ts` needs it too, and `derive.ts` must stay importable from
 * `seed-db.ts`, which runs under `tsx` and cannot resolve `server-only`.
 *
 * Vercel note: `seed/` is not statically imported, so the bundler cannot see it.
 * `next.config.ts` declares `outputFileTracingIncludes` for the seed JSON so the
 * files ship with the function. See the comment there for why that beat
 * generating a TypeScript module.
 */

import { cache } from "react";

import {
  invalidateCorpusCache,
  readCorpusCached,
  type CorpusSnapshot,
  type LoadedSite,
} from "./read";

/** The whole snapshot. Deduped per render pass and cached across requests. */
export const loadCorpus = cache(
  async (): Promise<CorpusSnapshot> => readCorpusCached(),
);

/** Every captured site inventory, in file order. */
export async function loadSites(): Promise<readonly LoadedSite[]> {
  return (await loadCorpus()).sites;
}

/** One site by its corpus slug, or `null` when the snapshot has no such site. */
export async function loadSite(slug: string): Promise<LoadedSite | null> {
  const sites = await loadSites();
  return sites.find((site) => site.slug === slug) ?? null;
}

export { invalidateCorpusCache };
