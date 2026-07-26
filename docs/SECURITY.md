# Offpage — security posture

Written to be honest about what is enforced and what is merely intended. Where this build
deviates from the correct design, the deviation is stated rather than papered over.

## Tenancy: repository-layer, not RLS — and why that is a real limitation

The isolation boundary is `workspace_id`. The **correct** design, specified in
`docs/DEBATE_round3_architecture.md`, enforces it twice: an application membership check *and*
Postgres row-level security with a transaction-local `set_config('app.workspace_id', …, true)`
and a request role that does not own tables and lacks `BYPASSRLS`.

**This build enforces it once**, at the repository layer. That is sound only because the
deployment is physically single-workspace. The conditions that make it acceptable:

- Exactly one workspace exists per database.
- The server chooses `DEMO_WORKSPACE_ID` (`src/lib/env.ts`). It is **never** read from a request,
  URL, cookie, header, or job payload.
- Raw database access is `server-only` and reached through repositories that require an opaque
  `WorkspaceScope` rather than a bare UUID string.
- Workers derive the workspace from the row they claimed, never from the job payload.
- Public reports resolve by **token digest**, never by report id.

**If a second workspace is ever created in the same database, implement RLS before doing so.**
The DDL is structured for it: every tenant table already carries `workspace_id` with a
`UNIQUE (workspace_id, id)`, and every tenant-to-tenant foreign key is composite, so a child row
cannot reference a parent in another workspace. Verified in the live database: 38 tables,
53 foreign keys, 38 primary keys.

One gap found during review and fixed: `matches` was missing `UNIQUE (workspace_id, id)`, which
silently downgraded `pitches.match_id` to a plain foreign key — a pitch could have referenced a
match belonging to another workspace.

## Outbound requests (SSRF)

All outbound HTTP goes through `src/lib/net/safe-fetch.ts`. Nothing else may call global `fetch`.

- HTTP(S) only; ports 80/443 only.
- The resolved IP is validated **on every redirect hop**, not just the first: loopback, private
  (10/8, 172.16/12, 192.168/16), link-local (169.254/16), CGNAT (100.64/10), cloud metadata, and
  non-public IPv6 (`::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped/compat, NAT64, 6to4, Teredo).
- Redirects capped at 3; one deadline covers the whole chain.
- Both compressed and decompressed body size are capped (2 MB default). The body is read
  incrementally and the reader is cancelled when exceeded — never buffered unbounded.

**Known residual risk:** DNS rebinding. We validate at lookup time, which is a TOCTOU window
against an attacker controlling a low-TTL record. Fully closing it requires an address-pinned
undici dispatcher. Documented in the module header rather than silently accepted.

**robots.txt** is applied to crawling, not to documented JSON APIs — `api.github.com/robots.txt`
disallows `/`, and applying a crawler protocol to a public API contract would delete a probe for no
safety benefit. This is an explicit per-call option, never a silent default.

## Sessions

256-bit opaque token; the database stores **SHA-256 only**. Cookies are `HttpOnly`, `Secure`,
`SameSite=Lax`, `Path=/`, with absolute expiry and rotation, revoked on password change. Mutations
validate Origin.

## Credentials

Optional probe credentials (Bing Webmaster) are per-workspace. A **non-secret fingerprint** of the
credential participates in the private cache key, so rotating a key invalidates its cached results
and one workspace's key can never serve another's cache. Two physically separate cache tables exist
(`probe_public_cache`, `probe_workspace_cache`) specifically so a credentialed result cannot land in
the shared cache — a single table with a nullable tenant column would have made that a one-line bug.

## Outreach

Offpage does not send email. There is no `sent` state in the schema. Pitches reach `exported` or
`handed_off`; a user asserting they sent something is recorded as a distinct manual event whose
payload states `appSent: false`. This is a security property as much as an honesty one: the app
cannot be turned into a spam cannon by a bug, because it has no send path.

Guardrails enforced in code, not policy: human approval before any first send, minimum match score
75/100, ≤10 pitches/sender/business day, ≤1 pitch per outlet/30 days, ≤1 per contact/90 days,
≤1 follow-up, immediate stop on reply/bounce/unsubscribe, global suppression list, and public
editorial contacts only with visible provenance.

## Data handling

- Probe evidence stores a sanitized payload; headers, credentials and secret-bearing bodies are
  redacted before persistence.
- Synthetic records (expert-quote requests, which cannot be captured because HARO successors are
  bot-blocked) carry `synthetic: true` in the data and are labelled in the UI.
- Crawling is polite: descriptive User-Agent with a contact URL, low concurrency, robots-respecting,
  and a `403`/`429` is recorded as `BLOCKED` and retried once — challenges are never evaded.

## Reporting a problem

This is a demonstration build. Do not use it against domains you do not own or have permission to
audit.
