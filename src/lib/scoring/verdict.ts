/**
 * Verdict policy v1 — the pure mapping from one post's probe results to a `Verdict`.
 *
 * The policy, restated exactly as it is enforced below:
 *
 *   any COMPLETED, VERDICT-BEARING, HIGH-confidence probe with a non-self-created hit
 *                                              → OBSERVED
 *   else any hit on a verdict-bearing probe    → WEAK   (low-confidence tier, or the only
 *                                                        evidence is plausibly self-created)
 *   else every applicable verdict-bearing probe completed and returned a miss
 *                                              → NO_EVIDENCE_FOUND
 *   else                                       → INCOMPLETE
 *
 * Three rules are load-bearing and are the reason this file exists at all:
 *
 *  1. The probe list is NEVER hardcoded here. Everything is derived from `PROBE_SET_V1`
 *     via each probe's `verdictBearing` / `confidenceTier` metadata. Adding a probe to
 *     the contract must not require editing the scorer.
 *  2. A CONTEXTUAL probe (`verdictBearing: false`, e.g. Wayback) can never move a
 *     verdict — not even to WEAK. Knowing a page was archived says nothing about who
 *     linked to it. Contextual probes are counted and reported separately so the
 *     receipt denominator stays honest.
 *  3. `error` and `unsupported` are not misses. A verdict-bearing probe that errored
 *     means absence was never established, which is exactly what INCOMPLETE means.
 */

import { SCORING_POLICY_VERSION, type Verdict } from "@/contracts/audit";
import {
  PROBE_SET_V1,
  getProbe,
  type ProbeDescriptor,
  type ProbeId,
} from "@/contracts/probes";
import type { Evidence, ProbeResult } from "@/lib/probes/types";

export { SCORING_POLICY_VERSION };

/** Declaration order of the frozen probe set, used only to make output deterministic. */
const PROBE_ORDER: readonly ProbeId[] = PROBE_SET_V1.map((probe) => probe.id);

/** One probe's outcome for one post. `ProbeResult` carries no id, so it is paired here. */
export interface PostProbeOutcome {
  readonly probeId: ProbeId;
  readonly result: ProbeResult;
}

export interface VerdictInput {
  readonly outcomes: readonly PostProbeOutcome[];
  /**
   * The probes this audit INTENDED to run for this post (e.g. `ZERO_KEY_PROBES` when no
   * Bing credential is connected). A probe that was intended but produced no outcome at
   * all is applicable-but-not-completed, which forces INCOMPLETE rather than silently
   * shrinking the denominator.
   *
   * Omit it and the intended set is inferred from the outcomes present — correct for a
   * fully-recorded audit, wrong (optimistic) for a partially-recorded one, so the audit
   * worker should always pass it explicitly.
   */
  readonly intendedProbeIds?: readonly ProbeId[];
}

/**
 * The verdict plus every count the evidence receipt needs. The first three fields are
 * named to match `formatReceipt()` in `@/contracts/probes` so it can be spread directly.
 */
export interface VerdictReceipt {
  readonly verdict: Verdict;
  readonly policyVersion: typeof SCORING_POLICY_VERSION;
  /**
   * Verdict-bearing probes that returned at least one piece of evidence.
   *
   * Deliberately probe-level, not evidence-level: the receipt renders as
   * "N hits / M verdict-bearing probes", and a ratio whose numerator could exceed its
   * denominator reads as a bug. Raw evidence volume is `evidenceCount`.
   */
  readonly hits: number;
  readonly verdictBearingCompleted: number;
  readonly contextualCompleted: number;
  /** Verdict-bearing probes that were applicable, whether or not they completed. */
  readonly verdictBearingApplicable: number;
  /** Total evidence items across verdict-bearing hits. Can exceed `hits`. */
  readonly evidenceCount: number;
  /** Evidence items not flagged `selfCreated`. Zero here is what caps a post at WEAK. */
  readonly independentEvidenceCount: number;
  /** Verdict-bearing probes that were applicable but produced no completed result. */
  readonly incompleteProbeIds: readonly ProbeId[];
  /** One line explaining the branch taken. Persisted into `auditPostVerdicts.rationale`. */
  readonly reason: string;
}

/**
 * Preference order when the same probe id appears more than once (a retry that was
 * recorded twice, a cached result racing a live one). A hit is the most informative
 * outcome and a hit cannot exist without evidence, so preferring it never invents a
 * signal — it only avoids discarding one that was genuinely observed.
 */
const STATUS_RANK: Readonly<Record<ProbeResult["status"], number>> = {
  hit: 3,
  miss: 2,
  error: 1,
  unsupported: 0,
};

/** `hit` and `miss` are the only statuses that establish anything. */
function isCompleted(result: ProbeResult): boolean {
  return result.status === "hit" || result.status === "miss";
}

/**
 * Evidence the site owner could not plausibly have created. This is the distinction that
 * separates OBSERVED from WEAK: an author's own Hacker News submission is a signal, but
 * it is not outside pickup.
 */
function independentEvidence(evidence: readonly Evidence[]): readonly Evidence[] {
  return evidence.filter((item) => item.selfCreated !== true);
}

/** Verdict-bearing probes among an intended set. Used for the evidence-confidence denominator. */
export function verdictBearingProbes(
  intended: readonly ProbeId[],
): readonly ProbeDescriptor[] {
  return intended.map(getProbe).filter((probe) => probe.verdictBearing);
}

export function computeVerdict(input: VerdictInput): VerdictReceipt {
  const byProbe = new Map<ProbeId, ProbeResult>();
  for (const outcome of input.outcomes) {
    const existing = byProbe.get(outcome.probeId);
    if (
      existing === undefined ||
      STATUS_RANK[outcome.result.status] > STATUS_RANK[existing.status]
    ) {
      byProbe.set(outcome.probeId, outcome.result);
    }
  }

  // Union of "what we meant to run" and "what actually reported". A probe that reported
  // without being intended is still evidence and must not be dropped.
  const considered = new Set<ProbeId>(input.intendedProbeIds ?? []);
  for (const id of byProbe.keys()) considered.add(id);

  let hits = 0;
  let verdictBearingCompleted = 0;
  let contextualCompleted = 0;
  let verdictBearingApplicable = 0;
  let evidenceCount = 0;
  let independentEvidenceCount = 0;
  let observedProbeId: ProbeId | null = null;
  let weakProbeId: ProbeId | null = null;
  let allApplicableMissed = true;
  const incompleteProbeIds: ProbeId[] = [];

  // Iterate in PROBE_SET_V1 declaration order so the chosen `reason` and the
  // `incompleteProbeIds` list are deterministic regardless of the order the runner
  // recorded outcomes in.
  const orderedIds = [...considered].sort(
    (a, b) => PROBE_ORDER.indexOf(a) - PROBE_ORDER.indexOf(b),
  );

  for (const probeId of orderedIds) {
    const descriptor = getProbe(probeId);
    const result = byProbe.get(probeId);

    // `unsupported` means the probe declined this subject (e.g. no credential). It is
    // not applicable, so it neither completes nor blocks NO_EVIDENCE_FOUND.
    if (result !== undefined && result.status === "unsupported") continue;

    if (!descriptor.verdictBearing) {
      if (result !== undefined && isCompleted(result)) contextualCompleted += 1;
      continue;
    }

    verdictBearingApplicable += 1;

    if (result === undefined || !isCompleted(result)) {
      incompleteProbeIds.push(probeId);
      allApplicableMissed = false;
      continue;
    }

    verdictBearingCompleted += 1;

    if (result.status === "miss") continue;

    allApplicableMissed = false;
    hits += 1;
    evidenceCount += result.evidence.length;
    const independent = independentEvidence(result.evidence);
    independentEvidenceCount += independent.length;

    if (
      observedProbeId === null &&
      descriptor.confidenceTier === "high" &&
      independent.length > 0
    ) {
      observedProbeId = probeId;
    }
    if (weakProbeId === null) weakProbeId = probeId;
  }

  const base = {
    policyVersion: SCORING_POLICY_VERSION,
    hits,
    verdictBearingCompleted,
    contextualCompleted,
    verdictBearingApplicable,
    evidenceCount,
    independentEvidenceCount,
    incompleteProbeIds,
  } as const;

  if (observedProbeId !== null) {
    return {
      ...base,
      verdict: "OBSERVED",
      reason: `${getProbe(observedProbeId).displayName} returned independent evidence.`,
    };
  }

  if (weakProbeId !== null) {
    const descriptor = getProbe(weakProbeId);
    const cause =
      independentEvidenceCount === 0
        ? "every signal found was plausibly created by the site owner"
        : `${descriptor.displayName} is a low-confidence source`;
    return { ...base, verdict: "WEAK", reason: `Signals were found, but ${cause}.` };
  }

  // NO_EVIDENCE_FOUND requires at least one applicable probe to have actually completed.
  // Zero completed probes is never "we looked and found nothing".
  if (allApplicableMissed && verdictBearingCompleted > 0) {
    return {
      ...base,
      verdict: "NO_EVIDENCE_FOUND",
      reason: `All ${verdictBearingCompleted} verdict-bearing probes completed and returned nothing.`,
    };
  }

  const blocked =
    incompleteProbeIds.length > 0
      ? incompleteProbeIds.map((id) => getProbe(id).displayName).join(", ")
      : "no verdict-bearing probe";
  return {
    ...base,
    verdict: "INCOMPLETE",
    reason: `Absence was not established: ${blocked} did not complete.`,
  };
}
