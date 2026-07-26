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
  /** 0–100 share of posts with no observed external distribution. */
  readonly invisibilityScore: number;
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
  /** 0–100 composite. The guardrail engine refuses to pitch below 75. */
  readonly score: number;
  readonly rationale: string;
  readonly matchedTerms: readonly string[];
  readonly opportunity: DerivedOpportunity;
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
