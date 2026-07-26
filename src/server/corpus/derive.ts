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

import { SCORING_POLICY_VERSION, type Verdict } from "@/contracts/audit";
import type { CorpusPost, CorpusProbeRun } from "@/contracts/fixtures";
import {
  PROBE_SET_V1,
  PROBE_SET_VERSION,
  formatReceipt,
  type ProbeDescriptor,
  type ProbeId,
} from "@/contracts/probes";

import type {
  CorpusDomainProbeRun,
  LoadedPost,
  LoadedProbeFile,
  LoadedSite,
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
  /** Verdict-bearing evidence items only. Contextual hits never count here. */
  readonly hitCount: number;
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
  "sourceUrl",
  "html_url",
  "permalink",
  "pageUrl",
] as const;

const REFERRING_DOMAIN_KEYS = [
  "referringDomain",
  "referrerDomain",
  "sourceDomain",
  "host",
  "hostname",
  "domain",
  "referrer",
] as const;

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

function toEvidence(
  hit: Record<string, unknown>,
  fallbackUrl: string,
  siteRegistrableDomain: string | null,
): DerivedEvidence {
  const sourceUrl = firstString(hit, SOURCE_URL_KEYS) ?? fallbackUrl;
  const referringUrl = firstString(hit, REFERRING_URL_KEYS);
  const referringDomainRaw = firstString(hit, REFERRING_DOMAIN_KEYS);
  const referringDomain =
    registrableDomainOf(referringDomainRaw) ??
    registrableDomainOf(referringUrl) ??
    undefined;

  const explicitFlag = firstBoolean(hit, SELF_CREATED_FLAG_KEYS);
  // The Common Crawl referral miner records this: a `ref=` value that is the
  // site's own marketing plumbing (`newsletter`, `footer`, …) rather than a
  // third party. False means "this is not an external domain", i.e. self-ish.
  const looksExternal = firstBoolean(hit, ["looksLikeExternalDomain"]);

  const selfCreated =
    explicitFlag === true ||
    looksExternal === false ||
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
 * Which probes may move a verdict in THIS deployment.
 *
 * Verdict-bearing, minus credentialed probes that produced no run — Bing
 * Webmaster is unavailable without a connected account, and counting it as an
 * uncompleted probe would drag every post to INCOMPLETE forever. A credentialed
 * probe that *did* run is included, because then we really did look.
 */
function applicableProbes(
  runs: ReadonlyMap<ProbeId, CorpusProbeRun>,
): readonly ProbeDescriptor[] {
  return PROBE_SET_V1.filter(
    (probe) =>
      probe.verdictBearing && (!probe.requiresCredential || runs.has(probe.id)),
  );
}

function buildCell(
  descriptor: ProbeDescriptor,
  run: CorpusProbeRun | undefined,
  applicable: boolean,
  siteRegistrableDomain: string | null,
): ProbeCell {
  const status: ProbeCellStatus = run?.status ?? "NOT_RUN";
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
}): PostAudit {
  const byProbe = new Map<ProbeId, CorpusProbeRun>();
  for (const run of args.runs) {
    // Later captures win; the corpus is append-ordered per probe.
    byProbe.set(run.probe as ProbeId, run);
  }

  const applicable = new Set(applicableProbes(byProbe).map((probe) => probe.id));

  const cells = PROBE_SET_V1.map((descriptor) =>
    buildCell(
      descriptor,
      byProbe.get(descriptor.id),
      applicable.has(descriptor.id),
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
  const hitCount = verdictCells.reduce(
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

  const posts = site.posts.map((post) =>
    derivePostAudit({
      siteSlug: site.slug,
      siteRegistrableDomain,
      post,
      runs: runsByPost.get(post.url) ?? [],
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
