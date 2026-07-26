# Offpage — PLAN v2 (FINAL, post-debate)

Supersedes PLAN_v0 and PLAN_v1. Incorporates Codex debate rounds 1–3.

## Thesis

**Offpage is PR fulfillment disguised as analytics.** The audit wins the sale; the matched
placement plan and the outreach workflow retain the customer. The audit must answer three
questions: *which five posts deserve promotion, where should they go, and what can we send today?*

## Non-negotiable honesty rules

These are product requirements, not disclaimers:

1. We never claim "this post has no backlinks." We report **observed external distribution** —
   what N named public probes did and did not find, with a receipt for every cell.
2. Verdicts are `OBSERVED / WEAK / NO_EVIDENCE_FOUND / INCOMPLETE`. A rate-limited or errored probe
   is **never** silently counted as absence.
3. `confidence.coverage` describes completeness **of the query**, not of the internet.
4. A publishing-cadence changepoint is **not** proof of an AI-stack rollout date. Both are shown,
   separately, and the buyer confirms the real date.
5. Self-created signals (owner-submitted HN post, owner-added Wikipedia link) are detected by
   registrable domain and downgraded to `WEAK`.
6. Outreach is never auto-sent. Status is `Exported` / `Handed off` — **never a false `Sent`.**
7. Synthetic seed data is labelled `synthetic: true` in the data and visibly in the UI.

## Scope — what ships

| # | Module | Build standard |
|---|---|---|
| M1 | **Crawler & inventory** — robots → sitemap index → child sitemaps → RSS fallback; extraction of title, canonical, dates, author, word count, outbound links | Functional |
| M2 | **Probe engine** — 6 probes, cells/attempts/results, circuit breakers in Postgres, two-tier cache | **Incredible** |
| M3 | **Scoring** — verdict policy, OED score, Poisson changepoint (gated), graveyard triage, rescue-candidate ranking, promotion-readiness, competitor benchmark | **Incredible** |
| M4 | **Opportunity catalog** — real captured podcasts + newsletters + labelled synthetic quote requests | Data exceptional, UI a plain excellent table |
| M5 | **Matcher** — BM25F + structured features, "why this matches" rationale, precision@5 eval set | **Incredible** |
| M6 | **Pitch Studio + Approval Outbox** — grounded drafts, guardrail engine, `.eml`/CSV export, `mailto:` | Polished |
| M7 | **Placement tracker & proof** — pipeline, real URL re-verification, `NO_EVIDENCE → OBSERVED` flip | **Incredible** |
| M8 | **Reports** — the 14 sections, print CSS, revocable public share tokens | Polished |
| M9 | **Marketing site** — hero, teaser scan, pricing, methodology, limitations | Strong conversion page |
| M10 | **Admin/ops console** — job queue, probe health, circuit state, catalog management | Functional |

**Deliberately cut** (Codex: "feature richness should come from a complete workflow, not billing
infrastructure and connector count"): real payment rails, RBAC matrix, PDF generation binary,
white-label theming, live email sending, force-directed opportunity graph.

## The centrepiece screen — Content Recovery Plan

Top strip: `41 of 47 posts unverified externally` · `87% Invisibility Score` ·
`$38,400 estimated invisible content spend` (buyer-entered cost/post) · `82% evidence confidence`.
Left 35%: ranked posts with verdict, commercial value, promotion-readiness, match count.
Main 65%: pitchable insight, evidence receipt `0 hits / 6 completed probes`, three pitch angles,
five opportunity cards with fit %, audience, last-published, recent relevant guests, contact
provenance, "why this matches", Preview pitch. Sticky footer: **Approve placement plan**.

## Architecture

- **Durable Postgres job queue** with lease tokens; `FOR UPDATE SKIP LOCKED`; ≤20 s worker ticks;
  browser wake-up is a hint, cron resumes abandoned jobs, SSE/polling only *observes* `audit_events`.
- Job kinds: `audit.discover`, `crawl.fetch-page`, `crawl.close`, `probe.batch`, `audit.score`,
  `report.render`, `placement.verify`.
- **Hardened fetcher** as the single network path: HTTP(S) only, public-IP validation on every
  redirect hop, 3 redirects, 8 s timeout, 2 MB decompressed cap, robots-respecting, descriptive UA.
- Parsing: `htmlparser2`, `entities`, `saxes`, `robots-parser`, `tldts`, `node:zlib`.
  Regex for byte sniffing only.
- **Demo default = curated corpus** of real timestamped crawl + probe snapshots. Live crawl is the
  best-effort secondary path, and blocked domains degrade to sitemap upload / pasted URLs.

## Stack

Next.js 16 App Router (async `params`/`cookies`, `proxy.ts`), TypeScript strict, Tailwind v4
(`@import "tailwindcss"` + `@tailwindcss/postcss`), hand-written UI primitives, Recharts,
Drizzle ORM + `postgres` with `prepare: false`, **Supabase Postgres, `offpage` schema**
(pooled URL at runtime, direct URL for migrations). Optional `ANTHROPIC_API_KEY` for pitch tone —
every AI path has a deterministic fallback. Deploy: Vercel. Repo: private `anchitjaincfa/offpage`.
**No local `node_modules`.**

## Data model

Per Codex R3, adopted in full: composite tenant FKs `(workspace_id, id)`, `url_sha256 bytea`
uniqueness instead of indexing URL text, `post_versions` separate from `crawl_post_observations`,
`audit_probe_cells` / `probe_results` / `probe_attempts` separated, two cache tables
(public vs workspace, so private Bing results never enter a shared cache), append-only
`audit_events` and `usage_ledger`, soft deletes that never release unique slugs.

**Documented deviation:** full Postgres RLS with a separate request role is the correct design and
is specified in `docs/SECURITY.md`, but this build enforces tenancy at the repository layer — every
query goes through helpers that require an explicit `workspaceId`, and no raw table access is
exported. Recorded honestly rather than claimed as RLS.

## Scoring policy v1

```
any high-confidence hit                    → OBSERVED
else any low-confidence / self-created hit → WEAK
else every verdict-bearing probe complete
     and empty                             → NO_EVIDENCE_FOUND
else                                       → INCOMPLETE
```
Wayback and OpenPageRank are **non-verdict-bearing** (context only).

**Changepoint** (Poisson-rate segmentation) runs only when: ≥24 posts, ≥180 days span, each side
≥8 posts and ≥42 days, BIC improvement >6, cadence ratio ≥1.75×. Otherwise report last-90d vs
prior-90d and median inter-post interval, and state *"insufficient history to locate a changepoint."*

**Matcher score** = 65% BM25F lexical (show title ×5, categories ×4, recent episode titles ×3,
description ×1) + 20% taxonomy overlap + 10% guest likelihood + 5% freshness, with a hard gate
requiring ≥1 meaningful category/title match. Authority/difficulty applied *after* relevance.
Ship a hand-labelled eval set and report **precision@5**.

## Guardrail engine — enforced literals

Human approval before every first send · min match score 75/100 · ≤10 new pitches/sender/business
day · ≤1 pitch per outlet / 30 days · ≤1 pitch per contact / 90 days · ≤1 follow-up after 7 business
days · immediate stop on reply/bounce/unsubscribe · public editorial contacts only with visible
provenance · cross-client outlet collision warning · global suppression list · claims requiring
evidence locked until sourced · hard prohibition on PBNs, paid links, undisclosed sponsorships.

## Pricing (presentation only, no payment rail)

Audit **$295** once · Starter **$795/mo** · Growth **$1,995/mo** · Agency **$4,995/mo**.
Audit credited to month one within 14 days. No unlimited tier. No per-link pricing.

## Build workstreams (parallel agents)

| WS | Contents | Depends on |
|---|---|---|
| A | Scaffold, design system, env, Drizzle schema + migrations | — |
| B | Fetcher, robots, sitemap/RSS discovery, HTML extraction | A |
| C | Probe engine + 6 adapters + cache + circuit breaker | A |
| D | Scoring: verdicts, OED score, changepoint, triage, competitor benchmark | A |
| E | Opportunity catalog ingestion + seed loader | A |
| F | Matcher BM25F + eval harness | A |
| G | Pitch generator + guardrail engine + outbox/.eml export | A |
| H | Job queue + workers + cron + SSE events | A |
| I | App UI: dashboard, audit run, evidence map, Content Recovery Plan, tracker, reports | A |
| J | Marketing site, pricing, methodology, public share | A |
| K | Admin console, seed data, demo mode, docs | all |
