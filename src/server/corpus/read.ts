/**
 * Raw corpus reader — filesystem + validation, nothing else.
 *
 * This module deliberately does NOT import `server-only`. It has two consumers:
 *
 *   1. `./load.ts`, which is server-only and adds request-scoped memoisation;
 *   2. `./seed-db.ts`, a plain Node script run by `tsx` for `npm run db:seed`,
 *      which never goes through the Next.js bundler and therefore cannot
 *      resolve the `server-only` alias.
 *
 * Nothing here throws on a missing or malformed file. A file that could not be
 * read becomes a `CorpusFileDiagnostic` with `status: "missing" | "invalid"` and
 * an empty collection, so `corpusHealth()` can tell the operator exactly which
 * part of the snapshot is absent instead of the page 500-ing.
 */

import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import {
  CORPUS_VERSION,
  type CorpusManifest,
  type CorpusNewsletter,
  type CorpusPodcast,
  type CorpusPost,
  type CorpusProbeFile,
  type CorpusProbeRun,
  type CorpusQuoteRequest,
  type CorpusSite,
} from "@/contracts/fixtures";
import { PROBE_IDS, type ProbeId } from "@/contracts/probes";

/* -------------------------------------------------------------------------- */
/* Loader-side extensions of the frozen contract                               */
/* -------------------------------------------------------------------------- */

/**
 * The shipped JSON carries a few fields the frozen contract does not name
 * (`author`, `sizeClass`, the sitemap-index URL and the capture note). The
 * contract is frozen, so rather than editing it these interfaces *extend* it:
 * every `Loaded*` value is still a valid `Corpus*`, and no captured data is
 * silently discarded on the way in.
 */
export interface LoadedPost extends CorpusPost {
  readonly author?: string;
}

export interface LoadedDiscovery {
  readonly method: CorpusSite["discovery"]["method"];
  readonly sourceUrl: string;
  readonly robotsUrl?: string;
  readonly sitemapIndexUrl?: string;
  readonly note?: string;
}

export interface LoadedSite extends CorpusSite {
  readonly sizeClass?: string;
  readonly discovery: LoadedDiscovery;
  readonly posts: readonly LoadedPost[];
}

/** A probe run that names a whole domain rather than one post. */
export interface CorpusDomainProbeRun {
  readonly probe: ProbeId;
  readonly target: string;
  readonly status: CorpusProbeRun["status"];
  readonly hits: readonly Record<string, unknown>[];
  readonly queryUrl: string;
  readonly latencyMs?: number;
}

export interface LoadedProbeFile extends CorpusProbeFile {
  readonly domain?: string;
  readonly probeRuns: readonly CorpusProbeRun[];
  /** Domain-scoped runs, kept apart so they never inflate a per-post receipt. */
  readonly domainRuns: readonly CorpusDomainProbeRun[];
  /**
   * The post URLs this capture actually probed — 25 per site, not the whole
   * inventory. Load-bearing: a post outside this list was never looked at, and
   * must read INCOMPLETE rather than "no evidence found".
   */
  readonly postsProbed: readonly string[];
  readonly postsProbedCount: number;
  /** Probe ids in the file that PROBE_SET_V1 does not define. */
  readonly unknownProbeIds: readonly string[];
  /** Ids that were rewritten to their canonical PROBE_SET_V1 spelling. */
  readonly renamedProbeIds: readonly string[];
}

/**
 * The frozen contract records `guestPatternHits` (how many recent titles named a
 * guest) but not how many titles were sampled. The matcher needs both — 1/8 and
 * 1/50 are very different claims — so the denominator is preserved here.
 */
export interface LoadedPodcast extends CorpusPodcast {
  readonly guestPatternSampleSize?: number;
}

export interface CorpusPodcastFile {
  readonly capturedAt: string | null;
  readonly source?: string;
  readonly synthetic: boolean;
  readonly podcasts: readonly LoadedPodcast[];
  /** Feeds that were fetched but did not parse. Surfaced by the ops panel. */
  readonly enrichmentFailures: readonly string[];
  readonly enrichmentAttempted: number;
}

export interface CorpusNewsletterFile {
  readonly capturedAt: string | null;
  readonly synthetic: boolean;
  readonly newsletters: readonly CorpusNewsletter[];
  readonly sourceUrls: readonly string[];
}

export interface CorpusQuoteRequestFile {
  readonly capturedAt: string | null;
  readonly synthetic: boolean;
  readonly note?: string;
  readonly quoteRequests: readonly CorpusQuoteRequest[];
  /** Sources we tried to capture live and could not. Real, recorded evidence. */
  readonly blockedSources: readonly CorpusBlockedSource[];
}

export interface CorpusBlockedSource {
  readonly source: string;
  readonly reason: string;
  readonly url?: string;
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                                 */
/* -------------------------------------------------------------------------- */

export const CORPUS_FILE_KINDS = [
  "manifest",
  "site",
  "probes",
  "podcasts",
  "newsletters",
  "quote-requests",
] as const;

export type CorpusFileKind = (typeof CORPUS_FILE_KINDS)[number];

export type CorpusFileStatus = "loaded" | "missing" | "invalid";

export interface CorpusFileDiagnostic {
  /** Path relative to `seed/`, e.g. `sites/cloudflare.json`. */
  readonly path: string;
  readonly kind: CorpusFileKind;
  readonly status: CorpusFileStatus;
  /** Records actually parsed. Zero for a missing or invalid file. */
  readonly records: number;
  readonly capturedAt: string | null;
  /** Optional files may be absent without the corpus being considered broken. */
  readonly optional: boolean;
  readonly bytes: number | null;
  readonly error?: string;
}

export interface CorpusSnapshot {
  readonly version: string;
  readonly rootDir: string;
  readonly manifest: CorpusManifest | null;
  readonly sites: readonly LoadedSite[];
  readonly probeFiles: readonly LoadedProbeFile[];
  readonly podcasts: CorpusPodcastFile;
  readonly newsletters: CorpusNewsletterFile;
  readonly quoteRequests: CorpusQuoteRequestFile;
  readonly files: readonly CorpusFileDiagnostic[];
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                               */
/* -------------------------------------------------------------------------- */

/** The seed JSON uses `null` where the contract uses an absent optional. */
function opt<T>(value: T | null | undefined): T | undefined {
  return value === null || value === undefined ? undefined : value;
}

function dedupe(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `seed/` lives at the repo root and is traced into the Vercel bundle. */
export function corpusRootDir(): string {
  return path.join(process.cwd(), "seed");
}

type ReadOutcome =
  | { readonly ok: true; readonly value: unknown; readonly bytes: number }
  | {
      readonly ok: false;
      readonly status: Exclude<CorpusFileStatus, "loaded">;
      readonly error: string;
    };

/** Reads and JSON-parses one seed file. Never throws. */
async function readJson(relativePath: string): Promise<ReadOutcome> {
  const absolute = path.join(corpusRootDir(), relativePath);
  let bytes = 0;
  try {
    bytes = (await stat(absolute)).size;
  } catch (error) {
    return { ok: false, status: "missing", error: errorMessage(error) };
  }
  let text: string;
  try {
    text = await readFile(absolute, "utf8");
  } catch (error) {
    return { ok: false, status: "missing", error: errorMessage(error) };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown, bytes };
  } catch (error) {
    return { ok: false, status: "invalid", error: errorMessage(error) };
  }
}

/** Lists `*.json` in a seed subdirectory. An absent directory yields `[]`. */
async function listJson(relativeDir: string): Promise<readonly string[]> {
  try {
    const entries = await readdir(path.join(corpusRootDir(), relativeDir));
    return entries
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => `${relativeDir}/${name}`);
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------------------- */
/* Schemas — intentionally tolerant of extra keys (zod strips them)            */
/* -------------------------------------------------------------------------- */

const isoString = z.string().min(1);

const postSchema = z.object({
  url: z.string().min(1),
  title: z.string(),
  publishedAt: isoString.nullable().optional(),
  author: z.string().nullable().optional(),
  wordCount: z.number().nullable().optional(),
  excerpt: z.string().nullable().optional(),
});

const discoverySchema = z.object({
  method: z.union([z.literal("sitemap"), z.literal("rss"), z.literal("feed")]),
  sourceUrl: z.string(),
  robotsUrl: z.string().nullable().optional(),
  sitemapIndexUrl: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
});

const siteFileSchema = z.object({
  slug: z.string().min(1),
  domain: z.string().min(1),
  name: z.string().min(1),
  sizeClass: z.string().nullable().optional(),
  capturedAt: isoString,
  discovery: discoverySchema,
  posts: z.array(postSchema).default([]),
});

const probeRunSchema = z.object({
  probe: z.string().min(1),
  scope: z.string().nullable().optional(),
  postUrl: z.string().nullable().optional(),
  target: z.string().nullable().optional(),
  status: z.string().min(1),
  hits: z.array(z.record(z.string(), z.unknown())).default([]),
  queryUrl: z.string().default(""),
  latencyMs: z.number().nullable().optional(),
});

const probeFileSchema = z.object({
  site: z.string().min(1),
  domain: z.string().nullable().optional(),
  capturedAt: isoString,
  postsProbed: z.array(z.string()).default([]),
  probeRuns: z.array(probeRunSchema).default([]),
});

const guestPatternSchema = z.object({
  matchCount: z.number().nullable().optional(),
  sampleSize: z.number().nullable().optional(),
  likelyAcceptsGuests: z.boolean().nullable().optional(),
});

const feedEnrichmentSchema = z.object({
  status: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  ownerEmail: z.string().nullable().optional(),
  recentEpisodeTitles: z.array(z.string()).nullable().optional(),
  guestPattern: guestPatternSchema.nullable().optional(),
});

const podcastSchema = z.object({
  id: z.string().nullable().optional(),
  collectionName: z.string().min(1),
  artistName: z.string().nullable().optional(),
  feedUrl: z.string().nullable().optional(),
  genres: z.array(z.string()).nullable().optional(),
  trackCount: z.number().nullable().optional(),
  releaseDate: z.string().nullable().optional(),
  artworkUrl600: z.string().nullable().optional(),
  collectionViewUrl: z.string().nullable().optional(),
  feedEnrichment: feedEnrichmentSchema.nullable().optional(),
});

const podcastFileSchema = z.object({
  capturedAt: isoString.nullable().optional(),
  source: z.string().nullable().optional(),
  synthetic: z.boolean().default(false),
  podcasts: z.array(podcastSchema).default([]),
});

const newsletterSchema = z.object({
  name: z.string().min(1),
  url: z.string().min(1),
  category: z.string().nullable().optional(),
  topic: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  substackSubdomain: z.string().nullable().optional(),
});

const newsletterSourceSchema = z.object({
  rawUrl: z.string().nullable().optional(),
  repo: z.string().nullable().optional(),
});

const newsletterFileSchema = z.object({
  capturedAt: isoString.nullable().optional(),
  synthetic: z.boolean().default(false),
  sources: z.array(newsletterSourceSchema).default([]),
  newsletters: z.array(newsletterSchema).default([]),
});

const quoteRequestSchema = z.object({
  id: z.string().min(1),
  outlet: z.string().min(1),
  journalistName: z.string().nullable().optional(),
  query: z.string(),
  topics: z.array(z.string()).default([]),
  deadline: z.string().nullable().optional(),
  requirements: z.string().nullable().optional(),
  difficulty: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
});

const liveCaptureAttemptSchema = z.object({
  source: z.string().min(1),
  result: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
});

const quoteRequestFileSchema = z.object({
  capturedAt: isoString.nullable().optional(),
  synthetic: z.boolean().default(true),
  note: z.string().nullable().optional(),
  liveCaptureAttempted: z.array(liveCaptureAttemptSchema).default([]),
  quoteRequests: z.array(quoteRequestSchema).default([]),
});

const manifestFileEntrySchema = z.object({
  path: z.string(),
  records: z.number().default(0),
  capturedAt: z.string().nullable().optional(),
  live: z.boolean().nullable().optional(),
  provenance: z.string().nullable().optional(),
});

const manifestSourceStatusSchema = z.object({
  source: z.string(),
  status: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
});

const manifestSchema = z.object({
  version: z.string().nullable().optional(),
  corpusVersion: z.string().nullable().optional(),
  generatedAt: z.string().nullable().optional(),
  files: z.array(manifestFileEntrySchema).default([]),
  blockedSources: z.array(z.string()).nullable().optional(),
  sourceStatus: z.array(manifestSourceStatusSchema).default([]),
});

/* -------------------------------------------------------------------------- */
/* Probe id normalisation                                                      */
/* -------------------------------------------------------------------------- */

const CANONICAL_PROBE_IDS: ReadonlySet<string> = new Set<string>(PROBE_IDS);

/**
 * The capture scripts under `seed/raw/` spell two probes differently from
 * PROBE_SET_V1. Rewriting them here — loudly, and reported through
 * `renamedProbeIds` — keeps `PROBE_IDS` the single source of truth instead of
 * letting a second vocabulary leak in through the data.
 */
const PROBE_ID_ALIASES: Readonly<Record<string, ProbeId>> = {
  "commoncrawl-referrals": "commoncrawl-referral",
  "commoncrawl-referral-mining": "commoncrawl-referral",
  "wayback-cdx": "wayback-firstseen",
  "wayback": "wayback-firstseen",
  "wikipedia-externallinks": "wikipedia-exturlusage",
  "hn-search": "hn-algolia",
  "bing-webmaster": "bing-wmt",
};

function canonicalProbeId(
  raw: string,
): { readonly id: ProbeId; readonly renamed: boolean } | null {
  if (CANONICAL_PROBE_IDS.has(raw)) {
    return { id: raw as ProbeId, renamed: false };
  }
  const alias = PROBE_ID_ALIASES[raw];
  return alias ? { id: alias, renamed: true } : null;
}

const PROBE_STATUSES: ReadonlySet<string> = new Set([
  "HIT",
  "MISS",
  "ERROR",
  "BLOCKED",
]);

/**
 * An unrecognised status is treated as ERROR, never as MISS. A MISS is a claim
 * that we looked and found nothing; we are not entitled to make it about a
 * status we cannot interpret.
 */
function canonicalStatus(raw: string): CorpusProbeRun["status"] {
  const upper = raw.toUpperCase();
  if (PROBE_STATUSES.has(upper)) {
    return upper as CorpusProbeRun["status"];
  }
  return "ERROR";
}

/* -------------------------------------------------------------------------- */
/* Mappers — explicit return types make contract conformance a compile error   */
/* -------------------------------------------------------------------------- */

function toPost(raw: z.infer<typeof postSchema>): LoadedPost {
  return {
    url: raw.url,
    title: raw.title,
    publishedAt: raw.publishedAt ?? null,
    author: opt(raw.author),
    wordCount: opt(raw.wordCount),
    excerpt: opt(raw.excerpt),
  };
}

function toSite(raw: z.infer<typeof siteFileSchema>): LoadedSite {
  return {
    slug: raw.slug,
    domain: raw.domain,
    name: raw.name,
    sizeClass: opt(raw.sizeClass),
    capturedAt: raw.capturedAt,
    discovery: {
      method: raw.discovery.method,
      sourceUrl: raw.discovery.sourceUrl,
      robotsUrl: opt(raw.discovery.robotsUrl),
      sitemapIndexUrl: opt(raw.discovery.sitemapIndexUrl),
      note: opt(raw.discovery.note),
    },
    posts: raw.posts.map(toPost),
  };
}

function toProbeFile(raw: z.infer<typeof probeFileSchema>): LoadedProbeFile {
  const probeRuns: CorpusProbeRun[] = [];
  const domainRuns: CorpusDomainProbeRun[] = [];
  const unknown: string[] = [];
  const renamed: string[] = [];

  for (const run of raw.probeRuns) {
    const canonical = canonicalProbeId(run.probe);
    if (!canonical) {
      unknown.push(run.probe);
      continue;
    }
    if (canonical.renamed) renamed.push(run.probe);

    const status = canonicalStatus(run.status);
    const postUrl = opt(run.postUrl);

    // `postUrl: null` marks a domain-wide run. It cannot become a per-post cell
    // — attributing a domain-level HN hit to all 60 posts would be a fabrication.
    if (!postUrl) {
      domainRuns.push({
        probe: canonical.id,
        target: opt(run.target) ?? raw.domain ?? raw.site,
        status,
        hits: run.hits,
        queryUrl: run.queryUrl,
        latencyMs: opt(run.latencyMs),
      });
      continue;
    }

    probeRuns.push({
      probe: canonical.id,
      postUrl,
      status,
      hits: run.hits,
      queryUrl: run.queryUrl,
      latencyMs: opt(run.latencyMs),
    });
  }

  // Fall back to the URLs that actually carry a run, so a file without an
  // explicit `postsProbed` list still reports its subset honestly.
  const probed =
    raw.postsProbed.length > 0
      ? dedupe(raw.postsProbed)
      : dedupe(probeRuns.map((run) => run.postUrl));

  return {
    site: raw.site,
    domain: opt(raw.domain),
    capturedAt: raw.capturedAt,
    probeRuns,
    domainRuns,
    postsProbed: probed,
    postsProbedCount: probed.length,
    unknownProbeIds: dedupe(unknown),
    renamedProbeIds: dedupe(renamed),
  };
}

function toPodcast(raw: z.infer<typeof podcastSchema>): LoadedPodcast {
  // Everything below `feedEnrichment` is flattened up: the frozen contract
  // declares `description` / `recentEpisodeTitles` / `ownerEmail` /
  // `guestPatternHits` at the top level, the capture script nests them.
  const enrichment = opt(raw.feedEnrichment);
  const parsed = enrichment?.status === "OK" ? enrichment : undefined;
  return {
    collectionName: raw.collectionName,
    artistName: opt(raw.artistName),
    feedUrl: opt(raw.feedUrl),
    genres: opt(raw.genres),
    trackCount: opt(raw.trackCount),
    releaseDate: opt(raw.releaseDate),
    artworkUrl600: opt(raw.artworkUrl600),
    collectionViewUrl: opt(raw.collectionViewUrl),
    description: opt(parsed?.description),
    recentEpisodeTitles: opt(parsed?.recentEpisodeTitles),
    ownerEmail: opt(parsed?.ownerEmail),
    guestPatternHits: opt(parsed?.guestPattern?.matchCount),
    guestPatternSampleSize: opt(parsed?.guestPattern?.sampleSize),
  };
}

function toNewsletter(raw: z.infer<typeof newsletterSchema>): CorpusNewsletter {
  return {
    name: raw.name,
    url: raw.url,
    category: opt(raw.category) ?? opt(raw.topic),
    description: opt(raw.description),
    substackSubdomain: opt(raw.substackSubdomain),
  };
}

function toQuoteRequest(
  raw: z.infer<typeof quoteRequestSchema>,
  fileNote: string | undefined,
): CorpusQuoteRequest {
  return {
    id: raw.id,
    outlet: raw.outlet,
    journalistName: opt(raw.journalistName),
    query: raw.query,
    topics: raw.topics,
    deadline: opt(raw.deadline),
    requirements: opt(raw.requirements),
    difficulty: opt(raw.difficulty),
    // The contract pins this to `true`, and the capture note explains why: no
    // HARO successor exposes a public feed. Never inferred from the file.
    synthetic: true,
    note: opt(raw.note) ?? fileNote,
  };
}

function toManifest(raw: z.infer<typeof manifestSchema>): CorpusManifest {
  const declared = raw.blockedSources ?? null;
  const derived = raw.sourceStatus
    .filter((entry) => {
      const status = (entry.status ?? "").toUpperCase();
      return (
        status === "BLOCKED" || status === "DEAD" || status === "NO-SITEMAP"
      );
    })
    .map((entry) => entry.source);

  return {
    version: raw.version ?? raw.corpusVersion ?? CORPUS_VERSION,
    generatedAt: raw.generatedAt ?? new Date(0).toISOString(),
    files: raw.files.map((file) => ({
      path: file.path,
      records: file.records,
      capturedAt: opt(file.capturedAt),
      // `build_manifest.py` writes `provenance`, the contract wants `live`.
      live: file.live ?? file.provenance === "live-captured",
    })),
    blockedSources: dedupe(declared ?? derived),
  };
}

/* -------------------------------------------------------------------------- */
/* The read                                                                    */
/* -------------------------------------------------------------------------- */

interface ParseArgs<S extends z.ZodType> {
  readonly relativePath: string;
  readonly kind: CorpusFileKind;
  readonly optional: boolean;
  readonly schema: S;
}

interface ParseOutcome<T> {
  readonly value: T | null;
  readonly diagnostic: CorpusFileDiagnostic;
}

async function parseFile<S extends z.ZodType>(
  args: ParseArgs<S>,
  countRecords: (value: z.infer<S>) => number,
  captureOf: (value: z.infer<S>) => string | null,
): Promise<ParseOutcome<z.infer<S>>> {
  const base = {
    path: args.relativePath,
    kind: args.kind,
    optional: args.optional,
  } as const;

  const outcome = await readJson(args.relativePath);
  if (!outcome.ok) {
    return {
      value: null,
      diagnostic: {
        ...base,
        status: outcome.status,
        records: 0,
        capturedAt: null,
        bytes: null,
        error: outcome.error,
      },
    };
  }

  const parsed = args.schema.safeParse(outcome.value);
  if (!parsed.success) {
    return {
      value: null,
      diagnostic: {
        ...base,
        status: "invalid",
        records: 0,
        capturedAt: null,
        bytes: outcome.bytes,
        error: parsed.error.issues
          .slice(0, 5)
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; "),
      },
    };
  }

  return {
    value: parsed.data,
    diagnostic: {
      ...base,
      status: "loaded",
      records: countRecords(parsed.data),
      capturedAt: captureOf(parsed.data),
      bytes: outcome.bytes,
    },
  };
}

const EMPTY_PODCASTS: CorpusPodcastFile = {
  capturedAt: null,
  synthetic: false,
  podcasts: [],
  enrichmentFailures: [],
  enrichmentAttempted: 0,
};

const EMPTY_NEWSLETTERS: CorpusNewsletterFile = {
  capturedAt: null,
  synthetic: false,
  newsletters: [],
  sourceUrls: [],
};

const EMPTY_QUOTE_REQUESTS: CorpusQuoteRequestFile = {
  capturedAt: null,
  synthetic: true,
  quoteRequests: [],
  blockedSources: [],
};

/**
 * Reads the whole `seed/` snapshot from disk.
 *
 * Uncached — call `loadCorpus()` from `./load.ts` in app code. Every collection
 * degrades to empty rather than throwing, and every degradation is recorded in
 * `files` so the ops panel can show it.
 */
export async function readCorpus(): Promise<CorpusSnapshot> {
  const diagnostics: CorpusFileDiagnostic[] = [];

  const manifest = await parseFile(
    {
      relativePath: "manifest.json",
      kind: "manifest",
      optional: true,
      schema: manifestSchema,
    },
    (value) => value.files.length,
    (value) => value.generatedAt ?? null,
  );
  diagnostics.push(manifest.diagnostic);

  const sitePaths = await listJson("sites");
  const sites: LoadedSite[] = [];
  for (const relativePath of sitePaths) {
    const result = await parseFile(
      { relativePath, kind: "site", optional: false, schema: siteFileSchema },
      (value) => value.posts.length,
      (value) => value.capturedAt,
    );
    diagnostics.push(result.diagnostic);
    if (result.value) sites.push(toSite(result.value));
  }
  if (sitePaths.length === 0) {
    diagnostics.push({
      path: "sites/",
      kind: "site",
      status: "missing",
      records: 0,
      capturedAt: null,
      optional: false,
      bytes: null,
      error: "No site inventories found in seed/sites/.",
    });
  }

  const probePaths = await listJson("probes");
  const probeFiles: LoadedProbeFile[] = [];
  for (const relativePath of probePaths) {
    const result = await parseFile(
      { relativePath, kind: "probes", optional: true, schema: probeFileSchema },
      (value) => value.probeRuns.length,
      (value) => value.capturedAt,
    );
    diagnostics.push(result.diagnostic);
    if (result.value) probeFiles.push(toProbeFile(result.value));
  }
  if (probePaths.length === 0) {
    diagnostics.push({
      path: "probes/",
      kind: "probes",
      status: "missing",
      records: 0,
      capturedAt: null,
      optional: true,
      bytes: null,
      error:
        "No probe results in seed/probes/. Every post will read INCOMPLETE — " +
        "absence of evidence has not been established. Run seed/raw/probes.py.",
    });
  }

  const podcastResult = await parseFile(
    {
      relativePath: "opportunities/podcasts.json",
      kind: "podcasts",
      optional: true,
      schema: podcastFileSchema,
    },
    (value) => value.podcasts.length,
    (value) => value.capturedAt ?? null,
  );
  diagnostics.push(podcastResult.diagnostic);

  const newsletterResult = await parseFile(
    {
      relativePath: "opportunities/newsletters.json",
      kind: "newsletters",
      optional: true,
      schema: newsletterFileSchema,
    },
    (value) => value.newsletters.length,
    (value) => value.capturedAt ?? null,
  );
  diagnostics.push(newsletterResult.diagnostic);

  const quoteResult = await parseFile(
    {
      relativePath: "opportunities/quote-requests.json",
      kind: "quote-requests",
      optional: true,
      schema: quoteRequestFileSchema,
    },
    (value) => value.quoteRequests.length,
    (value) => value.capturedAt ?? null,
  );
  diagnostics.push(quoteResult.diagnostic);

  const podcastRaw = podcastResult.value;
  const podcasts: CorpusPodcastFile = podcastRaw
    ? {
        capturedAt: podcastRaw.capturedAt ?? null,
        source: opt(podcastRaw.source),
        synthetic: podcastRaw.synthetic,
        podcasts: podcastRaw.podcasts.map(toPodcast),
        enrichmentFailures: podcastRaw.podcasts
          .filter((show) => {
            const status = show.feedEnrichment?.status;
            return typeof status === "string" && status !== "OK";
          })
          .map((show) => show.feedUrl ?? show.collectionName),
        enrichmentAttempted: podcastRaw.podcasts.filter(
          (show) => show.feedEnrichment != null,
        ).length,
      }
    : EMPTY_PODCASTS;

  const newsletterRaw = newsletterResult.value;
  const newsletters: CorpusNewsletterFile = newsletterRaw
    ? {
        capturedAt: newsletterRaw.capturedAt ?? null,
        synthetic: newsletterRaw.synthetic,
        newsletters: newsletterRaw.newsletters.map(toNewsletter),
        sourceUrls: newsletterRaw.sources
          .map((source) => source.rawUrl ?? source.repo)
          .filter((url): url is string => typeof url === "string"),
      }
    : EMPTY_NEWSLETTERS;

  const quoteRaw = quoteResult.value;
  const quoteRequests: CorpusQuoteRequestFile = quoteRaw
    ? {
        capturedAt: quoteRaw.capturedAt ?? null,
        synthetic: true,
        note: opt(quoteRaw.note),
        quoteRequests: quoteRaw.quoteRequests.map((entry) =>
          toQuoteRequest(entry, opt(quoteRaw.note)),
        ),
        blockedSources: quoteRaw.liveCaptureAttempted.map((attempt) => ({
          source: attempt.source,
          reason: opt(attempt.reason) ?? opt(attempt.result) ?? "not captured",
          url: opt(attempt.url),
        })),
      }
    : EMPTY_QUOTE_REQUESTS;

  return {
    version: manifest.value?.version ?? CORPUS_VERSION,
    rootDir: corpusRootDir(),
    manifest: manifest.value ? toManifest(manifest.value) : null,
    sites,
    probeFiles,
    podcasts,
    newsletters,
    quoteRequests,
    files: diagnostics,
  };
}

/* -------------------------------------------------------------------------- */
/* Cross-request memo                                                          */
/* -------------------------------------------------------------------------- */

let snapshotPromise: Promise<CorpusSnapshot> | null = null;

/**
 * `readCorpus()` memoised for the life of the process.
 *
 * Lives here rather than in `./load.ts` so that `./derive.ts` can use it without
 * importing a `server-only` module — `derive.ts` is also loaded by `seed-db.ts`
 * under `tsx`. `load.ts` layers React `cache()` on top of this for per-render
 * deduplication.
 *
 * The snapshot is immutable and contains no tenant-specific data, so sharing it
 * across requests on a warm Lambda is safe. A rejection clears the memo so the
 * next call retries instead of serving a permanently poisoned promise.
 */
export function readCorpusCached(): Promise<CorpusSnapshot> {
  if (!snapshotPromise) {
    snapshotPromise = readCorpus().catch((error: unknown) => {
      snapshotPromise = null;
      throw error;
    });
  }
  return snapshotPromise;
}

/**
 * Drops the memo. Only useful in a long-running dev process after the seed files
 * change on disk; production never needs it.
 */
export function invalidateCorpusCache(): void {
  snapshotPromise = null;
}
