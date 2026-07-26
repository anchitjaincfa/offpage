/**
 * Composite post → opportunity matching.
 *
 * Weights are fixed by product decision (docs/PLAN_v2.md) and are additive on purpose:
 *
 *     65% lexical (BM25F, normalised 0-1)
 *   + 20% taxonomy overlap
 *   + 10% guest likelihood
 *   +  5% freshness
 *
 * The review's instruction was blunt — "do not multiply six uncalibrated probabilities".
 * A product of guesses collapses towards zero and hides which guess did the damage; a
 * weighted sum degrades gracefully and every component stays inspectable in the output.
 *
 * Two structural rules:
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

export const MATCHER_VERSION = "matcher-bm25f-v1";

/** The guardrail engine refuses to generate a pitch below this composite score. */
export const MIN_PITCHABLE_SCORE = 75;

export const COMPOSITE_WEIGHTS = {
  lexical: 0.65,
  taxonomy: 0.2,
  guest: 0.1,
  freshness: 0.05,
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

/** Half-life of an opportunity's freshness, in days. One quarter feels current; two do not. */
const FRESHNESS_HALF_LIFE_DAYS = 180;

/** Freshness when the feed gave us no date at all. Unknown is not fresh, and not dead. */
const UNKNOWN_FRESHNESS = 0.3;

/** Guest likelihood when nothing is known. Unknown is not evidence either way. */
const UNKNOWN_GUEST_LIKELIHOOD = 0.5;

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
  /** 0-100 when known. Null means unknown, which is scored neutrally, not as zero. */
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
  /** All four are 0-1. Multiply by `COMPOSITE_WEIGHTS` to get their share of the score. */
  readonly lexical: number;
  readonly taxonomy: number;
  readonly guest: number;
  readonly freshness: number;
}

export interface MatchResult {
  readonly opportunityId: string;
  readonly matcherVersion: typeof MATCHER_VERSION;
  /** 0-100 integer, pure relevance. */
  readonly score: number;
  readonly components: MatchComponents;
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
 */
export function taxonomyOverlap(
  postTopics: readonly string[],
  opportunityCategories: readonly string[],
): number {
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
  if (a.size === 0 || b.size === 0) return 0;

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

export function guestComponent(opportunity: MatchOpportunity): number {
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
  return UNKNOWN_GUEST_LIKELIHOOD;
}

/** Exponential decay with a 180-day half-life. Future dates are treated as today. */
export function freshnessComponent(lastPublishedAt: string | null, now: Date): number {
  if (lastPublishedAt === null) return UNKNOWN_FRESHNESS;
  const ms = Date.parse(lastPublishedAt);
  if (!Number.isFinite(ms)) return UNKNOWN_FRESHNESS;
  const days = (now.getTime() - ms) / MS_PER_DAY;
  if (days <= 0) return 1;
  return 2 ** (-days / FRESHNESS_HALF_LIFE_DAYS);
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

function describeFreshness(lastPublishedAt: string | null, now: Date): string | null {
  if (lastPublishedAt === null) return null;
  const ms = Date.parse(lastPublishedAt);
  if (!Number.isFinite(ms)) return null;
  const days = Math.round((now.getTime() - ms) / MS_PER_DAY);
  if (days <= 14) return "published within the last two weeks";
  if (days <= 90) return `last published ${days} days ago`;
  if (days <= 400) return `last published ${Math.round(days / 30)} months ago`;
  return `last published over ${Math.floor(days / 365)} years ago — likely dormant`;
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
  const ranked = discriminative.length > 0 ? discriminative : score.contributions;
  const top = ranked.slice(0, RATIONALE_TERM_LIMIT);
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

  const parts: string[] = [
    `Covers ${quoteList(displayTerms)} — ${evidence.join(" and ")}.`,
  ];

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

  const components: MatchComponents = {
    lexical: lexical.normalized,
    taxonomy: taxonomyOverlap(input.post.topics, opportunity.categories),
    guest: guestComponent(opportunity),
    freshness: freshnessComponent(opportunity.lastPublishedAt, input.now),
  };

  const composite =
    COMPOSITE_WEIGHTS.lexical * components.lexical +
    COMPOSITE_WEIGHTS.taxonomy * components.taxonomy +
    COMPOSITE_WEIGHTS.guest * components.guest +
    COMPOSITE_WEIGHTS.freshness * components.freshness;

  const score = Math.round(Math.min(100, Math.max(0, composite * 100)));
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
