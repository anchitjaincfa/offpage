/**
 * The hardened fetcher — the ONLY network path in the application.
 *
 * Every outbound request (crawler, probe adapter, robots.txt, sitemap) goes through
 * `safeFetch`. Nothing else may call global `fetch`, because everything below is a
 * guarantee that only holds if there is exactly one door:
 *
 *   - HTTP(S) only, ports 80/443 only
 *   - the resolved IP set is validated BEFORE every hop, including each redirect
 *   - at most 3 redirects, handled manually (`redirect: "manual"`)
 *   - one 8 s deadline for the whole operation, not per hop
 *   - compressed AND decompressed bodies capped, read incrementally, aborted on excess
 *   - a descriptive User-Agent, always
 *   - a discriminated result union; expected conditions never throw
 *
 * ## Honest limitation: DNS rebinding
 *
 * We resolve the hostname with `dns.lookup(host, { all: true })` and reject the request
 * if ANY returned address is non-public. We then hand the *hostname* to `fetch`, which
 * resolves it a second time. A hostile authoritative nameserver can answer differently
 * on that second lookup (TOCTOU / DNS rebinding), and this module cannot prevent it.
 *
 * The complete fix is to connect to a pinned, already-validated address — an `undici`
 * `Agent` with a custom `connect` that ignores the hostname's DNS and dials the vetted
 * IP while keeping the SNI/Host header. That is deliberately not done here: `undici` is
 * not in the approved dependency list for this build, and reaching for Node's internal
 * copy would couple us to an unstable module path. Validating at lookup time is the
 * practical mitigation; it stops every static-target SSRF (metadata endpoints, RFC1918
 * hosts, `localhost` aliases) and only leaves the narrow rebinding window open. Recorded
 * here rather than quietly claimed as solved.
 */

import { lookup } from "node:dns/promises";
import { crawlerUserAgent } from "@/lib/env";

/* -------------------------------------------------------------------------- */
/* Public types                                                                */
/* -------------------------------------------------------------------------- */

export const DEFAULT_TIMEOUT_MS = 8_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_REDIRECTS = 3;

export type PolicyReason =
  | "unsupported_scheme"
  | "unsupported_port"
  | "unresolvable_host"
  | "non_public_address"
  | "too_many_redirects"
  | "invalid_redirect_location"
  | "invalid_url";

export interface RedirectHop {
  readonly from: string;
  readonly to: string;
  readonly status: number;
}

/**
 * Byte buffer backed by a plain `ArrayBuffer`. Spelled out because `BodyInit` only
 * accepts `ArrayBufferView<ArrayBuffer>`, and a bare `Uint8Array` defaults to the wider
 * `ArrayBufferLike` (which includes `SharedArrayBuffer`) and is therefore rejected.
 */
export type Bytes = Uint8Array<ArrayBuffer>;

export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

interface FetchSuccessShape {
  readonly status: number;
  readonly statusText: string;
  /** The URL of the final hop, after every redirect. */
  readonly finalUrl: string;
  readonly headers: Headers;
  /** Fully read, size-capped, already decompressed by undici. */
  readonly bytes: Bytes;
  readonly redirects: readonly RedirectHop[];
  readonly elapsedMs: number;
}

/**
 * Discriminated union covering every outcome. Expected conditions (a 404, a robots
 * denial, a body that is too big) are values, not exceptions — a fetcher that throws
 * for ordinary internet weather makes every call site a try/catch and every classifier
 * a guess.
 */
export type SafeFetchResult =
  | ({ readonly kind: "ok" } & FetchSuccessShape)
  | ({ readonly kind: "http_error"; readonly detail: string; readonly retryAfterMs: number | null } & FetchSuccessShape)
  | {
      readonly kind: "blocked_by_policy";
      readonly reason: PolicyReason;
      readonly detail: string;
      readonly url: string;
      readonly redirects: readonly RedirectHop[];
    }
  | {
      readonly kind: "robots_denied";
      readonly detail: string;
      readonly url: string;
      readonly userAgent: string;
    }
  | {
      readonly kind: "too_large";
      readonly detail: string;
      readonly url: string;
      readonly limitBytes: number;
      /** Bytes observed before we aborted. Never the true size — we stopped reading. */
      readonly observedBytes: number;
    }
  | {
      readonly kind: "timeout";
      readonly detail: string;
      readonly url: string;
      readonly timeoutMs: number;
    }
  | {
      readonly kind: "network_error";
      readonly detail: string;
      readonly url: string;
    };

/** Outcome of consulting robots.txt. Injected so `robots.ts` can depend on this
 * module and not the other way round. */
export type RobotsGateDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly detail: string };

export type RobotsGate = (
  url: URL,
  userAgent: string,
) => Promise<RobotsGateDecision>;

export interface SafeFetchOptions {
  readonly method?: string;
  readonly headers?: HeadersInit;
  readonly body?: BodyInit | null;
  /** Total budget for the whole operation, redirects included. */
  readonly timeoutMs?: number;
  /** Cap on the decompressed body; also enforced against `content-length`. */
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly signal?: AbortSignal;
  readonly userAgent?: string;
  /**
   * robots.txt consultation. Omitted = not consulted.
   *
   * robots.txt is a *crawling* protocol. The site crawler must always pass a gate.
   * Probe adapters call documented public JSON APIs (`api.github.com` disallows `/`
   * to crawlers while explicitly publishing that API for programmatic clients), so
   * they deliberately do not. Making this an explicit parameter rather than a silent
   * default keeps that decision visible at every call site.
   */
  readonly robots?: RobotsGate;
}

/* -------------------------------------------------------------------------- */
/* IP address policy                                                           */
/* -------------------------------------------------------------------------- */

function parseIpv4(text: string): readonly number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    // Reject "01" style octets: they are parsed as octal by some resolvers.
    if (part.length > 1 && part.startsWith("0")) return null;
    out.push(n);
  }
  return out;
}

function hex4(n: number): string {
  return n.toString(16).padStart(4, "0");
}

function parseIpv6(input: string): readonly number[] | null {
  let text = input.trim();
  const zoneAt = text.indexOf("%");
  if (zoneAt >= 0) text = text.slice(0, zoneAt);
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  if (!text.includes(":")) return null;

  // Fold a trailing dotted-quad (::ffff:1.2.3.4) into two hex groups.
  const lastColon = text.lastIndexOf(":");
  const tailText = text.slice(lastColon + 1);
  if (tailText.includes(".")) {
    const v4 = parseIpv4(tailText);
    if (!v4) return null;
    const hi = (v4[0] << 8) | v4[1];
    const lo = (v4[2] << 8) | v4[3];
    text = `${text.slice(0, lastColon + 1)}${hex4(hi)}:${hex4(lo)}`;
  }

  const parseGroups = (segment: string): number[] | null => {
    if (segment === "") return [];
    const parts = segment.split(":");
    const out: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };

  const halves = text.split("::");
  if (halves.length > 2) return null;

  if (halves.length === 2) {
    const head = parseGroups(halves[0]);
    const tail = parseGroups(halves[1]);
    if (head === null || tail === null) return null;
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    return [...head, ...new Array<number>(fill).fill(0), ...tail];
  }

  const groups = parseGroups(text);
  if (groups === null || groups.length !== 8) return null;
  return groups;
}

/** Returns a human-readable reason when the IPv4 address must not be contacted. */
function blockedIpv4Reason(octets: readonly number[]): string | null {
  const [a, b, c, d] = octets;
  if (a === 0) return "0.0.0.0/8 (this network)";
  if (a === 10) return "10.0.0.0/8 (private)";
  if (a === 127) return "127.0.0.0/8 (loopback)";
  if (a === 100 && b >= 64 && b <= 127) return "100.64.0.0/10 (CGNAT)";
  if (a === 169 && b === 254) {
    return c === 169 && d === 254
      ? "169.254.169.254 (cloud instance metadata)"
      : "169.254.0.0/16 (link-local)";
  }
  if (a === 172 && b >= 16 && b <= 31) return "172.16.0.0/12 (private)";
  if (a === 192 && b === 168) return "192.168.0.0/16 (private)";
  if (a === 192 && b === 0 && c === 0) return "192.0.0.0/24 (IETF protocol assignments)";
  if (a === 192 && b === 0 && c === 2) return "192.0.2.0/24 (documentation)";
  if (a === 198 && (b === 18 || b === 19)) return "198.18.0.0/15 (benchmarking)";
  if (a === 198 && b === 51 && c === 100) return "198.51.100.0/24 (documentation)";
  if (a === 203 && b === 0 && c === 113) return "203.0.113.0/24 (documentation)";
  if (a >= 224 && a <= 239) return "224.0.0.0/4 (multicast)";
  if (a >= 240) return "240.0.0.0/4 (reserved / broadcast)";
  return null;
}

/** Returns a human-readable reason when the IPv6 address must not be contacted. */
function blockedIpv6Reason(g: readonly number[]): string | null {
  const allZeroThrough = (upTo: number): boolean => {
    for (let i = 0; i <= upTo; i += 1) if (g[i] !== 0) return false;
    return true;
  };

  if (allZeroThrough(7)) return ":: (unspecified)";
  if (allZeroThrough(6) && g[7] === 1) return "::1 (loopback)";
  if ((g[0] & 0xfe00) === 0xfc00) return "fc00::/7 (unique local)";
  if ((g[0] & 0xffc0) === 0xfe80) return "fe80::/10 (link-local)";
  if ((g[0] & 0xff00) === 0xff00) return "ff00::/8 (multicast)";
  // IPv4-mapped (::ffff:a.b.c.d) and the deprecated IPv4-compatible form. A public
  // host has no legitimate reason to resolve to either, and both are classic filter
  // bypasses (::ffff:169.254.169.254), so they are refused outright.
  if (allZeroThrough(4) && g[5] === 0xffff) return "::ffff:0:0/96 (IPv4-mapped IPv6)";
  if (allZeroThrough(5)) return "::/96 (IPv4-compatible IPv6)";
  if (g[0] === 0x0064 && g[1] === 0xff9b) return "64:ff9b::/96 (NAT64)";
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
    return "100::/64 (discard-only)";
  }
  if (g[0] === 0x2002) return "2002::/16 (6to4, embeds an IPv4 address)";
  if (g[0] === 0x2001 && (g[1] & 0xfe00) === 0x0000) return "2001::/23 (IETF protocol assignments, incl. Teredo)";
  if (g[0] === 0x2001 && g[1] === 0x0db8) return "2001:db8::/32 (documentation)";
  return null;
}

/** Public-address test for a literal IP string. Exported for tests and reuse. */
export function blockedAddressReason(address: string): string | null {
  const v4 = parseIpv4(address);
  if (v4) return blockedIpv4Reason(v4);
  const v6 = parseIpv6(address);
  if (v6) return blockedIpv6Reason(v6);
  return "unparseable address";
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

/**
 * Resolve and validate. Blocks if ANY resolved address is non-public: a hostile zone
 * that returns one public and one private A record must not be able to win a race.
 */
async function resolveAndValidate(
  url: URL,
): Promise<
  | { readonly ok: true; readonly addresses: readonly ResolvedAddress[] }
  | { readonly ok: false; readonly reason: PolicyReason; readonly detail: string }
> {
  const host = stripBrackets(url.hostname);
  if (host.length === 0) {
    return { ok: false, reason: "invalid_url", detail: "empty hostname" };
  }

  let addresses: readonly ResolvedAddress[];
  try {
    const results = await lookup(host, { all: true, verbatim: true });
    addresses = results.map((entry) => ({
      address: entry.address,
      family: entry.family,
    }));
  } catch (error) {
    return {
      ok: false,
      reason: "unresolvable_host",
      detail: `DNS lookup failed for ${host}: ${describeError(error)}`,
    };
  }

  if (addresses.length === 0) {
    return {
      ok: false,
      reason: "unresolvable_host",
      detail: `DNS lookup returned no addresses for ${host}`,
    };
  }

  for (const entry of addresses) {
    const reason = blockedAddressReason(entry.address);
    if (reason !== null) {
      return {
        ok: false,
        reason: "non_public_address",
        detail: `${host} resolves to ${entry.address} — ${reason}`,
      };
    }
  }

  return { ok: true, addresses };
}

function checkSchemeAndPort(
  url: URL,
): { readonly reason: PolicyReason; readonly detail: string } | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      reason: "unsupported_scheme",
      detail: `scheme ${url.protocol} is not http: or https:`,
    };
  }
  const port = url.port === "" ? (url.protocol === "https:" ? "443" : "80") : url.port;
  if (port !== "80" && port !== "443") {
    return { reason: "unsupported_port", detail: `port ${port} is not 80 or 443` };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause =
      error.cause instanceof Error ? ` (cause: ${error.cause.message})` : "";
    return `${error.name}: ${error.message}${cause}`;
  }
  return String(error);
}

/** `Retry-After` is either delta-seconds or an HTTP-date. Both are honoured. */
export function parseRetryAfter(value: string | null, nowMs = Date.now()): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const asDate = Date.parse(trimmed);
  if (Number.isNaN(asDate)) return null;
  return Math.max(0, asDate - nowMs);
}

const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);

/** Decode a size-capped body as UTF-8. */
export function bodyText(result: SafeFetchResult): string {
  if (result.kind !== "ok" && result.kind !== "http_error") return "";
  return new TextDecoder("utf-8", { fatal: false }).decode(result.bytes);
}

type CappedRead =
  | { readonly kind: "bytes"; readonly bytes: Bytes }
  | { readonly kind: "too_large"; readonly observed: number };

/**
 * Read the body incrementally and abort the moment the cap is exceeded. Deliberately
 * not `await response.arrayBuffer()`: that buffers the whole payload first, which is
 * exactly the memory exhaustion the cap exists to prevent.
 */
async function readCapped(response: Response, maxBytes: number): Promise<CappedRead> {
  const body = response.body;
  if (!body) return { kind: "bytes", bytes: new Uint8Array(0) };

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("response body exceeded the configured byte cap");
        return { kind: "too_large", observed: total };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out: Bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "bytes", bytes: out };
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // A body that cannot be cancelled is already gone; nothing to recover.
  }
}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/* -------------------------------------------------------------------------- */
/* safeFetch                                                                   */
/* -------------------------------------------------------------------------- */

export async function safeFetch(
  input: URL | string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const userAgent = options.userAgent ?? crawlerUserAgent;

  let current: URL;
  try {
    current = input instanceof URL ? new URL(input.href) : new URL(input);
  } catch {
    return {
      kind: "blocked_by_policy",
      reason: "invalid_url",
      detail: `not a parseable absolute URL: ${String(input)}`,
      url: String(input),
      redirects: [],
    };
  }

  // One deadline for the entire operation. A per-hop timeout would let a redirect
  // chain multiply the budget by the hop count.
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([timeoutSignal, options.signal])
    : timeoutSignal;

  let method = (options.method ?? "GET").toUpperCase();
  let body = options.body ?? null;
  const redirects: RedirectHop[] = [];

  for (let hop = 0; ; hop += 1) {
    // --- policy gate, re-run for EVERY hop -------------------------------------
    const schemeIssue = checkSchemeAndPort(current);
    if (schemeIssue) {
      return {
        kind: "blocked_by_policy",
        reason: schemeIssue.reason,
        detail: schemeIssue.detail,
        url: current.href,
        redirects,
      };
    }

    const resolution = await resolveAndValidate(current);
    if (!resolution.ok) {
      return {
        kind: "blocked_by_policy",
        reason: resolution.reason,
        detail: resolution.detail,
        url: current.href,
        redirects,
      };
    }

    if (options.robots) {
      let decision: RobotsGateDecision;
      try {
        decision = await options.robots(current, userAgent);
      } catch (error) {
        decision = { allowed: false, detail: `robots gate failed: ${describeError(error)}` };
      }
      if (!decision.allowed) {
        return {
          kind: "robots_denied",
          detail: decision.detail,
          url: current.href,
          userAgent,
        };
      }
    }

    // --- request ---------------------------------------------------------------
    const headers = new Headers(options.headers);
    headers.set("user-agent", userAgent);
    if (!headers.has("accept")) headers.set("accept", "*/*");

    let response: Response;
    try {
      response = await fetch(current, {
        method,
        headers,
        body,
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (timeoutSignal.aborted) {
        return {
          kind: "timeout",
          detail: `no response within ${timeoutMs} ms (${redirects.length} redirect(s) followed)`,
          url: current.href,
          timeoutMs,
        };
      }
      return {
        kind: "network_error",
        detail: describeError(error),
        url: current.href,
      };
    }

    // --- redirects, handled by us ----------------------------------------------
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await discardBody(response);

      if (location === null || location.trim() === "") {
        return {
          kind: "blocked_by_policy",
          reason: "invalid_redirect_location",
          detail: `HTTP ${response.status} without a usable Location header`,
          url: current.href,
          redirects,
        };
      }

      if (redirects.length >= maxRedirects) {
        return {
          kind: "blocked_by_policy",
          reason: "too_many_redirects",
          detail: `exceeded ${maxRedirects} redirects at ${current.href}`,
          url: current.href,
          redirects,
        };
      }

      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return {
          kind: "blocked_by_policy",
          reason: "invalid_redirect_location",
          detail: `unparseable Location: ${location}`,
          url: current.href,
          redirects,
        };
      }

      redirects.push({ from: current.href, to: next.href, status: response.status });

      // Standard method rewriting: 303 always becomes GET; 301/302 do for non-GET/HEAD.
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) &&
          method !== "GET" &&
          method !== "HEAD")
      ) {
        method = "GET";
        body = null;
      }
      current = next;
      continue;
    }

    // --- compressed-size gate --------------------------------------------------
    // `content-length` describes the bytes on the wire (i.e. compressed, when the
    // origin compressed them). The decompressed cap below is enforced separately
    // while streaming, so both limits are real.
    const declared = response.headers.get("content-length");
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
      await discardBody(response);
      return {
        kind: "too_large",
        detail: `Content-Length ${declared} exceeds the ${maxBytes} byte cap (compressed)`,
        url: current.href,
        limitBytes: maxBytes,
        observedBytes: Number(declared),
      };
    }

    let read: CappedRead;
    try {
      read = await readCapped(response, maxBytes);
    } catch (error) {
      if (timeoutSignal.aborted) {
        return {
          kind: "timeout",
          detail: `body not fully read within ${timeoutMs} ms`,
          url: current.href,
          timeoutMs,
        };
      }
      return {
        kind: "network_error",
        detail: `while reading body: ${describeError(error)}`,
        url: current.href,
      };
    }

    if (read.kind === "too_large") {
      return {
        kind: "too_large",
        detail: `decompressed body exceeded the ${maxBytes} byte cap (aborted after ${read.observed} bytes)`,
        url: current.href,
        limitBytes: maxBytes,
        observedBytes: read.observed,
      };
    }

    // Strip transfer-level headers: the body we carry is already decoded, and a
    // stale `content-encoding` would make a downstream `Response` lie about itself.
    const outHeaders = new Headers(response.headers);
    outHeaders.delete("content-encoding");
    outHeaders.delete("transfer-encoding");
    outHeaders.set("content-length", String(read.bytes.byteLength));

    const shape: FetchSuccessShape = {
      status: response.status,
      statusText: response.statusText,
      finalUrl: current.href,
      headers: outHeaders,
      bytes: read.bytes,
      redirects,
      elapsedMs: Date.now() - startedAt,
    };

    if (response.status >= 200 && response.status < 300) {
      return { kind: "ok", ...shape };
    }

    return {
      kind: "http_error",
      detail: `HTTP ${response.status} ${response.statusText}`.trim(),
      retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
      ...shape,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Response adapter                                                            */
/* -------------------------------------------------------------------------- */

/** The subset of `SafeFetchResult` that means "no HTTP exchange completed". */
export type SafeFetchFailureResult = Exclude<
  SafeFetchResult,
  { readonly kind: "ok" } | { readonly kind: "http_error" }
>;

/**
 * Thrown by the `Response`-returning adapter for outcomes that have no HTTP status.
 * HTTP errors are NOT thrown — callers get the `Response` and inspect `status`, which
 * is what lets a probe distinguish 429 (retry) from 404 (a real answer).
 */
export class SafeFetchFailure extends Error {
  readonly result: SafeFetchFailureResult;

  constructor(result: SafeFetchFailureResult) {
    super(`${result.kind}: ${result.detail}`);
    this.name = "SafeFetchFailure";
    this.result = result;
  }
}

/** Header carrying the post-redirect URL, since `Response.url` is not constructible. */
export const FINAL_URL_HEADER = "x-offpage-final-url";

export function toResponse(result: SafeFetchResult): Response {
  if (result.kind !== "ok" && result.kind !== "http_error") {
    throw new SafeFetchFailure(result);
  }
  const headers = new Headers(result.headers);
  headers.set(FINAL_URL_HEADER, result.finalUrl);
  const canHaveBody =
    !NULL_BODY_STATUSES.has(result.status) && result.bytes.byteLength > 0;
  return new Response(canHaveBody ? result.bytes : null, {
    status: result.status,
    statusText: result.statusText,
    headers,
  });
}

export interface FetcherDefaults {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly signal?: AbortSignal;
  readonly userAgent?: string;
  readonly robots?: RobotsGate;
}

type SafeRequestInit = Omit<RequestInit, "signal" | "redirect">;

/**
 * Build the `fetch` implementation handed to a `ProbeContext`. Signal and redirect
 * mode are intentionally not overridable — they are the guarantees.
 */
export function createFetcher(
  defaults: FetcherDefaults = {},
): (url: URL, init?: SafeRequestInit) => Promise<Response> {
  return async (url, init) => {
    const result = await safeFetch(url, {
      method: typeof init?.method === "string" ? init.method : undefined,
      headers: init?.headers,
      body: init?.body ?? null,
      timeoutMs: defaults.timeoutMs,
      maxBytes: defaults.maxBytes,
      maxRedirects: defaults.maxRedirects,
      signal: defaults.signal,
      userAgent: defaults.userAgent,
      robots: defaults.robots,
    });
    return toResponse(result);
  };
}
