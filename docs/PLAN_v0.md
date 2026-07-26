# Offpage — Earned Distribution Engine (PLAN v0)

## Source idea (IdeaBrowser, 2026-07-25 "Idea of the Day")

> Solo operators fired their agencies, wired up an AI content stack, and started shipping 20 posts a
> month. Traffic flatlined. External links, podcast mentions, newsletter pickups all sat at zero. Google
> reads a publishing spike with no earned signals behind it and files the whole batch as spam.
> Publishing more posts adds to the pile.
>
> Offpage opens with a **paid audit** that crawls a client's site and counts posts published since the
> AI stack went live with **no outside link or mention**. When **18 of 20 come back invisible, the audit is
> the pitch**. From there, clients **subscribe**, **submit their best posts**, and Offpage **matches each to
> podcast bookings, newsletter placements, and expert quote requests**. BuzzSumo shows what content is
> working and who is linking to it, then stops. Offpage does the outreach.

Target customer: solo operators / small B2B SaaS & agency owners publishing AI-assisted content at
volume with zero earned distribution. Wedge = the audit. Retention = the placement engine.

## Product surface (what we build)

Multi-tenant SaaS, three personas:
1. **Operator/Client** — runs audits, submits posts, approves pitches, tracks placements & ROI.
2. **Offpage staff (admin)** — manages opportunity inventory, reviews outbound, ops dashboard.
3. **Public** — marketing site + free "invisibility score" teaser that converts to the paid audit.

### Module 1 — Invisibility Audit (the wedge)
- Ingest a domain → discover content inventory (sitemap.xml, RSS/Atom, `/blog` crawl fallback).
- For each post: publish date, title, word count, topic, canonical URL.
- Detect the "AI stack went live" inflection point: changepoint detection on publishing cadence
  (posts/week time series → find the step change).
- For each post compute **earned signals**: external referring domains, podcast mentions, newsletter
  pickups, social/forum citations, LLM-answer citations.
- Score each post **Invisible / Faint / Earned**, roll up to a domain-level **Invisibility Score (0-100)**
  and the headline stat: "**18 of your 20 posts are invisible**".
- Output: shareable audit report (public link + PDF), with the pitch CTA.

### Module 2 — Opportunity Graph (inventory)
- Podcasts (guest-accepting), newsletters (sponsor/feature/link), journalist & expert-quote requests
  (HARO-style), roundups, resource pages, community/forum threads.
- Each opportunity: authority score, audience size, topics, cadence, contact route, difficulty,
  historical response rate, freshness/expiry.

### Module 3 — Matcher
- Post ⇄ Opportunity relevance scoring: topical (embedding/TF-IDF), audience fit, authority
  ladder (don't pitch a DR-20 site to a DR-80 podcast on week 1), recency, dedupe vs. past pitches.
- Produces a ranked **Placement Plan** per post with expected-value ranking.

### Module 4 — Pitch Studio & Outreach
- Generates pitch drafts per opportunity type (podcast guest pitch, newsletter link suggestion,
  expert quote answer, resource-page add).
- Human-in-the-loop approval queue → send → sequenced follow-ups → reply classification.
- Guardrails: per-domain send caps, no PBN/paid-link behavior, disclosure-compliant copy.

### Module 5 — Placement Tracker & Proof
- Pipeline board (Queued → Pitched → Replied → Booked → Live → Verified).
- Verification: confirm the live link/mention exists; capture anchor text, DR, dofollow/nofollow.
- Before/after: earned-signal count, referring domains, rankings delta, "invisible → earned" flips.

### Module 6 — Reporting / ROI
- Client dashboard: Invisibility Score over time, placements, earned links, est. traffic value.
- Monthly report export (PDF/HTML), white-label for agency resellers.

### Module 7 — Billing & Accounts
- Audit ($X one-time) → subscription tiers (Starter/Growth/Agency) with placement quotas.

## Stack (v0 proposal)
- Next.js 16 App Router + TypeScript + Tailwind v4 + shadcn/ui, deployed on Vercel.
- Postgres (Neon) + Drizzle ORM.
- Background work: Vercel Cron + route handlers (queue table).
- AI: optional Anthropic API for pitch drafting/topic extraction; deterministic fallbacks so the
  app is fully functional with zero API keys (demo mode).
- Auth: email magic-link style demo auth / seeded demo accounts.
- Repo: private, `anchitjaincfa/offpage`. No local `node_modules` — Vercel builds from source.

## Open questions for Codex debate
1. Is the demo the *product* or a *pitch*? How much should be real vs. seeded?
2. Real crawling from Vercel functions — feasible/legal/rate-limited? Fallback?
3. Where do opportunities come from without paid APIs (Listen Notes, BuzzSumo, Ahrefs)?
4. Is the "earned signal" detection possible without a backlink index (Ahrefs/Majestic are paid)?
5. Scope: how many modules can be built well vs. a shallow 7-module shell?
6. Monorepo vs single app. DB choice. Auth choice.
7. Compliance: outreach automation = spam risk; what guardrails belong in the product?
