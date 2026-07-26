/**
 * robots.txt fetching, parsing and caching.
 *
 * The rule that matters here is the one that is easy to get wrong and impossible to
 * see afterwards: **a robots.txt we could not read is not a robots.txt that allows
 * everything.** RFC 9309 §2.3.1.4 says an unreachable robots.txt (5xx, timeout,
 * network failure) means the crawler must assume complete disallow. A 4xx — including
 * the overwhelmingly common 404 — means there are no rules and crawling is allowed.
 *
 * So this module returns three states, never two:
 *
 *   allowed      — parsed rules permit this URL (or there are no rules at all)
 *   denied       — parsed rules forbid this URL
 *   unavailable  — we never established what the rules are; the caller MUST NOT crawl
 *
 * Collapsing `unavailable` into `allowed` is how a polite crawler quietly becomes an
 * impolite one during someone else's outage.
 */

import robotsParser from "robots-parser";
import { crawlerUserAgent } from "@/lib/env";
import { bodyText, safeFetch, type RobotsGate } from "@/lib/net/safe-fetch";

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

export type RobotsStatus = "allowed" | "denied" | "unavailable";

export interface RobotsDecision {
  readonly status: RobotsStatus;
  readonly detail: string;
  /** Sitemap URLs advertised by robots.txt. Empty when unavailable. */
  readonly sitemaps: readonly string[];
  /** `Crawl-delay` for the matched user-agent group, in ms, when declared. */
  readonly crawlDelayMs: number | null;
  /** Present on `unavailable`, when the origin told us when to come back. */
  readonly retryAfterMs: number | null;
  readonly robotsUrl: string;
  /** True when the answer came from the in-memory cache rather than the network. */
  readonly cached: boolean;
}

interface RobotsRecord {
  readonly robotsUrl: string;
  readonly available: boolean;
  readonly detail: string;
  readonly sitemaps: readonly string[];
  readonly retryAfterMs: number | null;
  readonly isAllowed: (url: string, userAgent: string) => boolean | undefined;
  readonly crawlDelaySeconds: (userAgent: string) => number | undefined;
}

interface CacheEntry {
  readonly record: RobotsRecord;
  readonly expiresAt: number;
}

export interface RobotsOptions {
  /** Defaults to `crawlerUserAgent` from env. */
  readonly userAgent?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Bypass the cache for this call (still refreshes it). */
  readonly forceRefresh?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Cache                                                                       */
/* -------------------------------------------------------------------------- */

/** robots.txt changes rarely; an hour is polite and keeps a crawl to one fetch. */
export const ROBOTS_TTL_MS = 60 * 60 * 1000;
/** Failures are re-checked soon — an outage must not pin a site as uncrawlable. */
export const ROBOTS_FAILURE_TTL_MS = 5 * 60 * 1000;
/** RFC 9309 requires at least 500 KiB to be parsed; anything beyond is ignorable. */
export const ROBOTS_MAX_BYTES = 512 * 1024;
const ROBOTS_TIMEOUT_MS = 8_000;

const cache = new Map<string, CacheEntry>();
/** Coalesces concurrent misses so a 40-page crawl issues one robots.txt request. */
const inFlight = new Map<string, Promise<RobotsRecord>>();

export function clearRobotsCache(): void {
  cache.clear();
  inFlight.clear();
}

/** Cache statistics for the ops console. */
export function robotsCacheStats(): {
  readonly origins: number;
  readonly inFlight: number;
} {
  return { origins: cache.size, inFlight: inFlight.size };
}

/* -------------------------------------------------------------------------- */
/* Fetch + parse                                                               */
/* -------------------------------------------------------------------------- */

function emptyRules(robotsUrl: string, detail: string): RobotsRecord {
  return {
    robotsUrl,
    available: true,
    detail,
    sitemaps: [],
    retryAfterMs: null,
    isAllowed: () => true,
    crawlDelaySeconds: () => undefined,
  };
}

function unavailableRules(
  robotsUrl: string,
  detail: string,
  retryAfterMs: number | null,
): RobotsRecord {
  return {
    robotsUrl,
    available: false,
    detail,
    sitemaps: [],
    retryAfterMs,
    isAllowed: () => undefined,
    crawlDelaySeconds: () => undefined,
  };
}

async function fetchRobots(
  origin: string,
  options: RobotsOptions,
): Promise<RobotsRecord> {
  const robotsUrl = `${origin}/robots.txt`;

  // `robots: undefined` on purpose — robots.txt itself is never gated by robots.txt.
  const result = await safeFetch(robotsUrl, {
    timeoutMs: options.timeoutMs ?? ROBOTS_TIMEOUT_MS,
    maxBytes: ROBOTS_MAX_BYTES,
    signal: options.signal,
    userAgent: options.userAgent ?? crawlerUserAgent,
    headers: { accept: "text/plain,*/*;q=0.8" },
  });

  switch (result.kind) {
    case "ok": {
      const parsed = robotsParser(robotsUrl, bodyText(result));
      return {
        robotsUrl,
        available: true,
        detail: `parsed ${result.bytes.byteLength} bytes from ${result.finalUrl}`,
        sitemaps: parsed.getSitemaps(),
        retryAfterMs: null,
        isAllowed: (url, userAgent) => parsed.isAllowed(url, userAgent),
        crawlDelaySeconds: (userAgent) => parsed.getCrawlDelay(userAgent),
      };
    }
    case "http_error": {
      // 4xx — including 404 and 403 — means "no rules published": crawling allowed.
      if (result.status >= 400 && result.status < 500) {
        return emptyRules(
          robotsUrl,
          `HTTP ${result.status} — no robots.txt published, crawling permitted`,
        );
      }
      return unavailableRules(
        robotsUrl,
        `HTTP ${result.status} — robots.txt temporarily unavailable`,
        result.retryAfterMs,
      );
    }
    case "too_large":
      // Truncating and guessing at the remainder would be inventing rules.
      return unavailableRules(
        robotsUrl,
        `robots.txt exceeds ${ROBOTS_MAX_BYTES} bytes and was not parsed`,
        null,
      );
    case "timeout":
      return unavailableRules(robotsUrl, `robots.txt timed out: ${result.detail}`, null);
    case "blocked_by_policy":
      return unavailableRules(
        robotsUrl,
        `robots.txt blocked by fetch policy: ${result.detail}`,
        null,
      );
    case "robots_denied":
      // Unreachable: we never pass a gate for robots.txt. Kept for exhaustiveness.
      return unavailableRules(robotsUrl, result.detail, null);
    case "network_error":
      return unavailableRules(
        robotsUrl,
        `robots.txt fetch failed: ${result.detail}`,
        null,
      );
  }
}

async function getRecord(
  origin: string,
  options: RobotsOptions,
): Promise<{ readonly record: RobotsRecord; readonly cached: boolean }> {
  const now = Date.now();

  if (!options.forceRefresh) {
    const entry = cache.get(origin);
    if (entry && entry.expiresAt > now) {
      return { record: entry.record, cached: true };
    }
    const pending = inFlight.get(origin);
    if (pending) return { record: await pending, cached: false };
  }

  const promise = fetchRobots(origin, options)
    .then((record) => {
      cache.set(origin, {
        record,
        expiresAt:
          Date.now() + (record.available ? ROBOTS_TTL_MS : ROBOTS_FAILURE_TTL_MS),
      });
      return record;
    })
    .finally(() => {
      inFlight.delete(origin);
    });

  inFlight.set(origin, promise);
  return { record: await promise, cached: false };
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

function toUrl(url: URL | string): URL | null {
  try {
    return url instanceof URL ? url : new URL(url);
  } catch {
    return null;
  }
}

/**
 * May we fetch this URL? Cached per origin.
 *
 * Note the third state: `unavailable` is neither permission nor prohibition, and the
 * caller must treat it as "do not crawl, try again later" rather than either.
 */
export async function isAllowed(
  url: URL | string,
  userAgent: string = crawlerUserAgent,
  options: RobotsOptions = {},
): Promise<RobotsDecision> {
  const target = toUrl(url);
  if (!target) {
    return {
      status: "unavailable",
      detail: `unparseable URL: ${String(url)}`,
      sitemaps: [],
      crawlDelayMs: null,
      retryAfterMs: null,
      robotsUrl: "",
      cached: false,
    };
  }

  const { record, cached } = await getRecord(target.origin, {
    ...options,
    userAgent,
  });

  if (!record.available) {
    return {
      status: "unavailable",
      detail: record.detail,
      sitemaps: [],
      crawlDelayMs: null,
      retryAfterMs: record.retryAfterMs,
      robotsUrl: record.robotsUrl,
      cached,
    };
  }

  const verdict = record.isAllowed(target.href, userAgent);
  const delaySeconds = record.crawlDelaySeconds(userAgent);
  const crawlDelayMs =
    typeof delaySeconds === "number" && Number.isFinite(delaySeconds)
      ? Math.max(0, Math.round(delaySeconds * 1000))
      : null;

  // `robots-parser` returns undefined when the URL does not belong to the robots.txt
  // host. That is a caller bug, not a permission, so it is reported as allowed only
  // because we hold no rule for it — and the detail says so out loud.
  const status: RobotsStatus = verdict === false ? "denied" : "allowed";

  return {
    status,
    detail:
      verdict === undefined
        ? `${record.detail}; no rule matched this URL for "${userAgent}"`
        : record.detail,
    sitemaps: record.sitemaps,
    crawlDelayMs,
    retryAfterMs: null,
    robotsUrl: record.robotsUrl,
    cached,
  };
}

/**
 * `Sitemap:` directives for an origin — the first link in the discovery chain
 * (robots.txt → sitemap index → child sitemaps → RSS fallback).
 *
 * Returns `[]` when robots.txt is unavailable; callers that need to distinguish
 * "no sitemaps declared" from "we could not ask" should use `isAllowed` and read
 * `status`, or call `describeRobots`.
 */
export async function getSitemaps(
  origin: URL | string,
  options: RobotsOptions = {},
): Promise<readonly string[]> {
  const target = toUrl(origin);
  if (!target) return [];
  const { record } = await getRecord(target.origin, options);
  if (!record.available) return [];

  // Keep only absolute http(s) sitemap URLs; a relative or javascript: entry is junk.
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of record.sitemaps) {
    const parsed = toUrl(raw.trim());
    if (!parsed) continue;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    if (seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    out.push(parsed.href);
  }
  return out;
}

/** Full robots state for an origin, without asking about a specific URL. */
export async function describeRobots(
  origin: URL | string,
  options: RobotsOptions = {},
): Promise<RobotsDecision> {
  const target = toUrl(origin);
  if (!target) {
    return {
      status: "unavailable",
      detail: `unparseable origin: ${String(origin)}`,
      sitemaps: [],
      crawlDelayMs: null,
      retryAfterMs: null,
      robotsUrl: "",
      cached: false,
    };
  }
  return isAllowed(`${target.origin}/`, options.userAgent ?? crawlerUserAgent, options);
}

/**
 * Adapter for `safeFetch`'s `robots` option, so the crawler is robots-gated on every
 * redirect hop. `unavailable` blocks the fetch — see the module header.
 */
export function createRobotsGate(options: RobotsOptions = {}): RobotsGate {
  return async (url, userAgent) => {
    const decision = await isAllowed(url, userAgent, options);
    if (decision.status === "allowed") return { allowed: true };
    return {
      allowed: false,
      detail:
        decision.status === "denied"
          ? `disallowed by ${decision.robotsUrl} for "${userAgent}"`
          : `robots.txt unavailable (${decision.detail}) — not crawling`,
    };
  };
}
