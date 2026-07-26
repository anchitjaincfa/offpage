/**
 * Follow-up scheduling.
 *
 * Product rule (docs/DEBATE_round2_product.md, Guardrails):
 *   **max 1 follow-up, after 7 business days** · **immediate stop on reply,
 *   bounce or unsubscribe**.
 *
 * This module is the leaf of the pitch package: it owns the two follow-up
 * constants and all business-day arithmetic, and imports nothing. `guardrails.ts`
 * re-exports the constants so every enforced number is reachable from one place
 * without creating an import cycle.
 *
 * All arithmetic is UTC. Using local time would make "is this a business day?"
 * depend on the server's timezone, so a follow-up computed on a Vercel function
 * in UTC and re-computed on a laptop in UTC-7 could land on different dates.
 *
 * Known looseness: weekends only. Public holidays are not modelled — there is no
 * free, jurisdiction-correct holiday calendar we can ship, and guessing the
 * outlet's country would be worse than being honest that we skip weekends only.
 */

/* -------------------------------------------------------------------------- */
/* Enforced constants                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Product rule: "max 1 follow-up after 7 business days".
 * The delay is measured from the export/hand-off, not from approval.
 */
export const FOLLOW_UP_DELAY_BUSINESS_DAYS = 7;

/** Product rule: "max 1 follow-up". There is no second nudge, ever. */
export const MAX_FOLLOW_UPS = 1;

/**
 * Product rule: "immediate stop on reply, bounce, or unsubscribe".
 *
 * `declined` is included as well: a decline is a reply, and treating it as one
 * is strictly more conservative than the written rule.
 */
export const FOLLOW_UP_CANCELLING_EVENTS = [
  "replied",
  "bounced",
  "unsubscribed",
  "declined",
] as const;

export type FollowUpCancellingEvent =
  (typeof FOLLOW_UP_CANCELLING_EVENTS)[number];

const CANCELLING = new Set<string>(FOLLOW_UP_CANCELLING_EVENTS);

/* -------------------------------------------------------------------------- */
/* Business-day arithmetic (UTC)                                               */
/* -------------------------------------------------------------------------- */

const MS_PER_DAY = 86_400_000;

/** Monday–Friday in UTC. Weekends only; holidays are not modelled. */
export function isBusinessDayUtc(date: Date): boolean {
  const day = date.getUTCDay();
  return day >= 1 && day <= 5;
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

/** The next Monday–Friday strictly after `date`, preserving time of day. */
export function nextBusinessDayUtc(date: Date): Date {
  let cursor = addDaysUtc(date, 1);
  while (!isBusinessDayUtc(cursor)) cursor = addDaysUtc(cursor, 1);
  return cursor;
}

/**
 * Adds `count` business days, preserving the time of day.
 *
 * Counting starts the day *after* `start`: a Friday export plus one business
 * day is the following Monday. A non-positive count returns a copy of `start`.
 */
export function addBusinessDaysUtc(start: Date, count: number): Date {
  if (!Number.isFinite(count) || count <= 0) return new Date(start.getTime());
  let cursor = new Date(start.getTime());
  let remaining = Math.floor(count);
  while (remaining > 0) {
    cursor = nextBusinessDayUtc(cursor);
    remaining -= 1;
  }
  return cursor;
}

/**
 * Whole business days elapsed from `from` to `to`, counting the days *after*
 * `from` up to and including `to`. Negative when `to` precedes `from`.
 */
export function businessDaysBetweenUtc(from: Date, to: Date): number {
  if (to.getTime() === from.getTime()) return 0;
  const forward = to.getTime() > from.getTime();
  const [early, late] = forward ? [from, to] : [to, from];

  let count = 0;
  let cursor = addDaysUtc(startOfUtcDay(early), 1);
  const end = startOfUtcDay(late);
  while (cursor.getTime() <= end.getTime()) {
    if (isBusinessDayUtc(cursor)) count += 1;
    cursor = addDaysUtc(cursor, 1);
  }
  return forward ? count : -count;
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/* -------------------------------------------------------------------------- */
/* Follow-up planning                                                          */
/* -------------------------------------------------------------------------- */

export type FollowUpStatus =
  /** Nothing has been exported or handed off yet — there is nothing to follow up. */
  | "not_applicable"
  /** Due date computed and still in the future. */
  | "scheduled"
  /** Due date has passed; the single permitted follow-up may be prepared. */
  | "due"
  /** The contact replied, bounced, unsubscribed or declined. Permanently stopped. */
  | "cancelled"
  /** The one permitted follow-up has already been recorded as sent. */
  | "exhausted";

export interface PitchEventLike {
  readonly kind: string;
  readonly createdAt: Date;
}

export interface FollowUpInput {
  /** When the pitch reached `exported`/`handed_off`. Null before that. */
  readonly exportedAt: Date | null;
  /** Follow-ups the user has manually asserted were sent. */
  readonly followUpsSent: number;
  /** Events recorded against this pitch (see `pitch_events.kind`). */
  readonly events: readonly PitchEventLike[];
  readonly now: Date;
}

export interface FollowUpPlan {
  readonly status: FollowUpStatus;
  /** When the single permitted follow-up becomes due. Null when N/A or stopped. */
  readonly dueAt: Date | null;
  /** The event that stopped the sequence, if any. */
  readonly cancelledBy: FollowUpCancellingEvent | null;
  /** Human-readable explanation, shown in the outbox row. */
  readonly reason: string;
}

/** The first cancelling event on a pitch, if any. */
export function findCancellingEvent(
  events: readonly PitchEventLike[],
): PitchEventLike | null {
  const hits = events
    .filter((e) => CANCELLING.has(e.kind))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return hits.length > 0 ? hits[0] : null;
}

/** The due date for the single permitted follow-up. */
export function computeFollowUpDueAt(exportedAt: Date): Date {
  return addBusinessDaysUtc(exportedAt, FOLLOW_UP_DELAY_BUSINESS_DAYS);
}

/**
 * Decides whether the one permitted follow-up is scheduled, due, exhausted or
 * cancelled. Pure: every input is passed in, nothing is read from a clock or a
 * database.
 */
export function followUpPlan(input: FollowUpInput): FollowUpPlan {
  const cancelling = findCancellingEvent(input.events);
  if (cancelling) {
    return {
      status: "cancelled",
      dueAt: null,
      cancelledBy: cancelling.kind as FollowUpCancellingEvent,
      reason: `Stopped: the contact ${cancelling.kind} on ${cancelling.createdAt.toISOString()}. No follow-up will be prepared.`,
    };
  }

  if (!input.exportedAt) {
    return {
      status: "not_applicable",
      dueAt: null,
      cancelledBy: null,
      reason:
        "Nothing has been exported or handed off yet, so no follow-up clock is running.",
    };
  }

  if (input.followUpsSent >= MAX_FOLLOW_UPS) {
    return {
      status: "exhausted",
      dueAt: null,
      cancelledBy: null,
      reason: `The ${MAX_FOLLOW_UPS} permitted follow-up has already been recorded. There is no second one.`,
    };
  }

  const dueAt = computeFollowUpDueAt(input.exportedAt);
  const isDue = input.now.getTime() >= dueAt.getTime();
  return {
    status: isDue ? "due" : "scheduled",
    dueAt,
    cancelledBy: null,
    reason: isDue
      ? `Due since ${dueAt.toISOString()} (${FOLLOW_UP_DELAY_BUSINESS_DAYS} business days after export). This is the only follow-up permitted.`
      : `Scheduled for ${dueAt.toISOString()} (${FOLLOW_UP_DELAY_BUSINESS_DAYS} business days after export, weekends skipped).`,
  };
}
