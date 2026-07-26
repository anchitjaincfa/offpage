/**
 * The wire shapes between `src/server/corpus/derive.ts` and the app router.
 *
 * These types were originally declared in `src/app/(app)/_data/view-models.ts`.
 * They live here because the dependency has to point one way: a server module
 * must not import types out of an app-router `_data` folder, and both sides need
 * to typecheck against ONE declaration rather than two copies that drift.
 *
 * Everything here is plain and JSON-serializable. **Dates are ISO 8601 strings,
 * never `Date` objects** — these values cross the server/client boundary as
 * props, and a `Date` does not survive that trip.
 */

import type {
  AuditState,
  ChangepointResult,
  GraveyardBucket,
  Verdict,
} from "./audit";
import type { ProbeId } from "./probes";
import type { OpportunityKind } from "@/db/schema/growth";

export type { OpportunityKind };

/**
 * How we know a contact address is real. Mirrors `opportunity_contacts.source_kind`.
 * Declared here so `_data/labels.ts` (client-safe) and the server share one union.
 */
export type ContactSourceKind = "feed_owner" | "public_page" | "user_supplied";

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
  /**
   * 0–100 share of DETERMINATE posts for which every completed verdict-bearing probe
   * came back empty.
   *
   * NULL when no post reached a determinate verdict, which is what happens when a site
   * has no probe results at all. Null is not zero: 0 renders as "0% invisible", i.e.
   * "nothing is invisible", which is the strongest claim available made on no evidence.
   * The UI must render null as "—". INCOMPLETE posts are excluded from the denominator
   * — `determinatePosts` is the denominator that was actually used.
   */
  readonly invisibilityScore: number | null;
  /** Posts the score was computed over: OBSERVED + WEAK + NO_EVIDENCE_FOUND. */
  readonly determinatePosts: number;
  /** 0–100 — how much of the intended probe matrix actually completed. */
  readonly evidenceConfidence: number;
}

/**
 * One monthly publishing bucket. `monthStart` is the first day of the month, UTC.
 *
 * `DerivedAudit.cadence` is a dense, ascending series with a zero-post entry for
 * months that had none — a sparse series draws a bar chart that silently
 * compresses a publishing gap into a narrow gutter.
 */
export interface DerivedCadenceBucket {
  readonly monthStart: string;
  readonly posts: number;
}

/**
 * Roll-up of one probe across the whole audit — drives the Overview probe table.
 *
 * Aggregated from `CorpusProbeRun.status`: HIT → `hits` (and `completed`),
 * MISS → `completed`, ERROR → `errors`, BLOCKED → `unsupported`. One row per
 * probe in `PROBE_SET_V1`, including probes that never ran (all zeros).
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
   * and never inferred from it. `null` until the buyer supplies one, which for
   * the captured corpus means always: deriving it from `changepoint.date` would
   * collapse the two facts the product promises to keep apart.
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
 * `error` and `unsupported` must never be folded into `miss`: the Evidence Map
 * gives them separate visual treatments precisely because they are separate
 * claims. "We looked and found nothing" and "we never successfully looked" are
 * the difference between an honest audit and a liar.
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
 * Up to three angles per post. The Recovery screen renders whatever it gets and
 * degrades to an explicit "no angle was generated" panel on an empty array
 * rather than inventing one.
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
  /**
   * Byline exactly as the captured feed carried it, or null when it carried none.
   *
   * Load-bearing for the Approval Outbox: a pitch has to say "Why this person?",
   * and the only person Offpage can name without inventing one is the author the
   * source itself published. A post with no byline yields no pitch.
   */
  readonly author: string | null;
  readonly verdict: Verdict;
  /**
   * Verdict-bearing probes that returned at least one piece of evidence.
   *
   * Deliberately probe-level, not evidence-level: the receipt renders as
   * "N hits / M verdict-bearing probes", and a numerator that can exceed its
   * denominator reads as a bug. Raw evidence volume is `evidenceCount`.
   */
  readonly hitCount: number;
  /** Total evidence items behind `hitCount`. May exceed it; never shown as a ratio. */
  readonly evidenceCount: number;
  /**
   * Denominators for the receipt, as TWO numbers. A single "probes completed"
   * count forces the "/6 probes" phrasing that `contracts/probes.ts` exists to
   * prevent — six is the total probe count, but only the verdict-bearing ones
   * can justify a verdict.
   */
  readonly verdictBearingCompleted: number;
  readonly contextualCompleted: number;
  readonly promotionReadiness: number | null;
  readonly commercialValue: number | null;
  readonly graveyardBucket: GraveyardBucket | null;
  readonly pitchableInsight: string | null;
  readonly pitchAngles: readonly DerivedPitchAngle[];
  /**
   * Precomputed, so the ranked list can show a match count for every post
   * without the UI calling `getMatchesForPost` once per row.
   */
  readonly matchCount: number;
  readonly cells: readonly DerivedProbeCell[];
}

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
  readonly difficultyTier:
    | "accessible"
    | "moderate"
    | "competitive"
    | "elite"
    | null;
  readonly lastPublishedAt: string | null;
  readonly itemCount: number | null;
  readonly contactEmail: string | null;
  /**
   * Provenance is mandatory: the URL that proves where the contact was found.
   * A `contactEmail` is NEVER emitted without a `contactSourceUrl` — both the
   * Recovery cards and the catalog table render the pair as a unit, and an
   * unprovenanced address is exactly what the guardrails forbid.
   */
  readonly contactSourceUrl: string | null;
  readonly contactSourceKind: ContactSourceKind | null;
  /** Quote requests are illustrative. Labelled in the data AND in the UI. */
  readonly isSynthetic: boolean;
  /** Why the record is not live. Surfaced as the "Illustrative" badge tooltip. */
  readonly syntheticNote: string | null;
  readonly source: string;
  readonly capturedAt: string | null;
}

export interface DerivedMatch {
  readonly id: string;
  readonly postUrl: string;
  /**
   * 0–100 composite relevance. The guardrail engine refuses to pitch below
   * `MIN_PITCHABLE_SCORE`; scores are only comparable within one matcher version.
   */
  readonly score: number;
  readonly rationale: string;
  readonly matchedTerms: readonly string[];
  readonly opportunity: DerivedOpportunity;
}

/**
 * How many of a site's captured posts carry a byline.
 *
 * The Approval Outbox needs this before it does anything else: a pitch must show
 * "Why this person?", the only person Offpage may name is the author the source
 * itself published, and a feed that carries no bylines therefore yields no
 * drafts. Cheap to compute (no matcher pass), so the Outbox can use it to pick a
 * sensible default site instead of landing the buyer on an empty queue.
 */
export interface DerivedBylineCoverage {
  readonly slug: string;
  readonly postsTotal: number;
  readonly postsWithByline: number;
}

/* ========================================================================== */
/* Evidence ledger — the individual signals behind a verdict                  */
/* ========================================================================== */

/**
 * The raw capture status of one probe run. Uppercase, mirroring the corpus, and
 * deliberately distinct from the lowercase presentation `ProbeCellStatus`.
 */
export type CorpusRunStatus = "HIT" | "MISS" | "ERROR" | "BLOCKED";

/**
 * One inspectable piece of evidence, flattened out of the `post × probe` matrix.
 *
 * `DerivedProbeCell` carries a hit COUNT, which is enough for the heatmap but not
 * for a report that has to name the referring domain and link to the record. This
 * is the same evidence, one row per item, with the two disqualifiers
 * (`selfCreated`, `synthesized`) kept as separate flags rather than filtered out —
 * a report that silently dropped self-created signals could not explain why a post
 * with visible hits is still not OBSERVED.
 */
export interface DerivedEvidenceItem {
  readonly postUrl: string;
  readonly postTitle: string;
  readonly probeId: ProbeId;
  /** A URL a human can open to check the claim. Always present. */
  readonly sourceUrl: string;
  readonly label: string | null;
  readonly referringUrl: string | null;
  /** eTLD+1 of the referrer, when one could be resolved. */
  readonly referringDomain: string | null;
  /** The referrer is the audited site itself — not outside pickup. */
  readonly selfCreated: boolean;
  /** The source claimed a match but returned no inspectable record. */
  readonly synthesized: boolean;
  readonly verdictBearing: boolean;
  readonly confidenceTier: "high" | "low";
}

/**
 * A probe that was queried once for the whole domain rather than per post.
 *
 * Reported separately, and never folded into a per-post receipt: a Hacker News hit
 * on the domain says somebody linked the site, not that they linked post #37.
 */
export interface DerivedDomainSignal {
  readonly probeId: ProbeId;
  readonly target: string;
  readonly status: CorpusRunStatus;
  readonly queryUrl: string;
  readonly evidenceCount: number;
  readonly referringDomains: readonly string[];
  /** Up to five inspectable records, so the report can link to real ones. */
  readonly sampleUrls: readonly string[];
}

export interface DerivedEvidenceLedger {
  readonly postEvidence: readonly DerivedEvidenceItem[];
  readonly domainSignals: readonly DerivedDomainSignal[];
}

export interface DerivedCorpusFile {
  readonly path: string;
  readonly records: number;
  readonly capturedAt?: string | null;
  readonly live: boolean;
}

/**
 * `blockedSources` names what could not be captured, and is rendered verbatim in
 * the persistent snapshot banner. It is always an array — never omitted.
 */
export interface DerivedCorpusHealth {
  readonly version: string;
  readonly generatedAt: string;
  readonly files: readonly DerivedCorpusFile[];
  readonly blockedSources: readonly string[];
}
