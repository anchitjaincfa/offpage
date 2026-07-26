/**
 * Corpus → domain objects.
 *
 * Pure functions over the values `./read.ts` produced. No I/O, no `server-only`
 * — `./seed-db.ts` runs this under `tsx`, outside the Next.js bundler.
 *
 * The verdict rules live here and nowhere else, and they are driven entirely by
 * `PROBE_SET_V1`'s `verdictBearing` / `confidenceTier` / `requiresCredential`
 * flags. No probe id is ever named in a branch: adding a probe to the contract
 * changes behaviour here without a code change, which is the whole point of the
 * frozen set.
 */

import { getDomain } from "tldts";

import {
  SCORING_POLICY_VERSION,
  resolveTerminalState,
  type Verdict,
} from "@/contracts/audit";
import {
  CORPUS_VERSION,
  type CorpusPost,
  type CorpusProbeRun,
} from "@/contracts/fixtures";
import {
  PROBE_SET_V1,
  PROBE_SET_VERSION,
  formatReceipt,
  type ProbeDescriptor,
  type ProbeId,
} from "@/contracts/probes";
import type {
  DerivedAudit,
  DerivedCadenceBucket,
  DerivedCorpusFile,
  DerivedCorpusHealth,
  DerivedMatch,
  DerivedOpportunity,
  DerivedPostVerdict,
  DerivedProbeCell,
  DerivedProbeCoverage,
  DerivedSiteSummary,
  ProbeCellStatus,
} from "@/contracts/views";
import {
  MIN_PITCHABLE_SCORE,
  buildOpportunityIndex,
  rankOpportunities,
  type MatchOpportunity,
} from "@/lib/matcher/match";
import { triagePost, type ScorablePost } from "@/lib/scoring/score";
import { detectChangepoint } from "@/lib/scoring/changepoint";

import {
  readCorpusCached,
  type CorpusDomainProbeRun,
  type CorpusSnapshot,
  type LoadedPodcast,
  type LoadedPost,
  type LoadedProbeFile,
  type LoadedSite,
} from "./read";

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * `NOT_RUN` is distinct from `MISS`: we never looked, so we found nothing out.
 *
 * Named `CorpusCellStatus`, not `ProbeCellStatus`, to stay clearly distinct from
 * the lowercase four-state `ProbeCellStatus` the UI consumes in
 * `@/contracts/views` — these are the raw capture states, those are the
 * presentation states.
 */
export type CorpusCellStatus = CorpusProbeRun["status"] | "NOT_RUN";

export interface DerivedEvidence {
  /** A URL a human can open to check the claim. Always present. */
  readonly sourceUrl: string;
  readonly label?: string;
  readonly referringUrl?: string;
  /** eTLD+1 of the referrer, via `tldts`. Never a substring match. */
  readonly referringDomain?: string;
  /** The referrer is the audited site itself — this is not outside pickup. */
  readonly selfCreated: boolean;
  /**
   * True when the source reported a hit but gave us no inspectable record. Such
   * evidence can support WEAK but is never enough for OBSERVED.
   */
  readonly synthesized: boolean;
}

export interface ProbeCell {
  readonly probeId: ProbeId;
  readonly descriptor: ProbeDescriptor;
  readonly status: CorpusCellStatus;
  /** The exact URL queried — the UI renders this as the receipt link. */
  readonly queryUrl: string | null;
  readonly evidence: readonly DerivedEvidence[];
  readonly latencyMs?: number;
  /** HIT or MISS. An ERROR/BLOCKED/NOT_RUN cell established nothing. */
  readonly completed: boolean;
  /** Whether this cell counts toward the verdict at all in this deployment. */
  readonly applicable: boolean;
  readonly verdictBearing: boolean;
  readonly confidenceTier: ProbeDescriptor["confidenceTier"];
}

export interface PostAudit {
  readonly siteSlug: string;
  readonly post: LoadedPost;
  readonly verdict: Verdict;
  /** e.g. `2 hits / 4 verdict-bearing probes (+1 contextual)`. */
  readonly receipt: string;
  readonly cells: readonly ProbeCell[];
  /**
   * Verdict-bearing probes that returned at least one piece of evidence.
   * Probe-level so it can never exceed `verdictBearingCompleted`.
   */
  readonly hitCount: number;
  /** Total verdict-bearing evidence items. May exceed `hitCount`. */
  readonly evidenceCount: number;
  readonly verdictBearingCompleted: number;
  readonly verdictBearingApplicable: number;
  readonly contextualCompleted: number;
  /** Some evidence exists, but all of it is plausibly the site's own doing. */
  readonly selfCreatedOnly: boolean;
  /** Plain-English reasons, safe to show a buyer verbatim. */
  readonly rationale: readonly string[];
}

export interface DomainSignal {
  readonly probeId: ProbeId;
  readonly descriptor: ProbeDescriptor;
  readonly target: string;
  readonly status: CorpusProbeRun["status"];
  readonly queryUrl: string;
  readonly evidence: readonly DerivedEvidence[];
}

export interface SiteAudit {
  readonly site: LoadedSite;
  readonly registrableDomain: string;
  readonly capturedAt: string;
  /** When the probes ran. Null when no probe file shipped for this site. */
  readonly probesCapturedAt: string | null;
  readonly posts: readonly PostAudit[];
  readonly verdictCounts: Readonly<Record<Verdict, number>>;
  /** 0-100 share of posts with no OBSERVED outside pickup. */
  readonly invisibilityScore: number;
  /** 0-100 share of the intended verdict-bearing matrix that completed. */
  readonly evidenceConfidence: number;
  /**
   * Domain-wide probe results. Deliberately NOT attributed to individual posts:
   * a domain-level Hacker News hit says someone linked the site, not that they
   * linked post #37.
   */
  readonly domainSignals: readonly DomainSignal[];
  readonly probeSetVersion: string;
  readonly scoringPolicyVersion: string;
  readonly warnings: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* Evidence extraction                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Hit records are provider-shaped `Record<string, unknown>`, so fields are read
 * by name from a priority list. These are *field* names, not probe names — the
 * probe set stays the only place probes are enumerated.
 */
const SOURCE_URL_KEYS = [
  "sourceUrl",
  "html_url",
  "permalink",
  "pageUrl",
  "archiveUrl",
  "link",
  "url",
] as const;

/**
 * Deliberately excludes a bare `url`: in these payloads `url` is the *target*
 * (the audited post), so treating it as the referrer would mark every genuine
 * third-party hit as self-created.
 */
const REFERRING_URL_KEYS = [
  "referringUrl",
  "referrerUrl",
  "refUrl",
  "permalink",
  "pageUrl",
] as const;

/**
 * The page that carries the link. For Hacker News and Wikipedia this is exactly
 * right — `sourceUrl` is the HN item or the Wikipedia article.
 *
 * Used only as a fallback, and only when the record carries no `referrer` token:
 * for Common Crawl `sourceUrl` is the *index query* we issued, so promoting it
 * to "referring domain" would label every referral `commoncrawl.org`.
 */
const CONTAINING_PAGE_KEYS = ["sourceUrl", "html_url"] as const;

const REFERRING_DOMAIN_KEYS = [
  "referringDomain",
  "referrerDomain",
  "sourceDomain",
  "host",
  "hostname",
  "domain",
] as const;

/** The raw referral token (`ref=` / `utm_source=` value), which is often not a domain. */
const REFERRER_TOKEN_KEYS = ["referrer", "utmSource", "ref"] as const;

const LABEL_KEYS = ["title", "name", "label", "page", "referrer"] as const;

const SELF_CREATED_FLAG_KEYS = [
  "selfCreated",
  "isSelfSubmission",
  "ownerAdded",
  "isOwnDomain",
] as const;

function firstString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

function firstBoolean(
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

/** eTLD+1, or null when the input is not a resolvable host. */
export function registrableDomainOf(value: string | undefined): string | null {
  if (!value) return null;
  return getDomain(value);
}

/**
 * The site's brand word, taken from its registrable domain (`posthog.com` →
 * `posthog`).
 *
 * Needed because a referral token is frequently a campaign name rather than a
 * host: `posthog-newsletter` on posthog.com and `kentcdodds` on kentcdodds.com
 * are the site's own distribution, but neither parses as a domain, so the
 * eTLD+1 comparison alone would wave them through as third-party pickup.
 *
 * Guarded at four characters so a short brand cannot start matching unrelated
 * tokens by coincidence.
 */
function brandToken(registrableDomain: string | null): string | null {
  if (!registrableDomain) return null;
  const label = registrableDomain.split(".")[0]?.toLowerCase() ?? "";
  return label.length >= 4 ? label : null;
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function toEvidence(
  hit: Record<string, unknown>,
  fallbackUrl: string,
  siteRegistrableDomain: string | null,
): DerivedEvidence {
  const sourceUrl = firstString(hit, SOURCE_URL_KEYS) ?? fallbackUrl;
  const referrerToken = firstString(hit, REFERRER_TOKEN_KEYS);
  const referringUrl =
    firstString(hit, REFERRING_URL_KEYS) ??
    // Only trust the containing page when there is no referral token to explain.
    (referrerToken ? undefined : firstString(hit, CONTAINING_PAGE_KEYS));

  const referringDomain =
    registrableDomainOf(firstString(hit, REFERRING_DOMAIN_KEYS)) ??
    registrableDomainOf(referrerToken) ??
    registrableDomainOf(referringUrl) ??
    undefined;

  const explicitFlag = firstBoolean(hit, SELF_CREATED_FLAG_KEYS);

  /**
   * The Common Crawl referral miner sets `isNamedSource: false` for values that
   * are the site's own marketing plumbing (`newsletter`, `email`, `footer`, …)
   * rather than a third party.
   *
   * NOT `looksLikeExternalDomain`, which only asks whether the value is
   * domain-SHAPED. 28 of the 57 captured referrals — `weeklyfoo`,
   * `tldrnewsletter`, `twir` — are real external newsletters whose tokens are
   * bare names, and treating those as self-created would erase the single
   * strongest signal this product has.
   */
  const namedSource = firstBoolean(hit, ["isNamedSource"]);

  const brand = brandToken(siteRegistrableDomain);
  const tokenIsOwnBrand =
    brand !== null &&
    referrerToken !== undefined &&
    normalizeToken(referrerToken).includes(brand);

  const selfCreated =
    explicitFlag === true ||
    namedSource === false ||
    tokenIsOwnBrand ||
    (siteRegistrableDomain !== null &&
      referringDomain !== undefined &&
      referringDomain === siteRegistrableDomain);

  return {
    sourceUrl,
    label: firstString(hit, LABEL_KEYS),
    referringUrl,
    referringDomain,
    selfCreated,
    synthesized: false,
  };
}

function evidenceFor(
  run: CorpusProbeRun | CorpusDomainProbeRun,
  siteRegistrableDomain: string | null,
): readonly DerivedEvidence[] {
  if (run.status !== "HIT") return [];
  if (run.hits.length > 0) {
    return run.hits.map((hit) =>
      toEvidence(hit, run.queryUrl, siteRegistrableDomain),
    );
  }
  // A HIT with no inspectable record. Recorded so the count is not silently
  // wrong, flagged so it can never carry a post to OBSERVED.
  return [
    {
      sourceUrl: run.queryUrl,
      label: "Source reported a match but returned no record",
      selfCreated: false,
      synthesized: true,
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Verdicts                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Which probes may move a verdict for THIS SITE's audit.
 *
 * A verdict-bearing probe counts only if the capture ran it per-post at least
 * once for this site. Two real cases in the shipped corpus make this the only
 * workable rule:
 *
 *  - `bing-wmt` needs a credential nobody connected, so it never ran. Counting
 *    it as an uncompleted probe would pin every post to INCOMPLETE forever.
 *  - `github-issues` was queried once **per domain**, never per post. A domain
 *    hit says someone on GitHub linked the site, not that they linked post #37,
 *    so it surfaces as a `DomainSignal` and must not sit in every post's
 *    denominator as a permanently missing cell.
 *
 * Note this is decided per site, not per post. A post inside the probed subset
 * and a post outside it get the SAME denominator — which is the point: the
 * unprobed post then has NOT_RUN cells and correctly reads INCOMPLETE, rather
 * than shrinking its own denominator to zero and claiming NO_EVIDENCE_FOUND.
 */
function siteApplicableProbeIds(
  probeFile: LoadedProbeFile | null,
): ReadonlySet<ProbeId> {
  const perPostRuns = new Set<ProbeId>(
    (probeFile?.probeRuns ?? []).map((run) => run.probe as ProbeId),
  );
  return new Set(
    PROBE_SET_V1.filter(
      (probe) => probe.verdictBearing && perPostRuns.has(probe.id),
    ).map((probe) => probe.id),
  );
}

function buildCell(
  descriptor: ProbeDescriptor,
  run: CorpusProbeRun | undefined,
  applicable: boolean,
  siteRegistrableDomain: string | null,
): ProbeCell {
  // Corpus-side vocabulary (uppercase, includes NOT_RUN). `toCellStatus()` maps it
  // to the lowercase four-state `ProbeCellStatus` the UI consumes.
  const status: CorpusCellStatus = run?.status ?? "NOT_RUN";
  return {
    probeId: descriptor.id,
    descriptor,
    status,
    queryUrl: run?.queryUrl ?? null,
    evidence: run ? evidenceFor(run, siteRegistrableDomain) : [],
    latencyMs: run?.latencyMs,
    completed: status === "HIT" || status === "MISS",
    applicable,
    verdictBearing: descriptor.verdictBearing,
    confidenceTier: descriptor.confidenceTier,
  };
}

interface VerdictOutcome {
  readonly verdict: Verdict;
  readonly selfCreatedOnly: boolean;
  readonly rationale: readonly string[];
}

/**
 * The four rules, in the only order that is self-consistent:
 *
 *  1. a high-confidence, third-party, verdict-bearing HIT  → OBSERVED
 *  2. any other verdict-bearing evidence (low tier, self-created, or
 *     record-less)                                        → WEAK
 *  3. no evidence and something did not complete          → INCOMPLETE
 *  4. no evidence and everything applicable completed     → NO_EVIDENCE_FOUND
 *
 * 3 precedes 4 because NO_EVIDENCE_FOUND is a claim about absence, and absence
 * is only established when every applicable probe actually finished.
 */
function resolveVerdict(cells: readonly ProbeCell[]): VerdictOutcome {
  const verdictCells = cells.filter(
    (cell) => cell.verdictBearing && cell.applicable,
  );

  // Zero applicable probes must never read as NO_EVIDENCE_FOUND. An empty
  // denominator is the absence of an audit, not the absence of a link.
  if (verdictCells.length === 0) {
    return {
      verdict: "INCOMPLETE",
      selfCreatedOnly: false,
      rationale: [
        "No verdict-bearing probe ran against this post, so nothing about its outside pickup was established.",
      ],
    };
  }

  const evidence = verdictCells.flatMap((cell) =>
    cell.evidence.map((item) => ({ cell, item })),
  );

  const strong = evidence.filter(
    ({ cell, item }) =>
      cell.confidenceTier === "high" && !item.selfCreated && !item.synthesized,
  );

  if (strong.length > 0) {
    const domains = [
      ...new Set(
        strong
          .map(({ item }) => item.referringDomain)
          .filter((domain): domain is string => typeof domain === "string"),
      ),
    ];
    return {
      verdict: "OBSERVED",
      selfCreatedOnly: false,
      rationale: [
        `${strong.length} independent ${strong.length === 1 ? "signal" : "signals"} from ${
          new Set(strong.map(({ cell }) => cell.descriptor.displayName)).size
        } high-confidence ${strong.length === 1 ? "source" : "sources"}.`,
        ...(domains.length > 0
          ? [`Referring domains: ${domains.slice(0, 5).join(", ")}.`]
          : []),
      ],
    };
  }

  if (evidence.length > 0) {
    const selfCreatedOnly = evidence.every(({ item }) => item.selfCreated);
    const reasons: string[] = [];
    if (selfCreatedOnly) {
      reasons.push(
        "Every signal found points back at this site's own domain, so it cannot be counted as outside pickup.",
      );
    }
    if (evidence.some(({ cell }) => cell.confidenceTier === "low")) {
      reasons.push(
        "The only sources that matched are low-confidence and cannot on their own support an OBSERVED verdict.",
      );
    }
    if (evidence.some(({ item }) => item.synthesized)) {
      reasons.push(
        "A source reported a match but returned no inspectable record, so the match could not be verified.",
      );
    }
    return {
      verdict: "WEAK",
      selfCreatedOnly,
      rationale: reasons,
    };
  }

  const incomplete = verdictCells.filter((cell) => !cell.completed);
  if (incomplete.length > 0) {
    return {
      verdict: "INCOMPLETE",
      selfCreatedOnly: false,
      rationale: [
        `${incomplete.length} verdict-bearing ${
          incomplete.length === 1 ? "probe" : "probes"
        } did not complete (${incomplete
          .map((cell) => `${cell.descriptor.displayName}: ${cell.status}`)
          .join(", ")}), so absence of coverage was never established.`,
      ],
    };
  }

  return {
    verdict: "NO_EVIDENCE_FOUND",
    selfCreatedOnly: false,
    rationale: [
      `All ${verdictCells.length} verdict-bearing ${
        verdictCells.length === 1 ? "probe" : "probes"
      } completed and returned nothing. This is not proof that no link exists.`,
    ],
  };
}

/* -------------------------------------------------------------------------- */
/* Post and site derivation                                                    */
/* -------------------------------------------------------------------------- */

export function derivePostAudit(args: {
  readonly siteSlug: string;
  readonly siteRegistrableDomain: string | null;
  readonly post: LoadedPost;
  readonly runs: readonly CorpusProbeRun[];
  /** Verdict-bearing probes this site's capture actually ran per-post. */
  readonly applicableProbeIds: ReadonlySet<ProbeId>;
}): PostAudit {
  const byProbe = new Map<ProbeId, CorpusProbeRun>();
  for (const run of args.runs) {
    // Later captures win; the corpus is append-ordered per probe.
    byProbe.set(run.probe as ProbeId, run);
  }

  const cells = PROBE_SET_V1.map((descriptor) =>
    buildCell(
      descriptor,
      byProbe.get(descriptor.id),
      args.applicableProbeIds.has(descriptor.id),
      args.siteRegistrableDomain,
    ),
  ).filter(
    // A probe that neither ran nor counts is noise: showing "Bing Webmaster:
    // NOT_RUN" on every row implies we should have looked there.
    (cell) => cell.applicable || cell.status !== "NOT_RUN",
  );

  const outcome = resolveVerdict(cells);

  const verdictCells = cells.filter(
    (cell) => cell.verdictBearing && cell.applicable,
  );

  // PROBE-level, not evidence-level. The receipt renders as
  // "N hits / M verdict-bearing probes", so a numerator that can exceed its
  // denominator reads as a bug. Raw volume is `evidenceCount`.
  const hitCount = verdictCells.filter(
    (cell) => cell.evidence.length > 0,
  ).length;
  const evidenceCount = verdictCells.reduce(
    (total, cell) => total + cell.evidence.length,
    0,
  );
  const verdictBearingCompleted = verdictCells.filter(
    (cell) => cell.completed,
  ).length;
  const contextualCompleted = cells.filter(
    (cell) => !cell.verdictBearing && cell.completed,
  ).length;

  return {
    siteSlug: args.siteSlug,
    post: args.post,
    verdict: outcome.verdict,
    receipt: formatReceipt({
      hits: hitCount,
      verdictBearingCompleted,
      contextualCompleted,
    }),
    cells,
    hitCount,
    evidenceCount,
    verdictBearingCompleted,
    verdictBearingApplicable: verdictCells.length,
    contextualCompleted,
    selfCreatedOnly: outcome.selfCreatedOnly,
    rationale: outcome.rationale,
  };
}

const EMPTY_VERDICT_COUNTS: Readonly<Record<Verdict, number>> = {
  OBSERVED: 0,
  WEAK: 0,
  NO_EVIDENCE_FOUND: 0,
  INCOMPLETE: 0,
};

/** Percentage, rounded, clamped to 0-100. Zero denominators yield 0. */
function percent(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((numerator / denominator) * 100)));
}

export function deriveSiteAudit(
  site: LoadedSite,
  probeFile: LoadedProbeFile | null,
): SiteAudit {
  const siteRegistrableDomain = registrableDomainOf(site.domain);

  const runsByPost = new Map<string, CorpusProbeRun[]>();
  for (const run of probeFile?.probeRuns ?? []) {
    const existing = runsByPost.get(run.postUrl);
    if (existing) existing.push(run);
    else runsByPost.set(run.postUrl, [run]);
  }

  const applicableProbeIds = siteApplicableProbeIds(probeFile);

  const posts = site.posts.map((post) =>
    derivePostAudit({
      siteSlug: site.slug,
      siteRegistrableDomain,
      post,
      runs: runsByPost.get(post.url) ?? [],
      applicableProbeIds,
    }),
  );

  const verdictCounts: Record<Verdict, number> = { ...EMPTY_VERDICT_COUNTS };
  for (const post of posts) verdictCounts[post.verdict] += 1;

  const intended = posts.reduce(
    (total, post) => total + post.verdictBearingApplicable,
    0,
  );
  const completed = posts.reduce(
    (total, post) => total + post.verdictBearingCompleted,
    0,
  );

  const warnings: string[] = [];
  if (!probeFile) {
    warnings.push(
      `No probe results shipped for ${site.slug}; every post reads INCOMPLETE.`,
    );
  } else if (probeFile.postsProbedCount < site.posts.length) {
    warnings.push(
      `Probes ran against ${probeFile.postsProbedCount} of ${site.posts.length} posts. ` +
        `The remaining ${site.posts.length - probeFile.postsProbedCount} read INCOMPLETE because they were never checked, not because nothing links to them.`,
    );
  }
  const domainOnly = PROBE_SET_V1.filter(
    (probe) =>
      probe.verdictBearing &&
      !applicableProbeIds.has(probe.id) &&
      (probeFile?.domainRuns ?? []).some((run) => run.probe === probe.id),
  );
  for (const probe of domainOnly) {
    warnings.push(
      `${probe.displayName} was queried once for the whole domain, not per post, so it is reported as a domain signal and excluded from per-post receipts.`,
    );
  }
  for (const id of probeFile?.unknownProbeIds ?? []) {
    warnings.push(
      `Probe id "${id}" is not in ${PROBE_SET_VERSION} and its runs were discarded.`,
    );
  }
  for (const id of probeFile?.renamedProbeIds ?? []) {
    warnings.push(
      `Probe id "${id}" was rewritten to its ${PROBE_SET_VERSION} spelling.`,
    );
  }

  const descriptorById = new Map<ProbeId, ProbeDescriptor>(
    PROBE_SET_V1.map((probe) => [probe.id, probe]),
  );

  const domainSignals: DomainSignal[] = [];
  for (const run of probeFile?.domainRuns ?? []) {
    const descriptor = descriptorById.get(run.probe);
    if (!descriptor) continue;
    domainSignals.push({
      probeId: run.probe,
      descriptor,
      target: run.target,
      status: run.status,
      queryUrl: run.queryUrl,
      evidence: evidenceFor(run, siteRegistrableDomain),
    });
  }

  return {
    site,
    registrableDomain: siteRegistrableDomain ?? site.domain,
    capturedAt: site.capturedAt,
    probesCapturedAt: probeFile?.capturedAt ?? null,
    posts,
    verdictCounts,
    invisibilityScore: percent(
      posts.length - verdictCounts.OBSERVED,
      posts.length,
    ),
    evidenceConfidence: percent(completed, intended),
    domainSignals,
    probeSetVersion: PROBE_SET_VERSION,
    scoringPolicyVersion: SCORING_POLICY_VERSION,
    warnings,
  };
}

/** Every site in the snapshot, joined to its probe file by slug. */
export function deriveAllSiteAudits(args: {
  readonly sites: readonly LoadedSite[];
  readonly probeFiles: readonly LoadedProbeFile[];
}): readonly SiteAudit[] {
  const bySlug = new Map(args.probeFiles.map((file) => [file.site, file]));
  return args.sites.map((site) =>
    deriveSiteAudit(site, bySlug.get(site.slug) ?? null),
  );
}

/** Newest first; posts with no trustworthy date sort last. */
export function sortPostsByRecency(
  posts: readonly PostAudit[],
): readonly PostAudit[] {
  return [...posts].sort((a, b) => {
    const left = timestamp(a.post);
    const right = timestamp(b.post);
    return right - left;
  });
}

function timestamp(post: CorpusPost): number {
  if (!post.publishedAt) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(post.publishedAt);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/* ========================================================================== */
/* View layer — the six functions `_data/view-models.ts` consumes             */
/* ========================================================================== */

/**
 * Everything below returns plain JSON-serializable data with ISO-8601 date
 * STRINGS, because these values cross the server/client boundary as props.
 *
 * They read through `readCorpusCached()` rather than `./load.ts` so this module
 * stays free of `server-only` and remains importable by `seed-db.ts` under
 * `tsx`. The per-site derivation and the per-site match ranking are both
 * memoised, so a page that calls four of these functions still does one read and
 * one BM25F pass.
 */

/** The snapshot capture time, used as `now` so every derived number is reproducible. */
function snapshotNow(snapshot: CorpusSnapshot): Date {
  const stamps = snapshot.sites
    .map((site) => Date.parse(site.capturedAt))
    .filter((value) => !Number.isNaN(value));
  return stamps.length > 0 ? new Date(Math.max(...stamps)) : new Date(0);
}

let auditsMemo: Promise<ReadonlyMap<string, SiteAudit>> | null = null;

async function siteAudits(): Promise<ReadonlyMap<string, SiteAudit>> {
  if (!auditsMemo) {
    auditsMemo = (async () => {
      const snapshot = await readCorpusCached();
      const audits = deriveAllSiteAudits({
        sites: snapshot.sites,
        probeFiles: snapshot.probeFiles,
      });
      return new Map(audits.map((audit) => [audit.site.slug, audit]));
    })().catch((error: unknown) => {
      auditsMemo = null;
      throw error;
    });
  }
  return auditsMemo;
}

/** Drops the derived memos. Pairs with `invalidateCorpusCache()`. */
export function invalidateDerivedCache(): void {
  auditsMemo = null;
  matchesMemo = null;
  opportunitiesMemo = null;
}

export async function getSites(): Promise<readonly DerivedSiteSummary[]> {
  const snapshot = await readCorpusCached();
  return snapshot.sites.map((site) => ({
    slug: site.slug,
    domain: site.domain,
    name: site.name,
    capturedAt: site.capturedAt,
    postCount: site.posts.length,
  }));
}

/* -------------------------------------------------------------------------- */
/* Cadence                                                                     */
/* -------------------------------------------------------------------------- */

function monthKey(at: Date): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * A DENSE ascending monthly series, including months with zero posts.
 *
 * A sparse series draws a bar chart that silently compresses a publishing gap
 * into a narrow gutter — which is the exact opposite of what a cadence chart is
 * for. Posts with no trustworthy date are simply absent from the series.
 */
function buildCadence(
  posts: readonly LoadedPost[],
): readonly DerivedCadenceBucket[] {
  const counts = new Map<string, number>();
  let earliest: Date | null = null;
  let latest: Date | null = null;

  for (const post of posts) {
    if (!post.publishedAt) continue;
    const ms = Date.parse(post.publishedAt);
    if (Number.isNaN(ms)) continue;
    const at = new Date(ms);
    const key = monthKey(at);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (earliest === null || ms < earliest.getTime()) earliest = at;
    if (latest === null || ms > latest.getTime()) latest = at;
  }

  if (earliest === null || latest === null) return [];

  const buckets: DerivedCadenceBucket[] = [];
  const cursor = new Date(
    Date.UTC(earliest.getUTCFullYear(), earliest.getUTCMonth(), 1),
  );
  const end = Date.UTC(latest.getUTCFullYear(), latest.getUTCMonth(), 1);

  while (cursor.getTime() <= end) {
    buckets.push({
      monthStart: cursor.toISOString(),
      posts: counts.get(monthKey(cursor)) ?? 0,
    });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return buckets;
}

/* -------------------------------------------------------------------------- */
/* Probe coverage                                                              */
/* -------------------------------------------------------------------------- */

/**
 * One row per probe in PROBE_SET_V1, including probes that never ran.
 *
 * Counts domain-scoped runs alongside per-post ones: `attempted` answers "did we
 * query this source at all", and reporting `github-issues` as 0/0/0/0 when we
 * demonstrably queried it once per domain would be false.
 */
function buildProbeCoverage(
  probeFile: LoadedProbeFile | null,
): readonly DerivedProbeCoverage[] {
  const blank = () => ({
    attempted: 0,
    completed: 0,
    hits: 0,
    errors: 0,
    unsupported: 0,
  });
  const tally = new Map<ProbeId, ReturnType<typeof blank>>(
    PROBE_SET_V1.map((probe) => [probe.id, blank()]),
  );

  const record = (probeId: ProbeId, status: CorpusProbeRun["status"]): void => {
    const row = tally.get(probeId);
    if (!row) return;
    row.attempted += 1;
    if (status === "HIT") {
      row.completed += 1;
      row.hits += 1;
    } else if (status === "MISS") {
      row.completed += 1;
    } else if (status === "ERROR") {
      row.errors += 1;
    } else {
      row.unsupported += 1;
    }
  };

  for (const run of probeFile?.probeRuns ?? []) {
    record(run.probe as ProbeId, run.status);
  }
  for (const run of probeFile?.domainRuns ?? []) {
    record(run.probe, run.status);
  }

  return PROBE_SET_V1.map((probe) => {
    const row = tally.get(probe.id) ?? blank();
    return { probeId: probe.id, ...row };
  });
}

/* -------------------------------------------------------------------------- */
/* Audit                                                                       */
/* -------------------------------------------------------------------------- */

export async function getAuditForSite(
  slug: string,
): Promise<DerivedAudit | null> {
  const [snapshot, audits] = await Promise.all([
    readCorpusCached(),
    siteAudits(),
  ]);
  const audit = audits.get(slug);
  if (!audit) return null;

  const probeFile =
    snapshot.probeFiles.find((file) => file.site === slug) ?? null;

  const probeErrors = audit.posts.reduce(
    (total, post) =>
      total +
      post.cells.filter(
        (cell) => cell.status === "ERROR" || cell.status === "BLOCKED",
      ).length,
    0,
  );

  return {
    siteSlug: audit.site.slug,
    domain: audit.site.domain,
    siteName: audit.site.name,
    capturedAt: audit.site.capturedAt,
    discovery: {
      method: audit.site.discovery.method,
      sourceUrl: audit.site.discovery.sourceUrl,
      robotsUrl: audit.site.discovery.robotsUrl ?? null,
    },
    state: resolveTerminalState({
      hasInventory: audit.posts.length > 0,
      probeErrors,
    }),
    probeSetVersion: audit.probeSetVersion,
    scoringPolicyVersion: audit.scoringPolicyVersion,
    // Stays null for the captured corpus, always. The buyer supplies this; it is
    // NEVER inferred from `changepoint.date`. Keeping the detected publishing
    // surge and the actual AI rollout apart is a core product promise.
    aiRolloutDate: null,
    scores: {
      postsTotal: audit.posts.length,
      postsObserved: audit.verdictCounts.OBSERVED,
      postsWeak: audit.verdictCounts.WEAK,
      postsNoEvidence: audit.verdictCounts.NO_EVIDENCE_FOUND,
      postsIncomplete: audit.verdictCounts.INCOMPLETE,
      invisibilityScore: audit.invisibilityScore,
      evidenceConfidence: audit.evidenceConfidence,
    },
    // `now` is the snapshot capture time, not wall clock, so the fallback
    // windows this reports do not drift every time the page is rendered.
    changepoint: detectChangepoint({
      publishedAt: audit.site.posts.map((post) => post.publishedAt),
      now: snapshotNow(snapshot),
    }),
    cadence: buildCadence(audit.site.posts),
    probeCoverage: buildProbeCoverage(probeFile),
    warnings: audit.warnings,
  };
}

/* -------------------------------------------------------------------------- */
/* Posts and verdicts                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Capture status → presentation status.
 *
 * BLOCKED maps to `unsupported`, and NOT_RUN does too — both mean "we did not
 * get an answer", which is a different claim from `miss` ("we looked and there
 * was nothing"). `error` and `unsupported` are never folded into `miss`.
 */
function toCellStatus(status: CorpusCellStatus): ProbeCellStatus {
  switch (status) {
    case "HIT":
      return "hit";
    case "MISS":
      return "miss";
    case "ERROR":
      return "error";
    default:
      return "unsupported";
  }
}

function cellNote(cell: ProbeCell): string | null {
  switch (cell.status) {
    case "ERROR":
      return "The source did not return a usable response, so absence was not established.";
    case "BLOCKED":
      return "The source refused the request.";
    case "NOT_RUN":
      return cell.descriptor.requiresCredential
        ? "Credential not connected, so this source was never queried."
        : "Not run for this post in the captured subset.";
    default:
      return null;
  }
}

function toDerivedCells(
  post: PostAudit,
  observedAt: string | null,
): readonly DerivedProbeCell[] {
  return post.cells.map((cell) => ({
    probeId: cell.probeId,
    status: toCellStatus(cell.status),
    hitCount: cell.evidence.length,
    queryUrl: cell.queryUrl,
    observedAt: cell.status === "NOT_RUN" ? null : observedAt,
    note: cellNote(cell),
  }));
}

export async function getPostsWithVerdicts(
  slug: string,
): Promise<readonly DerivedPostVerdict[]> {
  const [audits, matchCounts] = await Promise.all([
    siteAudits(),
    matchCountsForSite(slug),
  ]);
  const audit = audits.get(slug);
  if (!audit) return [];

  const now = new Date(Date.parse(audit.site.capturedAt) || Date.now());

  return audit.posts.map((post) => {
    const scorable: ScorablePost = {
      url: post.post.url,
      title: post.post.title,
      excerpt: post.post.excerpt ?? null,
      wordCount: post.post.wordCount ?? null,
      publishedAt: post.post.publishedAt,
    };
    const triage = triagePost({ post: scorable, now });

    return {
      postUrl: post.post.url,
      title: post.post.title,
      publishedAt: post.post.publishedAt,
      wordCount: post.post.wordCount ?? null,
      excerpt: post.post.excerpt ?? null,
      verdict: post.verdict,
      hitCount: post.hitCount,
      evidenceCount: post.evidenceCount,
      verdictBearingCompleted: post.verdictBearingCompleted,
      contextualCompleted: post.contextualCompleted,
      promotionReadiness: triage.promotionReadiness,
      commercialValue: triage.commercialValue,
      graveyardBucket: triage.graveyardBucket,
      pitchableInsight: triage.pitchableInsight,
      // TODO(pitch-angles): `src/lib/pitch/generate.ts` produces a full pitch,
      // which needs a chosen opportunity AND spokesperson facts the corpus does
      // not have. Emitting generic angles here would be filler, so this stays
      // empty and the Recovery screen renders its explicit "no angle was
      // generated" panel instead.
      pitchAngles: [],
      matchCount: matchCounts.get(post.post.url) ?? 0,
      cells: toDerivedCells(post, audit.probesCapturedAt),
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Opportunities                                                               */
/* -------------------------------------------------------------------------- */

function podcastId(show: LoadedPodcast): string {
  return `podcast:${show.feedUrl ?? show.collectionViewUrl ?? show.collectionName}`;
}

/**
 * Guest likelihood stays NULL.
 *
 * The corpus records how many of at most eight recent episode titles matched a
 * guest regex — a count over a tiny sample, not a 0-100 likelihood. The matcher
 * takes the raw numerator and denominator via `guestEvidence` and applies its
 * own Laplace smoothing; converting it to a percentage here would assert
 * precision a sample of eight cannot support.
 */
function toDerivedOpportunities(
  snapshot: CorpusSnapshot,
): readonly DerivedOpportunity[] {
  const out: DerivedOpportunity[] = [];

  for (const show of snapshot.podcasts.podcasts) {
    // Provenance or nothing: an address without the URL that proves where it
    // came from is exactly what the guardrails forbid.
    const hasProvenance = Boolean(show.ownerEmail && show.feedUrl);
    out.push({
      id: podcastId(show),
      kind: "podcast",
      name: show.collectionName,
      publisher: show.artistName ?? null,
      homepageUrl: show.collectionViewUrl ?? null,
      description: show.description ?? null,
      topics: show.genres ?? [],
      categories: show.genres ?? [],
      recentTitles: show.recentEpisodeTitles ?? [],
      audienceEstimate: null,
      authorityScore: null,
      guestLikelihood: null,
      difficultyTier: null,
      lastPublishedAt: show.releaseDate ?? null,
      itemCount: show.trackCount ?? null,
      contactEmail: hasProvenance ? (show.ownerEmail ?? null) : null,
      contactSourceUrl: hasProvenance ? (show.feedUrl ?? null) : null,
      contactSourceKind: hasProvenance ? "feed_owner" : null,
      isSynthetic: false,
      syntheticNote: null,
      source: "itunes",
      capturedAt: snapshot.podcasts.capturedAt,
    });
  }

  for (const letter of snapshot.newsletters.newsletters) {
    out.push({
      id: `newsletter:${letter.url}`,
      kind: "newsletter",
      name: letter.name,
      publisher: null,
      homepageUrl: letter.url,
      description: letter.description ?? null,
      topics: letter.category ? [letter.category] : [],
      categories: letter.category ? [letter.category] : [],
      recentTitles: [],
      audienceEstimate: null,
      authorityScore: null,
      guestLikelihood: null,
      difficultyTier: null,
      lastPublishedAt: null,
      itemCount: null,
      contactEmail: null,
      contactSourceUrl: null,
      contactSourceKind: null,
      isSynthetic: false,
      syntheticNote: null,
      source: "awesome-newsletters",
      capturedAt: snapshot.newsletters.capturedAt,
    });
  }

  for (const request of snapshot.quoteRequests.quoteRequests) {
    out.push({
      id: `quote-request:${request.id}`,
      kind: "quote_request",
      name: request.outlet,
      publisher: request.outlet,
      homepageUrl: null,
      description: request.query,
      topics: request.topics,
      categories: request.topics,
      recentTitles: [],
      audienceEstimate: null,
      authorityScore: null,
      guestLikelihood: null,
      difficultyTier: null,
      lastPublishedAt: null,
      itemCount: null,
      contactEmail: null,
      contactSourceUrl: null,
      contactSourceKind: null,
      isSynthetic: true,
      // Carries the capture note through so the "Illustrative" badge can
      // explain WHY the record is not live, rather than just asserting it.
      syntheticNote: request.note ?? snapshot.quoteRequests.note ?? null,
      source: "quote-request",
      capturedAt: snapshot.quoteRequests.capturedAt,
    });
  }

  return out;
}

let opportunitiesMemo: Promise<readonly DerivedOpportunity[]> | null = null;

export async function getOpportunities(): Promise<
  readonly DerivedOpportunity[]
> {
  if (!opportunitiesMemo) {
    opportunitiesMemo = readCorpusCached()
      .then(toDerivedOpportunities)
      .catch((error: unknown) => {
        opportunitiesMemo = null;
        throw error;
      });
  }
  return opportunitiesMemo;
}

/* -------------------------------------------------------------------------- */
/* Matching                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Relevance floor for a returned match. Below this the pairing is noise; the
 * guardrail for actually pitching is much higher (`MIN_PITCHABLE_SCORE` = 75)
 * and the UI renders that distinction itself.
 */
const MATCH_RELEVANCE_FLOOR = 40;

/** Ranked matches kept per post. The Recovery screen shows the top 5 of these. */
const MATCHES_PER_POST = 25;

function toMatchOpportunity(
  opportunity: DerivedOpportunity,
  guestEvidence: { readonly matched: number; readonly sampled: number } | null,
): MatchOpportunity {
  return {
    id: opportunity.id,
    title: opportunity.name,
    categories: opportunity.categories,
    recentTitles: opportunity.recentTitles,
    description: opportunity.description ?? "",
    kind: opportunity.kind,
    guestLikelihood: opportunity.guestLikelihood,
    guestEvidence,
    lastPublishedAt: opportunity.lastPublishedAt,
    difficultyTier: opportunity.difficultyTier,
    authorityScore: opportunity.authorityScore,
  };
}

let matchesMemo: Map<
  string,
  Promise<ReadonlyMap<string, readonly DerivedMatch[]>>
> | null = null;

/**
 * Ranks every opportunity against every post of one site, once.
 *
 * The BM25F index is built a single time and reused across all posts of the
 * site — building it per post would be an O(posts × corpus) rebuild for an index
 * that never changes.
 */
async function matchesForSite(
  slug: string,
): Promise<ReadonlyMap<string, readonly DerivedMatch[]>> {
  if (!matchesMemo) matchesMemo = new Map();
  const existing = matchesMemo.get(slug);
  if (existing) return existing;

  const pending = (async (): Promise<
    ReadonlyMap<string, readonly DerivedMatch[]>
  > => {
    const [snapshot, audits, opportunities] = await Promise.all([
      readCorpusCached(),
      siteAudits(),
      getOpportunities(),
    ]);
    const audit = audits.get(slug);
    if (!audit) return new Map<string, readonly DerivedMatch[]>();

    const byId = new Map(opportunities.map((item) => [item.id, item]));

    const guestEvidenceById = new Map<
      string,
      { readonly matched: number; readonly sampled: number }
    >();
    for (const show of snapshot.podcasts.podcasts) {
      if (
        show.guestPatternHits !== undefined &&
        show.guestPatternSampleSize !== undefined &&
        show.guestPatternSampleSize > 0
      ) {
        guestEvidenceById.set(podcastId(show), {
          matched: show.guestPatternHits,
          sampled: show.guestPatternSampleSize,
        });
      }
    }

    const matchOpportunities = opportunities.map((item) =>
      toMatchOpportunity(item, guestEvidenceById.get(item.id) ?? null),
    );
    const index = buildOpportunityIndex(matchOpportunities);
    const now = snapshotNow(snapshot);

    const result = new Map<string, readonly DerivedMatch[]>();
    for (const post of audit.posts) {
      const ranked = rankOpportunities({
        post: {
          url: post.post.url,
          title: post.post.title,
          excerpt: post.post.excerpt ?? null,
          topics: [],
        },
        opportunities: matchOpportunities,
        index,
        now,
        limit: MATCHES_PER_POST,
      });

      const matches: DerivedMatch[] = [];
      for (const item of ranked) {
        if (item.score < MATCH_RELEVANCE_FLOOR) continue;
        const opportunity = byId.get(item.opportunityId);
        if (!opportunity) continue;
        matches.push({
          id: `${post.post.url}::${item.opportunityId}`,
          postUrl: post.post.url,
          score: item.score,
          rationale: item.rationale,
          matchedTerms: item.matchedTerms,
          opportunity,
        });
      }
      result.set(post.post.url, matches);
    }
    return result;
  })().catch((error: unknown) => {
    matchesMemo?.delete(slug);
    throw error;
  });

  matchesMemo.set(slug, pending);
  return pending;
}

/**
 * Pitchable match counts per post URL.
 *
 * Counts matches at or above the pitch guardrail, not every ranked pairing — the
 * number the UI shows next to a post should mean "outlets we could actually
 * pitch this to", not "outlets that share a word with it".
 */
async function matchCountsForSite(
  slug: string,
): Promise<ReadonlyMap<string, number>> {
  const matches = await matchesForSite(slug);
  const counts = new Map<string, number>();
  for (const [postUrl, list] of matches) {
    counts.set(
      postUrl,
      list.filter((match) => match.score >= MIN_PITCHABLE_SCORE).length,
    );
  }
  return counts;
}

export async function getMatchesForPost(
  postUrl: string,
): Promise<readonly DerivedMatch[]> {
  const snapshot = await readCorpusCached();
  // Keyed by absolute post URL — the corpus has no database ids.
  const site = snapshot.sites.find((candidate) =>
    candidate.posts.some((post) => post.url === postUrl),
  );
  if (!site) return [];
  return (await matchesForSite(site.slug)).get(postUrl) ?? [];
}

/* -------------------------------------------------------------------------- */
/* Health                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The banner-facing view of corpus health.
 *
 * Distinct from `corpusHealth()` in `./health.ts`, which is the far more
 * detailed ops-panel report. This one is deliberately small, JSON-serializable
 * and free of `server-only`.
 */
export async function corpusHealth(): Promise<DerivedCorpusHealth> {
  const snapshot = await readCorpusCached();

  const loaded = snapshot.files.filter((file) => file.status === "loaded");

  const files: DerivedCorpusFile[] = loaded.map((file) => ({
    path: file.path,
    records: file.records,
    capturedAt: file.capturedAt,
    // Quote requests are the one authored collection; everything else was
    // captured from a live source.
    live: file.kind !== "quote-requests",
  }));

  const generatedAt =
    snapshot.manifest?.generatedAt ??
    loaded
      .map((file) => file.capturedAt)
      .filter((stamp): stamp is string => typeof stamp === "string")
      .sort()
      .at(-1) ??
    new Date(0).toISOString();

  const blocked = new Set<string>(snapshot.manifest?.blockedSources ?? []);
  for (const source of snapshot.quoteRequests.blockedSources) {
    blocked.add(source.source);
  }

  return {
    version: snapshot.version || CORPUS_VERSION,
    generatedAt,
    files,
    blockedSources: [...blocked],
  };
}
