/**
 * One-change Poisson-rate segmentation over publication dates.
 *
 * WHAT THIS DOES AND DOES NOT CLAIM
 * ---------------------------------
 * It finds the single date that best splits a blog's publishing history into two
 * constant-rate segments, and then refuses to report it unless every gate in
 * `CHANGEPOINT_GATES` passes. A detected surge is a fact about publishing cadence. It is
 * NOT evidence of an AI-stack rollout, a strategy change, or anything else — the buyer
 * confirms the real date. When the gates fail we say so and fall back to two plain
 * counts, because a fitted split on thin data is noise wearing a lab coat.
 *
 * THE MODEL
 * ---------
 * Treat posts as events of a homogeneous Poisson process observed on the window
 * [t_first, t_last], of length T days, containing n events. For a homogeneous Poisson
 * process the log-likelihood of the observed event times, up to a constant that does not
 * depend on λ (and therefore cancels in every comparison below), is
 *
 *     ll(λ) = n·ln(λ) − λ·T
 *
 * One-rate model (k = 1 free parameter, λ):
 *     λ̂ = n / T
 *     ll₁ = n·ln(n/T) − n                       [substituting λ̂ gives λ̂·T = n]
 *
 * Two-rate model (k = 3 free parameters: λ₁, λ₂, and the split date τ):
 *     segment 1 = [t_first, τ)  with n₁ events over d₁ days,  λ̂₁ = n₁/d₁
 *     segment 2 = [τ, t_last]   with n₂ events over d₂ days,  λ̂₂ = n₂/d₂
 *     ll₂ = n₁·ln(λ̂₁) − n₁ + n₂·ln(λ̂₂) − n₂ = n₁·ln(λ̂₁) + n₂·ln(λ̂₂) − n
 *
 * BIC = k·ln(n) − 2·ll, so the improvement of the two-rate model over the one-rate model
 * is
 *
 *     ΔBIC = BIC₁ − BIC₂ = 2·(ll₂ − ll₁) − (k₂ − k₁)·ln(n)
 *                        = 2·(ll₂ − ll₁) − 2·ln(n)
 *
 * because the two-rate model spends exactly 2 extra parameters. Positive ΔBIC favours
 * two rates; the gate demands ΔBIC > 6, which is the conventional "strong evidence"
 * threshold. The penalty term is constant across candidate splits, so maximising ΔBIC
 * and maximising ll₂ pick the same date.
 *
 * KNOWN BIASES, STATED RATHER THAN HIDDEN
 * ---------------------------------------
 *  - The observation window is bounded by the first and last post, so n events are
 *    counted over what is really n−1 inter-post intervals. Every rate is inflated by
 *    roughly n/(n−1); the bias is present in both models and largely cancels in the
 *    ratio and in ΔBIC.
 *  - Because the window ends at the last post, a site that simply STOPPED publishing has
 *    no changepoint to find — the silence is outside the window. That is precisely what
 *    the last-90d vs prior-90d fallback is for, and it is always reported.
 *  - Posts are assumed independent. Real blogs publish in bursts (conference weeks,
 *    launch weeks), which inflates ΔBIC. The ≥1.75× ratio gate is the blunt instrument
 *    that keeps a single burst from being sold as a trend.
 *  - Date-only publication timestamps land every post of a day on the same instant, so
 *    the finest resolvable split is one day.
 */

import { CHANGEPOINT_GATES, type ChangepointResult } from "@/contracts/audit";

const MS_PER_DAY = 86_400_000;

/** The two-rate model spends λ₁, λ₂ and τ where the one-rate model spent only λ. */
const EXTRA_PARAMETERS = 2;

/** Reporting windows for the honest fallback. 90 days ≈ one publishing quarter. */
const FALLBACK_WINDOW_DAYS = 90;

/** The phrase the product spec requires whenever the data cannot support a split. */
const INSUFFICIENT_PHRASE = "insufficient history to locate a changepoint.";

export interface ChangepointInput {
  /** ISO 8601 publication timestamps. Nulls and unparseable values are dropped. */
  readonly publishedAt: readonly (string | null | undefined)[];
  /** Injected so the fallback windows are reproducible. Never `Date.now()` in here. */
  readonly now: Date;
}

interface Candidate {
  readonly splitMs: number;
  readonly postsBefore: number;
  readonly postsAfter: number;
  readonly daysBefore: number;
  readonly daysAfter: number;
  readonly rateBefore: number;
  readonly rateAfter: number;
  readonly ratio: number;
  readonly logLikelihood: number;
  readonly bicDelta: number;
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Sorted, valid epoch-millisecond timestamps. */
function parseDates(values: readonly (string | null | undefined)[]): number[] {
  const parsed: number[] = [];
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0) continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) parsed.push(ms);
  }
  return parsed.sort((a, b) => a - b);
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

interface Fallback {
  readonly cadenceLast90: number;
  readonly cadencePrior90: number;
  readonly medianIntervalDays: number | null;
}

/**
 * Always computed, whatever the gates decide. These three numbers are the part of the
 * output a non-statistician can check by hand against their own CMS.
 */
function computeFallback(sorted: readonly number[], now: Date): Fallback {
  const nowMs = now.getTime();
  const window = FALLBACK_WINDOW_DAYS * MS_PER_DAY;
  const recentFloor = nowMs - window;
  const priorFloor = nowMs - 2 * window;

  let cadenceLast90 = 0;
  let cadencePrior90 = 0;
  for (const ms of sorted) {
    if (ms > nowMs) continue; // future-dated posts are excluded from both windows
    if (ms > recentFloor) cadenceLast90 += 1;
    else if (ms > priorFloor) cadencePrior90 += 1;
  }

  const intervals: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    intervals.push((sorted[i] - sorted[i - 1]) / MS_PER_DAY);
  }
  const medianInterval = median(intervals);

  return {
    cadenceLast90,
    cadencePrior90,
    medianIntervalDays: medianInterval === null ? null : round(medianInterval, 2),
  };
}

function describeCadence(fallback: Fallback): string {
  const { cadenceLast90, cadencePrior90, medianIntervalDays } = fallback;
  const interval =
    medianIntervalDays === null
      ? "There are too few posts to measure a typical gap between them."
      : `The typical gap between posts is ${medianIntervalDays} days.`;
  return `${cadenceLast90} posts in the last 90 days versus ${cadencePrior90} in the 90 days before that. ${interval}`;
}

function oneRateLogLikelihood(n: number, days: number): number {
  // ll₁ = n·ln(n/T) − n
  return n * Math.log(n / days) - n;
}

function buildCandidates(sorted: readonly number[]): Candidate[] {
  const n = sorted.length;
  const firstMs = sorted[0];
  const lastMs = sorted[n - 1];
  const spanDays = (lastMs - firstMs) / MS_PER_DAY;
  const ll1 = oneRateLogLikelihood(n, spanDays);
  const penalty = EXTRA_PARAMETERS * Math.log(n);

  const candidates: Candidate[] = [];

  for (let i = 1; i < n; i += 1) {
    const splitMs = sorted[i];
    // Split BEFORE this post: segment 2 opens with it. Only distinct timestamps are
    // candidates — posts sharing a publication instant cannot be separated, and because
    // `sorted` is ascending this single check also skips every later duplicate.
    if (splitMs === sorted[i - 1]) continue;

    const postsBefore = i;
    const postsAfter = n - i;
    const daysBefore = (splitMs - firstMs) / MS_PER_DAY;
    const daysAfter = (lastMs - splitMs) / MS_PER_DAY;

    // Per-side gates are applied here rather than after fitting: they also guarantee
    // n_i > 0 and d_i > 0, so no ln(0) or division by zero can reach the likelihood.
    if (postsBefore < CHANGEPOINT_GATES.minPostsPerSide) continue;
    if (postsAfter < CHANGEPOINT_GATES.minPostsPerSide) continue;
    if (daysBefore < CHANGEPOINT_GATES.minDaysPerSide) continue;
    if (daysAfter < CHANGEPOINT_GATES.minDaysPerSide) continue;

    const rateBefore = postsBefore / daysBefore;
    const rateAfter = postsAfter / daysAfter;
    const logLikelihood =
      postsBefore * Math.log(rateBefore) + postsAfter * Math.log(rateAfter) - n;

    candidates.push({
      splitMs,
      postsBefore,
      postsAfter,
      daysBefore,
      daysAfter,
      rateBefore,
      rateAfter,
      ratio: Math.max(rateBefore, rateAfter) / Math.min(rateBefore, rateAfter),
      logLikelihood,
      bicDelta: 2 * (logLikelihood - ll1) - penalty,
    });
  }

  return candidates;
}

function perWeek(ratePerDay: number): string {
  return (ratePerDay * 7).toFixed(1);
}

export function detectChangepoint(input: ChangepointInput): ChangepointResult {
  const sorted = parseDates(input.publishedAt);
  const fallback = computeFallback(sorted, input.now);
  const dropped = input.publishedAt.length - sorted.length;
  const droppedNote =
    dropped > 0
      ? ` ${dropped} of ${input.publishedAt.length} posts carried no usable publication date and were left out.`
      : "";

  const insufficient = (why: string): ChangepointResult => ({
    status: "insufficient_history",
    date: null,
    ratio: null,
    bicDelta: null,
    ...fallback,
    explanation: `${why} — ${INSUFFICIENT_PHRASE} ${describeCadence(fallback)}${droppedNote}`,
  });

  const n = sorted.length;
  if (n < CHANGEPOINT_GATES.minPosts) {
    return insufficient(
      `Only ${n} dated posts, and at least ${CHANGEPOINT_GATES.minPosts} are needed to tell a real cadence change from ordinary randomness`,
    );
  }

  const spanDays = (sorted[n - 1] - sorted[0]) / MS_PER_DAY;
  if (spanDays < CHANGEPOINT_GATES.minSpanDays) {
    return insufficient(
      `These posts cover only ${Math.round(spanDays)} days, and at least ${CHANGEPOINT_GATES.minSpanDays} are needed`,
    );
  }

  const candidates = buildCandidates(sorted);
  if (candidates.length === 0) {
    return insufficient(
      `No split date leaves at least ${CHANGEPOINT_GATES.minPostsPerSide} posts and ${CHANGEPOINT_GATES.minDaysPerSide} days on both sides — the posts are bunched into one part of the history`,
    );
  }

  // Maximum-likelihood split. The BIC penalty is identical for every candidate, so this
  // is equivalently the maximum-ΔBIC split.
  let best = candidates[0];
  for (const candidate of candidates) {
    if (candidate.logLikelihood > best.logLikelihood) best = candidate;
  }

  const bicDelta = round(best.bicDelta, 3);
  const ratio = round(best.ratio, 3);
  const date = new Date(best.splitMs).toISOString();
  const direction = best.rateAfter > best.rateBefore ? "sped up" : "slowed down";

  if (
    best.bicDelta <= CHANGEPOINT_GATES.minBicImprovement ||
    best.ratio < CHANGEPOINT_GATES.minRatio
  ) {
    // Report the best fit and why it was rejected. The date is withheld deliberately:
    // a rejected split is not a changepoint and must never be rendered as one.
    const failed: string[] = [];
    if (best.bicDelta <= CHANGEPOINT_GATES.minBicImprovement) {
      failed.push(
        `the two-rate explanation is only ${bicDelta} better than the one-rate explanation (needs more than ${CHANGEPOINT_GATES.minBicImprovement})`,
      );
    }
    if (best.ratio < CHANGEPOINT_GATES.minRatio) {
      failed.push(
        `the cadence changes by ${ratio}× (needs at least ${CHANGEPOINT_GATES.minRatio}×)`,
      );
    }
    return {
      status: "no_change_detected",
      date: null,
      ratio,
      bicDelta,
      ...fallback,
      explanation: `Publishing looks steady across all ${n} posts: ${failed.join(" and ")}. ${describeCadence(fallback)}${droppedNote}`,
    };
  }

  return {
    status: "detected",
    date,
    ratio,
    bicDelta,
    ...fallback,
    explanation: `Publishing ${direction} around ${date.slice(0, 10)}: ${perWeek(best.rateBefore)} posts/week across the ${Math.round(best.daysBefore)} days before, ${perWeek(best.rateAfter)} posts/week across the ${Math.round(best.daysAfter)} days after — a ${ratio}× change. Splitting the history there explains the dates far better than assuming one steady rate (score ${bicDelta}, anything above ${CHANGEPOINT_GATES.minBicImprovement} counts as strong). This is a change in publishing cadence only; it is not evidence of why.${droppedNote}`,
  };
}
