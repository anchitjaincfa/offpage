# Offpage

**The earned-distribution engine for operators drowning in their own AI content.**

You fired the agency, wired up an AI content stack, and started shipping 20 posts a month.
Traffic flatlined. Zero external links. Zero podcast mentions. Zero newsletter pickups.
Google reads a publishing spike with no earned signals behind it and files the whole batch as spam.

Offpage opens with an audit that counts how many of your posts have **no observed outside pickup**,
then ranks the ones worth rescuing, matches each to named podcasts, newsletters and expert-quote
requests, drafts the pitch, and tracks the placement until the link is verified live.

> BuzzSumo shows you what content is working and who is linking to it, then stops.
> Offpage does the next part.

Source: Ideabrowser "Idea of the Day", 2026-07-25.

---

## The one rule this product is built around

**We never tell you a post has zero backlinks.** No free source provides a complete backlink index,
so nobody can honestly prove that. Instead Offpage runs each post through named public probes and
reports exactly what each one returned:

| Verdict | Meaning |
|---|---|
| `OBSERVED` | Outside pickup confirmed by at least one independent source |
| `WEAK` | Only low-confidence or possibly self-created signals |
| `NO_EVIDENCE_FOUND` | Every completed probe came back empty — *not* proof that no link exists |
| `INCOMPLETE` | A probe errored or was rate-limited, so absence was never established |

A rate-limited probe is **never** silently counted as absence. That distinction is enforced in the
type system: a `hit` cannot exist without evidence, a `miss` cannot be reported on partial
pagination, and a thrown exception becomes `error` — never `miss`.

Receipts read `N hits / M verdict-bearing probes (+K contextual)`, never `/6 probes`. The Wayback
probe tells you when a page was archived, which says nothing about who linked to it, so it enriches
a report but can never move a verdict or pad a denominator.

## The probes

| Probe | Source | Verdict-bearing | Needs a key |
|---|---|---|---|
| Common Crawl referral mining | commoncrawl.org | yes (high) | no |
| Wikipedia external links | MediaWiki API | yes (high) | no |
| Hacker News | HN Algolia API | yes (high) | no |
| GitHub issues & discussions | GitHub API | yes (low) | no |
| Wayback Machine | web.archive.org | **no — contextual** | no |
| Bing Webmaster Tools | bing.com/webmasters | yes (high) | your own |

**The differentiator is the first one.** Common Crawl's index cannot answer "who links to X" — but
it captures full query strings, and referral parameters leak the referrer. Mining them yields named
newsletters and blogs that drove traffic to *specific posts*, free and page-level. In the shipped
corpus this returned **22 hits across 311 distinct external referrers**.

Sources were verified live before anything was built — including the dead ends. Reddit is a
licensing dead end for commercial use, Google Programmable Search is closed to new customers, the
Bing Search API was retired, and Brave killed its free tier.
See [`docs/RESEARCH_free-data-sources.md`](docs/RESEARCH_free-data-sources.md).

## Data

The public demo runs in **corpus mode** — real crawls of real blogs, captured at a known moment and
labelled as a snapshot, with every probe result recorded as it actually came back:

- **170 posts** across PostHog, Cloudflare and kentcdodds.com (sitemap/RSS discovery)
- **312 probe runs** — 122 hits, 174 misses, 16 errors. A miss is data; it is recorded, not hidden.
- Podcast and newsletter inventory captured from the iTunes Search API and public awesome-lists
- Expert-quote requests are the one synthetic dataset (HARO successors are bot-blocked), flagged
  `synthetic: true` in the data itself and visibly labelled in the UI

## Architecture

Next.js 16 App Router · React 19 · TypeScript strict · Tailwind v4 · Drizzle ORM · Supabase Postgres
(`offpage` schema) · Vercel.

- **Durable Postgres job queue** with lease tokens and `FOR UPDATE SKIP LOCKED`. Worker ticks are
  ≤20 s and idempotent; the browser can *ask* the server to drain but never performs the work, and
  cron only resumes abandoned jobs. SSE observes `audit_events` — it is not the worker.
- **Hardened fetcher** as the single network path: HTTP(S) and ports 80/443 only, public-IP
  validation re-run on every redirect hop (IPv4 and IPv6), capped redirects, one deadline for the
  whole chain, and an incremental read that cancels past 2 MB rather than buffering.
- **Composite tenant foreign keys** — every child row references its parent through
  `(workspace_id, parent_id)`, so a row cannot point across tenants.
- Terminal audits are **immutable**. Later truth (an owner-supplied mention, a verified placement)
  is recorded as an append-only override, never by editing history.
- **Offpage never sends email.** Pitches reach `exported` or `handed_off` via `.eml`/CSV/`mailto:`.
  There is no `sent` state, because the app would be lying.

One consequence worth spelling out: the Common Crawl probe queries a *path prefix*, not the whole
domain. A domain-wide query returns more than the 2 MB body cap, and a truncated body means
coverage is never complete — which would make a `miss` illegal and quietly delete the
`NO_EVIDENCE_FOUND` verdict from the product.

## Docs

| Document | What it covers |
|---|---|
| [`docs/PLAN_v2.md`](docs/PLAN_v2.md) | The final plan |
| [`docs/RESEARCH_free-data-sources.md`](docs/RESEARCH_free-data-sources.md) | Every free source, verified live — including what's dead |
| [`docs/DEBATE_round1_feasibility.md`](docs/DEBATE_round1_feasibility.md) | Feasibility attack — reframing, changepoint math, crawl architecture |
| [`docs/DEBATE_round2_product.md`](docs/DEBATE_round2_product.md) | Product/GTM — buyer, hero copy, the audit report, pricing, guardrails |
| [`docs/DEBATE_round3_architecture.md`](docs/DEBATE_round3_architecture.md) | Staff-level design review — schema, queue, probe contract, correctness traps |
| [`docs/DEBATE_round4_redteam.md`](docs/DEBATE_round4_redteam.md) | The NO-GO that forced the contract freeze |

`src/contracts/` is the single source of truth for probes, verdicts, audit states and fixtures.
Nothing may redefine those vocabularies — the round-4 review caught the UI and the schema disagreeing
about them within hours of the first commit.

## Local development

```bash
npm install
cp .env.example .env.local     # every key is optional; the app runs with none
npm run dev
```

With no `DATABASE_URL` the app serves the shipped corpus. To use Postgres:

```bash
export DATABASE_URL=...          # pooled (port 6543), prepare:false
export DATABASE_URL_UNPOOLED=... # direct, migrations only
psql "$DATABASE_URL_UNPOOLED" -f drizzle/0000_init.sql
npm run db:seed
```

Set `OFFPAGE_MODE=corpus|live` explicitly — the mode is never inferred from whether the database
happens to be reachable, because that makes an outage look identical to a deliberate configuration.
