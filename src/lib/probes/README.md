# Probe engine

A **probe** asks one external source one question about one post: *did anybody out there
reference this URL?* The engine's job is to make the answer trustworthy enough to show a
paying customer, which mostly means refusing to let three different situations collapse
into one.

```
src/lib/net/safe-fetch.ts        the only network path in the app
src/lib/net/robots.ts            robots.txt fetch/parse/cache (crawler-facing)
src/lib/probes/types.ts          FROZEN contract — Probe, ProbeResult, ProbeContext
src/lib/probes/runner.ts         execution, retries, cache keys, circuit breaker
src/lib/probes/adapters/*.ts     one file per probe in PROBE_SET_V1
src/lib/probes/index.ts          ProbeId → adapter registry + getEnabledProbes()
```

`src/contracts/probes.ts` (`PROBE_SET_V1`) is the frozen list of which probes exist.
`src/lib/probes/index.ts` is the list of which ones run. They are cross-checked at module
load; a mismatch throws rather than silently dropping a probe the UI still advertises.

---

## The invariants

These are not style preferences. Each one is a claim we would otherwise make to a
customer without evidence.

1. **A `hit` must carry non-empty evidence, and every `Evidence` must have a
   `sourceUrl` a human can open.** If nobody can click through and see the thing, we
   have not found the thing.

2. **A `miss` requires `coverage.complete === true`.** A truncated response, an
   unread page, an open cursor — none of those establish absence. If you cannot
   exhaust the result set, return `failed({ code: "provider_unavailable", … })` with
   the coverage attached. `NO_EVIDENCE_FOUND` is only reachable when every
   verdict-bearing probe completed *and* came back empty; an honest `error` degrades
   the audit to `INCOMPLETE`, which is the correct answer.

3. **A throw becomes `error`, never `miss`.** The runner catches everything an adapter
   can raise and classifies it. `throw new ProbeFailure({ code, retryable, message })`
   when you know what went wrong; anything else that escapes is recorded as
   `invalid_response` and is *not* retried, because retrying a bug just spends the
   latency budget three times.

4. **Never cache a transient error as a miss.** `CachePolicy.transientErrorTtlMs`
   exists for exactly this; the runner refuses to store a non-retryable error at all.

5. **Match the exact normalized document, never a substring.** `sameDocument()` in
   `adapters/_shared.ts` is the only comparator. `String.includes` reports `/blog/post`
   as found because someone linked `/blog/post-mortem`.

6. **Exclude self-referrals by registrable domain (`tldts`), never by string
   matching.** Last-two-labels reads `foo.example.co.uk` as `co.uk` and quietly breaks
   every UK, Australian and Japanese site.

7. **Use only `context.fetch`.** Global `fetch` bypasses SSRF validation, the redirect
   cap, the byte cap, the timeout and the User-Agent. There is one door.

8. **Populate `source.queryUrl` and `confidence.basis`.** The query URL is rendered as
   the evidence receipt, and `basis` has to explain the confidence number in prose a
   customer can argue with. A number with no basis is a number we made up. If the
   query URL contains a secret (Bing puts the API key in the query string), publish a
   redacted form.

---

## Adding a probe

1. Add the id and descriptor to `PROBE_SET_V1` in `src/contracts/probes.ts`. Decide
   two things there and mean them:
   - `verdictBearing` — can this move a verdict? Wayback cannot: knowing when a page
     was archived says nothing about who linked to it, so it is context only and never
     enters the receipt denominator.
   - `confidenceTier` — only `high` probes can produce `OBSERVED`; `low` caps at `WEAK`.

2. Create `src/lib/probes/adapters/<id>.ts` exporting a `PreparableProbe`. Read the
   descriptor with `getProbe("<id>")` and take `displayName`, `description`,
   `verdictBearing` and `confidenceTier` from it — do not retype them, that is how the
   set forks.

3. Implement:
   - `supports(subject)` — cheap, synchronous. Return false when the probe cannot
     apply (no credential configured, wrong subject kind). A probe that cannot run is
     `unsupported`, not an error: nothing failed.
   - `cacheMaterial(subject)` — every stable, **secret-free** input beyond the
     normalized subject. See the cache-key section below; getting this wrong is how a
     stale answer outlives the data it came from.
   - `run(subject, context)` — the query. Build results with `hit()` / `miss()` /
     `failed()` / `unsupported()` from `types.ts` so the invariants hold by
     construction.
   - `prepare(context)` — optional, rare. See below.

4. Register it in `src/lib/probes/index.ts`. The `Record<ProbeId, PreparableProbe>`
   makes a missing adapter a compile error; the load-time loop catches an adapter whose
   flags disagree with the descriptor.

5. If it needs a credential, add the env key to `src/lib/env.ts` and a case to
   `secretFor()`. Set `cache: WORKSPACE_CACHE` so the result never enters the shared
   pool, and let the fingerprint (not the secret) into the cache and circuit keys.

Useful helpers live in `adapters/_shared.ts`: `readJson`, `parseNdjson`, `ensureOk`,
`sameDocument`, `registrableDomainOf`, `mentionsUrlLiterally`, `attributes`,
`toNonEmpty`, `clampEvidence`, `cdxTimestampToIso`.

---

## Cache keys

```
SHA-256( canonicalJson({ probeId, probeVersion, normalizedSubject, cacheMaterial, scope, tenant }) )
```

- `probeVersion` — bump it whenever query semantics change. That is the only way to
  invalidate every stale answer an adapter ever produced.
- `cacheMaterial` — **must contain the provider's index generation** where one exists.
  `commoncrawl-referral` puts the CC index id in the key; without it, the day Common
  Crawl publishes a new index every post reuses the previous index's miss and we report
  "no evidence found" from data that predates the evidence.
- `tenant` — null for `scope: "public"`, and `{workspaceId, credentialFingerprint}` for
  `scope: "workspace"`, so a result bought with one customer's key can never be served
  to another.
- `canonicalJson` sorts object keys. Plain `JSON.stringify` emits insertion order, so
  two identical queries built by different code paths would hash differently.

`ProbeCache` is `get`/`set` and pluggable. `InMemoryProbeCache` is the default and is
worth almost nothing on Vercel — functions do not share memory — so treat it as a
request-local optimisation until the Postgres-backed implementation lands.

### `prepare()`

`cacheMaterial()` is synchronous, but Common Crawl's newest index id is only knowable
after fetching `collinfo.json`. `PreparableProbe.prepare()` runs *before* the cache key
is computed so the key describes the index we are about to query. It is a structural
extension the runner looks for — `Probe` in `types.ts` is frozen and unchanged. Use it
only for resolving query parameters that belong in the cache key; a failure inside
`prepare()` is logged and non-fatal, so the adapter must have a documented fallback.

---

## Retries

- **At most 3 attempts** (`MAX_ATTEMPTS`), and a probe's own `retry.maxAttempts` can
  only lower that.
- Retry on `timeout`, `network`, `rate_limited`, `provider_unavailable` — which
  `classifyHttpStatus()` maps from 408, 425, 429, 5xx, and from a 403 carrying
  rate-limit headers (GitHub's secondary limit is a 403).
- **Never** retry schema errors, ordinary 4xx, or bad credentials. `invalid_response`
  and `unauthorized` are answers, not weather.
- Backoff is **full jitter**: `random() × min(maxDelay, base × 2^(attempt−1))`.
  Equal-jitter and fixed backoff both leave the retry convoy in place.
- A `Retry-After` longer than `retry.maxDelayMs` is **returned** as
  `ProbeRunOutcome.retryAfterMs`, never slept through. The caller persists it on the
  probe cell and the queue re-leases the job later; blocking a request handler for a
  15-minute `Retry-After` is an outage of our own making.

## Circuit breaker

Keyed by `probeId` + credential fingerprint, so one customer's revoked Bing key trips
only that customer's Bing circuit while a genuine HN outage trips every workspace at
once. Only provider-side failures count toward the threshold — an adapter bug must not
open the circuit forever.

`InMemoryCircuitBreaker` is a local-dev stand-in. **The durable implementation belongs
in Postgres**: serverless functions do not share memory, so on Vercel every concurrent
invocation gets a fresh, always-closed breaker and a struggling provider still takes N×
the traffic. A `probe_circuit_state` row keyed by `(probe_id, credential_fingerprint)`,
updated with `INSERT … ON CONFLICT DO UPDATE`, is what makes the failure count and the
open-until timestamp shared across workers and regions.

---

## Networking

`safeFetch` is the only outbound path. HTTP(S) only, ports 80/443 only, the resolved IP
set validated before **every** redirect hop (loopback, RFC1918, link-local, CGNAT,
cloud metadata, non-public IPv6 and IPv4-mapped forms all refused), at most 3 redirects
handled manually, one 8 s deadline for the whole chain, and both the declared
compressed length and the streamed decompressed length capped at 2 MB with the read
aborted on excess. Expected conditions are values in `SafeFetchResult`, not exceptions.

Its one honest gap is documented in the module header: we validate at DNS-lookup time
and then hand the hostname to `fetch`, which resolves again. A hostile nameserver can
answer differently on that second lookup. Closing it fully requires an address-pinned
`undici` dispatcher, which is outside this build's dependency list.

`robots.ts` returns three states, never two: `allowed`, `denied`, and **`unavailable`**.
A 404 means no rules were published and crawling is allowed. A 5xx or a timeout means we
never learned the rules, and the caller must not crawl. Probe adapters deliberately do
not pass a robots gate — robots.txt governs crawlers, and these are documented public
APIs (`api.github.com` disallows `/` to crawlers while publishing that API for
programmatic clients) — which is why the gate is an explicit parameter rather than a
silent default. The site crawler must always pass one.
