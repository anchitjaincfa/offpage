/**
 * View model for the 14-section audit report.
 *
 * The section list is fixed by `docs/DEBATE_round2_product.md` and is followed
 * literally. Everything below is either a re-shape of what the corpus derivation
 * layer returns or a presentation decision (ranking, scoping, sentence assembly)
 * that has no business living in the data layer.
 *
 * ── The two rules this file exists to enforce ───────────────────────────────
 *  1. **The headline never shortens.** It is assembled once, here, with the probe
 *     denominator in it, and the page renders `headline.sentence` verbatim. There
 *     is no code path that can produce "41 posts have no backlinks".
 *  2. **The changepoint and the AI rollout are two facts.** They are carried in
 *     separate fields, sourced separately, and when the statistical gates fail the
 *     honest fallback is printed instead of a fitted date.
 *
 * Server-only. Client components may `import type` from here but must never
 * import a value.
 */
import {
  GRAVEYARD_LABELS,
  VERDICTS,
  type ChangepointResult,
  type GraveyardBucket,
  type Verdict,
} from "@/contracts/audit";
import {
  CONTEXTUAL_PROBES,
  PROBE_SET_V1,
  VERDICT_BEARING_PROBES,
  formatReceipt,
  getProbe,
  type ProbeId,
} from "@/contracts/probes";
import type {
  DerivedAudit,
  DerivedDomainSignal,
  DerivedEvidenceItem,
  DerivedMatch,
  DerivedOpportunity,
  DerivedPostVerdict,
  DerivedProbeCoverage,
  DerivedSiteSummary,
} from "@/contracts/views";
import { MIN_PITCHABLE_SCORE } from "@/lib/matcher/match";
import {
  CONTACT_COOLDOWN_DAYS,
  MAX_FOLLOW_UPS,
  MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY,
  OUTLET_COOLDOWN_DAYS,
  FOLLOW_UP_DELAY_BUSINESS_DAYS,
} from "@/lib/pitch/guardrails";
import {
  corpusHealth,
  getAuditForSite,
  getEvidenceLedgerForSite,
  getMatchesForPost,
  getPostsWithVerdicts,
  getSites,
} from "@/server/corpus/derive";
import { buildOutboxQueue, type OutboxPitch } from "@/server/outbox/queue";

import { isUnverified } from "./labels";
import { describeChangepoint } from "./view-models";

/* -------------------------------------------------------------------------- */
/* Tunables — presentation only                                                */
/* -------------------------------------------------------------------------- */

/** Section 8. The brief says five. */
const RESCUE_CANDIDATES = 5;
/** Section 9. The brief says 25 named opportunities. */
const NAMED_OPPORTUNITIES = 25;
/** Section 10. The brief says three. */
const PITCHES_READY = 3;
/** Section 4. Rows in the printed heatmap before it is summarised instead. */
const HEATMAP_ROWS = 40;

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

export interface ReportHeadline {
  /** Posts inside the reporting window (see `windowClause`). */
  readonly postsInScope: number;
  readonly postsUnverified: number;
  readonly sharePercent: number;
  /** Whole captured inventory, for the reader who wants the wider number. */
  readonly postsTotalCaptured: number;
  /** Distinct verdict-bearing probes that completed at least once. */
  readonly probesCompleted: number;
  readonly probeNames: readonly string[];
  /** "Since 12 March 2026" or the honest unscoped alternative. */
  readonly windowClause: string;
  readonly windowIsDated: boolean;
  /**
   * The full sentence. Rendered verbatim by the page — there is deliberately no
   * short form of this string anywhere in the codebase.
   */
  readonly sentence: string;
}

export interface ReportComparisonRow {
  readonly slug: string;
  readonly name: string;
  readonly domain: string;
  readonly isSubject: boolean;
  readonly postsTotal: number;
  readonly postsObserved: number;
  /** Posts with observed outside pickup, per 100 published. */
  readonly observedPer100: number;
  readonly evidenceConfidence: number;
  readonly invisibilityScore: number | null;
  readonly determinatePosts: number;
}

export interface ReportGraveyardBucket {
  readonly bucket: GraveyardBucket;
  readonly label: string;
  readonly posts: readonly DerivedPostVerdict[];
}

export interface ReportRescueCandidate {
  readonly post: DerivedPostVerdict;
  readonly receipt: string;
  readonly matches: readonly DerivedMatch[];
  readonly pitchableMatches: number;
}

export interface ReportNamedOpportunity {
  readonly matchId: string;
  readonly postUrl: string;
  readonly postTitle: string;
  readonly score: number;
  readonly meetsPitchFloor: boolean;
  readonly rationale: string;
  readonly opportunity: DerivedOpportunity;
}

export interface ReportPlanPhase {
  readonly window: string;
  readonly title: string;
  readonly actions: readonly string[];
  /** Numbers that come from enforced constants or from the corpus. */
  readonly measured: readonly string[];
  /** Numbers that come from an assumption. Rendered under an explicit label. */
  readonly assumptions: readonly string[];
}

export interface ReportLimitation {
  readonly title: string;
  readonly body: string;
}

export interface ReportBaselineRow {
  readonly label: string;
  readonly value: string;
  readonly note: string;
}

export interface AuditReportData {
  readonly site: DerivedSiteSummary;
  readonly audit: DerivedAudit;
  readonly posts: readonly DerivedPostVerdict[];
  readonly headline: ReportHeadline;
  readonly verdictCounts: Readonly<Record<Verdict, number>>;

  /** 3 — the two facts, kept apart. */
  readonly changepoint: ChangepointResult;
  readonly changepointSentence: string;
  readonly aiRolloutDate: string | null;

  /** 4 */
  readonly heatmapPosts: readonly DerivedPostVerdict[];
  readonly heatmapTruncated: number;
  readonly probeColumns: readonly ProbeId[];

  /** 5 */
  readonly comparison: readonly ReportComparisonRow[];

  /** 6 */
  readonly earnedEvidence: readonly DerivedEvidenceItem[];
  readonly disqualifiedEvidence: readonly DerivedEvidenceItem[];
  readonly domainSignals: readonly DerivedDomainSignal[];

  /** 7 */
  readonly graveyard: readonly ReportGraveyardBucket[];

  /** 8 */
  readonly rescueCandidates: readonly ReportRescueCandidate[];

  /** 9 */
  readonly namedOpportunities: readonly ReportNamedOpportunity[];
  readonly namedWithPublicContact: number;

  /** 10 */
  readonly pitchesReady: readonly OutboxPitch[];

  /** 11 */
  readonly plan: readonly ReportPlanPhase[];

  /** 12 */
  readonly baseline: readonly ReportBaselineRow[];

  /** 13 */
  readonly limitations: readonly ReportLimitation[];
  readonly failedProbes: readonly DerivedProbeCoverage[];
  readonly unsupportedProbes: readonly DerivedProbeCoverage[];
  readonly blockedSources: readonly string[];

  readonly generatedFromCorpusVersion: string;
}

/* -------------------------------------------------------------------------- */
/* Assembly                                                                    */
/* -------------------------------------------------------------------------- */

export async function getAuditReportData(
  siteSlug: string,
): Promise<AuditReportData | null> {
  const [sites, audit, posts, ledger, health] = await Promise.all([
    getSites(),
    getAuditForSite(siteSlug),
    getPostsWithVerdicts(siteSlug),
    getEvidenceLedgerForSite(siteSlug),
    corpusHealth(),
  ]);

  const site = sites.find((candidate) => candidate.slug === siteSlug);
  if (!site || !audit) return null;

  /* ── 1. Headline ─────────────────────────────────────────────────────── */

  const { changepoint } = audit;
  const windowStart =
    changepoint.status === "detected" && changepoint.date !== null
      ? changepoint.date
      : null;

  // When we say "since <date>" the numbers must be about that window, or the
  // sentence is a lie with a date attached to it.
  const scoped = windowStart
    ? posts.filter(
        (post) => post.publishedAt !== null && post.publishedAt >= windowStart,
      )
    : posts;

  const scopedUnverified = scoped.filter((post) => isUnverified(post.verdict));

  const completedProbes = audit.probeCoverage.filter(
    (row) => row.completed > 0 && getProbe(row.probeId).verdictBearing,
  );
  const probeNames = completedProbes.map((row) => getProbe(row.probeId).displayName);

  const sharePercent =
    scoped.length > 0
      ? Math.round((scopedUnverified.length / scoped.length) * 100)
      : 0;

  const windowClause = windowStart
    ? `Since ${longDay(windowStart)}`
    : "Across the whole captured inventory";

  const headline: ReportHeadline = {
    postsInScope: scoped.length,
    postsUnverified: scopedUnverified.length,
    sharePercent,
    postsTotalCaptured: posts.length,
    probesCompleted: completedProbes.length,
    probeNames,
    windowClause,
    windowIsDated: windowStart !== null,
    sentence:
      completedProbes.length === 0
        ? `${windowClause}, ${scopedUnverified.length} of ${scoped.length} posts (${sharePercent}%) are unverified externally — and no verdict-bearing evidence probe completed for this audit at all, so that number reports the absence of an audit rather than the absence of a link.`
        : `${windowClause}, ${scopedUnverified.length} of ${scoped.length} posts (${sharePercent}%) show no verified outside mention or referral across ${completedProbes.length} successfully completed evidence ${completedProbes.length === 1 ? "probe" : "probes"}: ${probeNames.join(", ")}.`,
  };

  const verdictCounts: Record<Verdict, number> = {
    OBSERVED: 0,
    WEAK: 0,
    NO_EVIDENCE_FOUND: 0,
    INCOMPLETE: 0,
  };
  for (const post of posts) verdictCounts[post.verdict] += 1;

  /* ── 4. Evidence map ─────────────────────────────────────────────────── */

  const heatmapOrdered = [...posts].sort((a, b) => {
    const inspected =
      b.verdictBearingCompleted - a.verdictBearingCompleted;
    if (inspected !== 0) return inspected;
    return (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
  });
  const heatmapPosts = heatmapOrdered.slice(0, HEATMAP_ROWS);

  /* ── 5. Comparison set ───────────────────────────────────────────────── */

  const otherAudits = await Promise.all(
    sites.map((candidate) => getAuditForSite(candidate.slug)),
  );
  const comparison: ReportComparisonRow[] = [];
  sites.forEach((candidate, index) => {
    const other = otherAudits[index];
    if (!other) return;
    const total = other.scores.postsTotal;
    comparison.push({
      slug: candidate.slug,
      name: candidate.name,
      domain: candidate.domain,
      isSubject: candidate.slug === siteSlug,
      postsTotal: total,
      postsObserved: other.scores.postsObserved,
      observedPer100:
        total > 0 ? Math.round((other.scores.postsObserved / total) * 100) : 0,
      evidenceConfidence: other.scores.evidenceConfidence,
      invisibilityScore: other.scores.invisibilityScore,
      determinatePosts: other.scores.determinatePosts,
    });
  });
  comparison.sort((a, b) => b.observedPer100 - a.observedPer100);

  /* ── 6. What already earned attention ────────────────────────────────── */

  const earnedEvidence = ledger.postEvidence.filter(
    (item) =>
      item.verdictBearing &&
      !item.selfCreated &&
      !item.synthesized &&
      item.confidenceTier === "high",
  );
  const disqualifiedEvidence = ledger.postEvidence.filter(
    (item) => item.selfCreated || item.synthesized || item.confidenceTier === "low",
  );

  /* ── 7. Content graveyard ────────────────────────────────────────────── */

  const graveyard: ReportGraveyardBucket[] = (
    Object.keys(GRAVEYARD_LABELS) as GraveyardBucket[]
  ).map((bucket) => ({
    bucket,
    label: GRAVEYARD_LABELS[bucket],
    posts: posts.filter((post) => post.graveyardBucket === bucket),
  }));

  /* ── 8 & 9. Rescue candidates and named opportunities ────────────────── */

  const ranked = [...posts]
    .filter((post) => isUnverified(post.verdict))
    .sort(
      (a, b) =>
        (b.promotionReadiness ?? -1) - (a.promotionReadiness ?? -1) ||
        (b.commercialValue ?? -1) - (a.commercialValue ?? -1) ||
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
    )
    .slice(0, RESCUE_CANDIDATES);

  const rankedMatches = await Promise.all(
    ranked.map((post) => getMatchesForPost(post.postUrl)),
  );

  const rescueCandidates: ReportRescueCandidate[] = ranked.map((post, index) => {
    const matches = [...(rankedMatches[index] ?? [])].sort(
      (a, b) => b.score - a.score,
    );
    return {
      post,
      receipt: formatReceipt({
        hits: post.hitCount,
        verdictBearingCompleted: post.verdictBearingCompleted,
        contextualCompleted: post.contextualCompleted,
      }),
      matches: matches.slice(0, 5),
      pitchableMatches: matches.filter(
        (match) => match.score >= MIN_PITCHABLE_SCORE,
      ).length,
    };
  });

  const namedSeen = new Set<string>();
  const namedOpportunities: ReportNamedOpportunity[] = [];
  for (const [index, post] of ranked.entries()) {
    for (const match of [...(rankedMatches[index] ?? [])].sort(
      (a, b) => b.score - a.score,
    )) {
      if (namedOpportunities.length >= NAMED_OPPORTUNITIES) break;
      if (namedSeen.has(match.opportunity.id)) continue;
      namedSeen.add(match.opportunity.id);
      namedOpportunities.push({
        matchId: match.id,
        postUrl: post.postUrl,
        postTitle: post.title,
        score: match.score,
        meetsPitchFloor: match.score >= MIN_PITCHABLE_SCORE,
        rationale: match.rationale,
        opportunity: match.opportunity,
      });
    }
  }

  const namedWithPublicContact = namedOpportunities.filter(
    (entry) =>
      entry.opportunity.contactEmail !== null &&
      entry.opportunity.contactSourceUrl !== null,
  ).length;

  /* ── 10. Three pitches ready today ───────────────────────────────────── */

  const queue = await buildOutboxQueue(siteSlug);
  const pitchesReady = (queue?.pitches ?? [])
    .filter((pitch) => pitch.drafts.length > 0)
    .slice(0, PITCHES_READY);

  /* ── 11. Ninety-day plan ─────────────────────────────────────────────── */

  const plan = buildPlan({
    pitchableNamed: namedOpportunities.filter((entry) => entry.meetsPitchFloor)
      .length,
    namedWithPublicContact,
    rescueCount: rescueCandidates.length,
  });

  /* ── 12. Measurement baseline ────────────────────────────────────────── */

  const baseline: ReportBaselineRow[] = [
    {
      label: "Posts audited",
      value: String(audit.scores.postsTotal),
      note: `Discovered via ${audit.discovery.method} from ${audit.discovery.sourceUrl}.`,
    },
    {
      label: "Posts with observed outside pickup",
      value: String(audit.scores.postsObserved),
      note: "At least one high-confidence, third-party, verdict-bearing signal.",
    },
    {
      label: "Posts with no evidence found",
      value: String(audit.scores.postsNoEvidence),
      note: "Every applicable verdict-bearing probe completed and returned nothing.",
    },
    {
      label: "Posts incomplete",
      value: String(audit.scores.postsIncomplete),
      note: "A probe errored, was rate-limited or never ran. Absence was not established, so these are not counted as evidence of anything.",
    },
    {
      label: "Invisibility score",
      value:
        audit.scores.invisibilityScore === null
          ? "—"
          : `${audit.scores.invisibilityScore}%`,
      note: `Share of the ${audit.scores.determinatePosts} posts that reached a determinate verdict. INCOMPLETE posts are excluded from the denominator; when none is determinate this reads "—", never 0%.`,
    },
    {
      label: "Evidence confidence",
      value: `${audit.scores.evidenceConfidence}%`,
      note: "Share of the intended verdict-bearing probe matrix that actually completed. Coverage of the query, not coverage of the internet.",
    },
    {
      label: "Probe set",
      value: audit.probeSetVersion,
      note: `${VERDICT_BEARING_PROBES.length} verdict-bearing probes, ${CONTEXTUAL_PROBES.length} contextual. Re-measure against the same version or the numbers are not comparable.`,
    },
    {
      label: "Scoring policy",
      value: audit.scoringPolicyVersion,
      note: "The rules that turned evidence into verdicts. Changing it changes the score without anything changing on the internet.",
    },
    {
      label: "Snapshot captured",
      value: audit.capturedAt,
      note: "Every number in this report is as at this instant. Nothing here was fetched live.",
    },
  ];

  /* ── 13. Evidence and limitations ────────────────────────────────────── */

  const failedProbes = audit.probeCoverage.filter((row) => row.errors > 0);
  const unsupportedProbes = audit.probeCoverage.filter(
    (row) => row.unsupported > 0 || row.attempted === 0,
  );

  const limitations = buildLimitations({
    audit,
    posts,
    verdictCounts,
    failedProbes,
    unsupportedProbes,
    blockedSources: health.blockedSources,
    disqualified: disqualifiedEvidence.length,
  });

  return {
    site,
    audit,
    posts,
    headline,
    verdictCounts,
    changepoint,
    changepointSentence: describeChangepoint(changepoint),
    aiRolloutDate: audit.aiRolloutDate,
    heatmapPosts,
    heatmapTruncated: Math.max(0, posts.length - heatmapPosts.length),
    probeColumns: PROBE_SET_V1.map((probe) => probe.id),
    comparison,
    earnedEvidence,
    disqualifiedEvidence,
    domainSignals: ledger.domainSignals,
    graveyard,
    rescueCandidates,
    namedOpportunities,
    namedWithPublicContact,
    pitchesReady,
    plan,
    baseline,
    limitations,
    failedProbes,
    unsupportedProbes,
    blockedSources: health.blockedSources,
    generatedFromCorpusVersion: health.version,
  };
}

/* -------------------------------------------------------------------------- */
/* Section 11 — the plan                                                       */
/* -------------------------------------------------------------------------- */

/** Working weeks in 90 days. Arithmetic, not an estimate. */
const WEEKS_IN_90_DAYS = 13;
/** ASSUMPTION: review sessions per week. Stated as one, never smuggled in. */
const ASSUMED_SESSIONS_PER_WEEK = 2;
/** ASSUMPTION: approvals a reviewer gets through in one session. */
const ASSUMED_APPROVALS_PER_SESSION = { min: 3, max: 5 } as const;

function buildPlan(input: {
  readonly pitchableNamed: number;
  readonly namedWithPublicContact: number;
  readonly rescueCount: number;
}): readonly ReportPlanPhase[] {
  const sessions = WEEKS_IN_90_DAYS * ASSUMED_SESSIONS_PER_WEEK;
  const modelledMin = Math.min(
    sessions * ASSUMED_APPROVALS_PER_SESSION.min,
    input.namedWithPublicContact,
  );
  const modelledMax = Math.min(
    sessions * ASSUMED_APPROVALS_PER_SESSION.max,
    input.namedWithPublicContact,
  );

  return [
    {
      window: "Days 1–14",
      title: "Fix what the audit could not see",
      actions: [
        "Connect a verified Bing Webmaster account so the one free page-level backlink source can run at all.",
        "Confirm your real AI-rollout date. Offpage will not infer it from the publishing changepoint, so until you supply it that field stays empty.",
        "Correct the inventory: exclude docs, changelogs, landing pages and press releases that should never have been audited as posts.",
        "Enter your fully-loaded cost per post, so the invisible-spend figure is yours rather than absent.",
      ],
      measured: [
        `${input.rescueCount} rescue candidates are already ranked and ready to work from.`,
      ],
      assumptions: [],
    },
    {
      window: "Days 15–45",
      title: "Place the first cohort",
      actions: [
        "Approve and export pitches for the five rescue candidates, one outlet at a time.",
        "Send each one yourself, from your own mailbox, and record it in the outbox.",
        "Record every reply immediately: a reply, bounce or unsubscribe stops the sequence permanently.",
      ],
      measured: [
        `${input.pitchableNamed} of the named opportunities clear the ${MIN_PITCHABLE_SCORE}/100 pitch floor.`,
        `${input.namedWithPublicContact} of them carry a public editorial address with visible provenance — the hard ceiling on how many can be pitched at all.`,
        `Enforced caps: ${MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY} new pitches per sender per business day, 1 per outlet per ${OUTLET_COOLDOWN_DAYS} days, 1 per contact per ${CONTACT_COOLDOWN_DAYS} days.`,
      ],
      assumptions: [
        `Assumption: ${ASSUMED_SESSIONS_PER_WEEK} review sessions per week and ${ASSUMED_APPROVALS_PER_SESSION.min}–${ASSUMED_APPROVALS_PER_SESSION.max} approvals per session.`,
        `Modelled range on those assumptions: ${modelledMin}–${modelledMax} approved pitches across the 90 days, capped by the ${input.namedWithPublicContact} outlets that actually have a contactable address.`,
      ],
    },
    {
      window: "Days 46–75",
      title: "Follow up once, and only once",
      actions: [
        `Prepare the single permitted follow-up ${FOLLOW_UP_DELAY_BUSINESS_DAYS} business days after each export. There is no second one — ${MAX_FOLLOW_UPS} is the enforced maximum.`,
        "Verify every placement you are told about, so the claim becomes evidence rather than a report.",
        "Widen the outlet list only where a public editorial contact exists; anything else cannot be pitched and should not be counted as pipeline.",
      ],
      measured: [
        `Follow-up window: ${FOLLOW_UP_DELAY_BUSINESS_DAYS} business days, weekends skipped, public holidays not modelled.`,
      ],
      assumptions: [],
    },
    {
      window: "Days 76–90",
      title: "Re-measure against the baseline",
      actions: [
        "Re-run the audit on the same probe set and scoring policy.",
        "Compare against the measurement baseline in section 12, number by number.",
        "Treat every verified placement as an append-only override on the original audit, not as a correction to it.",
      ],
      measured: [
        "The only outcome Offpage claims to move is the count of posts with observed outside pickup.",
      ],
      assumptions: [
        "Offpage does not model reply rates, placement rates, traffic or revenue, and no figure of that kind appears anywhere in this report. It holds no data that would justify one.",
      ],
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Section 13 — evidence and limitations                                       */
/* -------------------------------------------------------------------------- */

function buildLimitations(input: {
  readonly audit: DerivedAudit;
  readonly posts: readonly DerivedPostVerdict[];
  readonly verdictCounts: Readonly<Record<Verdict, number>>;
  readonly failedProbes: readonly DerivedProbeCoverage[];
  readonly unsupportedProbes: readonly DerivedProbeCoverage[];
  readonly blockedSources: readonly string[];
  readonly disqualified: number;
}): readonly ReportLimitation[] {
  const { audit, posts, verdictCounts } = input;
  const unprobed = posts.filter(
    (post) => post.verdictBearingCompleted === 0,
  ).length;

  const out: ReportLimitation[] = [
    {
      title: "“No verified evidence” is not proof that no backlink exists",
      body:
        "There is no free, complete backlink index, and Offpage does not buy one. Every verdict on these pages is a statement about what a named list of public sources returned when we asked them — nothing more. A post marked NO_EVIDENCE_FOUND may well have inbound links that none of these sources can see. Any report that turns this into “zero backlinks” has overstated its evidence, and this one will not.",
    },
    {
      title: "False negatives are the expected failure mode, not the exception",
      body: `The probes that can move a verdict here are ${VERDICT_BEARING_PROBES.map((probe) => probe.displayName).join(", ")}. Between them they cover developer forums, Wikipedia citations, referral parameters captured by a web-scale crawl, and one webmaster API. A link from a private newsletter, a Slack community, a PDF, a paywalled outlet, a LinkedIn post or any site outside the crawl window is invisible to all of them. Absence in this report should be read as “these sources did not see it”, never as “it is not there”.`,
    },
    {
      title: "Sparse sources, and what that does to a denominator",
      body: `${audit.scores.evidenceConfidence}% of the intended verdict-bearing probe matrix actually completed for this audit. The rest errored, was rate-limited, or could not run. Evidence confidence measures how much of the query we managed to execute — it is not a confidence interval on the internet, and a high number here would still not make an absence proof.`,
    },
  ];

  if (unprobed > 0) {
    out.push({
      title: `${unprobed} posts were never probed at all`,
      body: `The capture probed a subset of the inventory, not all of it. Those ${unprobed} posts read INCOMPLETE because nobody looked, which is a different fact from “we looked and found nothing”. They are excluded from every absence claim in this report and must not be counted as invisible.`,
    });
  }

  if (input.failedProbes.length > 0) {
    out.push({
      title: "Probes that failed during this audit",
      body: `${input.failedProbes
        .map(
          (row) =>
            `${getProbe(row.probeId).displayName}: ${row.errors} failed ${row.errors === 1 ? "run" : "runs"}`,
        )
        .join("; ")}. A failed run establishes nothing. It is never counted as an empty result, which is exactly the substitution that turns an honest audit into a confident one.`,
    });
  }

  if (input.unsupportedProbes.length > 0) {
    out.push({
      title: "Probes that could not run here",
      body: `${input.unsupportedProbes
        .map((row) => {
          const probe = getProbe(row.probeId);
          return `${probe.displayName}${probe.requiresCredential ? " (needs a credential nobody connected)" : ""}`;
        })
        .join("; ")}. These are excluded from every denominator rather than counted as misses. ${
        input.unsupportedProbes.some(
          (row) => getProbe(row.probeId).requiresCredential,
        )
          ? "Connecting Bing Webmaster Tools is the single largest coverage improvement available, and it is free."
          : ""
      }`,
    });
  }

  out.push({
    title: `${input.disqualified} signals were found and deliberately not counted`,
    body: "Some evidence exists but cannot support an OBSERVED verdict: signals that point back at this site's own domain, matches from low-confidence sources, and cases where a source claimed a hit but returned no inspectable record. They are listed in section 6 with the reason each was disqualified rather than quietly dropped — a post with visible hits and a non-OBSERVED verdict has to be explainable.",
  });

  out.push({
    title: "Contextual probes never move a verdict",
    body: `${CONTEXTUAL_PROBES.map((probe) => probe.displayName).join(", ")} tells you when a page was archived, which says nothing about who linked to it. It enriches this report and is reported separately; it never appears in the denominator of an evidence receipt.`,
  });

  if (audit.changepoint.status !== "detected") {
    out.push({
      title: "No publishing changepoint could be located",
      body: "The statistical gates were not met, so this report contains no changepoint date. A fitted date below those gates is noise with a calendar attached, and printing one would be the single most quotable false claim this document could make.",
    });
  }

  if (audit.aiRolloutDate === null) {
    out.push({
      title: "No AI-rollout date is asserted",
      body: "A publishing-cadence changepoint is a change in how often you published. It is not evidence of when an AI stack went live. The two are kept as separate facts throughout this report, and the second one stays empty until you supply the real date.",
    });
  }

  if (input.blockedSources.length > 0) {
    out.push({
      title: "Sources that could not be captured at all",
      body: `${input.blockedSources.join(", ")}. These are absent from the corpus this report is built on, so nothing in it reflects them.`,
    });
  }

  if (audit.warnings.length > 0) {
    out.push({
      title: "Warnings raised while this audit ran",
      body: audit.warnings.join(" "),
    });
  }

  out.push({
    title: "What the verdict counts actually mean",
    body: `${VERDICTS.map((verdict) => `${verdict}: ${verdictCounts[verdict]}`).join(", ")}. OBSERVED means at least one high-confidence third-party signal. WEAK means only low-confidence or plausibly self-created ones. NO_EVIDENCE_FOUND means every applicable probe completed and came back empty. INCOMPLETE means we never established anything either way.`,
  });

  return out;
}

/* -------------------------------------------------------------------------- */
/* Local helpers                                                               */
/* -------------------------------------------------------------------------- */

const LONG_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  day: "numeric",
  month: "long",
  year: "numeric",
});

function longDay(iso: string): string {
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? iso : LONG_DAY.format(value);
}
