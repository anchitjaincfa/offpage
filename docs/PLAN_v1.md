# Offpage — PLAN v1 (post-research)

Supersedes PLAN_v0. Informed by `RESEARCH_free-data-sources.md` (all sources verified live).

## The honest product thesis

We cannot prove a negative. No free source gives a complete backlink index, so "this post has zero
backlinks" is unprovable. What we *can* do — and what actually sells — is:

> **We ran your post through N independent public evidence probes. All N came back empty.**

That reframing is the product. The audit is an **Evidence-of-Earned-Distribution (EED) sweep**: a
matrix of `post × probe → hit/miss/error`, rolled into a per-post verdict and a domain-level score.
Every cell is auditable and links to the raw source. This is *more* defensible than a black-box DR
number, and it is honest.

**Verdict ladder per post**
- `EARNED` — ≥1 high-confidence probe hit (Wikipedia, Bing WMT link, CC referral param, HN story)
- `FAINT` — only low-confidence hits (GitHub issue mention, Mastodon, self-referential)
- `INVISIBLE` — all probes empty
- `UNKNOWN` — probes errored/rate-limited (never silently counted as invisible)

**Domain Invisibility Score (0-100)** = weighted share of INVISIBLE posts, weighted by recency and
word count, with a confidence band derived from probe coverage.

**The AI-inflection changepoint**: fit publishing cadence (posts/week) and detect the step change
via a simple CUSUM / binary-segmentation changepoint. Headline: *"Since March 12 you've published
47 posts. 41 are invisible."* That is the pitch line from the source idea, computed for real.

## Personas

1. **Operator** (client) — audits, post submission, placement plan, approvals, ROI.
2. **Offpage staff** (admin) — opportunity inventory, outreach QA, ops.
3. **Public** — marketing site + free teaser audit that converts to the paid full audit.

## Modules

### M1 — Crawler & Content Inventory *(real)*
robots.txt → `Sitemap:` → sitemap index → child sitemaps; fallbacks `/sitemap.xml`,
`/sitemap_index.xml`, `/feed`, `/rss.xml`, `<link rel=alternate>`. Extract per post: canonical URL,
title, publish date (JSON-LD `datePublished` → `<time>` → OG → sitemap lastmod), author, word count,
outbound link count, topic terms. Politeness: 4 concurrent, 250 ms jitter, honors robots.txt,
descriptive UA with contact URL, per-host cap, 300 s budget.

### M2 — EED Probe Engine *(real)*
Pluggable probes, each: `run(post) → {status, hits[], confidence, sourceUrl, raw}`.
- `commoncrawl-referral` — CDX query, mine `ref=` / `utm_source=` / `source=` params → named referrers
- `wikipedia-exturlusage`
- `hn-algolia`
- `wayback-firstseen` (age + liveness, feeds confidence not verdict)
- `github-issues`
- `mastodon-tags`
- `bing-wmt` (opt-in, per-client key, flagged flaky)
- `openpagerank` (scores discovered referrers, not a probe)
Circuit breakers, per-probe caching (TTL in DB), graceful degradation → `UNKNOWN`, never a false
`INVISIBLE`.

### M3 — Opportunity Graph *(real ingestion + curated seed)*
- **Podcasts** — Podcast Index (`/search/byterm`, `/podcasts/bytag`, `/recent/feeds`) + iTunes
  enrichment. Guest-acceptance is *inferred*: `podcast:person role=guest` frequency, episode-title
  patterns ("with", "ft.", "interview"), `<itunes:owner>` email presence → `guestLikelihood` score.
- **Newsletters** — seed list from awesome-lists + inboxreads/letterlist sitemaps, expanded via
  Substack `/api/v1/recommendations/from/<id>`; topic-checked via per-pub `archive?search=`.
- **Quote requests** — email-ingest architecture (parser + schema built, seeded corpus shipped;
  live mailbox is a config step, documented not faked).
- **Resource pages / roundups** — discovered via link-intersect on competitor domains.
Each opportunity: authority, audience estimate, topics, cadence, contact route, difficulty tier,
response-rate history, freshness/expiry.

### M4 — Matcher *(real)*
BM25 + topic-vector cosine over post↔opportunity text, then a composite score:
`relevance × audienceFit × authorityLadder × freshness × (1 − saturation) × responseLikelihood`.
Authority ladder prevents pitching a DR-15 blog into a top-50 show in week 1. Dedupe against
prior pitches to the same contact/domain. Output: ranked **Placement Plan** per post with
expected-value and a plain-English "why this match".

### M5 — Pitch Studio & Outreach *(real, human-in-the-loop)*
Per-type generators: podcast guest pitch, newsletter link suggestion, expert-quote answer,
resource-page add. Deterministic template engine with slot-filling from post + opportunity +
operator profile; **optional** Anthropic pass for tone/rewrite when `ANTHROPIC_API_KEY` is set.
Approval queue → send → sequenced follow-ups → reply classification.
**Guardrails are a product feature**: per-domain send caps, cooldowns, no paid-link/PBN paths,
disclosure-compliant copy, unsubscribe handling, blocklist, and a visible "spam risk" meter.

### M6 — Placement Tracker & Proof *(real)*
Pipeline: Queued → Pitched → Replied → Booked → Live → Verified. Verification re-fetches the live
page, confirms the link/mention, captures anchor text, rel attributes, and referrer authority.
Before/after: invisible→earned flips, referring-domain count, EED coverage delta.

### M7 — Reporting & ROI *(real)*
Invisibility Score over time, placement funnel, earned-link ledger, estimated traffic value,
monthly report export (print-optimized HTML → PDF), white-label mode for agency resellers.

### M8 — Accounts, Billing, Multi-tenant *(real, mock payment rail)*
Workspaces, members, roles (owner/member/viewer), audit credits, plan tiers
(Audit one-off → Starter → Growth → Agency), usage metering. Stripe-shaped billing module with a
mock provider so it works with no keys.

### M9 — Public marketing site + free teaser *(real)*
Landing that states the thesis, a free "how invisible are you?" scan (limited probe set, 10 posts),
paywalled full audit, shareable public audit report page with OG image.

## Stack

- Next.js 16 App Router, TypeScript strict, Tailwind v4, shadcn/ui, Recharts
- Neon Postgres (Vercel marketplace) + Drizzle ORM + drizzle-kit migrations
- Jobs: Postgres-backed queue, drained by Vercel Cron + interactive runner with SSE progress
- Auth: cookie sessions, email+password (argon2/scrypt) + one-click demo accounts
- Optional `ANTHROPIC_API_KEY`; every AI path has a deterministic fallback
- Deploy: Vercel, private GitHub repo `anchitjaincfa/offpage`
- **No local `node_modules`** — Vercel builds from source (disk constraint)

## Data model (core tables)

`workspaces, users, memberships, sessions, sites, crawls, posts, probes_runs, post_signals,
audits, audit_findings, opportunities, opportunity_contacts, matches, campaigns, pitches,
pitch_events, placements, placement_verifications, reports, plans, subscriptions, credits,
usage_events, api_keys, job_queue, audit_log`

## Build sequence (parallelizable)

| # | Workstream | Depends on |
|---|---|---|
| 0 | Repo scaffold, config, CI, design system, DB schema | — |
| 1 | Crawler + content inventory | 0 |
| 2 | Probe engine + probe adapters | 0 |
| 3 | Scoring: changepoint, verdicts, Invisibility Score | 1,2 |
| 4 | Opportunity ingestion + graph | 0 |
| 5 | Matcher | 3,4 |
| 6 | Pitch studio + outreach + guardrails | 5 |
| 7 | Placement tracker + verification | 6 |
| 8 | Reporting/ROI + exports | 7 |
| 9 | Auth, workspaces, billing, admin | 0 |
| 10 | Marketing site + teaser + public report | 3 |
| 11 | Seed data, demo mode, E2E tests | all |

## Open questions for Codex debate rounds
1. Is the EED reframing defensible, or does it undersell / oversell?
2. Does the changepoint detection survive sparse blogs (<20 posts)?
3. Is live crawling from Vercel a demo liability (slow/blocked)? Do we need a curated demo corpus?
4. Matcher: BM25 vs embeddings without an API key — what actually works offline?
5. Outreach: should the demo ever send real email? (Probably no. What's the honest substitute?)
6. Is M8 billing worth building vs. a stub?
7. Biggest execution risks and what to cut.
