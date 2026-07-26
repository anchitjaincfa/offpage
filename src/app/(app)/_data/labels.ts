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

/** Guardrail literal from PLAN v2. A match below this is never pitchable. */
export const MIN_MATCH_SCORE = 75;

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
