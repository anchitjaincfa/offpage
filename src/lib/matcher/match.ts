/**
 * Composite post → opportunity matching.
 *
 * Base weights are fixed by product decision (docs/PLAN_v2.md) and are additive on
 * purpose — 65% lexical (BM25F, normalised 0-1), 20% taxonomy overlap, 10% guest
 * likelihood. The review's instruction was blunt: "do not multiply six uncalibrated
 * probabilities". A product of guesses collapses towards zero and hides which guess did
 * the damage; a weighted sum degrades gracefully and every component stays inspectable
 * in the output.
 *
 * WHAT CHANGED IN v2, AND WHY
 * ---------------------------
 * v1 shipped the same weights plus a fourth, 5% freshness term, and scored the sum
 * against a 75/100 floor. Measured over the shipped corpus (170 posts × 419
 * opportunities) it produced 3,323 eligible pairs whose scores ran p50 = 14, p99 = 32,
 * max = 72. NOT ONE PAIR reached 75, so `matchCount` was 0 for every post in production
 * and the fulfilment half of the product did nothing. Three structural faults, each
 * fixed here rather than papered over by moving the floor:
 *
 *  1. TAXONOMY WAS A STRUCTURAL ZERO. Measured: 3,323 of 3,323 corpus pairs scored 0.0
 *     on taxonomy, because iTunes genres collapse to generic tokens and the corpus post
 *     record carries no extracted topics at all. A component that is always zero is not
 *     a component, it is a 20-point tax on every pairing. It now returns `null` — NOT
 *     APPLICABLE — when either side offers no discriminative taxonomy token, and the
 *     composite renormalises over the weights that do apply. Absent metadata is not
 *     evidence of a bad match. (Same principle `Bm25fIndex.ceiling` already applies when
 *     it skips df = 0 terms so a document is not punished for the query's vocabulary.)
 *  2. GUEST LIKELIHOOD IS ONLY MEANINGFUL FOR A GUEST PITCH. Asking "does this outlet
 *     book guests?" about a newsletter link insert or a resource-page add is noise, and
 *     injecting the old `UNKNOWN_GUEST_LIKELIHOOD = 0.5` for the 327 of 419 catalogue
 *     entries with no guest evidence pulled every such pairing toward the middle. It is
 *     now conditional on the pitch kind the opportunity implies, and on there being
 *     evidence at all; otherwise `null`.
 *  3. FRESHNESS AT 5% COULD NOT SAY "THIS SHOW IS DEAD". Worth at most 5 points, it let
 *     a podcast last heard from in September 2024 rank #1 for a July 2026 log-monitoring
 *     post — the exact symptom reported from production. Dormancy is now a GATE (see
 *     `DORMANT_AFTER_DAYS`), not a term, which is also the rule the hand labels encode.
 *
 * Structural rules that did not change:
 *
 *  1. HARD GATE. An opportunity is not eligible at all unless at least one MEANINGFUL
 *     term from the post's title or topics matched its name, categories or recent item
 *     titles. Without it, BM25F happily returns the least-bad document in the corpus for
 *     any query, and a devotional podcast becomes a 4/100 "match" for a database post.
 *     See `GATE_FIELDS` and `GATE_MIN_QUERY_WEIGHT` for what "meaningful" means and for
 *     the measured cost of each part of the definition.
 *  2. The authority/difficulty ladder is a RE-RANK applied after relevance, never a
 *     multiplier into it. The reported score is pure relevance; `rankAdjustment` moves
 *     ordering only, by a bounded number of points, and is reported alongside.
 */

import type { PitchKind } from "@/lib/pitch/generate";

import {
  Bm25fIndex,
  buildQuery,
  surfaceForms,
  type Bm25Field,
  type Bm25fScore,
  type OpportunityDocument,
  type QueryTerm,
  tokenize,
} from "./bm25f";

/**
 * Bumped from `-v1`: the same pair scores a different number under v2, so a score
 * persisted by v1 must not be compared against a v2 threshold.
 */
export const MATCHER_VERSION = "matcher-bm25f-v2";

/**
 * The guardrail engine refuses to generate a pitch below this composite score.
 *
 * MEASURED DISTRIBUTION (v2 scoring, shipped corpus: 170 posts × 419 opportunities,
 * 2,852 pairs surviving the hard gate and the dormancy gate):
 *
 *     p50 = 16   p75 = 22   p90 = 29   p95 = 35   p99 = 50   max = 100
 *     best score per post: p10 = 17, p25 = 24, p50 = 31, p75 = 39, p90 = 48
 *
 * PRECISION IT BUYS. The 36 hand labels in `./eval-set.ts` were replayed against the
 * FULL 419-opportunity catalogue rather than the 22-item eval pool — all 22 eval
 * opportunities exist in `seed/`, and pool size changes idf, so eval-pool scores are not
 * comparable to production ones (measured: the same pair scores 41 in the pool and 24 in
 * the catalogue). Retrieved labelled pairs at production scale score:
 *
 *     positives  41, 36, 34, 24, 18
 *     negatives      33, 26, 15
 *
 *     threshold   16    19    25    27    34    35    37
 *     precision  .714  .667  .600  .750 1.000 1.000 1.000
 *     recall     1.000  .800  .600  .600  .600  .400  .200
 *
 * 35 is the lowest ROUND percentile of the corpus distribution (p95) at which measured
 * precision is 1.000, and it keeps a margin above the highest-scoring labelled negative
 * (33) rather than sitting one point above it. Recall at 35 is 0.400 and that is the
 * intended trade: this is the "do not burn an outlet" floor, not a recall target, and
 * everything above `MATCH_RELEVANCE_FLOOR` still reaches the Recovery screen flagged as
 * below-guardrail. In production it yields 149 pitchable pairs across 60 of 170 posts,
 * against 0 across 0 before.
 *
 * HONEST CAVEAT: eight retrieved labelled pairs cannot support three decimal places.
 * Raising the bar buys precision only up to 34 and then buys nothing, because the one
 * ADVERSARIAL negative in the set scores alongside the positives at every threshold in
 * the eval pool. Treat these numbers as a regression baseline, not a benchmark.
 */
export const MIN_PITCHABLE_SCORE = 35;

/**
 * Base weights. They are NOT applied as written: the composite divides by the sum of the
 * weights that actually applied to the pair, so a pairing with no taxonomy evidence and
 * no guest evidence is scored on lexical alone at full scale rather than being capped at
 * 65. See `compositeScore()`.
 */
export const COMPOSITE_WEIGHTS = {
  lexical: 0.65,
  taxonomy: 0.2,
  guest: 0.1,
} as const;

/**
 * Query-side weights. The post title is what a host will actually be pitched, so it
 * dominates; the excerpt is supporting context and is worth less per term; extracted
 * topics sit between the two.
 */
const QUERY_WEIGHTS = {
  title: 1,
  topics: 0.9,
  excerpt: 0.55,
} as const;

/**
 * Dormancy gate, in days. 548 = 18 months.
 *
 * This is the rule `./eval-set.ts` documents and applies by hand: "a show that is
 * topically perfect but has published nothing in 18 months is labelled NOT relevant,
 * because pitching it wastes the operator's one-per-outlet-per-30-days budget." Four
 * dormant-but-on-topic shows are in the eval set specifically to test it and are all
 * labelled NOT relevant; measured at `EVAL_NOW` they sit at 667, 947, 1116 and 1136 days,
 * so a 548-day gate reproduces every one of those human judgements and reaches no other
 * labelled pair by accident (the nearest surviving outlet is 452 days).
 *
 * It is a GATE and not a penalty because "dead" is not a matter of degree at this
 * timescale: nobody is pitched an outlet that has not published in a year and a half,
 * whatever else it has going for it. The 5%-weight freshness term it replaces could move
 * a composite by at most 5 points and, among outlets that pass this gate, by at most 4.4
 * — noise next to the lexical spread, which is why recency does not enter the score at
 * all any more.
 *
 * Measured cost: 86 of 419 catalogue entries are gated out; eligible pairs fall from
 * 3,323 to 2,852. Measured benefit: macro precision@5 on the hand labels rises from
 * 0.567 to 0.667, and 0.280 to 0.417 under the harsher `"negative"` unjudged policy.
 *
 * A MISSING date is NOT dormancy. 115 catalogue entries — every newsletter and quote
 * request — carry no last-published date at all, and gating them would delete a whole
 * opportunity kind on the strength of a field the source never provides.
 */
export const DORMANT_AFTER_DAYS = 548;

const MS_PER_DAY = 86_400_000;

/**
 * Terms that are true of half the catalogue and therefore prove nothing. Written in
 * post-stemmer form because that is what the gate compares against.
 */
const GENERIC_MATCH_TERMS: ReadonlySet<string> = new Set([
  "podcast",
  "show",
  "episode",
  "interview",
  "season",
  "weekly",
  "daily",
  "news",
  "business",
  "technology",
  "tech",
  "education",
  "marketing",
  "entrepreneurship",
  "management",
  "guide",
  "tip",
  "best",
  "top",
  "new",
  "people",
  "world",
  "online",
  "digital",
]);

export type DifficultyTier = "accessible" | "moderate" | "competitive" | "elite";

export interface MatchPost {
  readonly url: string;
  readonly title: string;
  readonly excerpt: string | null;
  /** Extracted topic terms from the crawler. May be empty; the title still carries the query. */
  readonly topics: readonly string[];
}

export interface MatchOpportunity extends OpportunityDocument {
  readonly kind: "podcast" | "newsletter" | "quote_request" | "resource_page" | "roundup";
  /**
   * 0-100 when known. Null means unknown, and unknown is left OUT of the composite
   * rather than substituted with a midpoint — see `guestComponent`.
   */
  readonly guestLikelihood: number | null;
  /** Raw evidence behind `guestLikelihood`: episodes whose titles name a guest. */
  readonly guestEvidence: { readonly matched: number; readonly sampled: number } | null;
  /** ISO 8601 of the most recent episode/issue. */
  readonly lastPublishedAt: string | null;
  readonly difficultyTier: DifficultyTier | null;
  /** 0-100. Only used for the post-relevance re-rank, never inside the score. */
  readonly authorityScore: number | null;
}

export interface MatchComponents {
  /**
   * 0-1 each, or `null` for NOT APPLICABLE — this pairing offered no evidence of that
   * kind, which is different from evidence of a bad match. A null component is dropped
   * from both the numerator and the denominator of the composite; see `compositeScore()`.
   */
  readonly lexical: number;
  readonly taxonomy: number | null;
  readonly guest: number | null;
}

export interface MatchResult {
  readonly opportunityId: string;
  readonly matcherVersion: typeof MATCHER_VERSION;
  /** 0-100 integer, pure relevance. */
  readonly score: number;
  readonly components: MatchComponents;
  /**
   * The weight each applicable component actually carried, after renormalisation, so the
   * reported score can be reconstructed from `components` without knowing the rules.
   * Sums to 1.
   */
  readonly appliedWeights: Readonly<Record<keyof MatchComponents, number>>;
  /** Days since the outlet's last item, or null when it publishes no dates. */
  readonly daysSinceLastItem: number | null;
  /** Surface forms of the terms that matched, best contributor first. */
  readonly matchedTerms: readonly string[];
  readonly rationale: string;
  /** Bounded ordering nudge from the authority/difficulty ladder. Never inside `score`. */
  readonly rankAdjustment: number;
  /** `score + rankAdjustment`. Use for sorting only; show `score` to the user. */
  readonly rankKey: number;
  readonly pitchable: boolean;
}

export type PairOutcome =
  | { readonly eligible: false; readonly opportunityId: string; readonly reason: string }
  | ({ readonly eligible: true } & MatchResult);

/* -------------------------------------------------------------------------- */
/* Components                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Sørensen–Dice similarity (2|A ∩ B| / (|A| + |B|)) over stemmed taxonomy tokens.
 *
 * NOT the overlap coefficient. |A ∩ B| / min(|A|,|B|) was the first implementation and it
 * is degenerate here: iTunes genre lists collapse to one or two useful tokens once the
 * generic ones are removed, so a single shared token like "marketing" scored a perfect
 * 1.0 and handed 20 points to every marketing-adjacent show in the catalogue. Dice gives
 * that same match 0.33, which is about what one shared genre is worth.
 *
 * RETURNS NULL, NOT ZERO, when either side contributes no discriminative token at all.
 * Zero is a claim — "these two have nothing in common" — and it is unsupportable when
 * one side simply has no usable taxonomy. Measured on the shipped corpus, that is the
 * normal case, not the exception: iTunes genres reduce to `Technology`/`Podcasts`/
 * `Business` (all in `GENERIC_MATCH_TERMS`) for most shows, the corpus post record
 * carries no extracted topics, and every one of the 3,323 pairs scored a flat 0.0 —
 * a permanent 20-point deduction that no pairing could ever avoid. `null` removes the
 * component and its weight instead. 0.0 is still returned when both sides DO have
 * discriminative tokens and none of them agree, which is a real finding.
 */
export function taxonomyOverlap(
  postTopics: readonly string[],
  opportunityCategories: readonly string[],
): number | null {
  const a = new Set<string>();
  for (const topic of postTopics) {
    for (const token of tokenize(topic)) {
      if (!GENERIC_MATCH_TERMS.has(token)) a.add(token);
    }
  }
  const b = new Set<string>();
  for (const category of opportunityCategories) {
    for (const token of tokenize(category)) {
      if (!GENERIC_MATCH_TERMS.has(token)) b.add(token);
    }
  }
  if (a.size === 0 || b.size === 0) return null;

  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/**
 * Laplace smoothing constant for the guest estimate. `guestEvidence` is a regex over at
 * most eight recent episode titles, so it cannot establish 0% or 100%: devtools.fm is an
 * interview show whose titles are bare guest names, and the pattern scored it 0/8. With
 * α = 1, 0/8 becomes 0.10 and 8/8 becomes 0.90 — still ordered correctly, no longer
 * asserting certainty a sample of eight cannot support.
 */
const GUEST_SMOOTHING = 1;

/**
 * The kind of pitch an opportunity can actually receive. Mirrors `PITCH_KINDS` in
 * `@/lib/pitch/generate`, which mirrors `pitches.kind` in the schema.
 *
 * `resource_page` and `roundup` both take a link, so both map to `resource_add`; the
 * distinction between them is editorial, not structural.
 */
export function pitchKindFor(kind: MatchOpportunity["kind"]): PitchKind {
  switch (kind) {
    case "podcast":
      return "podcast_guest";
    case "newsletter":
      return "newsletter_link";
    case "quote_request":
      return "expert_quote";
    default:
      return "resource_add";
  }
}

/**
 * How likely this outlet is to take a guest — `null` when the question does not apply.
 *
 * PITCH-KIND-CONDITIONAL. "Does this outlet book guests?" is a real question for a
 * `podcast_guest` pitch and a meaningless one for a newsletter link insert, an expert
 * quote or a resource-page add: those are link-style targets where nobody appears on
 * anything. v1 asked it of every opportunity and, having no answer for most of them,
 * substituted a flat 0.5 — which is not "no opinion" inside a weighted mean, it is an
 * opinion of 0.5 pulling 115 of 419 catalogue entries toward the middle from whichever
 * side their lexical score sat on.
 *
 * It is also `null` when the pitch kind IS `podcast_guest` but nothing is known: 212 of
 * the 304 catalogue podcasts have no feed enrichment and therefore no guest evidence at
 * all. "Unknown is not evidence either way" is expressed by leaving the component out of
 * the average, not by inventing a midpoint for it.
 */
export function guestComponent(opportunity: MatchOpportunity): number | null {
  if (pitchKindFor(opportunity.kind) !== "podcast_guest") return null;
  if (opportunity.guestLikelihood !== null) {
    return Math.min(1, Math.max(0, opportunity.guestLikelihood / 100));
  }
  const evidence = opportunity.guestEvidence;
  if (evidence !== null && evidence.sampled > 0) {
    return (
      (evidence.matched + GUEST_SMOOTHING) /
      (evidence.sampled + 2 * GUEST_SMOOTHING)
    );
  }
  return null;
}

/**
 * Days since the outlet's most recent episode or issue. Null when it publishes no dates
 * at all — which is not the same as "a long time ago" and must never be treated as such.
 * A future date reads as 0, not as negative age.
 */
export function daysSinceLastItem(
  lastPublishedAt: string | null,
  now: Date,
): number | null {
  if (lastPublishedAt === null) return null;
  const ms = Date.parse(lastPublishedAt);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, (now.getTime() - ms) / MS_PER_DAY);
}

/**
 * Whether the outlet is dormant past `DORMANT_AFTER_DAYS` and therefore not worth a
 * pitch at all. An unknown last-published date is NOT dormancy.
 */
export function isDormant(lastPublishedAt: string | null, now: Date): boolean {
  const days = daysSinceLastItem(lastPublishedAt, now);
  return days !== null && days > DORMANT_AFTER_DAYS;
}

/**
 * The reachability ladder. Applied to ORDERING only, after relevance, and bounded to
 * ±4 points so it can reorder near-ties without ever promoting an irrelevant show.
 */
const LADDER_ADJUSTMENT: Readonly<Record<DifficultyTier, number>> = {
  accessible: 4,
  moderate: 2,
  competitive: 0,
  elite: -2,
};

export function difficultyOf(opportunity: MatchOpportunity): DifficultyTier | null {
  if (opportunity.difficultyTier !== null) return opportunity.difficultyTier;
  const authority = opportunity.authorityScore;
  if (authority === null) return null;
  // Derived only when the catalogue gave us no tier: an authority score is the closest
  // available stand-in for how hard a placement is to win.
  if (authority >= 80) return "elite";
  if (authority >= 60) return "competitive";
  if (authority >= 35) return "moderate";
  return "accessible";
}

/* -------------------------------------------------------------------------- */
/* Query and gate                                                              */
/* -------------------------------------------------------------------------- */

export function buildPostQuery(post: MatchPost): QueryTerm[] {
  return buildQuery([
    { text: post.title, weight: QUERY_WEIGHTS.title },
    { text: post.topics.join(" . "), weight: QUERY_WEIGHTS.topics },
    { text: post.excerpt ?? "", weight: QUERY_WEIGHTS.excerpt },
  ]);
}

/** Surface forms for every query term, so the rationale quotes what the author wrote. */
function buildSurfaceMap(post: MatchPost): ReadonlyMap<string, string> {
  const merged = new Map<string, string>();
  for (const text of [post.title, post.topics.join(" . "), post.excerpt ?? ""]) {
    for (const [term, surface] of surfaceForms(text)) {
      if (!merged.has(term)) merged.set(term, surface);
    }
  }
  return merged;
}

/**
 * Where a match has to land to count.
 *
 * `recentTitles` is included, which is a deliberate widening of the spec's "category or
 * title" wording. An episode title IS a title, and it is the strongest evidence a free
 * catalogue gives us about what a show currently covers: in the eval set, devtools.fm's
 * most recent episodes include one recorded with Cloudflare's own engineers, which is
 * exactly what makes it the right target for a post about Cloudflare containers. With the
 * narrow reading, that pairing was rejected outright and macro precision@5 was 0.23.
 *
 * `description` remains excluded, which is the actual point of the gate: a passing
 * mention inside a 900-character marketing blurb proves nothing about coverage.
 */
const GATE_FIELDS: readonly Bm25Field[] = ["title", "categories", "recentTitles"];

/**
 * A gate term must come from the post's TITLE or its extracted TOPICS, not from the body
 * excerpt. Anything the excerpt alone contributes establishes a mention, not a subject —
 * "less than an hour of my own time" should not make a show about time management
 * eligible. Excerpt-only terms still contribute to the lexical score; they just cannot
 * open the gate on their own.
 */
const GATE_MIN_QUERY_WEIGHT = QUERY_WEIGHTS.topics;

/**
 * A term appearing in more than a quarter of the catalogue cannot establish relevance,
 * whatever its idf works out to. This is the corpus-relative companion to the hand-written
 * `GENERIC_MATCH_TERMS` list, and unlike the list it keeps working as the catalogue grows.
 */
const GATE_MAX_DOCUMENT_RATIO = 0.25;

function isDiscriminative(index: Bm25fIndex, term: string): boolean {
  if (GENERIC_MATCH_TERMS.has(term)) return false;
  return index.documentRatio(term) <= GATE_MAX_DOCUMENT_RATIO;
}

/**
 * The terms that satisfy the hard gate. Empty means the opportunity is not eligible at
 * all — not "scored zero", not eligible.
 */
function meaningfulTerms(
  score: Bm25fScore,
  index: Bm25fIndex,
  queryWeights: ReadonlyMap<string, number>,
): string[] {
  const found: string[] = [];
  for (const field of GATE_FIELDS) {
    for (const term of score.fieldMatches[field]) {
      const isPhrase = term.includes(" ");
      if (!isPhrase && term.length < 3) continue;
      if ((queryWeights.get(term) ?? 0) < GATE_MIN_QUERY_WEIGHT) continue;
      if (!isDiscriminative(index, term)) continue;
      if (!found.includes(term)) found.push(term);
    }
  }
  return found;
}

/* -------------------------------------------------------------------------- */
/* Rationale                                                                   */
/* -------------------------------------------------------------------------- */

const RATIONALE_TERM_LIMIT = 3;

function quoteList(terms: readonly string[]): string {
  if (terms.length === 0) return "no distinctive terms";
  if (terms.length === 1) return `'${terms[0]}'`;
  if (terms.length === 2) return `'${terms[0]}' and '${terms[1]}'`;
  return `${terms.slice(0, -1).map((term) => `'${term}'`).join(", ")} and '${terms[terms.length - 1]}'`;
}

/**
 * Recency, in words, for the rationale only — it carries no weight in the score. The
 * final branch is reachable only up to `DORMANT_AFTER_DAYS`, because anything older was
 * already refused by the dormancy gate and never gets a rationale at all.
 */
function describeFreshness(lastPublishedAt: string | null, now: Date): string | null {
  const exact = daysSinceLastItem(lastPublishedAt, now);
  if (exact === null) return null;
  const days = Math.round(exact);
  if (days <= 14) return "published within the last two weeks";
  if (days <= 90) return `last published ${days} days ago`;
  return `last published ${Math.round(days / 30)} months ago`;
}

/**
 * Plain-English "why this matched", assembled deterministically from the evidence that
 * actually moved the score. It names terms and counts and nothing else — no adjectives
 * the data does not support.
 */
export function buildRationale(args: {
  readonly score: Bm25fScore;
  readonly opportunity: MatchOpportunity;
  readonly surfaces: ReadonlyMap<string, string>;
  readonly index: Bm25fIndex;
  readonly now: Date;
}): { readonly rationale: string; readonly displayTerms: string[] } {
  const { score, opportunity, surfaces } = args;

  // Quote only discriminative terms. The alternative is a rationale that reads "Covers
  // 'than' and 'time'", which is what the first eval run actually produced.
  const discriminative = score.contributions.filter((entry) =>
    isDiscriminative(args.index, entry.term),
  );
  // No fallback to the full contribution list. Falling back produced rationales like
  // "Covers 'zero', 'know' and 'need'" — technically the terms that scored, but they
  // read as nonsense and make every other number on the screen look invented. If we
  // have nothing discriminative to point at, we say nothing rather than something
  // meaningless, and let the remaining evidence carry the claim.
  const top = discriminative.slice(0, RATIONALE_TERM_LIMIT);
  const displayTerms = top.map((entry) => surfaces.get(entry.term) ?? entry.term);
  const topTerms = new Set(top.map((entry) => entry.term));

  const inTitle = score.fieldMatches.title.some((term) => topTerms.has(term));
  const inCategories = score.fieldMatches.categories.some((term) => topTerms.has(term));

  const evidence: string[] = [];
  if (inTitle) evidence.push(`it is in the ${labelFor(opportunity.kind)} name`);
  if (score.recentTitleHits > 0 && score.recentTitleCount > 0) {
    evidence.push(
      `${score.recentTitleHits} of the last ${score.recentTitleCount} ${itemLabel(opportunity.kind)} cover it`,
    );
  }
  if (evidence.length === 0 && inCategories) {
    evidence.push(`it is one of the listed categories (${opportunity.categories.join(", ")})`);
  }
  if (evidence.length === 0) evidence.push("it appears in the description");

  // Lead with the terms when we have discriminative ones; otherwise state the evidence
  // on its own rather than quoting filler.
  const parts: string[] =
    displayTerms.length > 0
      ? [`Covers ${quoteList(displayTerms)} — ${evidence.join(" and ")}.`]
      : [`Topically related — ${evidence.join(" and ")}.`];

  const guests = opportunity.guestEvidence;
  if (guests !== null && guests.sampled > 0) {
    parts.push(
      guests.matched > 0
        ? `${guests.matched} of the last ${guests.sampled} episode titles name a guest.`
        : `None of the last ${guests.sampled} episode titles name a guest, so a guest slot may not exist.`,
    );
  }

  const freshness = describeFreshness(opportunity.lastPublishedAt, args.now);
  if (freshness !== null) parts.push(`${capitalize(freshness)}.`);

  return { rationale: parts.join(" "), displayTerms };
}

function labelFor(kind: MatchOpportunity["kind"]): string {
  return kind === "newsletter" ? "newsletter" : "show";
}

function itemLabel(kind: MatchOpportunity["kind"]): string {
  return kind === "newsletter" ? "issues" : "episodes";
}

function capitalize(text: string): string {
  return text.length === 0 ? text : `${text[0].toUpperCase()}${text.slice(1)}`;
}

/* -------------------------------------------------------------------------- */
/* Scoring                                                                     */
/* -------------------------------------------------------------------------- */

export function buildOpportunityIndex(
  opportunities: readonly MatchOpportunity[],
): Bm25fIndex {
  return new Bm25fIndex(opportunities);
}

export interface ScorePairInput {
  readonly post: MatchPost;
  readonly opportunity: MatchOpportunity;
  readonly index: Bm25fIndex;
  readonly now: Date;
  /** Reuse across a whole ranking pass; recomputed when omitted. */
  readonly query?: readonly QueryTerm[];
  readonly surfaces?: ReadonlyMap<string, string>;
  readonly queryWeights?: ReadonlyMap<string, number>;
}

function weightsOf(query: readonly QueryTerm[]): ReadonlyMap<string, number> {
  return new Map(query.map((term) => [term.term, term.weight]));
}

export interface CompositeScore {
  /** 0-1 before rounding to the reported 0-100. */
  readonly value: number;
  /** What each component actually contributed, after renormalisation. Sums to 1. */
  readonly appliedWeights: Readonly<Record<keyof MatchComponents, number>>;
}

/**
 * A weighted mean over the components that APPLY, not a weighted sum over all of them.
 *
 * The divisor is the sum of the applicable weights rather than 1.0, which is the whole
 * fix for the "score can never reach the threshold" bug: under v1 a newsletter with no
 * taxonomy tokens and no guest concept was scored `0.65 · lexical + 0.20 · 0 + 0.10 · 0.5`
 * and could not exceed 70 no matter how perfectly it matched, while a podcast with the
 * same lexical score got a free 5 points for existing. Renormalising means a component we
 * cannot measure neither credits nor penalises the pairing — it simply is not part of the
 * average — so two outlets with the same lexical evidence and different METADATA COVERAGE
 * score the same.
 *
 * `lexical` is always applicable (the hard gate guarantees a real match), so the divisor
 * is never zero.
 */
export function compositeScore(components: MatchComponents): CompositeScore {
  const applicable: [keyof MatchComponents, number, number][] = [
    ["lexical", COMPOSITE_WEIGHTS.lexical, components.lexical],
  ];
  if (components.taxonomy !== null) {
    applicable.push(["taxonomy", COMPOSITE_WEIGHTS.taxonomy, components.taxonomy]);
  }
  if (components.guest !== null) {
    applicable.push(["guest", COMPOSITE_WEIGHTS.guest, components.guest]);
  }

  let weightTotal = 0;
  let weighted = 0;
  for (const [, weight, value] of applicable) {
    weightTotal += weight;
    weighted += weight * value;
  }

  const appliedWeights: Record<keyof MatchComponents, number> = {
    lexical: 0,
    taxonomy: 0,
    guest: 0,
  };
  for (const [name, weight] of applicable) {
    appliedWeights[name] = weight / weightTotal;
  }

  return { value: weighted / weightTotal, appliedWeights };
}

export function scorePair(input: ScorePairInput): PairOutcome {
  const { opportunity } = input;
  const query = input.query ?? buildPostQuery(input.post);
  const surfaces = input.surfaces ?? buildSurfaceMap(input.post);
  const queryWeights = input.queryWeights ?? weightsOf(query);

  const lexical = input.index.scoreDocument(opportunity.id, query);
  if (lexical === null) {
    return {
      eligible: false,
      opportunityId: opportunity.id,
      reason: "Opportunity is not present in the index it was scored against.",
    };
  }

  const gateTerms = meaningfulTerms(lexical, input.index, queryWeights);
  if (gateTerms.length === 0) {
    return {
      eligible: false,
      opportunityId: opportunity.id,
      reason:
        "Hard gate: no distinctive term from the post title or topics matched this opportunity's name, categories or recent titles.",
    };
  }

  // Dormancy gate. Deliberately AFTER the lexical gate so the reported reason names the
  // more specific problem: "this is the right show but it is dead" is a different piece
  // of information from "this show has nothing to do with the post".
  const sinceLastItem = daysSinceLastItem(opportunity.lastPublishedAt, input.now);
  if (isDormant(opportunity.lastPublishedAt, input.now)) {
    return {
      eligible: false,
      opportunityId: opportunity.id,
      reason: `Dormancy gate: last published ${Math.round((sinceLastItem ?? 0) / 30)} months ago, past the ${Math.round(DORMANT_AFTER_DAYS / 30)}-month limit. Topically it may fit, but a pitch to it spends the one-per-outlet-per-30-days budget on an outlet that has stopped publishing.`,
    };
  }

  const components: MatchComponents = {
    lexical: lexical.normalized,
    taxonomy: taxonomyOverlap(input.post.topics, opportunity.categories),
    guest: guestComponent(opportunity),
  };

  const composite = compositeScore(components);

  const score = Math.round(Math.min(100, Math.max(0, composite.value * 100)));
  const tier = difficultyOf(opportunity);
  const rankAdjustment = tier === null ? 0 : LADDER_ADJUSTMENT[tier];
  const { rationale, displayTerms } = buildRationale({
    score: lexical,
    opportunity,
    surfaces,
    index: input.index,
    now: input.now,
  });

  return {
    eligible: true,
    opportunityId: opportunity.id,
    matcherVersion: MATCHER_VERSION,
    score,
    components,
    appliedWeights: composite.appliedWeights,
    daysSinceLastItem: sinceLastItem,
    matchedTerms: displayTerms,
    rationale,
    rankAdjustment,
    rankKey: score + rankAdjustment,
    pitchable: score >= MIN_PITCHABLE_SCORE,
  };
}

export interface RankInput {
  readonly post: MatchPost;
  readonly opportunities: readonly MatchOpportunity[];
  readonly now: Date;
  /** Prebuilt index over the SAME opportunity set. Built on the fly when omitted. */
  readonly index?: Bm25fIndex;
  readonly limit?: number;
}

/**
 * Eligible opportunities, ordered by `rankKey` (relevance plus the bounded ladder
 * adjustment), ties broken by pure score and then by id so the output is reproducible.
 */
export function rankOpportunities(input: RankInput): MatchResult[] {
  const index = input.index ?? buildOpportunityIndex(input.opportunities);
  const query = buildPostQuery(input.post);
  const surfaces = buildSurfaceMap(input.post);
  const queryWeights = weightsOf(query);

  const results: MatchResult[] = [];
  for (const opportunity of input.opportunities) {
    const outcome = scorePair({
      post: input.post,
      opportunity,
      index,
      now: input.now,
      query,
      surfaces,
      queryWeights,
    });
    if (outcome.eligible) {
      const { eligible: _eligible, ...result } = outcome;
      results.push(result);
    }
  }

  results.sort(
    (a, b) =>
      b.rankKey - a.rankKey ||
      b.score - a.score ||
      a.opportunityId.localeCompare(b.opportunityId),
  );

  return input.limit === undefined ? results : results.slice(0, input.limit);
}
