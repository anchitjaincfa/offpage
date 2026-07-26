/**
 * One review pass over a draft: guardrails, spam signals, claim locks, and which
 * grounded facts survived the reviewer's edits.
 *
 * This module exists because the SAME evaluation has to happen in three places —
 * when the outbox queue is built on the server, live in the browser as a reviewer
 * types, and again in the export route before a file is produced — and three
 * hand-assembled `GuardrailInput` objects would drift apart. It is pure and
 * client-safe: no clock (`nowIso` is passed), no I/O, no `server-only`.
 *
 * `ReviewContext` is deliberately serialisable — ISO strings rather than `Date`
 * objects — because it crosses the server/client boundary as props and a `Date`
 * does not survive that trip.
 */
import { detectClaims, type ClaimAnalysis } from "./claims";
import type { PitchFact, PitchKind } from "./generate";
import {
  evaluateGuardrails,
  spamRiskBreakdown,
  type GuardrailDecision,
  type GuardrailInput,
  type GuardrailIntent,
  type SpamRiskBreakdown,
} from "./guardrails";

/** Mirrors `opportunity_contacts.source_kind`. Repeated locally to stay import-free. */
export type ReviewContactSourceKind =
  | "feed_owner"
  | "public_page"
  | "user_supplied";

export interface ReviewContact {
  readonly id: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly sourceKind: ReviewContactSourceKind;
  /** The URL that proves where the address was published. Null is a block. */
  readonly sourceUrl: string | null;
  /** ISO 8601, or null when this contact has never been pitched. */
  readonly lastPitchedAtIso: string | null;
}

export interface ReviewContext {
  readonly pitchId: string;
  readonly kind: PitchKind;
  /** The instant the decision is made against. The corpus uses its capture time. */
  readonly nowIso: string;
  readonly matchScore: number;
  readonly outletId: string;
  readonly outletName: string;
  /** ISO 8601, or null when this outlet has never been pitched. */
  readonly outletLastPitchedAtIso: string | null;
  readonly contact: ReviewContact | null;
  /**
   * New pitches this sender already created during the current business day,
   * NOT counting this one. Drives the daily cap.
   */
  readonly pitchesCreatedEarlierToday: number;
  /** Whoever approved it. Both fields are set together or neither is. */
  readonly approvedBy: string | null;
  readonly approvedAtIso: string | null;
}

export interface ReviewDraft {
  readonly subject: string;
  readonly body: string;
  /** The facts the generator grounded this draft in, before any editing. */
  readonly factsUsed: readonly PitchFact[];
  /** Claim sentences the reviewer has attached a source to by hand. */
  readonly acknowledgedClaims: readonly string[];
}

export interface PitchReview {
  readonly decision: GuardrailDecision;
  readonly spam: SpamRiskBreakdown;
  readonly claims: ClaimAnalysis;
  /** Fact ids whose exact value still appears in the edited text. */
  readonly factIdsPresent: readonly string[];
  /**
   * Fact ids the generator used that the reviewer has since edited out. Not an
   * error — but the grounding panel has to stop claiming them.
   */
  readonly factIdsRemoved: readonly string[];
}

/** Null-safe ISO → Date. An unparseable string is treated as absent. */
function toDate(iso: string | null): Date | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/**
 * Assembles the `GuardrailInput` for one draft.
 *
 * The empty collections are honest, not placeholders: this build ships no
 * database, so there is no suppression list, no recorded contact event and no
 * second workspace to collide with. The screen says so out loud rather than
 * implying those checks ran against real state.
 */
export function toGuardrailInput(
  context: ReviewContext,
  draft: ReviewDraft,
  intent: GuardrailIntent,
): GuardrailInput {
  const now = toDate(context.nowIso) ?? new Date(0);
  const approvedAt = toDate(context.approvedAtIso);
  // The engine treats approval as recorded only when BOTH the instant and the
  // approver are present. Half an approval is not an approval.
  const approved = Boolean(context.approvedBy && approvedAt);

  return {
    now,
    intent,
    pitch: {
      id: context.pitchId,
      kind: context.kind,
      subject: draft.subject,
      body: draft.body,
      factsUsed: draft.factsUsed,
      acknowledgedClaims: draft.acknowledgedClaims,
      isFollowUp: false,
      approvedAt: approved ? approvedAt : null,
      approvedByUserId: approved ? context.approvedBy : null,
      followUpDueAt: null,
    },
    match: { score: context.matchScore },
    contact: context.contact
      ? {
          id: context.contact.id,
          name: context.contact.name,
          emailNormalized: context.contact.email
            ? context.contact.email.trim().toLowerCase()
            : null,
          sourceKind: context.contact.sourceKind,
          sourceUrl: context.contact.sourceUrl,
          lastPitchedAt: toDate(context.contact.lastPitchedAtIso),
        }
      : null,
    outlet: {
      workspaceOpportunityId: context.outletId,
      name: context.outletName,
      lastPitchedAt: toDate(context.outletLastPitchedAtIso),
    },
    sender: {
      id: "outbox-reviewer",
      newPitchesThisBusinessDay: context.pitchesCreatedEarlierToday,
    },
    suppression: [],
    contactEvents: [],
    followUpsAlreadySent: 0,
    crossClientOutletUsage: [],
  };
}

/**
 * The full review. Call it on every keystroke if you like — it is pure and does
 * no more work than a handful of regexes over 180 words.
 */
export function reviewPitch(
  context: ReviewContext,
  draft: ReviewDraft,
  intent: GuardrailIntent = "draft_review",
): PitchReview {
  const decision = evaluateGuardrails(toGuardrailInput(context, draft, intent));

  const spam = spamRiskBreakdown({
    subject: draft.subject,
    body: draft.body,
    factsUsed: draft.factsUsed,
  });

  const claims = detectClaims(
    draft.body,
    draft.factsUsed,
    draft.acknowledgedClaims,
  );

  const text = `${draft.subject}\n${draft.body}`;
  const factIdsPresent: string[] = [];
  const factIdsRemoved: string[] = [];
  for (const fact of draft.factsUsed) {
    if (fact.value.length > 0 && text.includes(fact.value)) {
      factIdsPresent.push(fact.id);
    } else {
      factIdsRemoved.push(fact.id);
    }
  }

  return { decision, spam, claims, factIdsPresent, factIdsRemoved };
}

/**
 * Contact provenance, decided by one rule in one place.
 *
 * An address alone is `user_supplied`, which the guardrails refuse. An address
 * WITH the URL where the outlet published it is `public_page` — that is exactly
 * what "public editorial contacts only, with visible provenance" asks for, and
 * the reviewer supplying the proof is a legitimate way to satisfy it.
 */
export function classifySuppliedContact(
  email: string | null,
  sourceUrl: string | null,
): ReviewContactSourceKind {
  return email && sourceUrl ? "public_page" : "user_supplied";
}
