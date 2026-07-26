# Offpage — Free Data Source Audit (verified live 2026-07-25)

Constraint: only free / no-credit-card / publicly accessible sources. Every claim below was
checked against a live endpoint, not recalled from memory.

## A. Earned-signal detection

### Tier 1 — wire these

| Source | Endpoint | Auth | Limits | Verdict |
|---|---|---|---|---|
| **Common Crawl CDX** | `https://index.commoncrawl.org/CC-MAIN-2026-25-index?url=<domain>/*&output=json` | none | soft | **works** |
| **Wikipedia exturlusage** | `https://en.wikipedia.org/w/api.php?action=query&list=exturlusage&euquery=<domain>&eulimit=500&format=json` | none (real UA required) | generous | **works** |
| **HN Algolia** | `https://hn.algolia.com/api/v1/search?query=<url>&tags=story` | none | ~10k/hr/IP | **works** |
| **Wayback CDX** | `https://web.archive.org/cdx/search/cdx?url=<domain>/*&output=json&collapse=urlkey` | none | soft | **works** |
| **Bing Webmaster API** | `https://ssl.bing.com/webmaster/api.svc/json/GetUrlLinks?apikey=…` | free key + site verification | n/a | **flaky** — known empty-`Details` bug; never the sole signal |
| **GitHub issues search** | `https://api.github.com/search/issues?q="<domain>/blog"` | none (10/min) or PAT (30/min) | tight | **works** (code search needs auth) |
| **Mastodon tag timelines** | `https://mastodon.social/api/v1/timelines/tag/journorequest` | none | 300/5min | works, thin volume |

### The differentiator: CC referral-parameter mining

Common Crawl's CDX index is keyed by *captured URL*, so you cannot ask "who links to X."
**But** CC captures the full query string of every URL it crawled — and referral params leak the
referrer. A live query against `stripe.com/blog/*` surfaced `ref=thediff.co`,
`ref=siliconsnark.com`, `utm_source=blog.quastor.org`, `utm_source=www.programmerweekly.com`,
`utm_source=rubyai.beehiiv.com` — named newsletters and blogs that drove traffic to *specific
posts*. Free, page-level, no key, and nobody is productizing it.

Caveat: only fires when the referrer appends params; coverage is sparse for small sites. It is a
**positive-evidence** signal (proves earned distribution) not a **negative-evidence** one.

### Tier 2 — conditional

- **OpenPageRank** → migrated to `https://openpagerank.keywordseverywhere.com/v1/domains/bulk`
  (Bearer token, POST batches). Free plan 30,000 domains/month, no card. Domain-level only — use
  it to *score* referrers found elsewhere.
- **Bluesky** — `searchPosts` 403s unauthenticated; needs free account + app password → `createSession`.

### Dead — do not build on these

- **Reddit** — public JSON 403s from datacenter IPs; free OAuth tier is *non-commercial only*.
  Licensing dead end, not just technical.
- **Google Programmable Search** — closed to new customers, EOL 2027-01-01.
- **Bing Search API** — retired 2025-08-11.
- **Brave Search API** — free tier killed Feb 2026, card required.
- **Moz free API** — ~50 rows/month.
- **Mastodon full-text search** — returns empty unauthenticated.
- **Common Crawl webgraph** — host/domain-level only, tens of GB, no serverless query path.
- **Podcast transcript search** — does not exist for free.
- **Google Search Console API** — has no links endpoint. Bing is the only free page-level backlink API.

## B. Opportunity inventory

- **Podcast Index** — the best free asset available. `api.podcastindex.org/api/1.0/…`, free forever.
  Auth = `X-Auth-Key`, `X-Auth-Date` (unix, 3-min window), `Authorization` = sha1(key+secret+date),
  **plus a descriptive User-Agent — generic UAs are 403'd**. 50 endpoints incl. `/search/byterm`,
  `/search/byperson`, `/podcasts/bytag`, `/recent/feeds`, `/episodes/byfeedid`.
  No "accepts guests" field exists anywhere in the API or the podcast namespace —
  `podcast:person role="guest"` (past guests) + `<itunes:owner>` email are the inference signals.
  Full DB dump: `https://public.podcastindex.org/podcastindex_feeds.db.tgz` (1.80 GB, no auth).
- **iTunes Search** — `https://itunes.apple.com/search?term=<topic>&entity=podcast&limit=200`.
  No key, works, returns `feedUrl`. ~20 req/min soft limit. Good cross-check/enrichment.
- **Substack (undocumented, no auth)** — per-publication archive search works:
  `https://<pub>.substack.com/api/v1/archive?sort=new&search=<term>&limit=50`, and
  `/api/v1/recommendations/from/<pub_id>` returns the recommendation graph (expands a seed list).
  Global discover is dead (`/api/v1/publication/search` returns empty).
- **HARO successors** — `featured.com` and `helpareporter.com` are bot-blocked (429 Vercel
  checkpoint). Qwoted needs login. **Source of Sources** is up but sends queries by email 3x/day.
  The only compliant reliable path is **email ingestion**: subscribe a dedicated mailbox, parse
  inbound digests.
- **Newsletter directories** — inboxreads.co and letterlist.com are alive and crawlable
  (respect inboxreads' robots.txt: `/api/`, `/archive/`, `/l/` disallowed; sitemap.xml allowed).
  GitHub seeds: `zudochkin/awesome-newsletters`, `jondot/awesome-weekly`, `webpro/awesome-newsletters`.

## C. Crawling the client's own site

Discovery chain: `robots.txt` → `Sitemap:` directive → sitemap index → child sitemaps; fall back to
`/sitemap.xml`, `/sitemap_index.xml`, `/feed`, `/rss.xml`, and
`<link rel="alternate" type="application/rss+xml">`.

Measured: **40 real pages (419 KB avg) in 0.7s at concurrency 10**; 1.5s at concurrency 5. At a
polite 3–5 concurrent with 200–500 ms delays, 200 pages lands in **30–90 s** — inside Vercel's
300 s max duration. Watch the 4.5 MB response payload cap and the 1,024 fd limit: stream, close
aggressively, persist to DB rather than returning payloads.

## Ranked build order

1. Own-site crawl (sitemap/RSS) — free, instant, zero dependency.
2. CC CDX referral-param mining — the differentiator.
3. HN Algolia + Wikipedia exturlusage + Wayback — deterministic mention checks.
4. Podcast Index + iTunes enrichment — the entire opportunity side.
5. Substack per-pub archive search + recommendation graph — newsletter matching.
6. Bing WMT API — real backlinks, opt-in per client, expect flakiness.
7. Email-ingested quote requests (SOS / Featured / Qwoted digests).
8. GitHub issues search + Mastodon tags — long-tail garnish.
