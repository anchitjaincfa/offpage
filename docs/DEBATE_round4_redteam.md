# Codex debate — Round 4: synthesis + red team

## Verdict: **NO-GO** (conditional GO after the fixes below)

> "PLAN_v2 has the right product thesis, but it is not yet a safe parallel-build specification.
> Critical contracts were omitted, several decisions conflict, and **the current scaffold already
> shows contract drift**."

This round was worth more than the other three combined, because it audited the *code that had
already been written* against the plan and found the plan losing.

## Contradictions it caught (all real, all fixed)

1. **Honesty vs. "Invisibility."** The plan forbids presenting invisibility as fact, then makes
   `87% Invisibility Score` and "invisible spend" the centerpiece metrics. → Renamed the metric and
   made the receipt line carry the denominator.
2. **The probe set had already forked.** `src/app/page.tsx` referenced Mastodon; `schema/audit.ts`
   listed `bing-wmt`. The UI also still used the *rejected* `earned/faint/invisible/unknown`
   vocabulary from PLAN_v1. → One frozen `PROBE_SET_V1` and one verdict vocabulary, in contracts.
3. **`0 hits / 6 completed` is a false denominator.** Wayback is contextual, not verdict-bearing.
   → Receipts now read `N verdict-bearing (+ M contextual)`.
4. **Curated default vs. live hero flow.** You cannot promise "paste any blog, see inventory in
   45 seconds" while curated snapshots are the default. → CTA is explicit about which path it runs.
5. **No billing vs. "Unlock — $295".** → Copy is `Request full audit`; nothing implies checkout.
6. **Single workspace vs. multi-client features.** Cross-client collision detection and Agency
   positioning are multi-tenant claims. → Scoped honestly or deferred.
7. **No sending vs. send-derived guardrails.** Bounce/reply/unsubscribe state requires either a
   connector or explicit manual-event semantics. → Manual events, labelled as such.
8. **Immutable audits vs. later truth.** Owner-added mentions and placement verification cannot
   mutate a terminal audit. → Append-only overrides + a current-state projection.
9. **Synthetic quote requests cannot count as "validated targets."** → Excluded from those counts.
10. **The dependency graph in PLAN_v2 was wrong.** "Depends only on A" for every workstream
    "invites incompatible implementations." D depends on C; F on B and E; G on F; I on nearly all.

## What PLAN_v2 quietly dropped from rounds 1–3

Fetcher hardening specifics (ports, DNS pinning, concurrency, ≤5 URLs/tick, upload/paste fallback),
owner-supplied known mentions as ground truth, the entire R2 GTM layer (ICP, hero copy, no-email-gate,
onboarding), the literal 14 section names, tier entitlements, **both state machines**, the
`ProbeResult` invariants, idempotency-409 / lease-token / `Retry-After` semantics, the URL-date-robots
-sitemap correctness rules, and the session/CSRF/route-caching policy.

> *"'R3 adopted in full' is therefore false unless all builders are required to treat R3 as normative."*

Correct, and a fair hit. Rounds 1–3 are now **normative documents**, not background reading.

## Ordered build waves (adopted)

**Wave 0 — one integrator, no feature agents.** Freeze and *deploy* the foundation: lockfile +
`packageManager`, configs, `globals.css`, `env.ts`, complete schema barrel, **committed SQL
migration**, `/api/health` proving runtime DB access, one static page proving Next/React/Tailwind
on Vercel.

**Contracts frozen before any parallel work** — `src/contracts/`: `ids.ts` (branded IDs),
`audit.ts` (states + legal transitions + verdicts), `jobs.ts` (`JobPayloadMap`, leases),
`fetcher.ts`, `probes.ts` (`PROBE_SET_V1`), `scoring.ts`, `catalog.ts`, `matcher.ts`, `pitch.ts`,
`events.ts`, `http.ts`, `fixtures.ts`, plus `server/repositories/types.ts` (`WorkspaceScope`),
`lib/url.ts`, `lib/hash.ts`.

> *"Do not independently redefine statuses in UI, schema, and workers."*

**Wave 1** — deploy the curated spine. **Wave 2** — engines in parallel behind frozen interfaces;
only one agent owns migrations. **Wave 3** — workflow + expansion; live integrations replace fixture
adapters only after the deterministic path stays green.

## Tenancy ruling

Repository tenancy is acceptable **only** for a physically single-workspace deployment — and the
code did not meet its own rule: `client.ts` exported raw `getDb()`/`getSql()` and schema tables were
directly importable.

Minimum demo-safe version adopted: one workspace per database; server-chosen `DEMO_WORKSPACE_ID`
that **requests and job payloads cannot supply**; raw DB modules `server-only` and private to
repositories; repositories take an opaque `WorkspaceScope`, not a string UUID; workers derive
workspace from the claimed row, never from payload; public reports resolve only by token digest.

## First-deploy pre-flight (15 checks, all adopted)

Highest-value ones: commit one lockfile + `packageManager`; add `htmlparser2`/`entities`/`saxes`/
`robots-parser`/`tldts` **before** code imports them; reject `@tailwind base/components/utilities`;
await every request API and use `proxy.ts`; wrap `useSearchParams()` in Suspense; never query
Postgres during `next build`; `prepare:false` + pooled URL at runtime, direct URL for migrations;
**commit the SQL migration** (none existed); re-export every table from the schema barrel; explicit
composite tenant FKs; claim + attempt-increment + lease write in ONE transaction; cron route is GET
+ `CRON_SECRET` and must tolerate duplicate delivery; worker exports `runtime="nodejs"` with an
internal deadline below the platform limit; and replace implicit "demo mode = no DB" with an
explicit `OFFPAGE_MODE`.

## The minimum spine that must be green before anything else

1. One versioned curated corpus with visible snapshot timestamps
2. One sample audit with honest post × probe receipts
3. Four verdict-bearing probes, contextual probes clearly separated
4. Five ranked rescue posts
5. Twenty-five captured opportunities with provenance, five shown per post
6. Deterministic matcher rationales + three deterministic pitch drafts
7. Approve → `.eml`/CSV export → `Handed off`
8. Add a placement URL → verify → append event → current view flips to `OBSERVED`
   **without mutating the original audit**
9. Recovery Plan screen + one printable executive report
10. Works without secrets; migration, seed and DB health pass separately against Supabase

## Top five risks to watch

1. Honest language and verdict-bearing denominators
2. Probe/status/type drift across schema, workers, fixtures and UI
3. Queue transactions, leases, retries, Vercel duration limits
4. Tenant leakage through raw DB access, workers, exports, share routes
5. The curated spine staying operational when live crawl/probes fail
