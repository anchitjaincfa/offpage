/**
 * Bing Webmaster Tools — the only free page-level backlink API that still exists.
 *
 * Endpoint (docs/RESEARCH_free-data-sources.md):
 *   https://ssl.bing.com/webmaster/api.svc/json/GetUrlLinks
 *     ?apikey=<key>&siteUrl=<verified site>&url=<page>&page=0
 *
 * Two things make this probe different from every other one in the set.
 *
 * **1. It needs the customer's own credential.** The key belongs to a Bing Webmaster
 * account that has verified ownership of the site. There is no shared key, so
 * `supports()` returns false and `run()` returns `unsupported` in the zero-key
 * deployment — not an error, because nothing failed. And because the result was bought
 * with one customer's credential, the cache scope is `workspace`: a Bing answer must
 * never be served to another workspace from the shared pool.
 *
 * **2. It is known to lie by omission.** `GetUrlLinks` regularly returns an empty
 * `Details` array for sites that demonstrably have inbound links — a long-standing,
 * publicly reported defect. So:
 *   - an empty `Details` alongside a non-zero total count is reported as an ERROR
 *     naming the defect, never as a miss;
 *   - even a clean empty response carries a low coverage confidence and a coverage
 *     note, and the descriptor records that Bing is never the sole basis for a verdict.
 */

import {
  hit,
  miss,
  failed,
  unsupported,
  type Coverage,
  type Evidence,
  type JsonObject,
  type ProbeResult,
} from "@/lib/probes/types";
import { getProbe } from "@/contracts/probes";
import { classifyHttpStatus, ProbeFailure } from "@/lib/probes/runner";
import type { PreparableProbe } from "@/lib/probes/runner";
import { hasBingWebmaster } from "@/lib/env";
import {
  asArray,
  asNumber,
  asString,
  attributes,
  clampEvidence,
  DEFAULT_RETRY,
  isRecord,
  nowIso,
  readJson,
  registrableDomainOf,
  subjectOrigin,
  toNonEmpty,
  WORKSPACE_CACHE,
} from "@/lib/probes/adapters/_shared";

const PROVIDER = "bing-webmaster";
const DESCRIPTOR = getProbe("bing-wmt");

const API_BASE = "https://ssl.bing.com/webmaster/api.svc/json/GetUrlLinks";

/**
 * Build the request URL. The API key is a query parameter — Bing offers no header
 * form — so this URL is a secret and must never be stored in `source.queryUrl`,
 * logged, or shown in the UI. `redactedQueryUrl` is what the receipt gets.
 */
function buildQueryUrl(apiKey: string, siteUrl: string, pageUrl: string): string {
  const url = new URL(API_BASE);
  url.searchParams.set("apikey", apiKey);
  url.searchParams.set("siteUrl", siteUrl);
  url.searchParams.set("url", pageUrl);
  url.searchParams.set("page", "0");
  return url.toString();
}

function redactedQueryUrl(siteUrl: string, pageUrl: string): string {
  const url = new URL(API_BASE);
  url.searchParams.set("apikey", "REDACTED");
  url.searchParams.set("siteUrl", siteUrl);
  url.searchParams.set("url", pageUrl);
  url.searchParams.set("page", "0");
  return url.toString();
}

export function createBingWebmasterProbe(): PreparableProbe {
  return {
    id: "bing-wmt",
    version: "1.0.0",
    displayName: DESCRIPTOR.displayName,
    description: DESCRIPTOR.description,
    timeoutMs: 15_000,
    retry: DEFAULT_RETRY,
    cache: WORKSPACE_CACHE,
    verdictBearing: DESCRIPTOR.verdictBearing,
    confidenceTier: DESCRIPTOR.confidenceTier,

    /**
     * False with no key configured. `supports()` is synchronous and gets no context,
     * so this reads the deployment-level flag; `run()` re-checks the actual credential,
     * which is the authority.
     */
    supports(subject) {
      return (
        subject.kind === "post" && subject.canonicalUrl.length > 0 && hasBingWebmaster
      );
    },

    cacheMaterial(subject): JsonObject {
      return {
        endpoint: "GetUrlLinks",
        siteUrl: subjectOrigin(subject),
        url: subject.canonicalUrl,
        page: 0,
      };
    },

    async run(subject, context): Promise<ProbeResult> {
      const observedAt = nowIso();
      const siteUrl = subjectOrigin(subject);
      const safeQueryUrl = redactedQueryUrl(siteUrl, subject.canonicalUrl);
      const source = { provider: PROVIDER, queryUrl: safeQueryUrl, observedAt };

      const credential = await context.credential("bing-wmt");
      if (credential === null) {
        return unsupported(
          "Bing Webmaster Tools is not connected for this workspace. It requires your own free API key from a Bing account that has verified this site.",
          source,
        );
      }

      const response = await context.fetch(
        new URL(buildQueryUrl(credential.secret, siteUrl, subject.canonicalUrl)),
        { headers: { accept: "application/json" } },
      );
      if (!response.ok) {
        throw new ProbeFailure(
          classifyHttpStatus(response.status, response.headers, PROVIDER),
        );
      }

      const payload = await readJson(response, PROVIDER);
      const envelope = isRecord(payload) ? payload["d"] : null;
      if (!isRecord(envelope)) {
        throw new ProbeFailure({
          code: "invalid_response",
          retryable: false,
          message: `${PROVIDER}: response had no "d" envelope`,
        });
      }

      const details = asArray(envelope["Details"]);
      const totalPages = asNumber(envelope["TotalPages"]) ?? 1;
      const reportedTotal =
        asNumber(envelope["TotalCount"]) ?? asNumber(envelope["Total"]) ?? null;

      const notes: string[] = [
        "Bing Webmaster GetUrlLinks is known to return an empty Details array for verified sites; this probe is never the sole basis for a verdict",
      ];

      const evidenceList: Evidence[] = [];
      for (const entry of details) {
        if (!isRecord(entry)) continue;
        const linkUrl = asString(entry["Url"]);
        if (linkUrl === null) continue;
        const referringDomain = registrableDomainOf(linkUrl);
        if (referringDomain === null) continue;
        // Bing counts internal links too; only external ones are evidence of pickup.
        if (referringDomain === subject.registrableDomain.toLowerCase()) continue;

        evidenceList.push({
          kind: "bing-backlink",
          sourceUrl: linkUrl,
          referringUrl: linkUrl,
          referringDomain,
          label: asString(entry["AnchorText"]) ?? referringDomain,
          observedAt,
          attributes: attributes({
            anchorText: asString(entry["AnchorText"]),
            linkUrl,
            provider: "bing-webmaster",
          }),
        });
      }

      // The defect: a positive count with nothing to show for it. Reporting that as
      // "no evidence found" would be reporting Bing's bug as the customer's problem.
      if (details.length === 0 && reportedTotal !== null && reportedTotal > 0) {
        return failed({
          error: {
            code: "provider_unavailable",
            retryable: false,
            message: `Bing reported ${reportedTotal} inbound link(s) but returned an empty Details array — the known GetUrlLinks defect. Absence was not established.`,
          },
          source,
          coverage: { pagesRead: 1, cursorExhausted: false, notes },
        });
      }

      const complete = totalPages <= 1;
      if (!complete) {
        notes.push(`${totalPages} pages of links reported; only the first was read`);
      }
      notes.push(
        `${details.length} raw link row(s); ${evidenceList.length} external after excluding self-links by eTLD+1`,
      );

      const coverage: Coverage = {
        complete,
        pagesRead: 1,
        cursorExhausted: complete,
        inspectedCount: details.length,
        notes,
      };

      const nonEmpty = toNonEmpty(clampEvidence(evidenceList));
      if (nonEmpty !== null) {
        return hit({
          evidence: nonEmpty,
          coverage,
          confidence: {
            evidence: 0.9,
            coverage: complete ? 0.5 : 0.3,
            basis: [
              "Bing's own crawler observed these links to the exact page URL",
              "self-links excluded by registrable domain",
              "Bing's index is smaller than Google's, so coverage is partial even when the call succeeds",
            ],
          },
          source,
        });
      }

      if (!complete) {
        return failed({
          error: {
            code: "provider_unavailable",
            retryable: false,
            message: `Bing reported ${totalPages} pages of links but only the first was read; absence was not established`,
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
          coverage: 0.25,
          basis: [
            "GetUrlLinks returned an empty link set with no contradicting total",
            "deliberately low: this endpoint is documented to return empty results for verified sites, so an empty answer is weak evidence of absence",
          ],
        },
        source,
      });
    },
  };
}

export const bingWebmasterProbe: PreparableProbe = createBingWebmasterProbe();
