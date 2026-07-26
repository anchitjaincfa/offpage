/**
 * Common Crawl referral-parameter mining — the differentiating probe.
 *
 * Common Crawl's CDX index is keyed by *captured URL*, so it cannot answer "who links
 * to X". But CC records the full query string of every URL it captured, and referral
 * parameters leak the referrer: a capture of
 *
 *     https://example.com/blog/post?ref=thediff.co
 *
 * is direct evidence that `thediff.co` sent a reader to that specific post, because
 * something on the open web had to be carrying that link for the crawler to find it.
 *
 * This is a **positive-evidence** signal. Absence proves nothing (most referrers never
 * append a parameter), which is why the descriptor's limitation text says so out loud.
 *
 * Endpoint (verified live 2026-07-25, docs/RESEARCH_free-data-sources.md):
 *   https://index.commoncrawl.org/<INDEX>-index?url=<prefix>%2F*&output=json
 *   https://index.commoncrawl.org/collinfo.json
 *
 * The response is **NDJSON**, one capture per line, not a JSON array.
 */

import {
  failed,
  hit,
  miss,
  type Coverage,
  type Evidence,
  type Json,
  type JsonObject,
  type ProbeContext,
  type ProbeResult,
  type ProbeSubject,
} from "@/lib/probes/types";
import { getProbe } from "@/contracts/probes";
import { classifyHttpStatus, ProbeFailure } from "@/lib/probes/runner";
import type { PreparableProbe } from "@/lib/probes/runner";
import {
  asArray,
  asString,
  attributes,
  cdxTimestampToIso,
  clampEvidence,
  DEFAULT_RETRY,
  isRecord,
  nowIso,
  parseNdjson,
  PUBLIC_CACHE,
  readJson,
  readText,
  registrableDomainOf,
  subjectHost,
  subjectPath,
  toNonEmpty,
} from "@/lib/probes/adapters/_shared";

const PROVIDER = "commoncrawl";
const DESCRIPTOR = getProbe("commoncrawl-referral");

/** Used until `collinfo.json` answers, and whenever it cannot be reached. */
export const COMMON_CRAWL_FALLBACK_INDEX = "CC-MAIN-2026-25";
export const COLLINFO_URL = "https://index.commoncrawl.org/collinfo.json";

/** The parameters a referrer actually uses to name itself. */
export const REFERRAL_PARAMS = ["ref", "utm_source", "source", "via"] as const;
const REFERRAL_PARAM_SET: ReadonlySet<string> = new Set<string>(REFERRAL_PARAMS);

/** Row cap on the CDX query. Reaching it means coverage is incomplete. */
const CDX_LIMIT = 5_000;

/** How long a resolved index id is trusted before we re-check `collinfo.json`. */
const INDEX_TTL_MS = 6 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Index resolution                                                            */
/* -------------------------------------------------------------------------- */

let resolvedIndex: { readonly id: string; readonly atMs: number } | null = null;
let indexInFlight: Promise<string> | null = null;

/**
 * The index id the next query will use. Synchronous on purpose: it feeds
 * `cacheMaterial()`, and the cache key MUST contain the index id — otherwise the day
 * Common Crawl publishes a new index, every post silently reuses the previous index's
 * miss and we report "no evidence found" from data that predates the evidence.
 */
export function currentCommonCrawlIndexId(): string {
  return resolvedIndex?.id ?? COMMON_CRAWL_FALLBACK_INDEX;
}

const INDEX_ID_PATTERN = /^CC-MAIN-\d{4}-\d{2}$/;

async function fetchNewestIndexId(context: ProbeContext): Promise<string | null> {
  const response = await context.fetch(new URL(COLLINFO_URL), {
    headers: { accept: "application/json" },
  });
  if (!response.ok) return null;

  const payload = await readJson(response, PROVIDER);
  const ids: string[] = [];
  for (const entry of asArray(payload)) {
    if (!isRecord(entry)) continue;
    const id = asString(entry["id"]);
    if (id !== null && INDEX_ID_PATTERN.test(id)) ids.push(id);
  }
  if (ids.length === 0) return null;

  // `CC-MAIN-YYYY-WW` is zero-padded, so lexicographic descending is chronological.
  ids.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  return ids[0];
}

/**
 * Resolve (and memoize) the newest index id. Failure is not fatal — we fall back to
 * the pinned index and record that fact in the coverage notes, because a stale index
 * still produces true positives, it just misses recent ones.
 */
export async function resolveCommonCrawlIndexId(
  context: ProbeContext,
): Promise<string> {
  if (resolvedIndex && Date.now() - resolvedIndex.atMs < INDEX_TTL_MS) {
    return resolvedIndex.id;
  }
  if (indexInFlight) return indexInFlight;

  indexInFlight = (async () => {
    try {
      const id = await fetchNewestIndexId(context);
      if (id !== null) {
        resolvedIndex = { id, atMs: Date.now() };
        return id;
      }
    } catch (error) {
      context.log("warn", "commoncrawl: collinfo.json unavailable", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return resolvedIndex?.id ?? COMMON_CRAWL_FALLBACK_INDEX;
  })().finally(() => {
    indexInFlight = null;
  });

  return indexInFlight;
}

/** Test seam. */
export function resetCommonCrawlIndexCache(): void {
  resolvedIndex = null;
  indexInFlight = null;
}

/* -------------------------------------------------------------------------- */
/* Query construction                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The query is scoped to the post's path prefix rather than the whole domain.
 *
 * The research doc's verified call is `?url=<domain>%2F*`, and that is what the seed
 * capture used — but it returned **3.5 MB for posthog.com**, well past the fetcher's
 * 2 MB cap. A truncated body means `coverage.complete === false`, and a probe whose
 * coverage is never complete can never legally return a `miss`, which would remove
 * NO_EVIDENCE_FOUND from the product entirely. Narrowing to `<host><path>*` is the
 * same verified query shape with a tighter prefix: same server behaviour, bounded
 * response, and honest coverage. `scope: "domain"` restores the literal doc form for
 * offline/bulk use where the cap does not apply.
 */
export function buildCdxQueryUrl(
  indexId: string,
  prefix: string,
  limit = CDX_LIMIT,
): string {
  return (
    `https://index.commoncrawl.org/${indexId}-index` +
    `?url=${encodeURIComponent(prefix)}*&output=json&limit=${limit}`
  );
}

export type CommonCrawlScope = "post" | "domain";

interface ReferrerAggregate {
  param: string;
  value: string;
  referringDomain: string;
  captures: number;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
  exampleCapturedUrl: string;
}

/* -------------------------------------------------------------------------- */
/* Probe                                                                       */
/* -------------------------------------------------------------------------- */

export interface CommonCrawlProbeOptions {
  readonly scope?: CommonCrawlScope;
  readonly limit?: number;
}

export function createCommonCrawlReferralProbe(
  options: CommonCrawlProbeOptions = {},
): PreparableProbe {
  const scope: CommonCrawlScope = options.scope ?? "post";
  const limit = options.limit ?? CDX_LIMIT;

  const prefixFor = (subject: ProbeSubject): string =>
    scope === "domain"
      ? `${subjectHost(subject)}/`
      : `${subjectHost(subject)}${subjectPath(subject)}`;

  return {
    id: "commoncrawl-referral",
    version: "1.0.0",
    displayName: DESCRIPTOR.displayName,
    description: DESCRIPTOR.description,
    timeoutMs: 20_000,
    retry: DEFAULT_RETRY,
    cache: PUBLIC_CACHE,
    verdictBearing: DESCRIPTOR.verdictBearing,
    confidenceTier: DESCRIPTOR.confidenceTier,

    supports(subject) {
      return subject.kind === "post" && subject.canonicalUrl.length > 0;
    },

    cacheMaterial(subject): JsonObject {
      return {
        // Non-negotiable: a new CC index must not inherit the old index's miss.
        ccIndexId: currentCommonCrawlIndexId(),
        scope,
        limit,
        prefix: prefixFor(subject),
        referralParams: [...REFERRAL_PARAMS],
      };
    },

    async prepare(context) {
      await resolveCommonCrawlIndexId(context);
    },

    async run(subject, context): Promise<ProbeResult> {
      const indexId = currentCommonCrawlIndexId();
      const queryUrl = buildCdxQueryUrl(indexId, prefixFor(subject), limit);
      const observedAt = nowIso();
      const source = { provider: PROVIDER, queryUrl, observedAt };
      const notes: string[] = [`Common Crawl index ${indexId}`];
      if (indexId === COMMON_CRAWL_FALLBACK_INDEX && resolvedIndex === null) {
        notes.push(
          "collinfo.json was unreachable; queried the pinned fallback index, so captures newer than it are not covered",
        );
      }

      const response = await context.fetch(new URL(queryUrl), {
        headers: { accept: "application/x-ndjson,text/plain,*/*" },
      });

      // Common Crawl answers "nothing captured under this prefix" with a 404 whose body
      // says so. That is a real, complete answer — treating it as an HTTP error would
      // turn every genuinely un-referred post into INCOMPLETE.
      if (response.status === 404) {
        const body = await readText(response, PROVIDER);
        if (/no captures found/i.test(body)) {
          return miss({
            coverage: {
              pagesRead: 1,
              cursorExhausted: true,
              inspectedCount: 0,
              notes: [...notes, "index returned 'No Captures found' for this prefix"],
            },
            confidence: {
              evidence: null,
              coverage: 0.35,
              basis: [
                "one CDX index queried; Common Crawl samples the web rather than covering it",
                "referral parameters only appear when the referrer appends them, so absence is weak evidence",
              ],
            },
            source,
          });
        }
        throw new ProbeFailure(
          classifyHttpStatus(response.status, response.headers, PROVIDER),
        );
      }

      if (!response.ok) {
        throw new ProbeFailure(
          classifyHttpStatus(response.status, response.headers, PROVIDER),
        );
      }

      const text = await readText(response, PROVIDER);
      const { records, skippedLines } = parseNdjson(text, PROVIDER);
      const truncated = records.length >= limit;
      if (truncated) {
        notes.push(
          `result set hit the ${limit}-row limit; coverage is incomplete and absence cannot be claimed`,
        );
      }
      if (skippedLines > 0) {
        notes.push(`${skippedLines} unparseable NDJSON line(s) were skipped`);
      }

      const targetPath = subjectPath(subject);
      const aggregates = new Map<string, ReferrerAggregate>();
      const unnamedValues = new Map<string, number>();
      let capturesWithQuery = 0;
      let capturesOnTargetPath = 0;

      for (const record of records) {
        const capturedUrl = asString(record["url"]);
        if (capturedUrl === null) continue;

        let parsed: URL;
        try {
          parsed = new URL(capturedUrl);
        } catch {
          continue;
        }

        const path =
          parsed.pathname.length > 1 && parsed.pathname.endsWith("/")
            ? parsed.pathname.slice(0, -1)
            : parsed.pathname;
        if (path !== targetPath) continue;
        capturesOnTargetPath += 1;
        if (parsed.search === "") continue;
        capturesWithQuery += 1;

        const timestamp = asString(record["timestamp"]);

        for (const [rawKey, rawValue] of parsed.searchParams) {
          const key = rawKey.toLowerCase();
          if (!REFERRAL_PARAM_SET.has(key)) continue;
          const value = rawValue.trim().replace(/^\/+|\/+$/g, "");
          if (value === "" || value.length > 120) continue;

          const referringDomain = registrableDomainOf(value);
          if (referringDomain === null) {
            // "email", "twitter", "newsletter" — a channel label, not a publisher. It
            // names nobody, so it cannot be evidence of a specific outside pickup.
            unnamedValues.set(value.toLowerCase(), (unnamedValues.get(value.toLowerCase()) ?? 0) + 1);
            continue;
          }
          // Self-referrals excluded by registrable domain, never by string matching.
          if (referringDomain === subject.registrableDomain.toLowerCase()) continue;

          const aggregateKey = `${key}::${referringDomain}::${value.toLowerCase()}`;
          const existing = aggregates.get(aggregateKey);
          if (existing) {
            existing.captures += 1;
            if (timestamp !== null) {
              if (existing.firstTimestamp === null || timestamp < existing.firstTimestamp) {
                existing.firstTimestamp = timestamp;
              }
              if (existing.lastTimestamp === null || timestamp > existing.lastTimestamp) {
                existing.lastTimestamp = timestamp;
              }
            }
          } else {
            aggregates.set(aggregateKey, {
              param: key,
              value,
              referringDomain,
              captures: 1,
              firstTimestamp: timestamp,
              lastTimestamp: timestamp,
              exampleCapturedUrl: capturedUrl,
            });
          }
        }
      }

      notes.push(
        `${records.length} capture(s) read, ${capturesOnTargetPath} on the exact post path, ${capturesWithQuery} carrying a query string`,
      );
      if (unnamedValues.size > 0) {
        notes.push(
          `${unnamedValues.size} referral value(s) named a channel rather than a domain and were not counted as evidence`,
        );
      }

      const coverage: Coverage = {
        complete: !truncated,
        pagesRead: 1,
        cursorExhausted: !truncated,
        inspectedCount: records.length,
        notes,
      };

      const unnamedSummary: Record<string, Json> = {};
      for (const [value, count] of unnamedValues) unnamedSummary[value] = count;

      const raw: JsonObject = {
        ccIndexId: indexId,
        recordsRead: records.length,
        capturesOnTargetPath,
        capturesWithQueryString: capturesWithQuery,
        distinctExternalReferrers: aggregates.size,
        unnamedReferralValues: unnamedSummary,
      };

      const ordered = [...aggregates.values()].sort(
        (a, b) => b.captures - a.captures || a.referringDomain.localeCompare(b.referringDomain),
      );

      const evidence: Evidence[] = clampEvidence(ordered).map((entry) => ({
        kind: "referral-parameter",
        // The CDX query is what a human re-runs to confirm this evidence.
        sourceUrl: queryUrl,
        referringUrl: `https://${entry.referringDomain}/`,
        referringDomain: entry.referringDomain,
        label: `${entry.param}=${entry.value}`,
        observedAt,
        attributes: attributes({
          param: entry.param,
          value: entry.value,
          captures: entry.captures,
          ccIndexId: indexId,
          firstCaptureAt: cdxTimestampToIso(entry.firstTimestamp),
          lastCaptureAt: cdxTimestampToIso(entry.lastTimestamp),
          exampleCapturedUrl: entry.exampleCapturedUrl,
          capturedPath: targetPath,
        }),
      }));

      const nonEmpty = toNonEmpty(evidence);
      if (nonEmpty !== null) {
        return hit({
          evidence: nonEmpty,
          coverage,
          confidence: {
            evidence: 0.9,
            coverage: truncated ? 0.2 : 0.35,
            basis: [
              "a referral parameter naming an external registrable domain is direct evidence that something on that domain carried the link",
              "self-referrals excluded by eTLD+1, not by string matching",
              `matched against the exact post path ${targetPath}`,
              `single index (${indexId}); Common Crawl samples the web, so coverage is partial by construction`,
            ],
          },
          source,
          raw,
        });
      }

      if (truncated) {
        // We ran out of rows before exhausting the prefix. Absence is not established,
        // and a `miss` here would be a lie the type system also refuses to accept.
        return failed({
          error: {
            code: "provider_unavailable",
            retryable: false,
            message: `CDX result set exceeded the ${limit}-row limit for this prefix; absence was not established`,
          },
          source,
          coverage,
        });
      }

      return miss({
        coverage: {
          pagesRead: coverage.pagesRead,
          cursorExhausted: coverage.cursorExhausted,
          inspectedCount: coverage.inspectedCount,
          notes: coverage.notes,
        },
        confidence: {
          evidence: null,
          coverage: 0.35,
          basis: [
            `every capture under ${prefixFor(subject)}* in ${indexId} was inspected`,
            "referral parameters only appear when the referrer appends them; absence is weak evidence and never proof",
          ],
        },
        source,
        raw,
      });
    },
  };
}

export const commonCrawlReferralProbe: PreparableProbe =
  createCommonCrawlReferralProbe();
