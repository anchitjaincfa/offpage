/**
 * GitHub issues & pull requests referencing the post URL.
 *
 * Endpoint (verified live 2026-07-25, docs/RESEARCH_free-data-sources.md):
 *   https://api.github.com/search/issues?q="<url>"
 *
 * Rate limits are the whole story here: **10 requests/minute unauthenticated**, 30 with
 * a PAT. GitHub signals throttling with 403 as often as 429, so both are surfaced as
 * `rate_limited` and marked retryable — misreading a 403 as `unauthorized` would retire
 * the probe permanently on the first busy minute.
 *
 * `confidenceTier` is `low` by contract: GitHub's audience is developers, so a hit is
 * real evidence of pickup but a miss says almost nothing about a non-technical post.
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
  mentionsUrlLiterally,
  nowIso,
  PUBLIC_CACHE,
  readJson,
  toNonEmpty,
} from "@/lib/probes/adapters/_shared";

const PROVIDER = "github";
const DESCRIPTOR = getProbe("github-issues");

const API_BASE = "https://api.github.com/search/issues";
const PER_PAGE = 50;

function buildQueryUrl(canonicalUrl: string): string {
  const url = new URL(API_BASE);
  // The quotes make it a phrase search. Without them GitHub tokenizes the URL and
  // returns every issue that merely mentions the domain.
  url.searchParams.set("q", `"${canonicalUrl}"`);
  url.searchParams.set("per_page", String(PER_PAGE));
  url.searchParams.set("sort", "created");
  url.searchParams.set("order", "desc");
  return url.toString();
}

function repositoryFrom(repositoryUrl: string | null): string | null {
  if (repositoryUrl === null) return null;
  const prefix = "https://api.github.com/repos/";
  return repositoryUrl.startsWith(prefix) ? repositoryUrl.slice(prefix.length) : null;
}

export function createGitHubIssuesProbe(): PreparableProbe {
  return {
    id: "github-issues",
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
        endpoint: "search/issues",
        q: `"${subject.canonicalUrl}"`,
        perPage: PER_PAGE,
      };
    },

    async run(subject, context): Promise<ProbeResult> {
      const observedAt = nowIso();
      const queryUrl = buildQueryUrl(subject.canonicalUrl);
      const source = { provider: PROVIDER, queryUrl, observedAt };

      const credential = await context.credential("github-issues");
      const headers: Record<string, string> = {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      };
      if (credential) headers["authorization"] = `Bearer ${credential.secret}`;

      const response = await context.fetch(new URL(queryUrl), { headers });
      if (!response.ok) {
        // classifyHttpStatus already treats a 403 carrying rate-limit headers as
        // `rate_limited`; 429 always is.
        throw new ProbeFailure(
          classifyHttpStatus(response.status, response.headers, PROVIDER),
        );
      }

      const payload = await readJson(response, PROVIDER);
      if (!isRecord(payload)) {
        throw new ProbeFailure({
          code: "invalid_response",
          retryable: false,
          message: `${PROVIDER}: expected a JSON object from search/issues`,
        });
      }

      const totalCount = asNumber(payload["total_count"]) ?? 0;
      const incompleteResults = payload["incomplete_results"] === true;
      const items = asArray(payload["items"]);
      const notes: string[] = [
        `${totalCount} total match(es) reported; ${items.length} item(s) read`,
      ];
      if (incompleteResults) {
        notes.push("GitHub set incomplete_results=true — the search timed out server-side");
      }
      const truncated = totalCount > items.length || incompleteResults;
      if (truncated) {
        notes.push(
          `only the first ${PER_PAGE} results are read; additional pages were not requested to stay inside the 10 req/min unauthenticated budget`,
        );
      }

      const evidence: Evidence[] = [];
      for (const item of items) {
        if (!isRecord(item)) continue;
        const htmlUrl = asString(item["html_url"]);
        if (htmlUrl === null) continue;

        // GitHub's phrase search still matches loosely. Confirm the exact URL appears
        // literally in the title or body before calling it a reference.
        const title = asString(item["title"]) ?? "";
        const body = asString(item["body"]) ?? "";
        if (!mentionsUrlLiterally(`${title}\n${body}`, subject.canonicalUrl)) continue;

        const userRecord = item["user"];
        const user = isRecord(userRecord) ? asString(userRecord["login"]) : null;
        evidence.push({
          kind: "github-issue",
          sourceUrl: htmlUrl,
          referringUrl: htmlUrl,
          referringDomain: "github.com",
          label: title === "" ? htmlUrl : title,
          observedAt,
          attributes: attributes({
            repository: repositoryFrom(asString(item["repository_url"])),
            number: asNumber(item["number"]),
            state: asString(item["state"]),
            isPullRequest: isRecord(item["pull_request"]),
            comments: asNumber(item["comments"]),
            createdAt: asString(item["created_at"]),
            author: user,
            host: "github.com",
          }),
        });
      }

      const coverage: Coverage = {
        complete: !truncated,
        pagesRead: 1,
        cursorExhausted: !truncated,
        inspectedCount: items.length,
        notes,
      };

      const nonEmpty = toNonEmpty(clampEvidence(evidence));
      if (nonEmpty !== null) {
        return hit({
          evidence: nonEmpty,
          coverage,
          confidence: {
            evidence: 0.8,
            coverage: truncated ? 0.3 : 0.6,
            basis: [
              "each result is re-checked for a literal occurrence of the canonical URL in the issue title or body",
              "an issue reference is a genuine third-party mention but carries little ranking weight, so this probe is confidence-tier `low` by contract",
              credential
                ? "authenticated search (30 req/min)"
                : "unauthenticated search (10 req/min) — the query is intentionally single-page",
            ],
          },
          source,
        });
      }

      if (truncated) {
        return failed({
          error: {
            code: "provider_unavailable",
            retryable: false,
            message: `GitHub reported ${totalCount} matches but only ${items.length} were read; absence was not established`,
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
          coverage: 0.6,
          basis: [
            "the complete result set for the phrase query was read",
            "GitHub's search index covers public issues and pull requests only — not code, not discussions, not private repositories",
            "developer-audience bias makes an empty result weak evidence for a non-technical post",
          ],
        },
        source,
      });
    },
  };
}

export const gitHubIssuesProbe: PreparableProbe = createGitHubIssuesProbe();
