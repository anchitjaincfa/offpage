/**
 * View models for the Offpage app shell.
 *
 * ── Ownership boundary ────────────────────────────────────────────────────────
 * Corpus loading and derivation live in `src/server/corpus/*`, owned by another
 * workstream. This module is the ONLY place the UI touches it. Everything below
 * is either (a) a re-shape of what `@/server/corpus/derive` returns, or (b) a
 * pure presentation decision (ranking, receipt strings, cost arithmetic) that
 * has no business living in the data layer.
 *
 * ── The interface this file expects from `@/server/corpus/derive` ─────────────
 *   getSites():                    Promise<readonly DerivedSiteSummary[]>
 *   getAuditForSite(slug: string): Promise<DerivedAudit | null>
 *   getPostsWithVerdicts(slug):    Promise<readonly DerivedPostVerdict[]>
 *   getMatchesForPost(postUrl):    Promise<readonly DerivedMatch[]>
 *   getOpportunities():            Promise<readonly DerivedOpportunity[]>
 *   corpusHealth():                Promise<DerivedCorpusHealth>
 *
 * All six return plain, JSON-serializable data — dates are ISO 8601 strings, not
 * `Date` objects — because these values cross the server/client boundary as props.
 * The shapes are named and exported below so the two workstreams typecheck against
 * one declaration rather than two copies of it.
 *
 * TODO(integration): `getOpportunities()` is NOT one of the five exports the corpus
 * workstream committed to (`getSites`, `getAuditForSite`, `getPostsWithVerdicts`,
 * `getMatchesForPost`, `corpusHealth`). The Opportunities screen needs the whole
 * catalog, not just the matched slice, so `src/server/corpus/derive.ts` must add
 * `getOpportunities(): Promise<readonly DerivedOpportunity[]>` returning every
 * catalog record across podcasts, newsletters and quote requests.
 *
 * TODO(integration): `getMatchesForPost` is keyed by the post's absolute URL, not by
 * a `postId` UUID — the corpus has no database ids. If derive keys it differently,
 * change it there rather than threading ids through the UI.
 *
 * This module is server-only. Client components may `import type` from it (types
 * are erased at build time) but must never import a value.
 */

import {
  SCORING_POLICY_VERSION,
  type AuditState,
  type ChangepointResult,
  type GraveyardBucket,
  type Verdict,
} from "@/contracts/audit";
import {
  CONTEXTUAL_PROBES,
  VERDICT_BEARING_PROBES,
  formatReceipt,
  type ProbeId,
} from "@/contracts/probes";
import type { OpportunityKind } from "@/db/schema/growth";

import {
  MIN_MATCH_SCORE,
  OPPORTUNITIES_PER_POST,
  isUnverified,
  type ContactSourceKind,
} from "./labels";

import {
  corpusHealth,
  getAuditForSite,
  getMatchesForPost,
  getOpportunities,
  getPostsWithVerdicts,
  getSites,
} from "@/server/corpus/derive";

/* ========================================================================== */
/* The shapes we expect back from the derivation layer                        */
/* ========================================================================== */

export interface DerivedSiteSummary {
  readonly slug: string;
  readonly domain: string;
  readonly name: string;
  /** When the crawl + probe snapshot was captured. Rendered in the shell banner. */
  readonly capturedAt: string;
  readonly postCount: number;
}

export interface DerivedAuditScores {
  readonly postsTotal: number;
  readonly postsObserved: number;
  readonly postsWeak: number;
  readonly postsNoEvidence: number;
  readonly postsIncomplete: number;
  /** 0–100 share of posts with no observed external distribution. */
  readonly invisibilityScore: number;
  /** 0–100 — how much of the intended probe matrix actually completed. */
  readonly evidenceConfidence: number;
}

/**
 * One monthly publishing bucket. `monthStart` is the first day of the month, UTC.
 *
 * TODO(integration): `DerivedAudit.cadence` must be a dense, ascending series with
 * a zero-post entry for months that had none — a sparse series draws a bar chart
 * that silently compresses a publishing gap into a narrow gutter.
 */
export interface DerivedCadenceBucket {
  readonly monthStart: string;
  readonly posts: number;
}

/**
 * Roll-up of one probe across the whole audit — drives the Overview probe table.
 *
 * TODO(integration): `DerivedAudit.probeCoverage` has no counterpart in
 * `contracts/fixtures.ts`; derive must aggregate it from `CorpusProbeRun.status`
 * (HIT → hits, MISS → completed-and-empty, ERROR → errors, BLOCKED → unsupported)
 * and emit one row per probe in `PROBE_SET_V1`, including probes that never ran.
 */
export interface DerivedProbeCoverage {
  readonly probeId: ProbeId;
  readonly attempted: number;
  readonly completed: number;
  readonly hits: number;
  readonly errors: number;
  readonly unsupported: number;
}

export interface DerivedAudit {
  readonly siteSlug: string;
  readonly domain: string;
  readonly siteName: string;
  readonly capturedAt: string;
  readonly discovery: {
    readonly method: string;
    readonly sourceUrl: string;
    readonly robotsUrl?: string | null;
  };
  readonly state: AuditState;
  readonly probeSetVersion: string;
  readonly scoringPolicyVersion: string;
  /**
   * Buyer-confirmed AI rollout date. Structurally separate from `changepoint`
   * and never inferred from it. `null` until the buyer supplies one.
   *
   * TODO(integration): this MUST stay `null` for the captured corpus. Deriving it
   * from `changepoint.date` would collapse the two facts the product promises to
   * keep apart, and the Overview renders it as a distinct annotation and tile.
   */
  readonly aiRolloutDate: string | null;
  readonly scores: DerivedAuditScores;
  readonly changepoint: ChangepointResult;
  readonly cadence: readonly DerivedCadenceBucket[];
  readonly probeCoverage: readonly DerivedProbeCoverage[];
  readonly warnings: readonly string[];
}

/**
 * The four states a single `post × probe` cell can be in. `miss` means we looked.
 *
 * TODO(integration): `CorpusProbeRun.status` is `HIT | MISS | ERROR | BLOCKED`.
 * Derive lowercases it and maps BLOCKED → `unsupported`. `error` and `unsupported`
 * must never be folded into `miss`: the Evidence Map gives them separate visual
 * treatments precisely because they are separate claims.
 */
export type ProbeCellStatus = "hit" | "miss" | "error" | "unsupported";

export interface DerivedProbeCell {
  readonly probeId: ProbeId;
  readonly status: ProbeCellStatus;
  readonly hitCount: number;
  /** The exact URL queried. Rendered as the clickable evidence receipt. */
  readonly queryUrl: string | null;
  readonly observedAt: string | null;
  /** Error code, rate-limit reason, or "credential not connected". */
  readonly note: string | null;
}

/**
 * TODO(integration): `DerivedPostVerdict.pitchAngles` has no column in
 * `audit_post_verdicts` — only `pitchable_insight` does. Derive is expected to emit
 * up to three angles per post; the screen renders whatever it gets, and degrades to
 * an explicit "no angle was generated" panel on an empty array rather than inventing
 * one. Return `[]` rather than filler if the generator has not landed yet.
 */
export interface DerivedPitchAngle {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  /** The concrete facts this angle stands on. Never empty in a shippable angle. */
  readonly groundedIn: readonly string[];
}

export interface DerivedPostVerdict {
  readonly postUrl: string;
  readonly title: string;
  readonly publishedAt: string | null;
  readonly wordCount: number | null;
  readonly excerpt: string | null;
  readonly verdict: Verdict;
  readonly hitCount: number;
  /**
   * Denominators for the receipt. Contextual probes are counted separately.
   *
   * TODO(integration): `audit_post_verdicts` carries a single `probes_completed`.
   * That is not enough — `formatReceipt` needs the verdict-bearing count and the
   * contextual count as two numbers, or the receipt regresses to the "/6 probes"
   * phrasing `contracts/probes.ts` exists to prevent. Split it in derive.
   */
  readonly verdictBearingCompleted: number;
  readonly contextualCompleted: number;
  readonly promotionReadiness: number | null;
  readonly commercialValue: number | null;
  readonly graveyardBucket: GraveyardBucket | null;
  readonly pitchableInsight: string | null;
  readonly pitchAngles: readonly DerivedPitchAngle[];
  /**
   * TODO(integration): a precomputed count, so the ranked list can show a match
   * count for all ~47 posts without the UI calling `getMatchesForPost` 47 times.
   * The Recovery screen only fetches full match lists for the top 12.
   */
  readonly matchCount: number;
  readonly cells: readonly DerivedProbeCell[];
}

export type { ContactSourceKind };

export interface DerivedOpportunity {
  readonly id: string;
  readonly kind: OpportunityKind;
  readonly name: string;
  readonly publisher: string | null;
  readonly homepageUrl: string | null;
  readonly description: string | null;
  readonly topics: readonly string[];
  readonly categories: readonly string[];
  /** Recent episode / issue titles. The matcher's most heavily weighted field. */
  readonly recentTitles: readonly string[];
  readonly audienceEstimate: number | null;
  readonly authorityScore: number | null;
  readonly guestLikelihood: number | null;
  readonly difficultyTier: "accessible" | "moderate" | "competitive" | "elite" | null;
  readonly lastPublishedAt: string | null;
  readonly itemCount: number | null;
  readonly contactEmail: string | null;
  /**
   * Provenance is mandatory: the URL that proves where the contact was found.
   *
   * TODO(integration): the podcast seed exposes `feedEnrichment.ownerEmail` plus the
   * feed URL, which is `contactSourceKind: "feed_owner"` with the feed URL as
   * `contactSourceUrl`. Never emit a `contactEmail` without a `contactSourceUrl` —
   * both the Recovery cards and the catalog table render the pair as a unit and an
   * unprovenanced address is exactly what the guardrails forbid.
   */
  readonly contactSourceUrl: string | null;
  readonly contactSourceKind: ContactSourceKind | null;
  /**
   * Quote requests are illustrative. Labelled in the data AND in the UI.
   *
   * TODO(integration): `syntheticNote` should carry through the `note` string that
   * `seed/opportunities/quote-requests.json` already sets on every record — the UI
   * surfaces it as the tooltip on the "Illustrative" badge, so an empty note loses
   * the explanation of *why* the record is not live.
   */
  readonly isSynthetic: boolean;
  readonly syntheticNote: string | null;
  readonly source: string;
  readonly capturedAt: string | null;
}

export interface DerivedMatch {
  readonly id: string;
  readonly postUrl: string;
  /** 0–100 composite. The guardrail engine refuses to pitch below 75. */
  readonly score: number;
  readonly rationale: string;
  readonly matchedTerms: readonly string[];
  readonly opportunity: DerivedOpportunity;
}

/**
 * TODO(integration): `blockedSources` maps to `CorpusManifest.blockedSources` and is
 * rendered verbatim in the persistent snapshot banner. Return `[]` rather than
 * omitting the field — the banner names what could not be captured on purpose.
 */
export interface DerivedCorpusHealth {
  readonly version: string;
  readonly generatedAt: string;
  readonly files: readonly {
    readonly path: string;
    readonly records: number;
    readonly capturedAt?: string | null;
    readonly live: boolean;
  }[];
  readonly blockedSources: readonly string[];
}

/* ========================================================================== */
/* Presentation constants                                                     */
/* ========================================================================== */

/** How many ranked posts we pull matches for on the Recovery Plan. */
const RECOVERY_MATCH_DEPTH = 12;

// Re-exported so server components have one import site; the definitions live in
// `./labels` because client components need them too and must not reach in here.
export {
  CONTACT_SOURCE_LABELS,
  MIN_MATCH_SCORE,
  OPPORTUNITIES_PER_POST,
  OPPORTUNITY_KIND_LABELS,
  isUnverified,
} from "./labels";

/* ========================================================================== */
/* Shell                                                                      */
/* ========================================================================== */

export interface SnapshotBanner {
  readonly capturedAt: string | null;
  readonly corpusVersion: string;
  readonly generatedAt: string;
  readonly fileCount: number;
  readonly recordCount: number;
  readonly liveFileCount: number;
  readonly blockedSources: readonly string[];
}

export interface ShellData {
  readonly sites: readonly DerivedSiteSummary[];
  readonly snapshot: SnapshotBanner;
}

export async function getShellData(): Promise<ShellData> {
  const [sites, health]: [readonly DerivedSiteSummary[], DerivedCorpusHealth] =
    await Promise.all([getSites(), corpusHealth()]);

  const capturedAt = sites.reduce<string | null>(
    (latest, site) =>
      latest === null || site.capturedAt > latest ? site.capturedAt : latest,
    null,
  );

  return {
    sites,
    snapshot: {
      capturedAt,
      corpusVersion: health.version,
      generatedAt: health.generatedAt,
      fileCount: health.files.length,
      recordCount: health.files.reduce((sum, file) => sum + file.records, 0),
      liveFileCount: health.files.filter((file) => file.live).length,
      blockedSources: health.blockedSources,
    },
  };
}

/** Resolves a `?site=` query value against the corpus, never throwing on a typo. */
export function resolveSiteSlug(
  sites: readonly DerivedSiteSummary[],
  requested: string | undefined,
): string | null {
  if (requested && sites.some((site) => site.slug === requested)) return requested;
  return sites[0]?.slug ?? null;
}

/** Reads a single value out of an already-awaited Next.js `searchParams` object. */
export function readParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
): string | undefined {
  const value = params[key];
  if (Array.isArray(value)) return value[0];
  return value;
}

/* ========================================================================== */
/* Overview                                                                   */
/* ========================================================================== */

export interface CadencePoint extends DerivedCadenceBucket {
  readonly label: string;
}

export interface OverviewData {
  readonly site: DerivedSiteSummary;
  readonly audit: DerivedAudit;
  readonly postsUnverified: number;
  /** Share of audited posts whose every verdict-bearing probe completed and was empty. */
  readonly noEvidenceShare: number;
  readonly opportunitiesMatched: number;
  readonly postsWithMatches: number;
  readonly cadence: readonly CadencePoint[];
  /** X-axis categories for the two annotations. Null when the fact does not exist. */
  readonly changepointBucketLabel: string | null;
  readonly rolloutBucketLabel: string | null;
  /** The changepoint sentence, phrased for whichever gate outcome we actually got. */
  readonly changepointHeadline: string;
  readonly changepointIsDated: boolean;
  /** Verdict-bearing probes that completed at least once across the audit. */
  readonly verdictBearingProbeCount: number;
  readonly contextualProbeCount: number;
}

export async function getOverviewData(siteSlug: string): Promise<OverviewData | null> {
  const [sites, audit, posts]: [
    readonly DerivedSiteSummary[],
    DerivedAudit | null,
    readonly DerivedPostVerdict[],
  ] = await Promise.all([
    getSites(),
    getAuditForSite(siteSlug),
    getPostsWithVerdicts(siteSlug),
  ]);

  const site = sites.find((candidate) => candidate.slug === siteSlug);
  if (!audit || !site) return null;

  const { scores, changepoint } = audit;
  const postsUnverified =
    scores.postsWeak + scores.postsNoEvidence + scores.postsIncomplete;

  const cadence: readonly CadencePoint[] = audit.cadence.map((bucket) => ({
    ...bucket,
    label: monthLabel(bucket.monthStart),
  }));

  return {
    site,
    audit,
    postsUnverified,
    noEvidenceShare:
      scores.postsTotal > 0 ? (scores.postsNoEvidence / scores.postsTotal) * 100 : 0,
    opportunitiesMatched: posts.reduce((sum, post) => sum + post.matchCount, 0),
    postsWithMatches: posts.filter((post) => post.matchCount > 0).length,
    cadence,
    changepointBucketLabel: bucketLabelFor(cadence, changepoint.date),
    rolloutBucketLabel: bucketLabelFor(cadence, audit.aiRolloutDate),
    changepointHeadline: describeChangepoint(changepoint),
    changepointIsDated: changepoint.status === "detected" && changepoint.date !== null,
    verdictBearingProbeCount: VERDICT_BEARING_PROBES.length,
    contextualProbeCount: CONTEXTUAL_PROBES.length,
  };
}

/** Maps an instant onto the cadence bucket that contains it, or null if outside. */
function bucketLabelFor(
  cadence: readonly CadencePoint[],
  iso: string | null,
): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const key = `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
  return cadence.find((point) => point.monthStart.startsWith(key))?.label ?? null;
}

/**
 * The honest fallback lives here, not in a component.
 *
 * When the statistical gates fail we report the two cadence windows and the median
 * interval and say plainly that we cannot locate a changepoint. We never round a
 * failed fit into a confident date, and we never call any of this an AI rollout.
 */
export function describeChangepoint(result: ChangepointResult): string {
  if (result.status === "detected" && result.date !== null) {
    const ratio = result.ratio === null ? null : `${result.ratio.toFixed(1)}×`;
    return ratio
      ? `Publishing rate increased ${ratio} around ${isoDay(result.date)}.`
      : `A publishing-rate change was detected around ${isoDay(result.date)}.`;
  }
  const windows = `${result.cadenceLast90} posts in the last 90 days vs. ${result.cadencePrior90} in the 90 before that`;
  const interval =
    result.medianIntervalDays === null
      ? ""
      : ` Median gap between posts: ${result.medianIntervalDays.toFixed(1)} days.`;
  const reason =
    result.status === "insufficient_history"
      ? "Insufficient history to locate a changepoint."
      : "No changepoint met the statistical gates.";
  return `${reason} ${windows}.${interval}`;
}

/* ========================================================================== */
/* Recovery Plan — the centrepiece screen                                     */
/* ========================================================================== */

export interface RecoveryHeadline {
  readonly postsTotal: number;
  readonly postsUnverified: number;
  readonly invisibilityScore: number;
  readonly evidenceConfidence: number;
  /**
   * Buyer-supplied. `null` means the buyer has not entered one, and in that case
   * `invisibleSpendCents` is also null — we render a prompt, never a guess.
   */
  readonly costPerPostCents: number | null;
  readonly invisibleSpendCents: number | null;
}

export interface RecoveryPost {
  readonly postUrl: string;
  readonly title: string;
  readonly publishedAt: string | null;
  readonly verdict: Verdict;
  readonly commercialValue: number | null;
  readonly promotionReadiness: number | null;
  readonly graveyardBucket: GraveyardBucket | null;
  readonly matchCount: number;
  readonly pitchableInsight: string | null;
  readonly pitchAngles: readonly DerivedPitchAngle[];
  /** Pre-formatted by `formatReceipt` so no component can invent a denominator. */
  readonly receipt: string;
  readonly hitCount: number;
  readonly verdictBearingCompleted: number;
  readonly contextualCompleted: number;
  readonly cells: readonly DerivedProbeCell[];
  /** True when matches were fetched for this post; false further down the ranking. */
  readonly matchesLoaded: boolean;
}

export interface RecoveryOpportunityCard {
  readonly matchId: string;
  readonly score: number;
  readonly meetsGuardrail: boolean;
  readonly rationale: string;
  readonly matchedTerms: readonly string[];
  readonly opportunity: DerivedOpportunity;
}

export interface RecoveryPlanData {
  readonly site: DerivedSiteSummary;
  readonly capturedAt: string;
  readonly headline: RecoveryHeadline;
  readonly posts: readonly RecoveryPost[];
  readonly cardsByPost: Readonly<Record<string, readonly RecoveryOpportunityCard[]>>;
  readonly scoringPolicyVersion: string;
}

export interface RecoveryPlanOptions {
  readonly siteSlug: string;
  /** Whatever the buyer entered, in cents. Never defaulted to a plausible number. */
  readonly costPerPostCents: number | null;
}

export async function getRecoveryPlanData(
  options: RecoveryPlanOptions,
): Promise<RecoveryPlanData | null> {
  const { siteSlug, costPerPostCents } = options;

  const [sites, audit, posts]: [
    readonly DerivedSiteSummary[],
    DerivedAudit | null,
    readonly DerivedPostVerdict[],
  ] = await Promise.all([
    getSites(),
    getAuditForSite(siteSlug),
    getPostsWithVerdicts(siteSlug),
  ]);

  const site = sites.find((candidate) => candidate.slug === siteSlug);
  if (!audit || !site) return null;

  const ranked = [...posts].sort(rankForRescue);
  const withMatches = ranked.slice(0, RECOVERY_MATCH_DEPTH);

  const matchLists: readonly (readonly DerivedMatch[])[] = await Promise.all(
    withMatches.map((post) => getMatchesForPost(post.postUrl)),
  );

  const cardsByPost: Record<string, readonly RecoveryOpportunityCard[]> = {};
  withMatches.forEach((post, index) => {
    const matches = matchLists[index] ?? [];
    cardsByPost[post.postUrl] = [...matches]
      .sort((a, b) => b.score - a.score)
      .slice(0, OPPORTUNITIES_PER_POST)
      .map((match) => ({
        matchId: match.id,
        score: match.score,
        meetsGuardrail: match.score >= MIN_MATCH_SCORE,
        rationale: match.rationale,
        matchedTerms: match.matchedTerms,
        opportunity: match.opportunity,
      }));
  });

  const loaded = new Set(withMatches.map((post) => post.postUrl));

  const postsUnverified = ranked.filter((post) => isUnverified(post.verdict)).length;

  return {
    site,
    capturedAt: audit.capturedAt,
    headline: {
      postsTotal: audit.scores.postsTotal,
      postsUnverified,
      invisibilityScore: audit.scores.invisibilityScore,
      evidenceConfidence: audit.scores.evidenceConfidence,
      costPerPostCents,
      invisibleSpendCents:
        costPerPostCents === null ? null : costPerPostCents * postsUnverified,
    },
    posts: ranked.map((post) => ({
      postUrl: post.postUrl,
      title: post.title,
      publishedAt: post.publishedAt,
      verdict: post.verdict,
      commercialValue: post.commercialValue,
      promotionReadiness: post.promotionReadiness,
      graveyardBucket: post.graveyardBucket,
      matchCount: post.matchCount,
      pitchableInsight: post.pitchableInsight,
      pitchAngles: post.pitchAngles,
      receipt: formatReceipt({
        hits: post.hitCount,
        verdictBearingCompleted: post.verdictBearingCompleted,
        contextualCompleted: post.contextualCompleted,
      }),
      hitCount: post.hitCount,
      verdictBearingCompleted: post.verdictBearingCompleted,
      contextualCompleted: post.contextualCompleted,
      cells: post.cells,
      matchesLoaded: loaded.has(post.postUrl),
    })),
    cardsByPost,
    scoringPolicyVersion: audit.scoringPolicyVersion || SCORING_POLICY_VERSION,
  };
}

/**
 * Rescue ranking: unverified posts first (a post that already earned pickup does
 * not need rescuing), then promotion-readiness, then commercial value, then recency.
 */
function rankForRescue(a: DerivedPostVerdict, b: DerivedPostVerdict): number {
  const unverified = Number(isUnverified(b.verdict)) - Number(isUnverified(a.verdict));
  if (unverified !== 0) return unverified;

  const readiness = (b.promotionReadiness ?? -1) - (a.promotionReadiness ?? -1);
  if (readiness !== 0) return readiness;

  const value = (b.commercialValue ?? -1) - (a.commercialValue ?? -1);
  if (value !== 0) return value;

  return (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
}

/* ========================================================================== */
/* Evidence Map                                                               */
/* ========================================================================== */

export interface EvidenceMapData {
  readonly site: DerivedSiteSummary;
  readonly capturedAt: string;
  readonly probeSetVersion: string;
  readonly posts: readonly DerivedPostVerdict[];
  readonly coverage: readonly DerivedProbeCoverage[];
  readonly evidenceConfidence: number;
  readonly totals: Record<ProbeCellStatus, number>;
}

export async function getEvidenceMapData(
  siteSlug: string,
): Promise<EvidenceMapData | null> {
  const [sites, audit, posts]: [
    readonly DerivedSiteSummary[],
    DerivedAudit | null,
    readonly DerivedPostVerdict[],
  ] = await Promise.all([
    getSites(),
    getAuditForSite(siteSlug),
    getPostsWithVerdicts(siteSlug),
  ]);

  const site = sites.find((candidate) => candidate.slug === siteSlug);
  if (!audit || !site) return null;

  const totals: Record<ProbeCellStatus, number> = {
    hit: 0,
    miss: 0,
    error: 0,
    unsupported: 0,
  };
  for (const post of posts) {
    for (const cell of post.cells) totals[cell.status] += 1;
  }

  return {
    site,
    capturedAt: audit.capturedAt,
    probeSetVersion: audit.probeSetVersion,
    posts: [...posts].sort(
      (a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
    ),
    coverage: audit.probeCoverage,
    evidenceConfidence: audit.scores.evidenceConfidence,
    totals,
  };
}

/* ========================================================================== */
/* Opportunity catalog                                                        */
/* ========================================================================== */

export interface OpportunityCatalogData {
  readonly opportunities: readonly DerivedOpportunity[];
  readonly kinds: readonly OpportunityKind[];
  readonly syntheticCount: number;
  readonly capturedAt: string | null;
}

export async function getOpportunityCatalogData(): Promise<OpportunityCatalogData> {
  const opportunities: readonly DerivedOpportunity[] = await getOpportunities();

  const kinds = [...new Set(opportunities.map((item) => item.kind))].sort();
  const capturedAt = opportunities.reduce<string | null>((latest, item) => {
    if (!item.capturedAt) return latest;
    return latest === null || item.capturedAt > latest ? item.capturedAt : latest;
  }, null);

  return {
    opportunities,
    kinds,
    syntheticCount: opportunities.filter((item) => item.isSynthetic).length,
    capturedAt,
  };
}

/* ========================================================================== */
/* Local helpers                                                              */
/* ========================================================================== */

const MONTH_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  year: "2-digit",
});

function monthLabel(iso: string): string {
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? iso : MONTH_FORMAT.format(value);
}

const DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
  year: "numeric",
});

function isoDay(iso: string): string {
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? iso : DAY_FORMAT.format(value);
}
