/**
 * The shipped corpus contract. FROZEN.
 *
 * The public demo runs from real crawls and real probe runs captured at a known
 * moment, not from invented numbers. Everything here carries `capturedAt` so the UI
 * can label it a snapshot, and anything that could not be captured live is flagged
 * `synthetic: true` in the data itself rather than only in a footnote.
 *
 * Files live under `seed/` at the repo root and are read at build/request time by
 * `src/server/corpus`.
 */

export const CORPUS_VERSION = "corpus-v1";

export interface CorpusPost {
  readonly url: string;
  readonly title: string;
  /** ISO 8601. Null when the source gave us no trustworthy date. */
  readonly publishedAt: string | null;
  readonly wordCount?: number;
  readonly excerpt?: string;
}

export interface CorpusSite {
  readonly slug: string;
  readonly domain: string;
  readonly name: string;
  readonly capturedAt: string;
  readonly discovery: {
    readonly method: "sitemap" | "rss" | "feed";
    readonly sourceUrl: string;
    readonly robotsUrl?: string;
  };
  readonly posts: readonly CorpusPost[];
}

/** One probe run against one post. A MISS is data, and is recorded as such. */
export interface CorpusProbeRun {
  readonly probe: string;
  readonly postUrl: string;
  readonly status: "HIT" | "MISS" | "ERROR" | "BLOCKED";
  readonly hits: readonly Record<string, unknown>[];
  /** The exact URL queried — rendered in the UI as the evidence receipt link. */
  readonly queryUrl: string;
  readonly latencyMs?: number;
}

export interface CorpusProbeFile {
  readonly site: string;
  readonly capturedAt: string;
  readonly probeRuns: readonly CorpusProbeRun[];
}

export interface CorpusPodcast {
  readonly collectionName: string;
  readonly artistName?: string;
  readonly feedUrl?: string;
  readonly genres?: readonly string[];
  readonly trackCount?: number;
  readonly releaseDate?: string;
  readonly artworkUrl600?: string;
  readonly collectionViewUrl?: string;
  readonly description?: string;
  readonly recentEpisodeTitles?: readonly string[];
  readonly ownerEmail?: string;
  readonly guestPatternHits?: number;
}

export interface CorpusNewsletter {
  readonly name: string;
  readonly url: string;
  readonly category?: string;
  readonly description?: string;
  readonly substackSubdomain?: string;
}

export interface CorpusQuoteRequest {
  readonly id: string;
  readonly outlet: string;
  readonly journalistName?: string;
  readonly query: string;
  readonly topics: readonly string[];
  readonly deadline?: string;
  readonly requirements?: string;
  readonly difficulty?: string;
  /** Always true: HARO successors are bot-blocked, so these are illustrative. */
  readonly synthetic: true;
  readonly note?: string;
}

export interface CorpusManifest {
  readonly version: string;
  readonly generatedAt: string;
  readonly files: readonly {
    readonly path: string;
    readonly records: number;
    readonly capturedAt?: string;
    readonly live: boolean;
  }[];
  readonly blockedSources?: readonly string[];
}
