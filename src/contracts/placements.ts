/**
 * Placement tracker vocabulary. Client-safe: pure data only.
 *
 * The stage list mirrors `placements.stage` in `src/db/schema/growth.ts`, and the
 * verification status list mirrors `placement_verifications.status`. Neither may
 * be redefined anywhere else.
 *
 * ── Why `verified` is a separate stage from `live` ──────────────────────────
 * `live` is what a person told us. `verified` is what we saw ourselves: we
 * fetched the page, parsed it, and found an anchor pointing at the post. Only the
 * second one is allowed to move a verdict, and only as an append-only override on
 * top of the original audit — never by editing it.
 */

export const PLACEMENT_STAGES = [
  "queued",
  "pitched",
  "replied",
  "booked",
  "live",
  "verified",
] as const;

export type PlacementStage = (typeof PLACEMENT_STAGES)[number];

export interface PlacementStagePresentation {
  readonly label: string;
  readonly description: string;
}

export const PLACEMENT_STAGE_PRESENTATION: Record<
  PlacementStage,
  PlacementStagePresentation
> = {
  queued: {
    label: "Queued",
    description:
      "A post and an outlet the matcher paired. Nothing has left the app for it yet.",
  },
  pitched: {
    label: "Pitched",
    description:
      "You exported the pitch and sent it yourself. Offpage recorded the export, not a send.",
  },
  replied: {
    label: "Replied",
    description:
      "The outlet came back. Every further pitch to this contact stops immediately.",
  },
  booked: {
    label: "Booked",
    description: "A recording, an issue slot or an edit is agreed but not published.",
  },
  live: {
    label: "Live",
    description:
      "Someone says the page is published. Nothing has been checked yet, so no verdict moves.",
  },
  verified: {
    label: "Verified",
    description:
      "We fetched the page and found an anchor pointing at the post. This is the only stage that can override a verdict.",
  },
};

/**
 * Verification outcomes. `link_missing` and `page_gone` are separate on purpose:
 * a live page without the link is a different fact from a page that is not there.
 */
export const VERIFICATION_STATUSES = [
  "verified",
  "link_missing",
  "page_gone",
  "blocked",
  "error",
] as const;

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export interface VerificationStatusPresentation {
  readonly label: string;
  readonly description: string;
  readonly tone: "positive" | "negative" | "caution" | "neutral";
}

export const VERIFICATION_STATUS_PRESENTATION: Record<
  VerificationStatus,
  VerificationStatusPresentation
> = {
  verified: {
    label: "Verified",
    description:
      "The page loaded and carries at least one anchor resolving to the target post.",
    tone: "positive",
  },
  link_missing: {
    label: "No link found",
    description:
      "The page loaded and parsed, and no anchor on it resolves to the target post.",
    tone: "negative",
  },
  page_gone: {
    label: "Page gone",
    description: "The server answered 404 or 410. There is nothing to verify.",
    tone: "negative",
  },
  blocked: {
    label: "Blocked",
    description:
      "robots.txt disallowed the fetch, or the address failed the outbound network policy. Nothing was established either way.",
    tone: "caution",
  },
  error: {
    label: "Could not check",
    description:
      "The fetch timed out, failed, or the response was too large to read. Absence was never established.",
    tone: "caution",
  },
};

/** Only this outcome may raise a verdict override. */
export function movesVerdict(status: VerificationStatus): boolean {
  return status === "verified";
}
