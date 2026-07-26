/**
 * Audit and verdict vocabulary. FROZEN.
 *
 * The verdict names are a product decision, not a naming preference. An earlier draft
 * used EARNED/FAINT/INVISIBLE/UNKNOWN, which was rejected in review: "earned" asserts
 * something we cannot prove (the signal may be self-created) and "invisible" asserts a
 * negative we have no index to establish. These four names each describe what we
 * actually observed.
 */

export const VERDICTS = [
  /** At least one high-confidence, third-party signal. */
  "OBSERVED",
  /** Only low-confidence or plausibly self-created signals. */
  "WEAK",
  /** Every verdict-bearing probe completed and returned nothing. */
  "NO_EVIDENCE_FOUND",
  /** A probe errored or was rate-limited. Absence was never established. */
  "INCOMPLETE",
] as const;

export type Verdict = (typeof VERDICTS)[number];

export interface VerdictPresentation {
  readonly label: string;
  /** Longer phrasing for report prose. Never states more than we know. */
  readonly statement: string;
  readonly tone: "positive" | "caution" | "negative" | "neutral";
}

export const VERDICT_PRESENTATION: Record<Verdict, VerdictPresentation> = {
  OBSERVED: {
    label: "Observed",
    statement: "Outside pickup confirmed by at least one independent source.",
    tone: "positive",
  },
  WEAK: {
    label: "Weak",
    statement:
      "Only low-confidence or possibly self-created signals were found.",
    tone: "caution",
  },
  NO_EVIDENCE_FOUND: {
    label: "No evidence found",
    statement:
      "Every completed probe came back empty. This is not proof that no link exists.",
    tone: "negative",
  },
  INCOMPLETE: {
    label: "Incomplete",
    statement:
      "One or more probes could not complete, so absence was not established.",
    tone: "neutral",
  },
};

/* -------------------------------------------------------------------------- */
/* Audit lifecycle                                                             */
/* -------------------------------------------------------------------------- */

export const AUDIT_STATES = [
  "queued",
  "crawling",
  "probing",
  "scoring",
  "succeeded",
  "succeeded_with_warnings",
  "cancel_requested",
  "cancelled",
  "failed",
] as const;

export type AuditState = (typeof AUDIT_STATES)[number];

export const TERMINAL_AUDIT_STATES: readonly AuditState[] = [
  "succeeded",
  "succeeded_with_warnings",
  "cancelled",
  "failed",
];

/**
 * Legal transitions. A terminal audit is immutable — a rerun creates a child audit
 * with `parentAuditId`, and later truth (an owner-supplied mention, a verified
 * placement) is recorded as an append-only override rather than by editing history.
 */
export const AUDIT_TRANSITIONS: Record<AuditState, readonly AuditState[]> = {
  queued: ["crawling", "cancel_requested", "failed"],
  crawling: ["probing", "cancel_requested", "failed"],
  probing: ["scoring", "cancel_requested", "failed"],
  scoring: ["succeeded", "succeeded_with_warnings", "cancel_requested", "failed"],
  cancel_requested: ["cancelled"],
  succeeded: [],
  succeeded_with_warnings: [],
  cancelled: [],
  failed: [],
};

export function canTransition(from: AuditState, to: AuditState): boolean {
  return AUDIT_TRANSITIONS[from].includes(to);
}

export function isTerminal(state: AuditState): boolean {
  return TERMINAL_AUDIT_STATES.includes(state);
}

/**
 * A single probe failure yields `succeeded_with_warnings`, never `failed`.
 * `failed` means we could not produce a meaningful inventory at all.
 */
export function resolveTerminalState(args: {
  hasInventory: boolean;
  probeErrors: number;
}): AuditState {
  if (!args.hasInventory) return "failed";
  return args.probeErrors > 0 ? "succeeded_with_warnings" : "succeeded";
}

/* -------------------------------------------------------------------------- */
/* Content triage                                                              */
/* -------------------------------------------------------------------------- */

export const GRAVEYARD_BUCKETS = [
  "worth_rescuing",
  "needs_stronger_angle",
  "too_promotional",
  "outdated",
  "not_pitchable",
] as const;

export type GraveyardBucket = (typeof GRAVEYARD_BUCKETS)[number];

export const GRAVEYARD_LABELS: Record<GraveyardBucket, string> = {
  worth_rescuing: "Worth rescuing",
  needs_stronger_angle: "Needs a stronger angle",
  too_promotional: "Too promotional",
  outdated: "Outdated",
  not_pitchable: "Not pitchable",
};

/* -------------------------------------------------------------------------- */
/* Changepoint                                                                 */
/* -------------------------------------------------------------------------- */

export type ChangepointStatus =
  | "detected"
  | "insufficient_history"
  | "no_change_detected";

/**
 * A detected publishing surge is NOT proof of an AI-stack rollout date. The two are
 * always presented as separate facts and the buyer confirms the real date.
 */
export interface ChangepointResult {
  readonly status: ChangepointStatus;
  readonly date: string | null;
  readonly ratio: number | null;
  readonly bicDelta: number | null;
  /** Always populated, including when the gates fail — this is the honest fallback. */
  readonly cadenceLast90: number;
  readonly cadencePrior90: number;
  readonly medianIntervalDays: number | null;
  readonly explanation: string;
}

/** Statistical gates. Below these, cadence "changepoints" are just fitted noise. */
export const CHANGEPOINT_GATES = {
  minPosts: 24,
  minSpanDays: 180,
  minPostsPerSide: 8,
  minDaysPerSide: 42,
  minBicImprovement: 6,
  minRatio: 1.75,
} as const;

export const SCORING_POLICY_VERSION = "scoring-policy-v1";
