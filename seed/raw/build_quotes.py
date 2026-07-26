#!/usr/bin/env python3
"""Part 4 — SYNTHETIC expert/journalist quote requests.

These are authored, not captured. Every live HARO successor (Connectively/
Featured/Qwoted/SourceBottle/HelpAB2BWriter) is either email-only, bot-blocked,
or behind login, so there is no zero-key public source to capture from.
Every record is flagged synthetic:true and carries a note.
"""
import json, os
from datetime import datetime, timezone, timedelta

RAW = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(RAW), "opportunities")
os.makedirs(OUT, exist_ok=True)
TODAY = datetime(2026, 7, 25, tzinfo=timezone.utc)
NOW = TODAY.strftime("%Y-%m-%dT%H:%M:%SZ")

NOTE = ("SYNTHETIC / illustrative only. Not captured from any live source. HARO's "
        "successors (Connectively, Featured, Qwoted, SourceBottle, Help a B2B Writer) "
        "are email-only, login-gated or bot-blocked, so no zero-API-key public capture "
        "exists. Shapes and tone are modelled on real HARO-style queries; the outlet "
        "names are real publications but the journalists, queries and deadlines are "
        "invented and must never be presented to a user as a real opportunity.")

# (outlet, journalist, query, topics, days_out, requirements, difficulty)
ROWS = [
    ("TechCrunch", "Dana Whitfield",
     "Looking for product leaders who killed a feature that users actively asked for. Want the decision framework and what the churn actually looked like 90 days later.",
     ["product management", "b2b saas", "startup"], 4,
     "Named attribution, title + company, must have been VP Product or above at the time. 150-250 words.", "hard"),
    ("The Information", "Marcus Oyelaran",
     "Reporting on the shift from seat-based to usage-based pricing at dev-tools companies. Need founders or CFOs who have made the switch and can share directional revenue impact.",
     ["b2b saas", "devtools", "pricing"], 6,
     "On the record. Directional numbers acceptable (percentages, not absolutes). Must be a company with >$1M ARR.", "hard"),
    ("Ars Technica", "Priya Raghunathan",
     "Post-quantum cryptography rollouts: seeking engineers who have shipped ML-KEM or ML-DSA into a production TLS stack. What broke?",
     ["security", "cryptography", "infrastructure"], 5,
     "Technical depth required. Willing to be quoted with employer named. Happy to do a 20-min call instead of written.", "hard"),
    ("Smashing Magazine", "Tomás Aguilar",
     "Writing a piece on testing philosophy in 2026. Want practitioners who abandoned a heavy unit-test suite for integration/E2E and can explain the tradeoff honestly.",
     ["testing", "javascript", "developer experience"], 9,
     "Written answers fine. Include a link to your own writing on the topic if you have one.", "easy"),
    ("CSS-Tricks", "Nell Bergström",
     "Seeking front-end devs with real numbers on Core Web Vitals improvements after moving to a streaming/RSC architecture.",
     ["web performance", "javascript", "frontend"], 7,
     "Before/after LCP + INP numbers required. Screenshot of the field data is a plus.", "medium"),
    ("Forbes", "Grant Halloway",
     "Column on developer-led growth. Looking for marketing leaders at technical companies on why the traditional MQL funnel stopped working for them.",
     ["content marketing", "b2b saas", "growth"], 3,
     "Must be CMO/VP Marketing. Short bio + headshot. 100 words max per answer.", "medium"),
    ("Search Engine Land", "Iris Kowalczyk",
     "Story on how AI Overviews changed organic click-through for technical/documentation content. Need site owners with GSC data willing to share ranges.",
     ["seo", "content marketing", "ai"], 5,
     "GSC screenshots (can be anonymised). Site must get >50k organic sessions/mo.", "medium"),
    ("The Register", "Colin Fairweather",
     "Chasing comment on the operational cost of running your own edge/CDN vs buying it. Anyone who has done the build-vs-buy math recently?",
     ["infrastructure", "cloud", "devops"], 4,
     "Can be on background if the numbers are specific. Prefer someone who has done both.", "medium"),
    ("Product Hunt Daily", "Sasha Vermeulen",
     "Round-up of analytics tooling for small teams. Want honest takes on what you actually stopped using and why.",
     ["b2b saas", "product management", "devtools"], 10,
     "Two to three sentences. Founder or IC both fine.", "easy"),
    ("VentureBeat", "Aaron Delacroix",
     "Looking for engineering leaders on how AI coding assistants changed code review load. Especially interested in teams where review time went UP.",
     ["ai", "developer experience", "engineering management"], 6,
     "Named quote. Team size and stack. Anecdote preferred over opinion.", "medium"),
    ("Wired", "Jules Ferreira",
     "Feature on internet outage reporting. Seeking network engineers who have written a public post-mortem and can talk about the internal politics of publishing one.",
     ["infrastructure", "security", "engineering management"], 8,
     "Must have a published post-mortem you can link to. 20-min call.", "hard"),
    ("Indie Hackers Newsletter", "Bea Onwuka",
     "Solo founders: what is the smallest thing you shipped that produced the largest revenue jump? Numbers welcome, vanity metrics not.",
     ["indie hacker", "startup", "b2b saas"], 12,
     "MRR figure required (can be a range). Screenshot optional but boosts selection odds.", "easy"),
    ("Fast Company", "Ronan Beaumont",
     "Piece on remote-first engineering culture at scale. Want managers who tried and abandoned synchronous standups.",
     ["engineering management", "startup", "remote work"], 7,
     "Company of 50+ people. Named attribution.", "medium"),
    ("InfoQ", "Hana Steinberg",
     "Looking for practitioners on SQLite-at-the-edge architectures — LiteFS, Turso, D1. Especially failure modes at scale.",
     ["databases", "infrastructure", "devtools"], 6,
     "Production experience only, no side projects. Technical detail expected.", "hard"),
    ("Content Marketing Institute", "Delia Marchetti",
     "Seeking content leads who measure distribution rather than publishing volume. What is on your dashboard?",
     ["content marketing", "seo", "b2b saas"], 9,
     "Name your actual metrics. A dashboard screenshot is ideal.", "easy"),
    ("Stack Overflow Blog", "Emeka Boateng",
     "How did your team decide between a monorepo and polyrepo in 2026, and would you make the same call again?",
     ["developer experience", "devtools", "engineering management"], 11,
     "Written, 200 words. Include repo count and team size.", "easy"),
    ("Protocol Beat (newsletter)", "Marta Lindqvist",
     "Sourcing comment on BGP security after recent route-leak incidents. Prefer people who operate an ASN.",
     ["security", "infrastructure", "networking"], 3,
     "Must operate or have operated a production ASN. Can be anonymous with verification.", "hard"),
    ("MarTech", "Yusuf Rahimi",
     "Story on attribution after third-party cookie deprecation. Want marketers using server-side or first-party-only measurement.",
     ["content marketing", "growth", "analytics"], 5,
     "Named quote, company named. Willing to describe the stack.", "medium"),
    ("Increment", "Sophie Ardanuy",
     "Issue on incident response. Looking for anyone whose on-call rotation went from hell to humane — what specifically changed?",
     ["engineering management", "devops", "infrastructure"], 14,
     "Longer form (400-600 words) — this is a contributed-essay slot, not a quote.", "hard"),
    ("The New Stack", "Bram Vos",
     "Seeking users of open-source product analytics who self-host. What does the operational burden actually look like?",
     ["b2b saas", "devops", "analytics"], 6,
     "Self-hosted only. Instance size + team headcount devoted to it.", "medium"),
    ("Lenny's Newsletter (guest post pitch)", "Editorial desk",
     "Open call: teardown-style pieces on a pricing or packaging change with the actual before/after data.",
     ["product management", "b2b saas", "pricing"], 21,
     "Full draft, not a pitch. Data must be real and shareable.", "hard"),
    ("Business Insider", "Nadine Okoro",
     "Reporting on developer-tool spend cuts. Want engineering or finance leaders who consolidated their SaaS stack this year.",
     ["b2b saas", "devtools", "startup"], 4,
     "Named. Approximate savings figure. No vendor-supplied quotes.", "medium"),
    ("A List Apart", "Ivo Kruger",
     "Accessibility in component libraries — seeking maintainers who retrofitted a11y into an existing design system.",
     ["frontend", "design", "accessibility"], 13,
     "Written, with code examples. Public repo strongly preferred.", "medium"),
    ("Hacker Noon", "Zainab Al-Hassan",
     "Looking for indie devs monetising open source in 2026 — sponsorware, dual license, hosted. What actually paid?",
     ["indie hacker", "open source", "startup"], 10,
     "Revenue range required. Two to four paragraphs.", "easy"),
    ("Modern Retail", "Teddy Pashkov",
     "Sourcing DTC operators on headless commerce migrations that did NOT pay off.",
     ["ecommerce", "web performance", "startup"], 5,
     "Must be willing to say what went wrong on the record.", "medium"),
    ("SaaStr Blog", "Corinne Bettencourt",
     "Seeking founders on their first enterprise deal — what the security review actually demanded.",
     ["b2b saas", "security", "startup"], 8,
     "ACV range. What compliance artifacts you had to produce.", "easy"),
    ("Dev Interrupted (podcast + blog)", "Kai Lindenbaum",
     "Guest slot: engineering leaders on measuring developer productivity without weaponising the metrics.",
     ["engineering management", "developer experience", "devtools"], 16,
     "45-min recorded conversation. Director+ level.", "medium"),
    ("The Verge", "Ashlyn Moreau",
     "Comment wanted on browser-level AI features and what they do to web analytics accuracy.",
     ["analytics", "ai", "frontend"], 3,
     "Fast turnaround — same-day reply needed. Two sentences is fine.", "easy"),
    ("Growth Unhinged (newsletter)", "Editorial desk",
     "Looking for B2B teams who got real pipeline from podcast guesting. Want the tracking methodology, not just vibes.",
     ["content marketing", "b2b saas", "growth"], 12,
     "Show your attribution model. Named company.", "medium"),
    ("Console.dev (newsletter)", "Editorial desk",
     "Rolling call for developer tools to feature. Maintainers welcome to submit.",
     ["devtools", "open source", "developer experience"], 30,
     "Working tool, public docs, no waitlist-only products.", "easy"),
    ("TLDR Newsletter", "Editorial desk",
     "Rolling submissions for technical deep-dives with original data or benchmarks.",
     ["devtools", "infrastructure", "ai"], 30,
     "Original analysis only. No vendor content marketing.", "medium"),
    ("Nieman Lab", "Owen Kirchner",
     "Looking for publishers on how AI crawlers changed their robots.txt and bot-blocking posture.",
     ["seo", "security", "content marketing"], 7,
     "Named organisation. Willing to share the robots.txt diff.", "medium"),
    ("Sifted", "Amara Diallo",
     "European SaaS founders on go-to-market differences vs the US. Especially anyone who tried US-first and retreated.",
     ["b2b saas", "startup", "growth"], 9,
     "EU-headquartered. Named quote.", "medium"),
    ("Practical Ecommerce", "Rosalind Tan",
     "Store owners: what did Core Web Vitals work actually do to your conversion rate?",
     ["ecommerce", "web performance", "seo"], 6,
     "Before/after CVR. Platform named.", "easy"),
    ("Software Engineering Daily", "Jonah Rittenberg",
     "Guest booking: episodes on observability cost control. Prefer practitioners over vendors.",
     ["devops", "infrastructure", "engineering management"], 20,
     "60-min recorded interview. No product pitches.", "medium"),
]


def rec(i, r):
    outlet, jrn, query, topics, days, req, diff = r
    return {
        "id": f"qr-{i:03d}",
        "synthetic": True,
        "note": NOTE,
        "outlet": outlet,
        "journalistName": jrn,
        "query": query,
        "topics": topics,
        "postedAt": NOW,
        "deadline": (TODAY + timedelta(days=days)).strftime("%Y-%m-%dT23:59:59Z"),
        "deadlineDaysFromCapture": days,
        "requirements": req,
        "difficulty": diff,
        "responseMethod": "email-via-platform",
        "sourcePlatform": "synthetic (HARO-style)",
    }


if __name__ == "__main__":
    items = [rec(i + 1, r) for i, r in enumerate(ROWS)]
    obj = {
        "capturedAt": NOW,
        "synthetic": True,
        "note": NOTE,
        "liveCaptureAttempted": [
            {"source": "connectively.us", "result": "not captured",
             "reason": "HARO successor; queries delivered by email to registered sources only, no public feed"},
            {"source": "featured.com", "result": "not captured",
             "reason": "question list requires an authenticated expert account"},
            {"source": "qwoted.com", "result": "not captured",
             "reason": "login-gated; public pages bot-blocked"},
            {"source": "sourcebottle.com", "result": "not captured",
             "reason": "email digest only; no public JSON/RSS endpoint"},
            {"source": "helpab2bwriter.com", "result": "not captured",
             "reason": "email-only distribution"},
        ],
        "count": len(items),
        "quoteRequests": items,
    }
    p = os.path.join(OUT, "quote-requests.json")
    json.dump(obj, open(p, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    print("wrote", p, len(items))
