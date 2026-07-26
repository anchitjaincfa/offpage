/**
 * Shared plumbing for probe adapters. Not a probe — nothing here decides anything about
 * a verdict; it only removes the four or five places where every adapter would otherwise
 * hand-roll HTTP status handling, JSON narrowing, or URL comparison slightly differently.
 *
 * The URL comparison in particular is a correctness surface: "does this Wikipedia
 * citation point at THIS post" must not be answered with `String.includes`, which
 * happily matches `/blog/post` inside `/blog/post-mortem`.
 */

import { parse as parseDomain } from "tldts";
import { classifyHttpStatus, ProbeFailure } from "@/lib/probes/runner";
import type {
  CachePolicy,
  Json,
  JsonObject,
  NonEmpty,
  ProbeSubject,
  RetryPolicy,
} from "@/lib/probes/types";

/* -------------------------------------------------------------------------- */
/* Policies                                                                    */
/* -------------------------------------------------------------------------- */

export const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 500,
  maxDelayMs: 8_000,
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Public providers: results are not customer-specific, so the cache is shared. */
export const PUBLIC_CACHE: CachePolicy = {
  scope: "public",
  hitTtlMs: 7 * DAY,
  missTtlMs: DAY,
  transientErrorTtlMs: 60_000,
};

/** Credentialed providers: never shared, because the answer was bought with a key. */
export const WORKSPACE_CACHE: CachePolicy = {
  scope: "workspace",
  hitTtlMs: DAY,
  missTtlMs: 6 * HOUR,
  transientErrorTtlMs: 60_000,
};

export function nowIso(): string {
  return new Date().toISOString();
}

/* -------------------------------------------------------------------------- */
/* JSON narrowing (no `any`, no unchecked casts)                               */
/* -------------------------------------------------------------------------- */

export type UnknownRecord = { readonly [key: string]: unknown };

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Coerce an arbitrary parsed value into something storable as `Json`. */
export function toJson(value: unknown): Json {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(toJson);
  if (isRecord(value)) {
    const out: Record<string, Json> = {};
    for (const key of Object.keys(value)) out[key] = toJson(value[key]);
    return out;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* HTTP helpers                                                                */
/* -------------------------------------------------------------------------- */

/** Non-2xx becomes a classified `ProbeFailure`. Callers that treat a specific status
 * as a real answer (Common Crawl's 404 "no captures") must check before calling this. */
export function ensureOk(response: Response, provider: string): void {
  if (response.ok) return;
  throw new ProbeFailure(classifyHttpStatus(response.status, response.headers, provider));
}

export async function readText(response: Response, provider: string): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    throw new ProbeFailure({
      code: "invalid_response",
      retryable: false,
      message: `${provider}: response body could not be read (${
        error instanceof Error ? error.message : String(error)
      })`,
    });
  }
}

/** Parse a JSON body, surfacing malformed payloads as a non-retryable schema error. */
export async function readJson(response: Response, provider: string): Promise<unknown> {
  const text = await readText(response, provider);
  if (text.trim() === "") {
    throw new ProbeFailure({
      code: "invalid_response",
      retryable: false,
      message: `${provider}: empty response body where JSON was expected`,
    });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProbeFailure({
      code: "invalid_response",
      retryable: false,
      message: `${provider}: response was not valid JSON (${text.slice(0, 120)}…)`,
    });
  }
}

/**
 * NDJSON: one JSON document per line. Common Crawl's CDX API returns this, NOT a JSON
 * array — `JSON.parse` on the whole body fails, and an adapter that treats that failure
 * as "no data" reports a false miss on every single post.
 */
export function parseNdjson(
  text: string,
  provider: string,
): { readonly records: readonly UnknownRecord[]; readonly skippedLines: number } {
  const records: UnknownRecord[] = [];
  let skippedLines = 0;
  let considered = 0;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    considered += 1;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed)) records.push(parsed);
      else skippedLines += 1;
    } catch {
      skippedLines += 1;
    }
  }

  // A handful of truncated lines is normal at a byte cap. A body that is mostly
  // unparseable is a changed response format, and that is a schema error, not a miss.
  if (considered > 0 && skippedLines > considered / 2) {
    throw new ProbeFailure({
      code: "invalid_response",
      retryable: false,
      message: `${provider}: ${skippedLines}/${considered} NDJSON lines were unparseable — response format has likely changed`,
    });
  }

  return { records, skippedLines };
}

/* -------------------------------------------------------------------------- */
/* URL comparison                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Comparison key for "is this the same document?".
 *
 * Deliberate choices, each of which has been a bug somewhere:
 *  - scheme is ignored (http/https are the same document after a redirect)
 *  - host is lowercased and a leading `www.` is dropped
 *  - a single trailing slash is dropped
 *  - **path case is preserved** — `/Blog/Post` and `/blog/post` are different
 *    resources on a case-sensitive origin
 *  - query and fragment are dropped, so `?utm_source=…` on an inbound link still
 *    matches the canonical post
 *
 * Returns null for anything that is not an absolute http(s) URL.
 */
export function documentKey(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let path = url.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return `${host}${path}`;
}

export function sameDocument(a: string, b: string): boolean {
  const left = documentKey(a);
  const right = documentKey(b);
  return left !== null && right !== null && left === right;
}

/** Path portion of the subject's canonical URL, trailing slash normalized. */
export function subjectPath(subject: ProbeSubject): string {
  try {
    const url = new URL(subject.canonicalUrl);
    const path = url.pathname;
    return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  } catch {
    return "/";
  }
}

export function subjectHost(subject: ProbeSubject): string {
  try {
    return new URL(subject.canonicalUrl).hostname.toLowerCase();
  } catch {
    return subject.registrableDomain;
  }
}

export function subjectOrigin(subject: ProbeSubject): string {
  try {
    return new URL(subject.canonicalUrl).origin;
  } catch {
    return `https://${subject.registrableDomain}`;
  }
}

/**
 * eTLD+1 for a value that may be a bare hostname, a URL, or neither.
 *
 * Never last-two-labels: `foo.example.co.uk` would be read as `co.uk`, and every
 * self-referral check built on it silently fails for UK, Australian and Japanese sites.
 */
export function registrableDomainOf(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = parseDomain(candidate, { allowPrivateDomains: false });
  return parsed.domain ?? null;
}

/** True when `value` names a registrable domain other than the subject's own. */
export function isExternalDomain(value: string, subject: ProbeSubject): boolean {
  const domain = registrableDomainOf(value);
  if (domain === null) return false;
  return domain !== subject.registrableDomain.toLowerCase();
}

/**
 * Literal containment of the canonical URL in a blob of text, tolerant of the two
 * variations everybody types: scheme and a trailing slash. Still literal — a substring
 * of a *longer* URL is rejected by requiring the next character to be a boundary.
 */
export function mentionsUrlLiterally(text: string, canonicalUrl: string): boolean {
  const withoutScheme = canonicalUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (withoutScheme === "") return false;
  const haystack = text.toLowerCase();
  const needle = withoutScheme.toLowerCase();
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return false;
    const next = haystack.charAt(at + needle.length);
    // A boundary means the match is the whole URL, not a prefix of a longer path.
    if (next === "" || !/[a-z0-9\-._~%]/.test(next)) return true;
    from = at + 1;
  }
}

/* -------------------------------------------------------------------------- */
/* Misc                                                                        */
/* -------------------------------------------------------------------------- */

/** Cap an evidence list so one viral post cannot produce a 10 MB probe result row. */
export const MAX_EVIDENCE = 50;

export function clampEvidence<T>(items: readonly T[]): readonly T[] {
  return items.length > MAX_EVIDENCE ? items.slice(0, MAX_EVIDENCE) : items;
}

/**
 * Narrow a built list to the tuple type `hit()` demands. The single assertion in this
 * codebase for that shape lives here, immediately after the length check, so the
 * "a hit cannot exist without evidence" invariant is never asserted away at a call site.
 */
export function toNonEmpty<T>(items: readonly T[]): NonEmpty<T> | null {
  return items.length > 0 ? (items as NonEmpty<T>) : null;
}

/** Build a `JsonObject` from possibly-undefined members without widening to `any`. */
export function attributes(
  entries: Readonly<Record<string, Json | undefined>>,
): JsonObject {
  const out: Record<string, Json> = {};
  for (const key of Object.keys(entries)) {
    const value = entries[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** `20260608113511` → `2026-06-08T11:35:11Z`. Returns null for anything else. */
export function cdxTimestampToIso(timestamp: string | null): string | null {
  if (timestamp === null || !/^\d{14}$/.test(timestamp)) return null;
  const y = timestamp.slice(0, 4);
  const mo = timestamp.slice(4, 6);
  const d = timestamp.slice(6, 8);
  const h = timestamp.slice(8, 10);
  const mi = timestamp.slice(10, 12);
  const s = timestamp.slice(12, 14);
  return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
}
