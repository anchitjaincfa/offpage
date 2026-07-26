/**
 * Wayback Machine first-seen / last-seen timestamps.
 *
 * Endpoint (verified live 2026-07-25, docs/RESEARCH_free-data-sources.md):
 *   https://web.archive.org/cdx/search/cdx?url=<url>&output=json&limit=5
 *   …&limit=-1   (the CDX server's idiom for "the most recent capture")
 *
 * **`verdictBearing: false` — this probe is CONTEXT ONLY.**
 *
 * That flag is the entire point of the file. Knowing a page was archived in March says
 * exactly nothing about whether anyone linked to it: the Internet Archive crawls on its
 * own schedule and archives pages nobody has ever cited. An earlier draft of this
 * product counted Wayback captures in the evidence receipt, which inflated the
 * denominator and implied we had looked six ways when only five could move a verdict.
 * A hit here enriches the report ("the page has been live since 2024-11-02") and must
 * never reach the scoring policy.
 *
 * Response shape is a JSON **array of arrays**, the first row being the column headers.
 * A page with no captures returns HTTP 200 with an empty body, not an empty array.
 */

import {
  hit,
  miss,
  type Coverage,
  type Evidence,
  type JsonObject,
  type ProbeContext,
  type ProbeResult,
} from "@/lib/probes/types";
import { getProbe } from "@/contracts/probes";
import { classifyHttpStatus, ProbeFailure } from "@/lib/probes/runner";
import type { PreparableProbe } from "@/lib/probes/runner";
import {
  attributes,
  cdxTimestampToIso,
  DEFAULT_RETRY,
  nowIso,
  PUBLIC_CACHE,
  readText,
  toNonEmpty,
} from "@/lib/probes/adapters/_shared";

const PROVIDER = "wayback";
const DESCRIPTOR = getProbe("wayback-firstseen");

const CDX_BASE = "https://web.archive.org/cdx/search/cdx";

function buildQueryUrl(canonicalUrl: string, limit: number): string {
  const url = new URL(CDX_BASE);
  url.searchParams.set("url", canonicalUrl);
  url.searchParams.set("output", "json");
  url.searchParams.set("limit", String(limit));
  return url.toString();
}

interface CdxRow {
  readonly timestamp: string | null;
  readonly original: string | null;
  readonly statusCode: string | null;
  readonly mimeType: string | null;
  readonly digest: string | null;
}

/** Parse the header-row-plus-tuples shape into named rows. */
function parseCdx(text: string): readonly CdxRow[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    throw new ProbeFailure({
      code: "invalid_response",
      retryable: false,
      message: `${PROVIDER}: CDX response was not valid JSON`,
    });
  }
  if (!Array.isArray(parsed)) return [];
  const table: readonly unknown[] = parsed;
  if (table.length < 2) return [];

  const headerCell = table[0];
  if (!Array.isArray(headerCell)) {
    throw new ProbeFailure({
      code: "invalid_response",
      retryable: false,
      message: `${PROVIDER}: CDX response had no header row`,
    });
  }
  const header: readonly unknown[] = headerCell;
  const columns = header.map((column) =>
    typeof column === "string" ? column : String(column),
  );

  const rows: CdxRow[] = [];
  for (const rawCell of table.slice(1)) {
    if (!Array.isArray(rawCell)) continue;
    const raw: readonly unknown[] = rawCell;
    const record: Record<string, string> = {};
    columns.forEach((column, index) => {
      const value = raw[index];
      if (typeof value === "string") record[column] = value;
    });
    rows.push({
      timestamp: record["timestamp"] ?? null,
      original: record["original"] ?? null,
      statusCode: record["statuscode"] ?? null,
      mimeType: record["mimetype"] ?? null,
      digest: record["digest"] ?? null,
    });
  }
  return rows;
}

function snapshotUrl(timestamp: string, original: string): string {
  return `https://web.archive.org/web/${timestamp}/${original}`;
}

async function fetchRows(
  queryUrl: string,
  fetchImpl: ProbeContext["fetch"],
): Promise<readonly CdxRow[]> {
  const response = await fetchImpl(new URL(queryUrl), {
    headers: { accept: "application/json,text/plain,*/*" },
  });
  if (!response.ok) {
    throw new ProbeFailure(
      classifyHttpStatus(response.status, response.headers, PROVIDER),
    );
  }
  return parseCdx(await readText(response, PROVIDER));
}

export function createWaybackProbe(): PreparableProbe {
  return {
    id: "wayback-firstseen",
    version: "1.0.0",
    displayName: DESCRIPTOR.displayName,
    description: DESCRIPTOR.description,
    timeoutMs: 25_000, // web.archive.org's CDX is routinely slow.
    retry: DEFAULT_RETRY,
    cache: PUBLIC_CACHE,
    // Never true. See the module header.
    verdictBearing: DESCRIPTOR.verdictBearing,
    confidenceTier: DESCRIPTOR.confidenceTier,

    supports(subject) {
      return subject.kind === "post" && subject.canonicalUrl.length > 0;
    },

    cacheMaterial(subject): JsonObject {
      return {
        endpoint: "cdx/search/cdx",
        url: subject.canonicalUrl,
        limits: [5, -1],
      };
    },

    async run(subject, context): Promise<ProbeResult> {
      const observedAt = nowIso();
      const firstQueryUrl = buildQueryUrl(subject.canonicalUrl, 5);
      const lastQueryUrl = buildQueryUrl(subject.canonicalUrl, -1);
      const source = { provider: PROVIDER, queryUrl: firstQueryUrl, observedAt };

      const earliest = await fetchRows(firstQueryUrl, context.fetch);
      const notes: string[] = [
        "contextual probe — archival says nothing about who linked to the page, so it never moves a verdict",
      ];

      if (earliest.length === 0) {
        return miss({
          coverage: {
            pagesRead: 1,
            cursorExhausted: true,
            inspectedCount: 0,
            notes: [...notes, "the CDX index holds no captures of this URL"],
          },
          confidence: {
            evidence: null,
            coverage: 0.9,
            basis: [
              "the CDX index was queried for the exact canonical URL and returned no rows",
              "a page can be live and never archived; this is not evidence about the page's reach",
            ],
          },
          source,
        });
      }

      // The second call is an enrichment. If it fails we still report first-seen
      // rather than discarding a perfectly good answer.
      let latest: readonly CdxRow[] = [];
      try {
        latest = await fetchRows(lastQueryUrl, context.fetch);
      } catch (error) {
        notes.push(
          `last-seen lookup failed (${error instanceof Error ? error.message : String(error)}); first-seen is still reported`,
        );
      }

      const first = earliest[0];
      const last = latest.length > 0 ? latest[latest.length - 1] : earliest[earliest.length - 1];
      const firstIso = cdxTimestampToIso(first.timestamp);
      const lastIso = cdxTimestampToIso(last.timestamp);

      const evidenceList: Evidence[] = [];
      if (first.timestamp !== null && first.original !== null) {
        evidenceList.push({
          kind: "archive-capture",
          sourceUrl: snapshotUrl(first.timestamp, first.original),
          referringDomain: "archive.org",
          label: firstIso === null ? "first archived capture" : `first archived ${firstIso}`,
          observedAt,
          attributes: attributes({
            role: "first-seen",
            timestamp: first.timestamp,
            capturedAt: firstIso,
            originalUrl: first.original,
            httpStatus: first.statusCode,
            mimeType: first.mimeType,
            digest: first.digest,
            lastSeenAt: lastIso,
            contextual: true,
          }),
        });
      }

      const nonEmpty = toNonEmpty(evidenceList);
      const coverage: Coverage = {
        complete: true,
        pagesRead: latest.length > 0 ? 2 : 1,
        cursorExhausted: true,
        inspectedCount: earliest.length + latest.length,
        notes,
      };

      if (nonEmpty === null) {
        // Rows existed but none carried a usable timestamp/original pair.
        return miss({
          coverage: {
            pagesRead: coverage.pagesRead,
            cursorExhausted: true,
            inspectedCount: coverage.inspectedCount,
            notes: [...notes, "CDX rows lacked a usable timestamp/original pair"],
          },
          confidence: {
            evidence: null,
            coverage: 0.9,
            basis: ["CDX returned rows but none were interpretable as a capture"],
          },
          source,
        });
      }

      return hit({
        evidence: nonEmpty,
        coverage,
        confidence: {
          evidence: 1,
          coverage: 0.9,
          basis: [
            "a CDX row is a capture the Internet Archive actually holds; the snapshot URL opens it",
            "CONTEXTUAL ONLY — this establishes how long the page has been live, not who linked to it",
          ],
        },
        source,
        raw: {
          firstSeenAt: firstIso,
          lastSeenAt: lastIso,
          captureRowsRead: earliest.length + latest.length,
        },
      });
    },
  };
}

export const waybackProbe: PreparableProbe = createWaybackProbe();
