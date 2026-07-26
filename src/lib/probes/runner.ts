/**
 * The probe runner — the single place where a `Probe` is actually executed.
 *
 * Everything here exists to protect one distinction: **"we looked and found nothing"
 * is not "we never successfully looked."** An adapter that throws, a 429, a truncated
 * page of results — none of those may become a `miss`, because a `miss` is what the
 * scoring policy turns into NO_EVIDENCE_FOUND, a claim we would be making to a paying
 * customer about their content.
 *
 * Responsibilities, in order:
 *
 *   1. `supports()` gate                → `unsupported`
 *   2. circuit breaker                  → `error: circuit_open`
 *   3. cache lookup (SHA-256 key)       → the stored result
 *   4. bounded attempts with full-jitter backoff
 *   5. invariant validation on every returned result
 *   6. cache write with a status-dependent TTL
 */

import { createHash } from "node:crypto";
import {
  createFetcher,
  SafeFetchFailure,
  type SafeFetchFailureResult,
} from "@/lib/net/safe-fetch";
import {
  failed,
  unsupported,
  type CachePolicy,
  type Json,
  type JsonObject,
  type Probe,
  type ProbeContext,
  type ProbeError,
  type ProbeErrorCode,
  type ProbeId,
  type ProbeResult,
  type ProbeSubject,
} from "@/lib/probes/types";

/** Hard ceiling. A probe's own `retry.maxAttempts` may be lower, never higher. */
export const MAX_ATTEMPTS = 3;

/* -------------------------------------------------------------------------- */
/* Errors adapters may throw                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The one exception type adapters should raise. Anything else that escapes an adapter
 * is treated as a schema/logic bug: recorded as `invalid_response` and NOT retried,
 * because retrying a bug just spends the customer's latency budget three times.
 */
export class ProbeFailure extends Error {
  readonly probeError: ProbeError;

  constructor(probeError: ProbeError) {
    super(`${probeError.code}: ${probeError.message}`);
    this.name = "ProbeFailure";
    this.probeError = probeError;
  }
}

function mapSafeFetchFailure(result: SafeFetchFailureResult): ProbeError {
  switch (result.kind) {
    case "timeout":
      return { code: "timeout", retryable: true, message: result.detail };
    case "network_error":
      return { code: "network", retryable: true, message: result.detail };
    case "too_large":
      // A response bigger than the cap is a real answer we chose not to read. Retrying
      // fetches the same oversized body again, so it is not retryable.
      return { code: "invalid_response", retryable: false, message: result.detail };
    case "blocked_by_policy":
      return {
        code: "provider_unavailable",
        retryable: false,
        message: `blocked by fetch policy (${result.reason}): ${result.detail}`,
      };
    case "robots_denied":
      return {
        code: "provider_unavailable",
        retryable: false,
        message: result.detail,
      };
  }
}

function isAbortLike(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

export function classifyThrown(error: unknown): ProbeError {
  if (error instanceof ProbeFailure) return error.probeError;
  if (error instanceof SafeFetchFailure) return mapSafeFetchFailure(error.result);
  if (isAbortLike(error)) {
    return {
      code: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "cancelled",
      retryable: error instanceof Error && error.name === "TimeoutError",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    code: "invalid_response",
    retryable: false,
    message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
  };
}

/**
 * Status-code policy shared by every adapter, so "is this retryable?" is answered in
 * one place. 408/425/429 and 5xx are weather; every other 4xx is an answer.
 */
export function classifyHttpStatus(
  status: number,
  headers?: Headers,
  provider = "provider",
): ProbeError {
  const retryAfterHeader = headers?.get("retry-after") ?? null;
  const retryAfterMs = parseRetryAfterHeader(retryAfterHeader);

  if (status === 401 || status === 403) {
    // 403 doubles as GitHub's secondary rate limit. When the response carries rate
    // limit metadata, believe the metadata over the status code.
    const remaining = headers?.get("x-ratelimit-remaining");
    const resetAt = headers?.get("x-ratelimit-reset");
    if (status === 403 && (remaining === "0" || retryAfterMs !== null)) {
      const wait = resolveResetMs(retryAfterMs, resetAt);
      return {
        code: "rate_limited",
        retryable: true,
        message: `${provider} rate limited (HTTP 403)`,
        ...(wait !== null ? { retryAfterMs: wait } : {}),
      };
    }
    return {
      code: "unauthorized",
      retryable: false,
      message: `${provider} rejected the credential (HTTP ${status})`,
    };
  }

  if (status === 429) {
    const resetAt = headers?.get("x-ratelimit-reset");
    const wait = resolveResetMs(retryAfterMs, resetAt);
    return {
      code: "rate_limited",
      retryable: true,
      message: `${provider} rate limited (HTTP 429)`,
      ...(wait !== null ? { retryAfterMs: wait } : {}),
    };
  }

  if (status === 408 || status === 425) {
    return {
      code: "timeout",
      retryable: true,
      message: `${provider} returned HTTP ${status}`,
    };
  }

  if (status >= 500) {
    return {
      code: "provider_unavailable",
      retryable: true,
      message: `${provider} returned HTTP ${status}`,
      ...(retryAfterMs !== null ? { retryAfterMs } : {}),
    };
  }

  return {
    code: "invalid_response",
    retryable: false,
    message: `${provider} returned HTTP ${status}`,
  };
}

function parseRetryAfterHeader(value: string | null, nowMs = Date.now()): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const asDate = Date.parse(trimmed);
  return Number.isNaN(asDate) ? null : Math.max(0, asDate - nowMs);
}

/** `x-ratelimit-reset` is a unix epoch *seconds* value on GitHub. */
function resolveResetMs(
  retryAfterMs: number | null,
  resetAt: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (retryAfterMs !== null) return retryAfterMs;
  if (!resetAt || !/^\d+$/.test(resetAt)) return null;
  return Math.max(0, Number(resetAt) * 1000 - nowMs);
}

/* -------------------------------------------------------------------------- */
/* Canonical JSON + cache key                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Deterministic JSON: object keys sorted, `undefined` members dropped, array order
 * preserved (order is meaning in an array). `JSON.stringify` alone is not stable —
 * it emits insertion order, so two identical queries built by different code paths
 * would hash differently and silently halve the cache hit rate.
 */
export function canonicalJson(value: Json): string {
  if (value === null) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) {
    const items = value as readonly Json[];
    return `[${items.map(canonicalJson).join(",")}]`;
  }
  const record = value as { readonly [key: string]: Json };
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export interface CacheKeyInput {
  readonly probeId: ProbeId;
  readonly probeVersion: string;
  readonly subject: ProbeSubject;
  readonly cacheMaterial: JsonObject;
  readonly scope: CachePolicy["scope"];
  /** Required for `workspace` scope so credentialed results never enter the shared cache. */
  readonly workspaceId?: string;
  readonly credentialFingerprint?: string | null;
}

/**
 * Cache key = SHA-256 of the canonical JSON of
 * `{probeId, probeVersion, normalizedSubject, cacheMaterial, scope}`.
 *
 * Two things this must never lose:
 *
 *  - `probeVersion`. Bumping it is how an adapter invalidates every stale answer it
 *    ever produced; leaving it out makes a semantics change invisible.
 *  - Whatever the provider's own index generation is. `commoncrawl-referral` puts the
 *    CC index id in `cacheMaterial`, without which a *new* Common Crawl index reuses
 *    the old index's miss and the customer is told "no evidence found" from data that
 *    predates the evidence.
 *
 * `tenant` is null for the shared public cache and populated for `workspace` scope, so
 * a Bing result bought with one customer's credential can never be served to another.
 */
export function computeCacheKey(input: CacheKeyInput): string {
  const subject: JsonObject = {
    kind: input.subject.kind,
    postId: input.subject.postId,
    siteId: input.subject.siteId,
    canonicalUrl: input.subject.canonicalUrl,
    registrableDomain: input.subject.registrableDomain,
    publishedAt: input.subject.publishedAt,
    title: input.subject.title,
  };

  const tenant: Json =
    input.scope === "workspace"
      ? {
          workspaceId: input.workspaceId ?? null,
          credentialFingerprint: input.credentialFingerprint ?? null,
        }
      : null;

  return sha256Hex(
    canonicalJson({
      probeId: input.probeId,
      probeVersion: input.probeVersion,
      normalizedSubject: subject,
      cacheMaterial: input.cacheMaterial,
      scope: input.scope,
      tenant,
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Cache                                                                       */
/* -------------------------------------------------------------------------- */

export interface ProbeCacheEntry {
  readonly key: string;
  readonly probeId: ProbeId;
  readonly probeVersion: string;
  readonly scope: CachePolicy["scope"];
  readonly result: ProbeResult;
  readonly storedAtMs: number;
  readonly expiresAtMs: number;
}

/**
 * Pluggable so the durable implementation can arrive later without touching adapters.
 * The DB-backed version writes to the two cache tables (`probe_cache_public` /
 * `probe_cache_workspace`) that keep credentialed results out of the shared pool.
 */
export interface ProbeCache {
  get(key: string): Promise<ProbeCacheEntry | null>;
  set(entry: ProbeCacheEntry): Promise<void>;
}

/**
 * Default in-memory cache. Useful in dev, in tests, and within a single warm serverless
 * invocation — and worth almost nothing across invocations, since Vercel functions do
 * not share memory. Treat it as a request-local optimisation, not as *the* cache.
 */
export class InMemoryProbeCache implements ProbeCache {
  private readonly entries = new Map<string, ProbeCacheEntry>();

  constructor(
    private readonly maxEntries = 5_000,
    private readonly now: () => number = Date.now,
  ) {}

  async get(key: string): Promise<ProbeCacheEntry | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    // Refresh recency for the LRU eviction below.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  async set(entry: ProbeCacheEntry): Promise<void> {
    this.entries.delete(entry.key);
    this.entries.set(entry.key, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** Cache that stores nothing. The honest default when correctness beats latency. */
export class NullProbeCache implements ProbeCache {
  async get(): Promise<ProbeCacheEntry | null> {
    return null;
  }
  async set(): Promise<void> {
    /* intentionally empty */
  }
}

/* -------------------------------------------------------------------------- */
/* Circuit breaker                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Scoped by `probeId` + credential fingerprint. Both halves matter: one customer's
 * revoked Bing key must trip only that customer's Bing circuit, not the probe globally,
 * and an outage at HN Algolia must trip every workspace at once.
 */
export interface CircuitKey {
  readonly probeId: ProbeId;
  /** `"anonymous"` for uncredentialed probes. Never the secret itself. */
  readonly credentialFingerprint: string;
}

export type CircuitStatus = "closed" | "open" | "half_open";

export interface CircuitDecision {
  readonly status: CircuitStatus;
  readonly consecutiveFailures: number;
  /** Only on `open`: how long until the next trial is permitted. */
  readonly retryAfterMs: number | null;
  readonly detail: string;
}

export interface CircuitBreaker {
  check(key: CircuitKey): Promise<CircuitDecision>;
  onSuccess(key: CircuitKey): Promise<void>;
  onFailure(key: CircuitKey, error: ProbeError): Promise<void>;
}

export function circuitKeyString(key: CircuitKey): string {
  return `${key.probeId}::${key.credentialFingerprint}`;
}

interface CircuitState {
  consecutiveFailures: number;
  openedAtMs: number | null;
  halfOpenInFlight: boolean;
}

/**
 * In-memory circuit breaker.
 *
 * **This is not the real one.** Serverless functions do not share memory, so on Vercel
 * each concurrent invocation gets a fresh, always-closed breaker and the provider still
 * takes N× the traffic during an outage. The durable implementation belongs in Postgres
 * — a `probe_circuit_state` row keyed by `(probe_id, credential_fingerprint)` updated
 * with `INSERT ... ON CONFLICT DO UPDATE` so that consecutive-failure counts and the
 * open-until timestamp are shared across every worker and every region. This class is
 * the local-dev and single-process stand-in, and the interface above is what the
 * Postgres version will implement.
 */
export class InMemoryCircuitBreaker implements CircuitBreaker {
  private readonly states = new Map<string, CircuitState>();

  constructor(
    private readonly failureThreshold = 5,
    private readonly cooldownMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  private stateFor(key: CircuitKey): CircuitState {
    const id = circuitKeyString(key);
    const existing = this.states.get(id);
    if (existing) return existing;
    const created: CircuitState = {
      consecutiveFailures: 0,
      openedAtMs: null,
      halfOpenInFlight: false,
    };
    this.states.set(id, created);
    return created;
  }

  async check(key: CircuitKey): Promise<CircuitDecision> {
    const state = this.stateFor(key);
    if (state.openedAtMs === null) {
      return {
        status: "closed",
        consecutiveFailures: state.consecutiveFailures,
        retryAfterMs: null,
        detail: "closed",
      };
    }

    const elapsed = this.now() - state.openedAtMs;
    if (elapsed < this.cooldownMs) {
      return {
        status: "open",
        consecutiveFailures: state.consecutiveFailures,
        retryAfterMs: this.cooldownMs - elapsed,
        detail: `circuit open for ${circuitKeyString(key)} after ${state.consecutiveFailures} consecutive failures`,
      };
    }

    state.halfOpenInFlight = true;
    return {
      status: "half_open",
      consecutiveFailures: state.consecutiveFailures,
      retryAfterMs: null,
      detail: "cooldown elapsed — allowing one trial request",
    };
  }

  async onSuccess(key: CircuitKey): Promise<void> {
    const state = this.stateFor(key);
    state.consecutiveFailures = 0;
    state.openedAtMs = null;
    state.halfOpenInFlight = false;
  }

  async onFailure(key: CircuitKey, error: ProbeError): Promise<void> {
    // Only provider-side failures count. A schema bug in our own adapter would trip the
    // circuit forever without ever being the provider's fault.
    if (!TRIPPING_CODES.has(error.code)) return;
    const state = this.stateFor(key);
    state.consecutiveFailures += 1;
    if (state.halfOpenInFlight || state.consecutiveFailures >= this.failureThreshold) {
      state.openedAtMs = this.now();
      state.halfOpenInFlight = false;
    }
  }

  reset(): void {
    this.states.clear();
  }
}

const TRIPPING_CODES: ReadonlySet<ProbeErrorCode> = new Set<ProbeErrorCode>([
  "timeout",
  "network",
  "rate_limited",
  "provider_unavailable",
]);

/** Breaker that never opens. Used when the caller supplies its own outage policy. */
export class NullCircuitBreaker implements CircuitBreaker {
  async check(): Promise<CircuitDecision> {
    return {
      status: "closed",
      consecutiveFailures: 0,
      retryAfterMs: null,
      detail: "circuit breaking disabled",
    };
  }
  async onSuccess(): Promise<void> {
    /* intentionally empty */
  }
  async onFailure(): Promise<void> {
    /* intentionally empty */
  }
}

/* -------------------------------------------------------------------------- */
/* Invariants                                                                  */
/* -------------------------------------------------------------------------- */

export class ProbeInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProbeInvariantError";
  }
}

/**
 * Enforced on every result an adapter returns. The type system already encodes most of
 * this, but adapters build results from network data and a cast or a spread can defeat
 * `NonEmpty<Evidence>` at runtime.
 */
export function assertResultInvariants(probeId: ProbeId, result: ProbeResult): void {
  switch (result.status) {
    case "hit": {
      if (result.evidence.length === 0) {
        throw new ProbeInvariantError(`${probeId}: hit with empty evidence`);
      }
      result.evidence.forEach((item, index) => {
        if (typeof item.sourceUrl !== "string" || item.sourceUrl.trim() === "") {
          throw new ProbeInvariantError(
            `${probeId}: evidence[${index}] has no sourceUrl — a human must be able to open it`,
          );
        }
        if (typeof item.observedAt !== "string" || item.observedAt.trim() === "") {
          throw new ProbeInvariantError(`${probeId}: evidence[${index}] has no observedAt`);
        }
        if (typeof item.kind !== "string" || item.kind.trim() === "") {
          throw new ProbeInvariantError(`${probeId}: evidence[${index}] has no kind`);
        }
      });
      return;
    }
    case "miss": {
      if (result.evidence.length !== 0) {
        throw new ProbeInvariantError(`${probeId}: miss carrying evidence`);
      }
      if (result.coverage.complete !== true) {
        throw new ProbeInvariantError(
          `${probeId}: miss on incomplete coverage — a truncated or paged result cannot establish absence`,
        );
      }
      return;
    }
    case "error": {
      if (result.evidence.length !== 0) {
        throw new ProbeInvariantError(`${probeId}: error carrying evidence`);
      }
      return;
    }
    case "unsupported":
      return;
  }
}

/* -------------------------------------------------------------------------- */
/* Runner                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Optional lifecycle hook. `Probe` is frozen, so this is a structural extension the
 * runner looks for rather than a change to the contract.
 *
 * It exists for exactly one reason: `cacheMaterial()` is synchronous, but
 * `commoncrawl-referral`'s cache material contains the newest Common Crawl index id,
 * which is only knowable after fetching `collinfo.json`. `prepare()` runs before the
 * cache key is computed so the key is built from the index we are actually about to
 * query.
 */
export interface PreparableProbe extends Probe {
  prepare?(context: ProbeContext): Promise<void>;
}

export type CacheStatus = "hit" | "stored" | "not_stored" | "bypassed";

export interface ProbeRunOutcome {
  readonly probeId: ProbeId;
  readonly result: ProbeResult;
  readonly attempts: number;
  readonly cacheKey: string | null;
  readonly cacheStatus: CacheStatus;
  /**
   * Present when the provider told us to come back later. The caller persists this on
   * the probe cell and reschedules — the runner never sleeps through it, because a
   * 15-minute `Retry-After` inside a request handler is an outage of our own making.
   */
  readonly retryAfterMs: number | null;
  readonly circuit: CircuitStatus;
  readonly durationMs: number;
}

export interface RunProbeOptions {
  readonly workspaceId: string;
  readonly auditId: string;
  readonly cache?: ProbeCache;
  readonly breaker?: CircuitBreaker;
  readonly credential?: ProbeContext["credential"];
  readonly log?: ProbeContext["log"];
  readonly signal?: AbortSignal;
  /** Per-response byte cap handed to the hardened fetcher. */
  readonly maxResponseBytes?: number;
  /** Skip reads (writes still happen) — used by "re-run this probe" in the UI. */
  readonly bypassCache?: boolean;
  /** Injection seams for deterministic tests. */
  readonly now?: () => number;
  readonly random?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly fetchImpl?: ProbeContext["fetch"];
}

const noopLog: ProbeContext["log"] = () => {};
const noCredential: ProbeContext["credential"] = async () => null;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("aborted while backing off", "AbortError"));
    };
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        reject(new DOMException("aborted while backing off", "AbortError"));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * Full jitter (AWS "Exponential Backoff and Jitter"): sleep a uniform random amount in
 * `[0, cap]` rather than `cap` itself. Equal-jitter and no-jitter both leave a retry
 * convoy in place, which is the failure mode backoff is supposed to remove.
 */
export function fullJitterDelayMs(
  attempt: number,
  base: number,
  max: number,
  random: () => number = Math.random,
): number {
  const exponential = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * exponential);
}

function isRetryable(error: ProbeError): boolean {
  if (!error.retryable) return false;
  return TRIPPING_CODES.has(error.code);
}

function ttlFor(result: ProbeResult, policy: CachePolicy): number | null {
  switch (result.status) {
    case "hit":
      return policy.hitTtlMs;
    case "miss":
      return policy.missTtlMs;
    case "error":
      // Never stored under the miss TTL: a transient error cached as "we looked and
      // found nothing" is the exact lie this codebase is built to avoid.
      return result.error.retryable ? policy.transientErrorTtlMs : null;
    case "unsupported":
      return null;
  }
}

export async function runProbe(
  probe: PreparableProbe,
  subject: ProbeSubject,
  options: RunProbeOptions,
): Promise<ProbeRunOutcome> {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? defaultSleep;
  const cache = options.cache ?? new NullProbeCache();
  const breaker = options.breaker ?? new NullCircuitBreaker();
  const log = options.log ?? noopLog;
  const credential = options.credential ?? noCredential;
  const startedAt = now();

  const source = {
    provider: probe.id,
    observedAt: new Date(startedAt).toISOString(),
  };

  if (!probe.supports(subject)) {
    return {
      probeId: probe.id,
      result: unsupported(
        `${probe.displayName} does not support this subject`,
        source,
      ),
      attempts: 0,
      cacheKey: null,
      cacheStatus: "not_stored",
      retryAfterMs: null,
      circuit: "closed",
      durationMs: now() - startedAt,
    };
  }

  const credentialRecord = await credential(probe.id);
  const circuitKey: CircuitKey = {
    probeId: probe.id,
    credentialFingerprint: credentialRecord?.fingerprint ?? "anonymous",
  };

  const circuit = await breaker.check(circuitKey);
  if (circuit.status === "open") {
    const error: ProbeError = {
      code: "circuit_open",
      retryable: true,
      message: circuit.detail,
      ...(circuit.retryAfterMs !== null ? { retryAfterMs: circuit.retryAfterMs } : {}),
    };
    return {
      probeId: probe.id,
      result: failed({ error, source, coverage: { notes: [circuit.detail] } }),
      attempts: 0,
      cacheKey: null,
      cacheStatus: "not_stored",
      retryAfterMs: circuit.retryAfterMs,
      circuit: circuit.status,
      durationMs: now() - startedAt,
    };
  }

  const maxAttempts = Math.max(1, Math.min(MAX_ATTEMPTS, probe.retry.maxAttempts));

  const buildContext = (attempt: number): ProbeContext => {
    const attemptDeadline = now() + probe.timeoutMs;
    const timeoutSignal = AbortSignal.timeout(probe.timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;
    return {
      workspaceId: options.workspaceId,
      auditId: options.auditId,
      attempt,
      deadlineAtMs: attemptDeadline,
      signal,
      fetch:
        options.fetchImpl ??
        createFetcher({
          timeoutMs: probe.timeoutMs,
          maxBytes: options.maxResponseBytes,
          signal,
        }),
      credential,
      log,
    };
  };

  // `prepare()` runs before the key is computed — see `PreparableProbe`.
  if (typeof probe.prepare === "function") {
    try {
      await probe.prepare(buildContext(1));
    } catch (error) {
      const probeError = classifyThrown(error);
      log("warn", `${probe.id}: prepare() failed`, { message: probeError.message });
      // Non-fatal: adapters must fall back to a documented default so the run proceeds.
    }
  }

  let cacheKey: string | null = null;
  try {
    cacheKey = computeCacheKey({
      probeId: probe.id,
      probeVersion: probe.version,
      subject,
      cacheMaterial: probe.cacheMaterial(subject),
      scope: probe.cache.scope,
      workspaceId: options.workspaceId,
      credentialFingerprint: credentialRecord?.fingerprint ?? null,
    });
  } catch (error) {
    log("warn", `${probe.id}: cacheMaterial() threw; running uncached`, {
      message: classifyThrown(error).message,
    });
  }

  if (cacheKey !== null && !options.bypassCache) {
    const cached = await cache.get(cacheKey);
    if (cached && cached.probeVersion === probe.version) {
      return {
        probeId: probe.id,
        result: cached.result,
        attempts: 0,
        cacheKey,
        cacheStatus: "hit",
        retryAfterMs: null,
        circuit: circuit.status,
        durationMs: now() - startedAt,
      };
    }
  }

  let attempts = 0;
  let lastResult: ProbeResult | null = null;
  let retryAfterMs: number | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    const context = buildContext(attempt);

    let result: ProbeResult;
    try {
      result = await probe.run(subject, context);
      assertResultInvariants(probe.id, result);
    } catch (error) {
      const probeError =
        error instanceof ProbeInvariantError
          ? {
              code: "invalid_response" as const,
              retryable: false,
              message: error.message,
            }
          : classifyThrown(error);
      result = failed({
        error: probeError,
        source: { ...source, observedAt: new Date(now()).toISOString() },
        coverage: { notes: [`attempt ${attempt} threw: ${probeError.message}`] },
      });
    }

    lastResult = result;

    if (result.status !== "error") {
      await breaker.onSuccess(circuitKey);
      break;
    }

    await breaker.onFailure(circuitKey, result.error);
    retryAfterMs = result.error.retryAfterMs ?? null;

    if (!isRetryable(result.error) || attempt === maxAttempts) break;

    const backoff = fullJitterDelayMs(
      attempt,
      probe.retry.baseDelayMs,
      probe.retry.maxDelayMs,
      random,
    );

    // A `Retry-After` longer than our own backoff ceiling is a scheduling instruction,
    // not a pause. We surface it and stop; the job queue re-leases the cell later.
    if (retryAfterMs !== null && retryAfterMs > probe.retry.maxDelayMs) {
      log("info", `${probe.id}: honouring long Retry-After by deferring`, {
        retryAfterMs,
      });
      break;
    }

    const waitMs = Math.max(backoff, retryAfterMs ?? 0);
    try {
      await sleep(waitMs, options.signal);
    } catch {
      break;
    }
  }

  const result =
    lastResult ??
    failed({
      error: {
        code: "invalid_response",
        retryable: false,
        message: "probe produced no result",
      },
      source,
    });

  let cacheStatus: CacheStatus = options.bypassCache ? "bypassed" : "not_stored";
  if (cacheKey !== null) {
    const ttl = ttlFor(result, probe.cache);
    if (ttl !== null && ttl > 0) {
      const storedAtMs = now();
      await cache.set({
        key: cacheKey,
        probeId: probe.id,
        probeVersion: probe.version,
        scope: probe.cache.scope,
        result,
        storedAtMs,
        expiresAtMs: storedAtMs + ttl,
      });
      cacheStatus = "stored";
    }
  }

  return {
    probeId: probe.id,
    result,
    attempts,
    cacheKey,
    cacheStatus,
    retryAfterMs:
      result.status === "error" ? (result.error.retryAfterMs ?? retryAfterMs) : null,
    circuit: circuit.status,
    durationMs: now() - startedAt,
  };
}
