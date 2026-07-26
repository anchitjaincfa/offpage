/**
 * View model for the placement tracker.
 *
 * Same ownership boundary as `./view-models.ts`. Server-only; client components
 * may `import type` from here but must never import a value.
 *
 * The board is seeded from the matcher's own output rather than from an invented
 * pipeline: a "queued" placement is a (post, outlet) pairing Offpage would stand
 * behind, which is exactly what the Recovery Plan and the Outbox are looking at.
 * Nothing further along the pipeline is seeded, because nothing further along has
 * happened — this deployment has never pitched anybody.
 */
import type { Verdict } from "@/contracts/audit";
import { formatReceipt } from "@/contracts/probes";
import type {
  DerivedAudit,
  DerivedMatch,
  DerivedPostVerdict,
  DerivedSiteSummary,
  OpportunityKind,
} from "@/contracts/views";
import {
  getAuditForSite,
  getMatchesForPost,
  getPostsWithVerdicts,
  getSites,
} from "@/server/corpus/derive";
import { MIN_PITCHABLE_SCORE } from "@/lib/matcher/match";

export type { PlacementVerification, AnchorObservation } from "@/server/placements/verify";

/** Posts we seed the board from. */
const BOARD_POST_DEPTH = 6;
/** Outlets per post. One pitch per outlet, so one placement per outlet. */
const BOARD_OUTLETS_PER_POST = 2;

export interface PlacementPost {
  readonly postUrl: string;
  readonly title: string;
  readonly publishedAt: string | null;
  /** What the audit concluded, on the date it concluded it. Never mutated. */
  readonly auditVerdict: Verdict;
  readonly auditReceipt: string;
}

export interface PlacementSeed {
  readonly id: string;
  readonly postUrl: string;
  readonly postTitle: string;
  readonly outletId: string;
  readonly outletName: string;
  readonly outletKind: OpportunityKind;
  readonly outletHomepageUrl: string | null;
  readonly matchScore: number;
  readonly matchRationale: string;
}

export interface PlacementBoardData {
  readonly site: DerivedSiteSummary;
  /** The instant the audit's verdicts were established. Quoted in every override. */
  readonly auditCapturedAt: string;
  readonly probeSetVersion: string;
  readonly scoringPolicyVersion: string;
  readonly minPitchableScore: number;
  readonly posts: readonly PlacementPost[];
  readonly seeds: readonly PlacementSeed[];
}

export async function getPlacementBoardData(
  siteSlug: string,
): Promise<PlacementBoardData | null> {
  const [sites, audit, posts]: [
    readonly DerivedSiteSummary[],
    DerivedAudit | null,
    readonly DerivedPostVerdict[],
  ] = await Promise.all([
    getSites(),
    getAuditForSite(siteSlug),
    getPostsWithVerdicts(siteSlug),
  ]);

  const site = sites.find((candidate) => candidate.slug === siteSlug);
  if (!site || !audit) return null;

  const ranked = [...posts]
    .filter((post) => post.verdict !== "OBSERVED")
    .sort(
      (a, b) =>
        (b.promotionReadiness ?? -1) - (a.promotionReadiness ?? -1) ||
        (b.commercialValue ?? -1) - (a.commercialValue ?? -1),
    )
    .slice(0, BOARD_POST_DEPTH);

  const matchLists: readonly (readonly DerivedMatch[])[] = await Promise.all(
    ranked.map((post) => getMatchesForPost(post.postUrl)),
  );

  const seeds: PlacementSeed[] = [];
  const usedOutlets = new Set<string>();
  ranked.forEach((post, index) => {
    const matches = [...(matchLists[index] ?? [])]
      .sort((a, b) => b.score - a.score)
      .filter((match) => !usedOutlets.has(match.opportunity.id))
      .slice(0, BOARD_OUTLETS_PER_POST);

    for (const match of matches) {
      usedOutlets.add(match.opportunity.id);
      seeds.push({
        id: `seed:${post.postUrl}::${match.opportunity.id}`,
        postUrl: post.postUrl,
        postTitle: post.title,
        outletId: match.opportunity.id,
        outletName: match.opportunity.name,
        outletKind: match.opportunity.kind,
        outletHomepageUrl: match.opportunity.homepageUrl,
        matchScore: match.score,
        matchRationale: match.rationale,
      });
    }
  });

  return {
    site,
    auditCapturedAt: audit.capturedAt,
    probeSetVersion: audit.probeSetVersion,
    scoringPolicyVersion: audit.scoringPolicyVersion,
    minPitchableScore: MIN_PITCHABLE_SCORE,
    posts: [...posts]
      .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""))
      .map((post) => ({
        postUrl: post.postUrl,
        title: post.title,
        publishedAt: post.publishedAt,
        auditVerdict: post.verdict,
        auditReceipt: formatReceipt({
          hits: post.hitCount,
          verdictBearingCompleted: post.verdictBearingCompleted,
          contextualCompleted: post.contextualCompleted,
        }),
      })),
    seeds,
  };
}
