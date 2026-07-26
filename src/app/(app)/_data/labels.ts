/**
 * Pure vocabulary shared by server and client components.
 *
 * Split out of `view-models.ts` on purpose: that module imports the corpus
 * derivation layer, so a client component importing a *value* from it would drag
 * server-only code into the browser bundle. Everything here is inert data.
 */

import type { OpportunityKind } from "@/db/schema/growth";
import type { Verdict } from "@/contracts/audit";
import type { ContactSourceKind } from "@/contracts/views";
// Type-only namespace import: fully erased at compile time, so the matcher and its BM25F
// index never reach a client bundle. It exists purely to type-check the literal below.
import type * as Matcher from "@/lib/matcher/match";

/**
 * A match below this is never pitchable.
 *
 * The value is owned by `MIN_PITCHABLE_SCORE` in `@/lib/matcher/match`, which carries the
 * measured distribution and precision curve behind it. It is repeated as a literal here
 * because this module is imported by client components and must stay free of runtime
 * dependencies — but the annotation pins it to the matcher's literal type, so the two
 * cannot drift: change one without the other and this line stops compiling.
 */
export const MIN_MATCH_SCORE: typeof Matcher.MIN_PITCHABLE_SCORE = 35;

/** Opportunity cards rendered per selected post on the Recovery Plan. */
export const OPPORTUNITIES_PER_POST = 5;

export const OPPORTUNITY_KIND_LABELS: Record<OpportunityKind, string> = {
  podcast: "Podcast",
  newsletter: "Newsletter",
  quote_request: "Quote request",
  resource_page: "Resource page",
  roundup: "Roundup",
};

// Declared in `@/contracts/views` so the server derivation layer and these
// client-safe labels share one union rather than two copies that can drift.
export type { ContactSourceKind };

export const CONTACT_SOURCE_LABELS: Record<ContactSourceKind, string> = {
  feed_owner: "Published in the outlet's own feed",
  public_page: "Listed on a public editorial page",
  user_supplied: "Supplied by you",
};

/**
 * "Unverified externally" is every verdict except OBSERVED — including INCOMPLETE,
 * because a probe that never completed did not verify anything either. It is not a
 * claim that no link exists.
 */
export function isUnverified(verdict: Verdict): boolean {
  return verdict !== "OBSERVED";
}
