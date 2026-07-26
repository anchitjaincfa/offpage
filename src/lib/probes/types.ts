/**
 * The probe contract. FROZEN — every probe adapter and the runner build against this.
 *
 * The shape encodes the product's central honesty rule in the type system:
 *
 *   - a `hit` cannot exist without evidence      (`NonEmpty<Evidence>`)
 *   - a `miss` cannot be reported on partial data (`coverage.complete: true`)
 *   - a thrown exception becomes `error`, never `miss`
 *
 * "We looked and found nothing" and "we never successfully looked" are different
 * claims. Collapsing them is how an audit tool starts lying to its customers.
 */

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

export type JsonObject = { readonly [key: string]: Json };
export type NonEmpty<T> = readonly [T, ...T[]];

export const PROBE_IDS = [
  "commoncrawl-referral",
  "wikipedia-exturlusage",
  "hn-algolia",
  "wayback-firstseen",
  "github-issues",
  "bing-wmt",
] as const;

export type ProbeId = (typeof PROBE_IDS)[number];

/** The thing being probed, already normalized. Probes must not re-normalize. */
export interface ProbeSubject {
  readonly kind: "post";
  readonly postId: string;
  readonly siteId: string;
  readonly canonicalUrl: string;
  /** eTLD+1 via `tldts`. Used to exclude self-referrals — never string matching. */
  readonly registrableDomain: string;
  readonly publishedAt: string | null;
  readonly title: string | null;
}

export interface Evidence {
  readonly kind: string;
  /** The URL a human can open to confirm this evidence. Always required. */
  readonly sourceUrl: string;
  /** The external page/newsletter/show that did the referring, when known. */
  readonly referringUrl?: string;
  readonly referringDomain?: string;
  readonly label?: string;
  readonly observedAt: string;
  /** True when the signal was plausibly created by the site owner (own HN submission). */
  readonly selfCreated?: boolean;
  readonly attributes: JsonObject;
}

export interface Coverage {
  /** Did we exhaust the result set? A `miss` requires this to be true. */
  readonly complete: boolean;
  readonly pagesRead: number;
  readonly cursorExhausted: boolean;
  readonly inspectedCount?: number;
  readonly notes: readonly string[];
}

export interface ProbeConfidence {
  /** P(a returned positive is genuinely relevant). Null when nothing was returned. */
  readonly evidence: number | null;
  /** Completeness of THIS QUERY. Explicitly not a claim about the whole internet. */
  readonly coverage: number;
  readonly basis: readonly string[];
}

export interface ProbeSource {
  readonly provider: string;
  /** The exact URL queried, surfaced in the UI as the evidence receipt. */
  readonly queryUrl?: string;
  readonly observedAt: string;
}

export type ProbeErrorCode =
  | "timeout"
  | "network"
  | "rate_limited"
  | "unauthorized"
  | "invalid_response"
  | "provider_unavailable"
  | "circuit_open"
  | "cancelled";

export interface ProbeError {
  readonly code: ProbeErrorCode;
  readonly retryable: boolean;
  readonly message: string;
  readonly retryAfterMs?: number;
}

export type ProbeResult =
  | {
      readonly status: "hit";
      readonly evidence: NonEmpty<Evidence>;
      readonly coverage: Coverage;
      readonly confidence: ProbeConfidence;
      readonly source: ProbeSource;
      readonly raw?: JsonObject;
    }
  | {
      readonly status: "miss";
      readonly evidence: readonly [];
      readonly coverage: Coverage & { readonly complete: true };
      readonly confidence: ProbeConfidence;
      readonly source: ProbeSource;
      readonly raw?: JsonObject;
    }
  | {
      readonly status: "error";
      readonly evidence: readonly [];
      readonly coverage: Coverage;
      readonly confidence: ProbeConfidence;
      readonly source: ProbeSource;
      readonly error: ProbeError;
    }
  | {
      readonly status: "unsupported";
      readonly evidence: readonly [];
      readonly reason: string;
      readonly source: ProbeSource;
    };

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export interface CachePolicy {
  /** `workspace` scope keeps credentialed results out of the shared cache. */
  readonly scope: "public" | "workspace";
  readonly hitTtlMs: number;
  readonly missTtlMs: number;
  /** Transient errors get their own short TTL — never cached as a miss. */
  readonly transientErrorTtlMs: number;
}

type SafeRequestInit = Omit<RequestInit, "signal" | "redirect">;

export interface ProbeContext {
  readonly workspaceId: string;
  readonly auditId: string;
  readonly attempt: number;
  readonly deadlineAtMs: number;
  readonly signal: AbortSignal;

  /**
   * The ONLY network path available to a probe. Enforces the descriptive User-Agent,
   * per-hop redirect validation, SSRF blocking, byte caps and the abort signal.
   * A probe that calls global `fetch` bypasses every safety guarantee.
   */
  readonly fetch: (url: URL, init?: SafeRequestInit) => Promise<Response>;

  /** Never log the secret. The fingerprint participates in private cache keys. */
  readonly credential: (
    provider: ProbeId,
  ) => Promise<{ readonly secret: string; readonly fingerprint: string } | null>;

  readonly log: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    fields?: JsonObject,
  ) => void;
}

export interface Probe {
  readonly id: ProbeId;
  /** Bump when query semantics change — it is part of the cache key. */
  readonly version: string;
  readonly displayName: string;
  /** One line the UI shows to explain what this probe actually checks. */
  readonly description: string;
  readonly timeoutMs: number;
  readonly retry: RetryPolicy;
  readonly cache: CachePolicy;
  /**
   * Whether this probe can move a verdict. Wayback and PageRank are context only:
   * knowing when a page was archived says nothing about who linked to it.
   */
  readonly verdictBearing: boolean;
  /** High-confidence probes can produce OBSERVED; others cap out at WEAK. */
  readonly confidenceTier: "high" | "low";

  supports(subject: ProbeSubject): boolean;

  /** Stable, secret-free query inputs beyond the normalized subject. */
  cacheMaterial(subject: ProbeSubject): JsonObject;

  run(subject: ProbeSubject, context: ProbeContext): Promise<ProbeResult>;
}

/* -------------------------------------------------------------------------- */
/* Result constructors — use these so invariants hold by construction          */
/* -------------------------------------------------------------------------- */

export function hit(args: {
  evidence: NonEmpty<Evidence>;
  coverage: Coverage;
  confidence: ProbeConfidence;
  source: ProbeSource;
  raw?: JsonObject;
}): ProbeResult {
  return { status: "hit", ...args };
}

export function miss(args: {
  coverage: Omit<Coverage, "complete">;
  confidence: ProbeConfidence;
  source: ProbeSource;
  raw?: JsonObject;
}): ProbeResult {
  return {
    status: "miss",
    evidence: [],
    coverage: { ...args.coverage, complete: true },
    confidence: args.confidence,
    source: args.source,
    raw: args.raw,
  };
}

export function failed(args: {
  error: ProbeError;
  source: ProbeSource;
  coverage?: Partial<Coverage>;
}): ProbeResult {
  return {
    status: "error",
    evidence: [],
    coverage: {
      complete: false,
      pagesRead: 0,
      cursorExhausted: false,
      notes: [],
      ...args.coverage,
    },
    confidence: { evidence: null, coverage: 0, basis: ["probe errored"] },
    source: args.source,
    error: args.error,
  };
}

export function unsupported(reason: string, source: ProbeSource): ProbeResult {
  return { status: "unsupported", evidence: [], reason, source };
}
