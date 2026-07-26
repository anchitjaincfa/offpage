/**
 * The Approval Outbox queue, built from the captured corpus.
 *
 * Nothing here is invented. A pitch exists only where the corpus supplies every
 * fact the deterministic generator needs:
 *
 *   - a post the audit could not verify externally,
 *   - a complete, un-truncated pitchable sentence extracted from its excerpt,
 *   - a **byline the source itself published** — the only person Offpage may
 *     name in "Why this person?",
 *   - a matched outlet above the matcher's relevance floor.
 *
 * When one of those is missing the pair still appears in the queue, `blocked`,
 * carrying the reason. A silently shorter list would read as "we found nothing
 * to say", when the truth is "the capture did not give us enough to say it".
 *
 * This module is imported by a server component, by the export route handler and
 * — types only — by the client studio. It reads the corpus, so it is server-side;
 * it does not import `server-only` because `derive.ts` does not either.
 */
import type { Verdict } from "@/contracts/audit";
import type { OutboxState } from "@/contracts/outbox";
import { formatReceipt } from "@/contracts/probes";
import type {
  DerivedMatch,
  DerivedOpportunity,
  DerivedPostVerdict,
  DerivedSiteSummary,
  OpportunityKind,
} from "@/contracts/views";
import { detectClaims } from "@/lib/pitch/claims";
import {
  PITCH_ANGLE_DESCRIPTIONS,
  generatePitches,
  type PitchAngle,
  type PitchFact,
  type PitchGenerationInput,
  type PitchKind,
} from "@/lib/pitch/generate";
import { reviewPitch, type ReviewContext, type ReviewDraft } from "@/lib/pitch/review";
import {
  getAuditForSite,
  getBylineCoverage,
  getMatchesForPost,
  getPostsWithVerdicts,
  getSites,
} from "@/server/corpus/derive";

/* -------------------------------------------------------------------------- */
/* Shape                                                                       */
/* -------------------------------------------------------------------------- */

/** Ranked rescue candidates we attempt to draft for. */
const QUEUE_POST_DEPTH = 6;
/** Outlets per post. Two keeps the queue reviewable and respects one-per-outlet. */
const QUEUE_OUTLETS_PER_POST = 2;
/** A quoted claim longer than this stops being a sentence and starts being a paragraph. */
const MAX_KEY_CLAIM_CHARS = 180;

/**
 * `opportunities.kind` → `pitches.kind`. A resource page and a roundup are asked
 * for the same thing (add this URL), so they share a pitch kind.
 */
export const PITCH_KIND_BY_OPPORTUNITY: Record<OpportunityKind, PitchKind> = {
  podcast: "podcast_guest",
  newsletter: "newsletter_link",
  quote_request: "expert_quote",
  resource_page: "resource_add",
  roundup: "resource_add",
};

export interface OutboxSpokesperson {
  readonly name: string;
  readonly title: string;
  /** The URL that published the byline. Provenance, not decoration. */
  readonly provenance: string;
}

/** One angle, fully rendered. The reviewer picks between them. */
export interface OutboxDraft {
  readonly angle: PitchAngle;
  readonly angleLabel: string;
  readonly angleDescription: string;
  readonly subject: string;
  readonly body: string;
  readonly factsUsed: readonly PitchFact[];
}

export interface OutboxOutlet {
  readonly id: string;
  readonly name: string;
  readonly kind: OpportunityKind;
  readonly homepageUrl: string | null;
  readonly publisher: string | null;
  readonly lastPublishedAt: string | null;
  readonly recentTitles: readonly string[];
  readonly isSynthetic: boolean;
  readonly syntheticNote: string | null;
  readonly source: string;
  /** Captured editorial address, with the URL that proves where it came from. */
  readonly contactEmail: string | null;
  readonly contactSourceUrl: string | null;
  readonly contactSourceKind: "feed_owner" | "public_page" | "user_supplied" | null;
}

export interface OutboxPitch {
  /** Stable across renders and safe in a filename. See `stablePitchId`. */
  readonly id: string;
  readonly siteSlug: string;

  readonly postUrl: string;
  readonly postTitle: string;
  readonly postPublishedAt: string | null;
  readonly postVerdict: Verdict;
  readonly postReceipt: string;
  readonly postInsight: string | null;
  readonly postKeyClaim: string | null;

  readonly outlet: OutboxOutlet;
  readonly matchScore: number;
  readonly matchRationale: string;
  readonly matchedTerms: readonly string[];

  readonly kind: PitchKind;
  readonly spokesperson: OutboxSpokesperson | null;
  /** Empty when `ungeneratableReason` is set. Never a filler draft. */
  readonly drafts: readonly OutboxDraft[];

  /** Everything the guardrail engine needs, serialisable, minus the draft text. */
  readonly review: ReviewContext;
  readonly initialState: OutboxState;
  /** Plain English, addressed to the reviewer. Null when a draft exists. */
  readonly ungeneratableReason: string | null;
}

/** A ranked post that produced no pitch at all, and why. */
export interface OutboxSkippedPost {
  readonly postUrl: string;
  readonly title: string;
  readonly reason: string;
}

export interface OutboxQueue {
  readonly site: DerivedSiteSummary;
  readonly capturedAt: string;
  readonly pitches: readonly OutboxPitch[];
  readonly skipped: readonly OutboxSkippedPost[];
  /** Posts carrying a byline, out of the whole captured inventory. */
  readonly postsWithByline: number;
  readonly postsTotal: number;
  /** Outlets in this queue for which the capture found a public address. */
  readonly outletsWithCapturedContact: number;
}

/* -------------------------------------------------------------------------- */
/* Stable ids                                                                  */
/* -------------------------------------------------------------------------- */

/** FNV-1a, 32 bit. Not a hash for security — a hash for a filename. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * A short, stable, filesystem-safe id for a (post, outlet) pair.
 *
 * The natural key is `postUrl::opportunityId`, which contains slashes and colons
 * and would escape out of `emlFilename()` straight into a path. Two independent
 * FNV passes give 64 bits of key space over a queue of at most a dozen entries.
 */
export function stablePitchId(postUrl: string, opportunityId: string): string {
  const key = `${postUrl}::${opportunityId}`;
  const a = fnv1a(key).toString(16).padStart(8, "0");
  const b = fnv1a(`${opportunityId}::${postUrl}`).toString(16).padStart(8, "0");
  return `${a}${b}`;
}

/* -------------------------------------------------------------------------- */
/* Fact extraction                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The insight, but only if it is a whole sentence.
 *
 * `pitchableInsight()` truncates at 220 characters and RSS excerpts frequently
 * arrive already clipped with an ellipsis. Dropping such a fragment into "its
 * argument is this: …" quotes the source as saying something it did not finish,
 * so a visibly truncated insight disqualifies the post instead.
 */
function completeInsight(insight: string | null): string | null {
  if (!insight) return null;
  const text = insight.replace(/\s+/g, " ").trim();
  if (text.length === 0) return null;
  if (/(?:…|\.\.\.)$/.test(text)) return null;
  if (!/[.!?]$/.test(text)) return null;
  return text;
}

/**
 * The single checkable claim, extracted from the excerpt — never written.
 *
 * Reuses the same detector the guardrails use to LOCK claims, which is the point:
 * a sentence that `claims.ts` would flag as checkable is exactly the sentence
 * worth leading with, and attaching it as a fact is what unlocks it again.
 */
function keyClaimFrom(excerpt: string | null): string | null {
  if (!excerpt) return null;
  for (const claim of detectClaims(excerpt).claims) {
    const sentence = claim.sentence.replace(/\s+/g, " ").trim();
    if (sentence.length === 0 || sentence.length > MAX_KEY_CLAIM_CHARS) continue;
    if (/(?:…|\.\.\.)$/.test(sentence)) continue;
    if (!/[.!?]$/.test(sentence)) continue;
    const numeric = claim.signals.some(
      (signal) =>
        signal === "number" || signal === "percentage" || signal === "currency",
    );
    if (numeric) return sentence;
  }
  return null;
}

/**
 * The spokesperson, or nothing.
 *
 * Title is derived from the domain the byline was published on — a statement of
 * where the person writes, which the capture proves. No role, seniority or
 * company is asserted, because the corpus does not carry one and a pitch that
 * invents a title is a pitch that lies to a stranger.
 */
function spokespersonFor(
  post: DerivedPostVerdict,
  site: DerivedSiteSummary,
): OutboxSpokesperson | null {
  const name = post.author?.trim();
  if (!name) return null;
  return {
    name,
    title: `writer at ${site.domain}`,
    provenance: post.postUrl,
  };
}

/* -------------------------------------------------------------------------- */
/* Queue construction                                                          */
/* -------------------------------------------------------------------------- */

function toOutlet(opportunity: DerivedOpportunity): OutboxOutlet {
  return {
    id: opportunity.id,
    name: opportunity.name,
    kind: opportunity.kind,
    homepageUrl: opportunity.homepageUrl,
    publisher: opportunity.publisher,
    lastPublishedAt: opportunity.lastPublishedAt,
    recentTitles: opportunity.recentTitles,
    isSynthetic: opportunity.isSynthetic,
    syntheticNote: opportunity.syntheticNote,
    source: opportunity.source,
    contactEmail: opportunity.contactEmail,
    contactSourceUrl: opportunity.contactSourceUrl,
    contactSourceKind: opportunity.contactSourceKind,
  };
}

function toReviewContext(args: {
  readonly pitchId: string;
  readonly kind: PitchKind;
  readonly nowIso: string;
  readonly match: DerivedMatch;
  readonly outlet: OutboxOutlet;
  readonly pitchesCreatedEarlierToday: number;
}): ReviewContext {
  const { outlet } = args;
  // Provenance or no contact. An address without the URL that proves where it
  // came from is precisely what the guardrails forbid, so it is not offered.
  const hasCapturedContact = Boolean(
    outlet.contactEmail && outlet.contactSourceUrl && outlet.contactSourceKind,
  );

  return {
    pitchId: args.pitchId,
    kind: args.kind,
    nowIso: args.nowIso,
    matchScore: args.match.score,
    outletId: outlet.id,
    outletName: outlet.name,
    outletLastPitchedAtIso: null,
    contact: hasCapturedContact
      ? {
          id: `${outlet.id}::contact`,
          name: null,
          email: outlet.contactEmail,
          sourceKind: outlet.contactSourceKind ?? "user_supplied",
          sourceUrl: outlet.contactSourceUrl,
          lastPitchedAtIso: null,
        }
      : null,
    pitchesCreatedEarlierToday: args.pitchesCreatedEarlierToday,
    approvedBy: null,
    approvedAtIso: null,
  };
}

/** Worst severity present, mapped onto a queue column. */
function initialStateFor(
  drafts: readonly OutboxDraft[],
  context: ReviewContext,
): OutboxState {
  const first = drafts[0];
  if (!first) return "blocked";

  const draft: ReviewDraft = {
    subject: first.subject,
    body: first.body,
    factsUsed: first.factsUsed,
    acknowledgedClaims: [],
  };
  const { decision } = reviewPitch(context, draft, "draft_review");
  if (decision.status === "block") return "blocked";
  if (decision.status === "warn") return "needs_review";
  return "draft";
}

/**
 * Builds the whole queue for one site.
 *
 * Returns `null` when the slug is not in the corpus — a missing site is a
 * different condition from a site with nothing to pitch, and the page renders
 * them differently.
 */
export async function buildOutboxQueue(
  siteSlug: string,
): Promise<OutboxQueue | null> {
  const [sites, audit, posts, byline] = await Promise.all([
    getSites(),
    getAuditForSite(siteSlug),
    getPostsWithVerdicts(siteSlug),
    getBylineCoverage(),
  ]);

  const site = sites.find((candidate) => candidate.slug === siteSlug);
  if (!site || !audit) return null;

  const nowIso = audit.capturedAt;

  // Unverified first, then promotion-readiness. A post that already earned
  // pickup does not need an outreach draft written for it.
  const ranked = [...posts]
    .filter((post) => post.verdict !== "OBSERVED")
    .sort(
      (a, b) =>
        (b.promotionReadiness ?? -1) - (a.promotionReadiness ?? -1) ||
        (b.commercialValue ?? -1) - (a.commercialValue ?? -1) ||
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
    );

  const candidates = ranked.slice(0, QUEUE_POST_DEPTH);
  const matchLists = await Promise.all(
    candidates.map((post) => getMatchesForPost(post.postUrl)),
  );

  const pitches: OutboxPitch[] = [];
  const skipped: OutboxSkippedPost[] = [];
  // One pitch per outlet, enforced by construction rather than by a cooldown
  // finding: the corpus has no pitch history, so two drafts to the same show
  // would be an artefact of the demo rather than a rule the engine caught.
  const usedOutlets = new Set<string>();

  candidates.forEach((post, index) => {
    const insight = completeInsight(post.pitchableInsight);
    const spokesperson = spokespersonFor(post, site);
    const keyClaim = keyClaimFrom(post.excerpt);

    const rankedMatches = [...(matchLists[index] ?? [])].sort(
      (a, b) => b.score - a.score,
    );
    const matches = rankedMatches
      .filter((match) => !usedOutlets.has(match.opportunity.id))
      .slice(0, QUEUE_OUTLETS_PER_POST);

    if (matches.length === 0) {
      // Two different facts, and they get two different sentences.
      skipped.push({
        postUrl: post.postUrl,
        title: post.title,
        reason:
          rankedMatches.length === 0
            ? "No outlet in the captured catalog cleared the matcher's relevance floor for this post, and a weak pairing is how a relevance-based programme turns into spam."
            : `All ${rankedMatches.length} outlets matched to this post are already receiving a pitch for a higher-ranked candidate. One pitch per outlet is a hard rule, so this post waits rather than being the second email in the same inbox.`,
      });
      return;
    }

    const ungeneratableReason = !spokesperson
      ? "The captured feed publishes no byline for this post. Every pitch must show “Why this person?”, and the only person Offpage may name is the author the source itself published — so no draft was written."
      : !insight
        ? "The captured excerpt for this post is truncated, so no complete sentence could be quoted as the argument. Offpage will not finish someone else’s sentence for them."
        : null;

    for (const match of matches) {
      usedOutlets.add(match.opportunity.id);

      const outlet = toOutlet(match.opportunity);
      const kind = PITCH_KIND_BY_OPPORTUNITY[outlet.kind];
      const pitchId = stablePitchId(post.postUrl, outlet.id);
      const context = toReviewContext({
        pitchId,
        kind,
        nowIso,
        match,
        outlet,
        pitchesCreatedEarlierToday: pitches.length,
      });

      const drafts: OutboxDraft[] =
        ungeneratableReason || !spokesperson || !insight
          ? []
          : renderDrafts({
              kind,
              post: {
                title: post.title,
                url: post.postUrl,
                publishedAt: post.publishedAt,
                insight,
                keyClaim,
                keyClaimSourceUrl: post.postUrl,
              },
              opportunity: {
                name: outlet.name,
                // The catalog records a publisher, not a named editor. Guessing a
                // first name out of "SpokenLayer" would address a stranger by a
                // company, so the salutation stays "Hello <outlet> team,".
                host: null,
                recentItemTitle: outlet.recentTitles[0] ?? null,
                recentItemPublishedAt: outlet.lastPublishedAt,
                requestQuery:
                  outlet.kind === "quote_request"
                    ? (match.opportunity.description ?? null)
                    : null,
                requestDeadline: null,
                homepageUrl: outlet.homepageUrl,
              },
              spokesperson: {
                name: spokesperson.name,
                title: spokesperson.title,
                // No biography exists in the corpus, and one will not be written
                // here. The practitioner-lens angle simply becomes unavailable.
                bio: "",
              },
            });

      const reason =
        ungeneratableReason ??
        (drafts.length === 0
          ? "No angle could be grounded in the facts we hold for this pairing, so nothing was drafted."
          : null);

      pitches.push({
        id: pitchId,
        siteSlug,
        postUrl: post.postUrl,
        postTitle: post.title,
        postPublishedAt: post.publishedAt,
        postVerdict: post.verdict,
        postReceipt: formatReceipt({
          hits: post.hitCount,
          verdictBearingCompleted: post.verdictBearingCompleted,
          contextualCompleted: post.contextualCompleted,
        }),
        postInsight: insight,
        postKeyClaim: keyClaim,
        outlet,
        matchScore: match.score,
        matchRationale: match.rationale,
        matchedTerms: match.matchedTerms,
        kind,
        spokesperson,
        drafts,
        review: context,
        initialState: reason ? "blocked" : initialStateFor(drafts, context),
        ungeneratableReason: reason,
      });
    }
  });

  const coverage = byline.find((entry) => entry.slug === siteSlug);

  return {
    site,
    capturedAt: audit.capturedAt,
    pitches,
    skipped,
    postsWithByline: coverage?.postsWithByline ?? 0,
    postsTotal: coverage?.postsTotal ?? site.postCount,
    outletsWithCapturedContact: pitches.filter(
      (pitch) => pitch.review.contact !== null,
    ).length,
  };
}

/** Renders every angle the facts support, in the generator's preference order. */
function renderDrafts(input: PitchGenerationInput): OutboxDraft[] {
  return generatePitches(input).map((pitch) => ({
    angle: pitch.angle,
    angleLabel: pitch.angleLabel,
    angleDescription: PITCH_ANGLE_DESCRIPTIONS[pitch.angle],
    subject: pitch.subject,
    body: pitch.body,
    factsUsed: pitch.factsUsed,
  }));
}

/**
 * One pitch by id, rebuilt from the corpus.
 *
 * The export route uses this instead of trusting the request: the client may
 * change the subject, the body and the contact it supplies, but the match score,
 * the outlet and the grounded facts are re-derived here, so a hand-edited request
 * cannot talk its way past a guardrail.
 */
export async function findOutboxPitch(
  siteSlug: string,
  pitchId: string,
): Promise<{ queue: OutboxQueue; pitch: OutboxPitch } | null> {
  const queue = await buildOutboxQueue(siteSlug);
  if (!queue) return null;
  const pitch = queue.pitches.find((candidate) => candidate.id === pitchId);
  return pitch ? { queue, pitch } : null;
}
