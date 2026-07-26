/**
 * PROBE_SET_V1 — the single source of truth for which probes exist.
 *
 * The red-team review caught the probe set forking between the UI and the schema
 * within hours of the first commit. Nothing may redefine this list: not the schema,
 * not a worker, not a fixture, not a component. Import it.
 *
 * The `verdictBearing` flag is the load-bearing field. Wayback tells you when a page
 * was archived, which says exactly nothing about whether anyone linked to it — so it
 * can enrich a report but must never move a verdict, and must never appear in the
 * denominator of an evidence receipt.
 */

export const PROBE_IDS = [
  "commoncrawl-referral",
  "wikipedia-exturlusage",
  "hn-algolia",
  "github-issues",
  "wayback-firstseen",
  "bing-wmt",
] as const;

export type ProbeId = (typeof PROBE_IDS)[number];

export interface ProbeDescriptor {
  readonly id: ProbeId;
  readonly displayName: string;
  /** Shown in the UI so a buyer knows exactly what was checked. */
  readonly description: string;
  /** What a hit does and does not prove. Shown in Evidence & Limitations. */
  readonly limitation: string;
  readonly verdictBearing: boolean;
  /** Only `high` probes can produce OBSERVED; `low` probes cap at WEAK. */
  readonly confidenceTier: "high" | "low";
  /** Requires a credential; unavailable in the zero-key deployment. */
  readonly requiresCredential: boolean;
  readonly sourceHomepage: string;
}

export const PROBE_SET_V1: readonly ProbeDescriptor[] = [
  {
    id: "commoncrawl-referral",
    displayName: "Common Crawl referral mining",
    description:
      "Searches Common Crawl's index for captures of your post carrying referral parameters, revealing which newsletters and blogs actually drove traffic to it.",
    limitation:
      "Only fires when a referrer appends a ref/utm parameter. Absence is weak evidence; presence is strong.",
    verdictBearing: true,
    confidenceTier: "high",
    requiresCredential: false,
    sourceHomepage: "https://commoncrawl.org",
  },
  {
    id: "wikipedia-exturlusage",
    displayName: "Wikipedia external links",
    description:
      "Checks whether any Wikipedia article cites this URL, using the MediaWiki exturlusage API.",
    limitation:
      "Wikipedia citations can be added by the site owner. Owner-added links are downgraded to WEAK.",
    verdictBearing: true,
    confidenceTier: "high",
    requiresCredential: false,
    sourceHomepage: "https://en.wikipedia.org",
  },
  {
    id: "hn-algolia",
    displayName: "Hacker News",
    description:
      "Searches Hacker News for submissions and comments referencing this URL.",
    limitation:
      "A submission may be the author's own. Self-submissions are detected where possible and downgraded to WEAK.",
    verdictBearing: true,
    confidenceTier: "high",
    requiresCredential: false,
    sourceHomepage: "https://news.ycombinator.com",
  },
  {
    id: "github-issues",
    displayName: "GitHub issues & discussions",
    description:
      "Searches public GitHub issues and pull requests for references to this URL.",
    limitation:
      "Developer-audience bias, and unauthenticated search is rate limited to 10 requests/minute.",
    verdictBearing: true,
    confidenceTier: "low",
    requiresCredential: false,
    sourceHomepage: "https://github.com",
  },
  {
    id: "wayback-firstseen",
    displayName: "Wayback Machine",
    description:
      "Retrieves first-seen and last-seen archive timestamps, establishing how long the page has been live.",
    limitation:
      "CONTEXTUAL ONLY. Archival says nothing about who linked to a page, so this never affects a verdict.",
    verdictBearing: false,
    confidenceTier: "low",
    requiresCredential: false,
    sourceHomepage: "https://web.archive.org",
  },
  {
    id: "bing-wmt",
    displayName: "Bing Webmaster Tools",
    description:
      "The only free page-level backlink API. Requires you to connect your own verified Bing Webmaster account.",
    limitation:
      "Known to return empty results on verified sites, so it is never the sole basis for a verdict. Unavailable unless connected.",
    verdictBearing: true,
    confidenceTier: "high",
    requiresCredential: true,
    sourceHomepage: "https://www.bing.com/webmasters",
  },
] as const;

export const PROBE_SET_VERSION = "probe-set-v1";

const BY_ID = new Map<ProbeId, ProbeDescriptor>(
  PROBE_SET_V1.map((p) => [p.id, p]),
);

export function getProbe(id: ProbeId): ProbeDescriptor {
  const probe = BY_ID.get(id);
  if (!probe) throw new Error(`Unknown probe: ${id}`);
  return probe;
}

/** Probes that can move a verdict — the only ones that belong in a receipt denominator. */
export const VERDICT_BEARING_PROBES: readonly ProbeDescriptor[] =
  PROBE_SET_V1.filter((p) => p.verdictBearing);

/** Context-only probes, reported separately so the denominator stays honest. */
export const CONTEXTUAL_PROBES: readonly ProbeDescriptor[] = PROBE_SET_V1.filter(
  (p) => !p.verdictBearing,
);

/** Probes available with no credentials configured — the default deployment. */
export const ZERO_KEY_PROBES: readonly ProbeDescriptor[] = PROBE_SET_V1.filter(
  (p) => !p.requiresCredential,
);

/**
 * The evidence receipt string shown next to every post.
 *
 * Deliberately never renders as "0 hits / 6 probes": six was the total probe count,
 * but only the verdict-bearing ones can justify a verdict, and quoting the larger
 * number overstates how hard we looked.
 */
export function formatReceipt(args: {
  hits: number;
  verdictBearingCompleted: number;
  contextualCompleted: number;
}): string {
  const base = `${args.hits} ${args.hits === 1 ? "hit" : "hits"} / ${
    args.verdictBearingCompleted
  } verdict-bearing ${args.verdictBearingCompleted === 1 ? "probe" : "probes"}`;
  return args.contextualCompleted > 0
    ? `${base} (+${args.contextualCompleted} contextual)`
    : base;
}
