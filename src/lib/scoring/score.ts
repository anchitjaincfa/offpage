/**
 * Audit-level and post-level scores. Every function here is pure: no DB, no fetch, no
 * `Date.now()`. `now` is always a parameter so a score computed today can be recomputed
 * identically in a year, and so the eval harness and tests are deterministic.
 *
 * Two honesty rules shape the arithmetic:
 *
 *  1. INCOMPLETE posts are excluded from the invisibility denominator. Counting "we
 *     could not look" as "nothing was found" is the single easiest way for an audit tool
 *     to inflate its own headline number, and it is forbidden here.
 *  2. Nothing is invented from nothing. If the workspace supplied no cost per post,
 *     `invisibleSpendCents` returns null rather than a plausible-looking estimate. If no
 *     post has a determinate verdict, `invisibilityScore` returns a null score rather
 *     than 0%, which would read as "nothing is invisible".
 */

import {
  SCORING_POLICY_VERSION,
  type GraveyardBucket,
  type Verdict,
} from "@/contracts/audit";
import { getProbe, type ProbeId } from "@/contracts/probes";

export { SCORING_POLICY_VERSION };

const MS_PER_DAY = 86_400_000;

/* -------------------------------------------------------------------------- */
/* Shared post shape                                                           */
/* -------------------------------------------------------------------------- */

/** The minimum a post must expose to be triaged. Mirrors `CorpusPost` plus the URL. */
export interface ScorablePost {
  readonly url: string;
  readonly title: string;
  readonly excerpt: string | null;
  /** Null is common (RSS-only sites). Null means UNKNOWN depth, never zero depth. */
  readonly wordCount: number | null;
  readonly publishedAt: string | null;
}

function ageInDays(publishedAt: string | null, now: Date): number | null {
  if (publishedAt === null) return null;
  const ms = Date.parse(publishedAt);
  if (!Number.isFinite(ms)) return null;
  return (now.getTime() - ms) / MS_PER_DAY;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function toScore(value: number): number {
  return Math.round(clamp(value, 0, 100));
}

/* -------------------------------------------------------------------------- */
/* Audit-level: invisibility, evidence confidence, spend                       */
/* -------------------------------------------------------------------------- */

export interface VerdictCounts {
  readonly observed: number;
  readonly weak: number;
  readonly noEvidenceFound: number;
  readonly incomplete: number;
  readonly total: number;
}

export function tallyVerdicts(verdicts: readonly Verdict[]): VerdictCounts {
  let observed = 0;
  let weak = 0;
  let noEvidenceFound = 0;
  let incomplete = 0;
  for (const verdict of verdicts) {
    if (verdict === "OBSERVED") observed += 1;
    else if (verdict === "WEAK") weak += 1;
    else if (verdict === "NO_EVIDENCE_FOUND") noEvidenceFound += 1;
    else incomplete += 1;
  }
  return { observed, weak, noEvidenceFound, incomplete, total: verdicts.length };
}

export interface InvisibilityScore {
  /**
   * 0-100, or null when no post reached a determinate verdict. Null is not zero: it
   * means the audit could not establish anything, and the UI must say so.
   */
  readonly score: number | null;
  /** OBSERVED + WEAK + NO_EVIDENCE_FOUND. The only honest denominator. */
  readonly determinate: number;
  /** INCOMPLETE posts, excluded above and surfaced so the exclusion is visible. */
  readonly excludedIncomplete: number;
}

/**
 * Share of determinate posts for which every completed verdict-bearing probe came back
 * empty.
 *
 * WEAK posts count as visible (something was found), not invisible. That is deliberate:
 * a weak signal is still a signal, and inflating the headline with them would be the
 * same lie in a different place.
 */
export function invisibilityScore(counts: VerdictCounts): InvisibilityScore {
  const determinate = counts.observed + counts.weak + counts.noEvidenceFound;
  return {
    score: determinate === 0 ? null : toScore((counts.noEvidenceFound / determinate) * 100),
    determinate,
    excludedIncomplete: counts.incomplete,
  };
}

export interface EvidenceConfidenceInput {
  /** One entry per audited post: how many verdict-bearing probes actually completed. */
  readonly perPostVerdictBearingCompleted: readonly number[];
  /**
   * How many verdict-bearing probes the audit MEANT to run against each post. Derive it
   * with `intendedVerdictBearingCount()` so the zero-key deployment (no Bing credential)
   * is not scored against a probe it never intended to run.
   */
  readonly intendedPerPost: number;
}

/**
 * 0-100: the fraction of the intended verdict-bearing probe matrix that completed.
 *
 * This is a coverage number, not a correctness number. 100 means every probe we meant to
 * run answered; it does not mean we searched the whole internet, and the UI copy must
 * never imply that it does.
 */
export function evidenceConfidence(input: EvidenceConfidenceInput): number {
  const posts = input.perPostVerdictBearingCompleted.length;
  if (posts === 0 || input.intendedPerPost <= 0) return 0;
  const cellsIntended = posts * input.intendedPerPost;
  let cellsCompleted = 0;
  for (const completed of input.perPostVerdictBearingCompleted) {
    // A post cannot complete more probes than were intended for it; clamping keeps a
    // mis-recorded extra result from pushing confidence above 100%.
    cellsCompleted += clamp(completed, 0, input.intendedPerPost);
  }
  return toScore((cellsCompleted / cellsIntended) * 100);
}

/** How many of the intended probes can move a verdict. Never a hardcoded number. */
export function intendedVerdictBearingCount(intended: readonly ProbeId[]): number {
  return intended.map(getProbe).filter((probe) => probe.verdictBearing).length;
}

export interface InvisibleSpendInput {
  /** Buyer-supplied average production cost per post, USD cents. Null when unknown. */
  readonly costPerPostCents: number | null;
  /** Posts whose verdict is NO_EVIDENCE_FOUND. Never includes INCOMPLETE posts. */
  readonly postsWithNoEvidence: number;
}

/**
 * Production spend on posts for which no outside pickup was found.
 *
 * Returns null unless the workspace supplied a cost. There is no industry-average
 * fallback here on purpose: a made-up dollar figure is the most quotable number in the
 * whole report and the easiest one to be sued over.
 */
export function invisibleSpendCents(input: InvisibleSpendInput): number | null {
  const cost = input.costPerPostCents;
  if (cost === null || !Number.isFinite(cost) || cost <= 0) return null;
  if (input.postsWithNoEvidence <= 0) return 0;
  return Math.round(cost * input.postsWithNoEvidence);
}

/* -------------------------------------------------------------------------- */
/* Post-level text heuristics                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Phrases that mark a post as company announcement rather than something an outside
 * editor would want. Matched case-insensitively against title + excerpt.
 */
const PROMOTIONAL_MARKERS: readonly string[] = [
  "introducing",
  "announcing",
  "we're excited",
  "we are excited",
  "now available",
  "now in beta",
  "now in public beta",
  "is now ga",
  "generally available",
  "sign up",
  "book a demo",
  "request a demo",
  "join us",
  "webinar",
  "our new",
  "we've launched",
  "we have launched",
  "launching",
  "coming soon",
  "press release",
  "partnership with",
];

/**
 * Phrases a reader searches for when they are trying to decide something. Their presence
 * is the cheapest available proxy for commercial intent.
 */
const BUYER_INTENT_MARKERS: readonly string[] = [
  "best ",
  " vs ",
  " versus ",
  "alternative",
  "compared",
  "comparison",
  "pricing",
  "cheapest",
  "how to",
  "guide",
  "tutorial",
  "checklist",
  "template",
  "benchmark",
  "case study",
  "migrat", // migrating / migration
  "in-depth",
  "what is",
  "why we",
];

/** Phrases that tie a post to a moment. They decay, so they cap commercial value. */
const TIME_BOUND_MARKERS: readonly string[] = [
  "in review",
  "year in",
  "recap",
  "roundup",
  "round-up",
  "this week",
  "outage",
  "incident",
  "postmortem",
  "post-mortem",
  "changelog",
  "release notes",
  "q1 ",
  "q2 ",
  "q3 ",
  "q4 ",
];

/**
 * Words too generic to make a title specific. Everything else of length ≥ 5 counts.
 * Kept short on purpose: a long list here silently becomes an editorial policy.
 */
const GENERIC_TITLE_WORDS: ReadonlySet<string> = new Set([
  "about",
  "after",
  "again",
  "always",
  "another",
  "around",
  "because",
  "before",
  "being",
  "better",
  "between",
  "build",
  "building",
  "could",
  "every",
  "everything",
  "first",
  "from",
  "great",
  "introducing",
  "learn",
  "making",
  "might",
  "never",
  "other",
  "really",
  "should",
  "still",
  "their",
  "there",
  "these",
  "thing",
  "things",
  "think",
  "those",
  "three",
  "using",
  "welcome",
  "which",
  "while",
  "would",
  "your",
]);

function normalizeText(value: string): string {
  return ` ${value.toLowerCase().replace(/\s+/g, " ").trim()} `;
}

function countMarkers(haystack: string, markers: readonly string[]): number {
  let hits = 0;
  for (const marker of markers) {
    if (haystack.includes(marker)) hits += 1;
  }
  return hits;
}

/** A number, percentage, money amount or version — the shape of a checkable claim. */
const CONCRETE_CLAIM = /(\d+(\.\d+)?\s?(%|x\b|×))|[$€£]\s?\d|\b\d{2,}\b|\b\d+(\.\d+)+\b/;

/** `DuckDB`, `Next.js`, `GPT-5.4`, `k8s` — a named, searchable technology. */
const NAMED_TECHNOLOGY = /\b([A-Za-z]+[A-Z][A-Za-z]*|[A-Za-z]+\.[A-Za-z]{2,}|[A-Za-z]+-?\d[\w.]*)\b/;

function specificTitleWords(title: string): number {
  const words = title
    .toLowerCase()
    .split(/[^a-z0-9.+#-]+/)
    .filter((word) => word.length >= 5 && !GENERIC_TITLE_WORDS.has(word));
  return new Set(words).size;
}

/* -------------------------------------------------------------------------- */
/* Post-level: promotion readiness                                             */
/* -------------------------------------------------------------------------- */

export interface PostScoreInput {
  readonly post: ScorablePost;
  readonly now: Date;
}

export interface PromotionReadiness {
  readonly score: number;
  /** Component breakdown, persisted so the UI can explain the number rather than assert it. */
  readonly components: {
    /** 0-30 */ readonly depth: number;
    /** 0-20 */ readonly concreteClaim: number;
    /** 0-20 */ readonly recency: number;
    /** 0-20 */ readonly specificity: number;
    /** 0-10 */ readonly notPromotional: number;
  };
  /** How many promotional markers fired. Reused by the graveyard triage. */
  readonly promotionalMarkers: number;
}

/** Weights sum to 100. Each ladder is a product judgement, written down rather than tuned. */
const DEPTH_MAX = 30;
const CLAIM_MAX = 20;
const RECENCY_MAX = 20;
const SPECIFICITY_MAX = 20;
const NON_PROMOTIONAL_MAX = 10;

/**
 * Depth ladder in words. 1,800 is roughly where a post stops being a blog entry and
 * starts being something a podcast host will read before an interview; 400 is where it
 * stops being enough to pitch at all.
 */
function depthPoints(wordCount: number | null, excerpt: string | null): number {
  if (wordCount === null || !Number.isFinite(wordCount)) {
    // Unknown depth (RSS-only feeds, which is most of the kentcdodds corpus) must not be
    // scored as shallow. The excerpt is the only signal left, so award an upper-middle
    // value: enough that an unknown-length post can still reach the top bucket on the
    // strength of its other components, not so much that unknown beats measured depth.
    const excerptLength = excerpt === null ? 0 : excerpt.length;
    return excerptLength >= 200 ? 20 : 15;
  }
  if (wordCount >= 1800) return DEPTH_MAX;
  if (wordCount >= 1200) return 25;
  if (wordCount >= 800) return 18;
  if (wordCount >= 400) return 10;
  return 4;
}

/** Recency ladder in days: a quarter, a year, two years, three years. */
function recencyPoints(age: number | null): number {
  if (age === null) return 8; // unknown date: neither fresh nor provably stale
  if (age <= 90) return RECENCY_MAX;
  if (age <= 365) return 16;
  if (age <= 730) return 10;
  if (age <= 1095) return 5;
  return 0;
}

function specificityPoints(title: string): number {
  const specific = specificTitleWords(title);
  if (specific >= 4) return SPECIFICITY_MAX;
  if (specific === 3) return 15;
  if (specific === 2) return 10;
  if (specific === 1) return 5;
  return 0;
}

export function promotionReadiness(input: PostScoreInput): PromotionReadiness {
  const { post } = input;
  const title = normalizeText(post.title);
  const body = normalizeText(`${post.title} ${post.excerpt ?? ""}`);

  const markers = countMarkers(body, PROMOTIONAL_MARKERS);

  const depth = depthPoints(post.wordCount, post.excerpt);
  const concreteClaim = CONCRETE_CLAIM.test(post.title)
    ? CLAIM_MAX
    : CONCRETE_CLAIM.test(post.excerpt ?? "")
      ? CLAIM_MAX / 2
      : 0;
  const recency = recencyPoints(ageInDays(post.publishedAt, input.now));
  const specificity = specificityPoints(title);
  // Each marker costs half the available credit; two markers exhaust it.
  const notPromotional = clamp(NON_PROMOTIONAL_MAX - markers * 5, 0, NON_PROMOTIONAL_MAX);

  return {
    score: toScore(depth + concreteClaim + recency + specificity + notPromotional),
    components: { depth, concreteClaim, recency, specificity, notPromotional },
    promotionalMarkers: markers,
  };
}

/* -------------------------------------------------------------------------- */
/* Post-level: commercial value                                                */
/* -------------------------------------------------------------------------- */

export interface CommercialValue {
  readonly score: number;
  readonly components: {
    /** 0-40 */ readonly buyerIntent: number;
    /** 0-25 */ readonly evergreen: number;
    /** 0-20 */ readonly depth: number;
    /** 0-15 */ readonly namedTechnology: number;
  };
}

const INTENT_MAX = 40;
const EVERGREEN_MAX = 25;
const COMMERCIAL_DEPTH_MAX = 20;
const NAMED_TECH_MAX = 15;

/**
 * A blunt 0-100 proxy for "would a link here be worth money". It reads intent phrasing,
 * time-boundedness, depth and whether the post names a searchable technology. It has no
 * access to search volume or revenue, and the UI must present it as a heuristic.
 */
export function commercialValue(input: PostScoreInput): CommercialValue {
  const { post } = input;
  const haystack = normalizeText(`${post.title} ${post.excerpt ?? ""}`);

  // Two distinct intent phrases saturate the component; a third adds nothing, because
  // keyword stuffing is not extra intent.
  const intentHits = countMarkers(haystack, BUYER_INTENT_MARKERS);
  const buyerIntent = clamp(intentHits * 20, 0, INTENT_MAX);

  // Each time-bound marker burns half the evergreen credit.
  const timeBound = countMarkers(haystack, TIME_BOUND_MARKERS);
  const yearStamped = /\b(19|20)\d{2}\b/.test(post.title) ? 1 : 0;
  const evergreen = clamp(
    EVERGREEN_MAX - (timeBound + yearStamped) * 12,
    0,
    EVERGREEN_MAX,
  );

  const depth = (depthPoints(post.wordCount, post.excerpt) / DEPTH_MAX) * COMMERCIAL_DEPTH_MAX;
  const namedTechnology = NAMED_TECHNOLOGY.test(post.title) ? NAMED_TECH_MAX : 4;

  return {
    score: toScore(buyerIntent + evergreen + depth + namedTechnology),
    components: {
      buyerIntent,
      evergreen,
      depth: Math.round(depth),
      namedTechnology,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Post-level: graveyard triage                                                */
/* -------------------------------------------------------------------------- */

export interface GraveyardInput extends PostScoreInput {
  readonly readiness: PromotionReadiness;
  readonly commercial: CommercialValue;
}

/** Three years. Past this a post is stale unless it still carries commercial value. */
const OUTDATED_AGE_DAYS = 1095;
const OUTDATED_RESCUE_COMMERCIAL = 55;

/**
 * Thresholds calibrated against the three shipped corpora rather than guessed.
 *
 * At the first draft's `readiness ≥ 60`, 93% of the PostHog corpus and 90% of the
 * Cloudflare corpus landed in `worth_rescuing` — a triage that says "everything is worth
 * rescuing" is not a triage. Requiring readiness ≥ 70 AND commercial value ≥ 45 (it has
 * to be both pitchable and worth a link) gives 42/18 and 35/10/5 splits, and leaves the
 * kentcdodds corpus — older, shorter, more personal — spread across four buckets.
 */
const WORTH_RESCUING_MIN = 70;
const WORTH_RESCUING_MIN_COMMERCIAL = 45;
const NEEDS_ANGLE_MIN = 45;

export interface GraveyardTriage {
  readonly bucket: GraveyardBucket;
  readonly reason: string;
}

/**
 * Triage is about PITCHABILITY only. It deliberately ignores the verdict: whether anyone
 * linked to a post is a separate axis, shown separately, and mixing the two would let a
 * good post be buried because a probe happened to error.
 *
 * Order matters. Promotional content is unpitchable at any age; age only matters for
 * content that was pitchable in the first place.
 */
export function graveyardBucket(input: GraveyardInput): GraveyardTriage {
  const readiness = input.readiness.score;
  const markers = input.readiness.promotionalMarkers;
  const age = ageInDays(input.post.publishedAt, input.now);

  if (markers >= 2 || (markers >= 1 && readiness < 45)) {
    return {
      bucket: "too_promotional",
      reason: "Reads as a company announcement; outside editors do not link to these.",
    };
  }

  if (
    age !== null &&
    age > OUTDATED_AGE_DAYS &&
    input.commercial.score < OUTDATED_RESCUE_COMMERCIAL
  ) {
    return {
      bucket: "outdated",
      reason: `Published ${Math.round(age / 365)} years ago with no lasting search intent.`,
    };
  }

  if (
    readiness >= WORTH_RESCUING_MIN &&
    input.commercial.score >= WORTH_RESCUING_MIN_COMMERCIAL
  ) {
    return {
      bucket: "worth_rescuing",
      reason: "Specific, deep enough and recent enough to pitch as it stands.",
    };
  }

  if (readiness >= NEEDS_ANGLE_MIN) {
    return {
      bucket: "needs_stronger_angle",
      reason:
        input.commercial.score < WORTH_RESCUING_MIN_COMMERCIAL
          ? "Well made, but tied to a moment rather than to something people keep looking for."
          : "Pitchable, but the title carries no concrete claim a host can react to.",
    };
  }

  return {
    bucket: "not_pitchable",
    reason: "Too thin or too generic to interest an outside editor.",
  };
}

/* -------------------------------------------------------------------------- */
/* Post-level: pitchable insight                                               */
/* -------------------------------------------------------------------------- */

/** Hard cap so the sentence fits one line of a pitch. */
const INSIGHT_MAX_CHARS = 220;
const INSIGHT_MIN_WORDS = 6;

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

function truncate(sentence: string): string {
  if (sentence.length <= INSIGHT_MAX_CHARS) return sentence;
  const cut = sentence.slice(0, INSIGHT_MAX_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * The one sentence a pitch can be built on, EXTRACTED — never generated.
 *
 * Preference order: a sentence from the excerpt carrying a concrete number, then the
 * first substantial sentence of the excerpt, then the title if the title itself carries a
 * number. Otherwise null: an empty slot is honest, an invented sentence is not, and this
 * function must stay LLM-free so the same post always yields the same insight.
 */
export function pitchableInsight(post: ScorablePost): string | null {
  const sentences = splitSentences(post.excerpt ?? "");

  for (const sentence of sentences) {
    if (
      CONCRETE_CLAIM.test(sentence) &&
      sentence.split(" ").length >= INSIGHT_MIN_WORDS
    ) {
      return truncate(sentence);
    }
  }

  for (const sentence of sentences) {
    if (sentence.split(" ").length >= INSIGHT_MIN_WORDS) return truncate(sentence);
  }

  const title = post.title.trim();
  if (CONCRETE_CLAIM.test(title) && title.split(" ").length >= 4) return truncate(title);

  return null;
}

/* -------------------------------------------------------------------------- */
/* Convenience: everything a post row needs, in one pure call                  */
/* -------------------------------------------------------------------------- */

export interface PostTriage {
  readonly promotionReadiness: number;
  readonly commercialValue: number;
  readonly graveyardBucket: GraveyardBucket;
  readonly graveyardReason: string;
  readonly pitchableInsight: string | null;
  readonly readiness: PromotionReadiness;
  readonly commercial: CommercialValue;
}

export function triagePost(input: PostScoreInput): PostTriage {
  const readiness = promotionReadiness(input);
  const commercial = commercialValue(input);
  const triage = graveyardBucket({ ...input, readiness, commercial });
  return {
    promotionReadiness: readiness.score,
    commercialValue: commercial.score,
    graveyardBucket: triage.bucket,
    graveyardReason: triage.reason,
    pitchableInsight: pitchableInsight(input.post),
    readiness,
    commercial,
  };
}
