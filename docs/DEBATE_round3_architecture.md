# Codex debate — Round 3: architecture, data model, correctness

## Design verdict

> "Use a durable Postgres queue with small, idempotent jobs. Cron and audit-creation requests merely
> wake workers. SSE or polling reports persisted progress; **it must never perform the audit.**"

| Design | Verdict | Failure mode |
|---|---|---|
| One function + SSE | **Wrong** | Duration ceiling, client disconnect, deploy termination, no durable resume |
| Postgres queue + cron | **Correct** | Durable, retryable, concurrency-safe, independent of browser lifetime |
| Browser calls `/step` | **Wrong as authority** | Tab closure, throttling, duplicate tabs, replays |
| Queue + browser wake-up | **Useful hybrid** | `/step` asks server to drain; server still claims durable jobs |

Also caught and fixed: PLAN_v1 said Neon in the stack while the constraint is Supabase.
→ **Supabase transaction pooler at runtime, direct connection for migrations.**

## State machines (adopted verbatim)

```
QUEUED → CRAWLING → PROBING → SCORING → SUCCEEDED | SUCCEEDED_WITH_WARNINGS
any non-terminal → CANCEL_REQUESTED → CANCELLED
crawl-wide invariant failure → FAILED
```
- A single probe failure yields `SUCCEEDED_WITH_WARNINGS`, never `FAILED`.
- Terminal audits are **immutable**; a rerun creates a new audit with `parent_audit_id`.
- `CRAWLING → PROBING` atomically snapshots `audit_posts`.
- `PROBING → SCORING` only once every applicable cell is terminal.

```
READY → RUNNING → SUCCEEDED
          ├→ RETRY_WAIT → RUNNING
          ├→ DEAD
          └→ CANCELLED
RUNNING with expired lease → RETRY_WAIT
```
Claim with `FOR UPDATE SKIP LOCKED`; increment attempt at claim time; issue a random **lease token**
and require it when committing completion. Persist long backoffs as `RETRY_WAIT` — **never sleep**
through a `Retry-After`.

## Data model — what the flat table list was missing

> "It conflates current state with history, has no URL aliases or content versions, and does not
> separate probe cells, attempts, immutable results, and caches."

Adopted structure: `workspaces, users, memberships, sessions, sites, posts, post_url_aliases,
post_versions, crawl_runs, crawl_frontier, crawl_post_observations, audits, audit_posts,
audit_probe_cells, probe_results, probe_attempts, jobs, probe_public_cache, probe_workspace_cache,
audit_post_verdicts, audit_scores, catalog_opportunities, workspace_opportunities,
opportunity_contacts, matches, campaigns, campaign_items, pitches, outbox_messages, pitch_events,
placements, placement_verifications, reports, public_report_shares, usage_ledger, audit_events`.

Key rules adopted:
- Every tenant table carries `workspace_id` + `UNIQUE (workspace_id, id)`; **every tenant FK is composite** so a child can never point across tenants.
- **Never index full URL text** — a pathological URL exceeds the B-tree limit. Store `url_sha256 bytea` unique, keep the text, verify equality after conflict.
- **Post versions are separate from crawl observations** so an unchanged page recrawled 50× stores content once.
- **Two cache tables, not one nullable-tenant table** — private Bing results must never enter a public cache.
- Idempotency-key conflict with a different `payload_sha256` → **409**, never silent reuse.
- Soft-delete workspaces/sites/campaigns/reports; **never release unique slugs after deletion**.
- Evidence, billing, send events and audit logs are **append-only**.

## Probe engine contract (adopted)

`ProbeResult` is a discriminated union of `hit | miss | error | unsupported` where:
- `hit` **requires** non-empty evidence (`NonEmpty<Evidence>`)
- `miss` **requires** `coverage.complete: true` — you may not report a miss on partial pagination
- a thrown exception becomes `error`, **never** `miss`

Confidence is split into two independent numbers, which was the sharpest correction:
- `confidence.evidence` — probability a returned positive is genuinely relevant
- `confidence.coverage` — completeness **of this query, not of the entire internet**

`ProbeContext.fetch` is the only network path — it enforces UA, redirect validation, SSRF checks,
byte limits and the abort signal. Credentials are returned with a non-secret `fingerprint` that
participates in private cache keys.

Runner: max 3 attempts; retry network/timeout/408/425/429/5xx; never retry schema errors, ordinary
4xx, or bad credentials; full-jitter exponential backoff. **Circuit state lives in Postgres, not
process memory**, scoped by provider *and* credential fingerprint — "one bad Bing key must not
disable every workspace."

Cache key = `SHA-256(canonical-json({probeId, probeVersion, normalizedSubject, cacheMaterial, scope}))`
and **must include the Common Crawl index ID**, or a new CC index reuses an old miss.

Confidence weighting lives in a pure versioned scoring policy, never in adapters. Every audit stores
`scoring_policy_version`.

## Top correctness traps (all adopted as defenses)

1. **URL over-normalization** — lowercase/punycode the *host only*; preserve path case, trailing slash, repeated params. Record redirects and canonical tags as aliases.
2. **Bad same-domain logic** — `foo.example.co.uk` breaks last-two-labels. Use `tldts` registrable domains.
3. **Date/timezone drift** — store raw value, source, precision, timezone. A date without an offset is not UTC. **Never treat sitemap `lastmod` as publication time.**
4. **Robots semantics** — `robots-parser`, most-specific UA group, longest matching rule, 404 = allow, 5xx = temporarily unavailable. Never silently crawl after a robots timeout.
5. **Nested/gzipped sitemaps** — handle indexes, `.xml.gz`, `Content-Encoding`, gzip magic bytes; cap decompressed bytes, depth, count; track visited URLs to stop cycles.
6. **Redirects / SSRF / oversized bodies** — validate *every* hop, block loopback/private/link-local/metadata/non-public IPv6, cap redirects and both compressed and decompressed bytes.
7. **Regex HTML extraction** — parse structurally; decode entities before comparing; handle JSON-LD arrays and `@graph`; validate canonical against the final fetched origin.
8. **Pagination** — cursors are opaque; **Common Crawl CDX is NDJSON, not a JSON array**; a 200 with unexpected schema is `error`, not empty.
9. **At-least-once races** — every fetch/probe/score/send/verify needs a DB uniqueness key; completion updates must carry the lease token.
10. **False negatives** — distinguish miss / unsupported / rate-limited / parse error / auth error / outage. Verify matches against the **exact normalized URL**, not substrings. Exclude self-referrals by registrable domain. **Never cache a transient error as a miss.**

## Security

Isolation boundary is `workspace_id`, enforced twice: application membership check **and** Postgres
RLS via `current_setting('app.workspace_id')` set **transaction-locally** (session-level `SET` is
wrong with a transaction pooler). Migration owner and request role must be separate; request role
must not own tables or hold `BYPASSRLS`.

Leak points called out: `findById(auditId)` without workspace, workers trusting
`payload.workspaceId`, private cache rows in the shared cache, `use cache` keys missing workspace,
public reports looked up by report ID rather than **token digest**, exports loading unscoped rows.

Sessions: 256-bit opaque token, DB stores **SHA-256 only**, `HttpOnly; Secure; SameSite=Lax`,
absolute expiry + rotation, revoke on password change, Origin/CSRF validation on mutations.

## Parsing stack (adopted)

`htmlparser2` (streaming, tolerant) · `entities` · `saxes` (sitemap/RSS) · `robots-parser` ·
`tldts` · built-in `node:zlib`. **Regex is acceptable only for byte sniffing, never for extraction.**

## Caching per route

Static: `/`, `/pricing`, `/methodology`, legal. `force-dynamic` + `no-store`: all of `/app/**`,
running audits, private reports, admin, API/jobs/cron/webhooks, exports. Public share route:
dynamic token validation, cache the immutable payload by report version 60–300 s, purge on revoke.
**Next 16 Cache Components stay disabled initially** — they change route-segment caching semantics.

## Five things most likely to break the first Vercel build

1. Incomplete dependency/lock state — one lockfile, `packageManager` set, every import declared.
2. **Tailwind v3 config with v4** — must be `@import "tailwindcss"` + `@tailwindcss/postcss`.
3. **Next 16 async request APIs** — `params`, `searchParams`, `cookies()`, `headers()` are all awaited; use `proxy.ts`, not a copied `middleware.ts`.
4. Node-only code crossing a client boundary — mark DB/auth modules `server-only`; prefer built-in `crypto.scrypt` over native `argon2`.
5. Drizzle/Supabase misconfiguration — `pgSchema("offpage")`, `prepare: false` for the pooler, pooled URL at runtime + direct URL for migrations, **never run `drizzle-kit push` inside `next build`**, and no private page prerendering against the DB at build time.
