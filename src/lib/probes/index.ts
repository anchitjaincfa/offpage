/**
 * Probe registry — the one mapping from `ProbeId` to a running adapter.
 *
 * `PROBE_SET_V1` in `src/contracts/probes.ts` is the frozen list of *what exists*; this
 * file is the list of *what runs*. They are checked against each other at module load,
 * because the probe set has forked once already (the red-team review found the UI and
 * the schema disagreeing about it within hours of the first commit) and a fork here
 * would silently drop a probe from every audit while the UI kept promising it.
 */

import { PROBE_SET_V1, type ProbeId } from "@/contracts/probes";
import { env } from "@/lib/env";
import { sha256Hex, type PreparableProbe } from "@/lib/probes/runner";
import type { ProbeContext } from "@/lib/probes/types";

import { commonCrawlReferralProbe } from "@/lib/probes/adapters/commoncrawl-referral";
import { wikipediaExturlusageProbe } from "@/lib/probes/adapters/wikipedia-exturlusage";
import { hackerNewsProbe } from "@/lib/probes/adapters/hn-algolia";
import { gitHubIssuesProbe } from "@/lib/probes/adapters/github-issues";
import { waybackProbe } from "@/lib/probes/adapters/wayback-firstseen";
import { bingWebmasterProbe } from "@/lib/probes/adapters/bing-wmt";

/** Exhaustive by type: adding a `ProbeId` without an adapter fails to compile. */
export const PROBE_ADAPTERS: Readonly<Record<ProbeId, PreparableProbe>> = {
  "commoncrawl-referral": commonCrawlReferralProbe,
  "wikipedia-exturlusage": wikipediaExturlusageProbe,
  "hn-algolia": hackerNewsProbe,
  "github-issues": gitHubIssuesProbe,
  "wayback-firstseen": waybackProbe,
  "bing-wmt": bingWebmasterProbe,
};

// Runtime cross-check. The type above catches a missing key; this catches an adapter
// that reports an id, verdict-bearing flag or confidence tier other than the frozen
// descriptor's — the drift that a `Record` key cannot see.
for (const descriptor of PROBE_SET_V1) {
  const adapter = PROBE_ADAPTERS[descriptor.id];
  if (adapter.id !== descriptor.id) {
    throw new Error(
      `Probe registry drift: ${descriptor.id} is registered under an adapter reporting id "${adapter.id}"`,
    );
  }
  if (adapter.verdictBearing !== descriptor.verdictBearing) {
    throw new Error(
      `Probe registry drift: ${descriptor.id} verdictBearing ${String(adapter.verdictBearing)} != PROBE_SET_V1 ${String(descriptor.verdictBearing)}`,
    );
  }
  if (adapter.confidenceTier !== descriptor.confidenceTier) {
    throw new Error(
      `Probe registry drift: ${descriptor.id} confidenceTier "${adapter.confidenceTier}" != PROBE_SET_V1 "${descriptor.confidenceTier}"`,
    );
  }
}

export function getProbeAdapter(id: ProbeId): PreparableProbe {
  return PROBE_ADAPTERS[id];
}

/* -------------------------------------------------------------------------- */
/* Credentials                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Secrets available in this deployment, by probe.
 *
 * Only `bing-wmt` has an env key today. `github-issues` accepts an optional PAT to lift
 * search from 10 to 30 req/min, but no such key exists in `src/lib/env.ts` and env.ts is
 * the frozen environment contract — inventing `GITHUB_TOKEN` here would put a variable
 * in the code that is in no `.env.example` and no deployment. The adapter already
 * handles a credential arriving, so wiring one up later is a one-line change here.
 */
function secretFor(provider: ProbeId): string | null {
  switch (provider) {
    case "bing-wmt":
      return env.BING_WEBMASTER_API_KEY ?? null;
    case "commoncrawl-referral":
    case "wikipedia-exturlusage":
    case "hn-algolia":
    case "github-issues":
    case "wayback-firstseen":
      return null;
  }
}

/**
 * A short digest, never the secret. It participates in the workspace cache key and in
 * the circuit-breaker key, so rotating a key correctly invalidates both — and nothing
 * that gets logged or persisted can be turned back into the credential.
 */
export function credentialFingerprint(secret: string): string {
  return sha256Hex(secret).slice(0, 16);
}

export function createEnvCredentialResolver(): ProbeContext["credential"] {
  return async (provider) => {
    const secret = secretFor(provider);
    if (secret === null) return null;
    return { secret, fingerprint: credentialFingerprint(secret) };
  };
}

/** Is the credential this probe requires actually present? */
export function hasCredentialFor(id: ProbeId): boolean {
  return secretFor(id) !== null;
}

/* -------------------------------------------------------------------------- */
/* Enabled set                                                                 */
/* -------------------------------------------------------------------------- */

export interface EnabledProbeOptions {
  /** Include probes that only add context and cannot move a verdict. Default true. */
  readonly includeContextual?: boolean;
  /** Explicit deny list, e.g. from a workspace setting. */
  readonly exclude?: readonly ProbeId[];
}

/**
 * The probes that will actually run, in `PROBE_SET_V1` order.
 *
 * A credentialed probe with no credential is **omitted**, not run-and-failed. Running
 * it would produce an `error`, which pushes the audit to INCOMPLETE and tells the
 * customer something went wrong when nothing did — they simply have not connected Bing.
 */
export function getEnabledProbes(
  options: EnabledProbeOptions = {},
): readonly PreparableProbe[] {
  const includeContextual = options.includeContextual ?? true;
  const excluded = new Set<ProbeId>(options.exclude ?? []);

  return PROBE_SET_V1.filter((descriptor) => {
    if (excluded.has(descriptor.id)) return false;
    if (!includeContextual && !descriptor.verdictBearing) return false;
    if (descriptor.requiresCredential && !hasCredentialFor(descriptor.id)) return false;
    return true;
  }).map((descriptor) => PROBE_ADAPTERS[descriptor.id]);
}

/** Ops-console view of why each probe is or is not going to run. */
export function describeProbeAvailability(): readonly {
  readonly id: ProbeId;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly reason: string;
}[] {
  return PROBE_SET_V1.map((descriptor) => {
    const missingCredential =
      descriptor.requiresCredential && !hasCredentialFor(descriptor.id);
    return {
      id: descriptor.id,
      displayName: descriptor.displayName,
      enabled: !missingCredential,
      reason: missingCredential
        ? "requires a credential that is not configured for this deployment"
        : descriptor.verdictBearing
          ? "enabled — verdict-bearing"
          : "enabled — contextual only, never moves a verdict",
    };
  });
}

// Re-exported so a worker imports one module: `@/lib/probes`.
// `ProbeId` / `PROBE_IDS` come from `types.ts`; it is the same union as the contract's,
// which the registry check above proves stays true.
export * from "@/lib/probes/types";
export {
  assertResultInvariants,
  canonicalJson,
  circuitKeyString,
  classifyHttpStatus,
  classifyThrown,
  computeCacheKey,
  fullJitterDelayMs,
  InMemoryCircuitBreaker,
  InMemoryProbeCache,
  MAX_ATTEMPTS,
  NullCircuitBreaker,
  NullProbeCache,
  ProbeFailure,
  ProbeInvariantError,
  runProbe,
  sha256Hex,
} from "@/lib/probes/runner";
export type {
  CacheKeyInput,
  CacheStatus,
  CircuitBreaker,
  CircuitDecision,
  CircuitKey,
  CircuitStatus,
  PreparableProbe,
  ProbeCache,
  ProbeCacheEntry,
  ProbeRunOutcome,
  RunProbeOptions,
} from "@/lib/probes/runner";
