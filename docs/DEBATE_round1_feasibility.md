# Codex debate — Round 1: feasibility attack

Reviewer: Codex (gpt-5.6, xhigh reasoning), read-only sandbox, given PLAN_v1 + RESEARCH.

## Verdicts and what we adopted

### 1. The EED reframing oversells → renamed

Codex: *"'Earned' is unprovable: an HN submission, Wikipedia link, or referral parameter may be
self-created. 'Independent probes' is misleading; Common Crawl and Wayback share crawler biases.
`INVISIBLE` overstates sparse negative evidence. Probe coverage measures execution success, not
recall — a confidence band based only on coverage is statistical decoration."*

**ADOPTED.** Renamed to **Observed External Distribution (OED) sweep**.
Verdict ladder is now `OBSERVED / WEAK / NO_EVIDENCE_FOUND / INCOMPLETE`.
We never render the word "invisible" as a factual claim about a post — only as the marketing frame
("no evidence of outside pickup"). Self-created signals are detected and down-weighted
(HN submitter == site owner, Wikipedia link added by owner → `WEAK`, not `OBSERVED`).

Codex on buying it: *"Not as a standalone backlink audit. I would use it free or cheaply, then pay
for the matched placement plan and workflow."* → **the audit is the wedge, not the product.**
Pricing follows: cheap/free audit, paid placement workflow.

### 2. Live crawling is the #1 demo liability

Real failures are not cold starts — they are 403/429, Cloudflare JS challenges, slow origins,
redirect loops, and SSRF exposure.

**ADOPTED architecture:**
1. `POST /audits` validates domain, inserts crawl + job rows, returns immediately.
2. Worker leases ≤5 URLs via `FOR UPDATE SKIP LOCKED` + `locked_until`.
3. Each invocation runs ≤20 s, commits every page, fully idempotent.
4. Open UI repeatedly triggers worker ticks and polls progress; **cron only resumes abandoned jobs.**
5. Fetcher hardening: HTTP(S) only, ports 80/443, **public-IP validation before every redirect**,
   DNS-pinned lookup, 2 concurrent, 8 s timeout, 2 MB decompressed body cap, 3 redirects max.
6. On 403/429 → record `BLOCKED`, one backoff retry, then offer sitemap/RSS upload or pasted URLs.
   **Never evade challenges.**

**Demo default = curated corpus** of timestamped real-crawl snapshots, labelled "snapshot", with
raw-source links. Live crawl is the best-effort secondary path.

### 3. Changepoint detection on sparse blogs — refuted

Codex: *"With fewer than 20 posts, no: it cannot reliably date a changepoint. Weekly CUSUM or binary
segmentation will confidently fit noise."*

**ADOPTED.** One-change **Poisson-rate segmentation**, gated on ALL of:
- ≥24 posts across ≥180 days
- each side ≥8 posts and ≥42 days
- two-rate model improves BIC by >6
- cadence changes by ≥1.75×

Scan candidate dates, fit `λ₁ = posts₁/days₁`, `λ₂ = posts₂/days₂`, pick best likelihood improvement.
Fallback when gates fail: last-90d vs prior-90d counts, median inter-post interval, and the literal
string *"insufficient history to locate a changepoint."* **Never manufacture an AI-inflection date.**

### 4. Matcher — BM25F, not embeddings

*"'Hashing embeddings' are feature hashing, not semantic embeddings; they will not solve synonyms."*

**ADOPTED.** Custom BM25F index. Field boosts: show title ×5, categories ×4, recent episode titles
×3, description ×1. Query built from post title + headings + noun phrases + normalized topic
synonyms. Bigram/phrase bonus. Hard gate: ≥1 meaningful category/title match.
Final score ≈ **65% lexical relevance, 20% taxonomy overlap, 10% guest likelihood, 5% freshness**.
Authority/difficulty applied *after* relevance — *"do not multiply six uncalibrated probabilities."*
Ship a hand-labelled eval set and report **precision@5**, or the scoring is merely plausible-looking.

### 5. Outreach — never send real email

**ADOPTED: the Approval Outbox.** Generate and edit real personalized pitches, run caps/cooldowns/
blocklist/spam-risk checks, schedule follow-ups, export `.eml`/CSV or open a prefilled `mailto:`.
Status is `Exported` / `Handed off` — **never a false `Sent`.** Manual mark-sent/replied events feed
placement verification.

### 6. Module ranking by value ÷ cost

| Rank | Module | Codex verdict |
|---:|---|---|
| 1 | M1 Crawler | Core; cap scope aggressively |
| 2 | M2 OED probes | Differentiator; ship CC, Wikipedia, HN, Wayback only |
| 3 | M4 Matcher | High visible value; BM25F is cheap |
| 4 | M5 Pitch Studio | Templates + Approval Outbox; cut sending/classification |
| 5 | M6 Placement Tracker | Simple pipeline + real URL verification closes the loop |
| 6 | M3 Opportunity Graph | Curated seed required early; live multi-source ingestion is fragile |
| 7 | M9 Marketing/teaser | Keep landing + teaser; cut paywall & public reports |
| 8 | M7 Reporting/ROI | Keep dashboard; cut PDF, white-label, invented traffic value |
| 9 | M8 Accounts/billing | **Build-killer.** Demo workspace only; no billing/credits/roles |

> *"Feature richness should come from a complete workflow, not billing infrastructure and connector count."*

**PARTIALLY ADOPTED.** The user explicitly asked for more features, so we keep breadth in the
**workflow** (crawl → probe → score → match → pitch → track → verify → report) and drop breadth in
**infrastructure** (real billing rails, RBAC matrix, PDF generation, white-label). Plans page ships
as pricing presentation, not a payment rail.

### 7. Three failure modes to design against

1. **Trust collapse** — we label a post as having no evidence while the owner knows of a link we
   missed. One obvious false negative discredits every score. → Mitigation: `INCOMPLETE` is a
   first-class verdict, every cell links to its raw source, per-probe coverage is always visible,
   and the owner can add a known mention as ground truth.
2. **Demo hangs** — a Cloudflare-challenged domain means the crawl never reaches the good screens.
   → Mitigation: curated corpus is the default path.
3. **Nine half-products** — zero-key operation already excludes live Podcast Index, Bing,
   OpenPageRank and Anthropic. → Mitigation: seed corpus shipped in-repo; every live connector is
   an enhancement over a working offline baseline.

**Corrected inconsistency:** PLAN_v1 said Neon in the stack section while the constraint is
Supabase. Resolved → **Supabase Postgres, dedicated `offpage` schema.**
