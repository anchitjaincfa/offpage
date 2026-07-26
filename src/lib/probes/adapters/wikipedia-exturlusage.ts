/**
 * Wikipedia external-link citations, via the MediaWiki `exturlusage` list.
 *
 * Endpoint (verified live 2026-07-25, docs/RESEARCH_free-data-sources.md):
 *   https://en.wikipedia.org/w/api.php
 *     ?action=query&list=exturlusage&euquery=<domain>&eulimit=500&format=json
 *
 * The query is domain-wide because that is the shape the API supports well, and one
 * request then answers every post on the site. The **match is exact**: a returned link
 * must resolve to the same document as the subject's canonical URL. Substring matching
 * here would report `/blog/post` as cited because Wikipedia links `/blog/post-mortem`.
 *
 * MediaWiki requires a descriptive User-Agent; the hardened fetcher always sends one.
 */

import {
  failed,
  hit,
  miss,
  type Coverage,
  type Evidence,
  type JsonObject,
  type ProbeResult,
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
  nowIso,
  PUBLIC_CACHE,
  readJson,
  sameDocument,
  toNonEmpty,
} from "@/lib/probes/adapters/_shared";

const PROVIDER = "wikipedia";
const DESCRIPTOR = getProbe("wikipedia-exturlusage");

const API_BASE = "https://en.wikipedia.org/w/api.php";
const EU_LIMIT = 500;
/** 10 × 500 = 5,000 external links for one domain. Beyond that we stop and say so. */
const MAX_PAGES = 10;

function buildQueryUrl(
  domain: string,
  cursor: Readonly<Record<string, string>>,
): string {
  const url = new URL(API_BASE);
  url.searchParams.set("action", "query");
  url.searchParams.set("list", "exturlusage");
  url.searchParams.set("euquery", domain);
  url.searchParams.set("eulimit", String(EU_LIMIT));
  url.searchParams.set("format", "json");
  for (const [key, value] of Object.entries(cursor)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function articleUrl(title: string): string {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}

export function createWikipediaExturlusageProbe(): PreparableProbe {
  return {
    id: "wikipedia-exturlusage",
    version: "1.0.0",
    displayName: DESCRIPTOR.displayName,
    description: DESCRIPTOR.description,
    timeoutMs: 15_000,
    retry: DEFAULT_RETRY,
    cache: PUBLIC_CACHE,
    verdictBearing: DESCRIPTOR.verdictBearing,
    confidenceTier: DESCRIPTOR.confidenceTier,

    supports(subject) {
      return subject.kind === "post" && subject.registrableDomain.length > 0;
    },

    cacheMaterial(subject): JsonObject {
      return {
        wiki: "en.wikipedia.org",
        euquery: subject.registrableDomain,
        eulimit: EU_LIMIT,
        maxPages: MAX_PAGES,
      };
    },

    async run(subject, context): Promise<ProbeResult> {
      const observedAt = nowIso();
      const firstQueryUrl = buildQueryUrl(subject.registrableDomain, {});
      const source = { provider: PROVIDER, queryUrl: firstQueryUrl, observedAt };
      const notes: string[] = [];

      let cursor: Record<string, string> = {};
      let pagesRead = 0;
      let inspected = 0;
      let cursorExhausted = false;
      const evidence: Evidence[] = [];
      const seenArticles = new Set<string>();

      while (pagesRead < MAX_PAGES) {
        const queryUrl = buildQueryUrl(subject.registrableDomain, cursor);
        const response = await context.fetch(new URL(queryUrl), {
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
            message: `${PROVIDER}: expected a JSON object from the MediaWiki API`,
          });
        }
        pagesRead += 1;

        // MediaWiki reports errors with HTTP 200 and an `error` member.
        const apiError = payload["error"];
        if (isRecord(apiError)) {
          const code = asString(apiError["code"]) ?? "unknown";
          const info = asString(apiError["info"]) ?? "no detail";
          const throttled = code === "ratelimited" || code === "maxlag";
          throw new ProbeFailure({
            code: throttled ? "rate_limited" : "invalid_response",
            retryable: throttled,
            message: `${PROVIDER} API error ${code}: ${info}`,
          });
        }

        const query = payload["query"];
        const rows = isRecord(query) ? asArray(query["exturlusage"]) : [];
        if (!isRecord(query)) {
          notes.push("response contained no `query` member");
        }

        for (const row of rows) {
          if (!isRecord(row)) continue;
          inspected += 1;
          const linkedUrl = asString(row["url"]);
          const title = asString(row["title"]);
          if (linkedUrl === null || title === null) continue;
          if (!sameDocument(linkedUrl, subject.canonicalUrl)) continue;
          if (seenArticles.has(title)) continue;
          seenArticles.add(title);

          const namespace = asNumber(row["ns"]);
          evidence.push({
            kind: "wikipedia-citation",
            sourceUrl: articleUrl(title),
            referringUrl: articleUrl(title),
            referringDomain: "wikipedia.org",
            label: title,
            observedAt,
            attributes: attributes({
              pageId: asNumber(row["pageid"]),
              namespace,
              namespaceIsArticle: namespace === 0,
              linkedUrl,
              articleTitle: title,
            }),
          });
        }

        const continuation = payload["continue"];
        if (!isRecord(continuation)) {
          cursorExhausted = true;
          break;
        }
        const next: Record<string, string> = {};
        for (const key of Object.keys(continuation)) {
          const value = asString(continuation[key]);
          if (value !== null) next[key] = value;
        }
        if (Object.keys(next).length === 0) {
          cursorExhausted = true;
          break;
        }
        cursor = next;
      }

      if (!cursorExhausted) {
        notes.push(
          `stopped after ${MAX_PAGES} pages (${inspected} external links) with a continuation cursor still open`,
        );
      }
      notes.push(
        `${inspected} link(s) to ${subject.registrableDomain} inspected; matched against the exact canonical URL`,
      );

      const coverage: Coverage = {
        complete: cursorExhausted,
        pagesRead,
        cursorExhausted,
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
            coverage: cursorExhausted ? 0.9 : 0.5,
            basis: [
              "exturlusage is Wikipedia's own link index — a returned row is a link that exists on the wiki right now",
              "matched on the exact normalized document, never a substring",
              "the API cannot say who added the citation, so an owner-added link is indistinguishable here and is downgraded downstream",
            ],
          },
          source,
        });
      }

      if (!cursorExhausted) {
        // We stopped early. "No citation found in the first 5,000 links" is not
        // "no citation exists", so this cannot be a miss.
        return failed({
          error: {
            code: "provider_unavailable",
            retryable: false,
            message: `exturlusage paging cap (${MAX_PAGES} pages) reached before exhaustion; absence was not established`,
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
          coverage: 0.9,
          basis: [
            "every exturlusage row for this registrable domain on en.wikipedia.org was read to cursor exhaustion",
            "covers the English Wikipedia only — other language editions and other MediaWiki wikis were not queried",
          ],
        },
        source,
      });
    },
  };
}

export const wikipediaExturlusageProbe: PreparableProbe =
  createWikipediaExturlusageProbe();
