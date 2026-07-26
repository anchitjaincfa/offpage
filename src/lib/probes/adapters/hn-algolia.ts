/**
 * Hacker News, via the public Algolia search API.
 *
 * Endpoint (verified live 2026-07-25, docs/RESEARCH_free-data-sources.md):
 *   https://hn.algolia.com/api/v1/search?query=<url>&tags=story
 *
 * Three queries are issued, because one is not enough:
 *   1. stories matching the post URL           — the direct submission
 *   2. stories matching the domain, restricted to the `url` attribute — catches
 *      submissions Algolia's relevance ranking buries under the URL query
 *   3. comments matching the post URL          — a link shared inside a thread
 *
 * Every returned row is then re-checked locally against the exact canonical URL.
 * Algolia is a relevance engine: it returns near matches, and taking its word for a
 * hit would attribute a neighbouring post's front-page run to this one.
 */

import {
  failed,
  hit,
  miss,
  type Coverage,
  type Evidence,
  type JsonObject,
  type ProbeResult,
  type ProbeSubject,
} from "@/lib/probes/types";
import { getProbe } from "@/contracts/probes";
import { classifyHttpStatus, ProbeFailure } from "@/lib/probes/runner";
import type { PreparableProbe } from "@/lib/probes/runner";
import {
  asArray,
  asNumber,
  asString,
  attributes,
  clampEvidence,
  DEFAULT_RETRY,
  isRecord,
  mentionsUrlLiterally,
  nowIso,
  PUBLIC_CACHE,
  readJson,
  sameDocument,
  toNonEmpty,
} from "@/lib/probes/adapters/_shared";

const PROVIDER = "hn-algolia";
const DESCRIPTOR = getProbe("hn-algolia");

const API_BASE = "https://hn.algolia.com/api/v1/search";
const HITS_PER_PAGE = 100;
/** 5 × 100 rows per query. Past that we stop and refuse to claim absence. */
const MAX_PAGES_PER_QUERY = 5;

type QueryLabel = "story-by-url" | "story-by-domain" | "comment-by-url";

interface AlgoliaQuery {
  readonly label: QueryLabel;
  readonly url: string;
}

function itemUrl(objectId: string): string {
  return `https://news.ycombinator.com/item?id=${encodeURIComponent(objectId)}`;
}

function buildQueries(subject: ProbeSubject): readonly AlgoliaQuery[] {
  const make = (
    label: QueryLabel,
    params: Readonly<Record<string, string>>,
  ): AlgoliaQuery => {
    const url = new URL(API_BASE);
    url.searchParams.set("hitsPerPage", String(HITS_PER_PAGE));
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    return { label, url: url.toString() };
  };

  return [
    make("story-by-url", { query: subject.canonicalUrl, tags: "story" }),
    make("story-by-domain", {
      query: subject.registrableDomain,
      tags: "story",
      restrictSearchableAttributes: "url",
    }),
    make("comment-by-url", { query: subject.canonicalUrl, tags: "comment" }),
  ];
}

/**
 * Cheap self-submission heuristic: an HN account whose name collapses to the site's
 * own second-level label (`kentcdodds` ↔ `kentcdodds.com`) is very likely the author.
 * Flagged, never discarded — the scoring policy downgrades a self-created signal to
 * WEAK rather than throwing it away.
 */
function looksSelfSubmitted(author: string | null, registrableDomain: string): boolean {
  if (author === null) return false;
  const label = registrableDomain.split(".")[0].replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (label.length < 4) return false;
  return author.replace(/[^a-z0-9]/gi, "").toLowerCase() === label;
}

function buildEvidence(
  row: Record<string, unknown>,
  label: QueryLabel,
  subject: ProbeSubject,
  observedAt: string,
): Evidence | null {
  const objectId = asString(row["objectID"]);
  if (objectId === null) return null;

  const author = asString(row["author"]);
  const createdAt = asString(row["created_at"]);
  const selfCreated = looksSelfSubmitted(author, subject.registrableDomain);

  if (label === "comment-by-url") {
    const commentText = asString(row["comment_text"]);
    const storyUrl = asString(row["story_url"]);
    const references =
      (commentText !== null && mentionsUrlLiterally(commentText, subject.canonicalUrl)) ||
      (storyUrl !== null && sameDocument(storyUrl, subject.canonicalUrl));
    if (!references) return null;

    return {
      kind: "hn-comment",
      sourceUrl: itemUrl(objectId),
      referringUrl: itemUrl(objectId),
      referringDomain: "ycombinator.com",
      label: `HN comment by ${author ?? "unknown"}`,
      observedAt,
      selfCreated,
      attributes: attributes({
        objectId,
        author,
        createdAt,
        storyId: asNumber(row["story_id"]),
        storyTitle: asString(row["story_title"]),
        host: "news.ycombinator.com",
        matchedBy: label,
      }),
    };
  }

  const submittedUrl = asString(row["url"]);
  if (submittedUrl === null || !sameDocument(submittedUrl, subject.canonicalUrl)) {
    return null;
  }

  return {
    kind: "hn-story",
    sourceUrl: itemUrl(objectId),
    referringUrl: itemUrl(objectId),
    referringDomain: "ycombinator.com",
    label: asString(row["title"]) ?? `HN item ${objectId}`,
    observedAt,
    selfCreated,
    attributes: attributes({
      objectId,
      title: asString(row["title"]),
      submittedUrl,
      author,
      points: asNumber(row["points"]),
      numComments: asNumber(row["num_comments"]),
      createdAt,
      host: "news.ycombinator.com",
      matchedBy: label,
    }),
  };
}

export function createHackerNewsProbe(): PreparableProbe {
  return {
    id: "hn-algolia",
    version: "1.0.0",
    displayName: DESCRIPTOR.displayName,
    description: DESCRIPTOR.description,
    timeoutMs: 12_000,
    retry: DEFAULT_RETRY,
    cache: PUBLIC_CACHE,
    verdictBearing: DESCRIPTOR.verdictBearing,
    confidenceTier: DESCRIPTOR.confidenceTier,

    supports(subject) {
      return subject.kind === "post" && subject.canonicalUrl.length > 0;
    },

    cacheMaterial(subject): JsonObject {
      return {
        hitsPerPage: HITS_PER_PAGE,
        maxPagesPerQuery: MAX_PAGES_PER_QUERY,
        queries: buildQueries(subject).map((query) => query.label),
      };
    },

    async run(subject, context): Promise<ProbeResult> {
      const observedAt = nowIso();
      const queries = buildQueries(subject);
      const source = { provider: PROVIDER, queryUrl: queries[0].url, observedAt };

      const notes: string[] = [];
      const evidence: Evidence[] = [];
      const seen = new Set<string>();
      let inspected = 0;
      let pagesRead = 0;
      let allExhausted = true;

      for (const query of queries) {
        let page = 0;
        let totalPages = 1;

        while (page < Math.min(totalPages, MAX_PAGES_PER_QUERY)) {
          const pagedUrl = new URL(query.url);
          if (page > 0) pagedUrl.searchParams.set("page", String(page));

          const response = await context.fetch(pagedUrl, {
            headers: { accept: "application/json" },
          });
          if (!response.ok) {
            throw new ProbeFailure(
              classifyHttpStatus(response.status, response.headers, PROVIDER),
            );
          }

          const payload = await readJson(response, PROVIDER);
          if (!isRecord(payload)) {
            throw new ProbeFailure({
              code: "invalid_response",
              retryable: false,
              message: `${PROVIDER}: expected a JSON object from ${query.label}`,
            });
          }

          pagesRead += 1;
          page += 1;

          const nbHits = asNumber(payload["nbHits"]) ?? 0;
          totalPages = asNumber(payload["nbPages"]) ?? 1;
          if (totalPages > MAX_PAGES_PER_QUERY) {
            allExhausted = false;
            notes.push(
              `${query.label}: ${nbHits} hits across ${totalPages} pages; only the first ${MAX_PAGES_PER_QUERY} were read`,
            );
          }

          for (const row of asArray(payload["hits"])) {
            if (!isRecord(row)) continue;
            inspected += 1;
            const objectId = asString(row["objectID"]);
            if (objectId === null || seen.has(objectId)) continue;
            const built = buildEvidence({ ...row }, query.label, subject, observedAt);
            if (built === null) continue;
            seen.add(objectId);
            evidence.push(built);
          }
        }
      }

      notes.push(
        `${inspected} Algolia row(s) inspected across ${queries.length} queries; every row re-checked against the exact canonical URL`,
      );

      const coverage: Coverage = {
        complete: allExhausted,
        pagesRead,
        cursorExhausted: allExhausted,
        inspectedCount: inspected,
        notes,
      };

      const nonEmpty = toNonEmpty(clampEvidence(evidence));
      if (nonEmpty !== null) {
        return hit({
          evidence: nonEmpty,
          coverage,
          confidence: {
            evidence: 0.95,
            coverage: allExhausted ? 0.85 : 0.5,
            basis: [
              "Algolia rows are re-verified locally against the exact canonical URL, so a near match cannot become a hit",
              "self-submission is inferred only from an HN username matching the site's own domain label — a heuristic, flagged rather than trusted",
              "covers Hacker News only",
            ],
          },
          source,
        });
      }

      if (!allExhausted) {
        return failed({
          error: {
            code: "provider_unavailable",
            retryable: false,
            message: `HN search returned more than ${MAX_PAGES_PER_QUERY} pages for at least one query; absence was not established`,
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
          coverage: 0.85,
          basis: [
            "three Algolia queries (story-by-url, story-by-domain, comment-by-url) each returned their full result set",
            "HN search indexes titles, URLs and comment text; a link shared only in a private thread is invisible to it",
          ],
        },
        source,
      });
    },
  };
}

export const hackerNewsProbe: PreparableProbe = createHackerNewsProbe();
