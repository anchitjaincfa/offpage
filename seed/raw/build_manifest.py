#!/usr/bin/env python3
"""Part 5 — manifest.json: what was produced, what was live-captured, what failed."""
import json, os, glob
from datetime import datetime, timezone
from collections import defaultdict

RAW = os.path.dirname(os.path.abspath(__file__))
SEED = os.path.dirname(RAW)
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def rel(p):
    return os.path.relpath(p, SEED)


def size(p):
    return os.path.getsize(p)


files = []
sites_summary, probes_summary = [], []

for p in sorted(glob.glob(os.path.join(SEED, "sites", "*.json"))):
    d = json.load(open(p, encoding="utf-8"))
    files.append({
        "path": rel(p), "kind": "site-inventory", "records": len(d["posts"]),
        "recordType": "posts", "bytes": size(p), "capturedAt": d["capturedAt"],
        "provenance": "live-captured", "synthetic": False,
        "sourceUrl": d["discovery"]["sourceUrl"], "method": d["discovery"]["method"],
    })
    wc = [x["wordCount"] for x in d["posts"] if x.get("wordCount")]
    sites_summary.append({
        "slug": d["slug"], "domain": d["domain"], "sizeClass": d.get("sizeClass"),
        "posts": len(d["posts"]),
        "oldestPost": min(x["publishedAt"] for x in d["posts"]),
        "newestPost": max(x["publishedAt"] for x in d["posts"]),
        "postsWithWordCount": len(wc),
        "medianWordCount": sorted(wc)[len(wc) // 2] if wc else None,
        "discovery": d["discovery"]["method"],
    })

probe_totals = defaultdict(lambda: defaultdict(int))
cc_headline = []
for p in sorted(glob.glob(os.path.join(SEED, "probes", "*.json"))):
    d = json.load(open(p, encoding="utf-8"))
    files.append({
        "path": rel(p), "kind": "probe-results", "records": len(d["probeRuns"]),
        "recordType": "probeRuns", "bytes": size(p), "capturedAt": d["capturedAt"],
        "provenance": "live-captured", "synthetic": False,
        "sourceUrl": None, "method": "http probes",
    })
    for probe, counts in d["summary"].items():
        for st, n in counts.items():
            probe_totals[probe][st] += n
    probes_summary.append({"site": d["site"], "domain": d["domain"],
                           "postsProbed": d["postsProbedCount"],
                           "probeRuns": len(d["probeRuns"]), "summary": d["summary"]})
    dom_cc = next((r for r in d["probeRuns"]
                   if r["probe"] == "commoncrawl-referrals" and r["scope"] == "domain"), None)
    if dom_cc:
        cc_headline.append({
            "site": d["site"], "domain": d["domain"], "status": dom_cc["status"],
            "recordsScanned": dom_cc.get("recordsScanned"),
            "recordsWithQueryString": dom_cc.get("recordsWithQueryString"),
            "distinctReferrerValues": dom_cc.get("distinctReferrerValues"),
            "distinctExternalNamedReferrers": dom_cc.get("distinctExternalNamedReferrers"),
            "referralParamsFound": dom_cc.get("referralParamsFound"),
            "ccIndexesQueried": [i["index"] for i in dom_cc.get("ccIndexesQueried", [])],
            "postsWithReferralEvidence": sum(
                1 for r in d["probeRuns"]
                if r["probe"] == "commoncrawl-referrals" and r["scope"] == "post"
                and r["status"] == "HIT"),
            "topExternalReferrers": [
                {"referrer": h["referrer"], "param": h["param"], "captures": h["captures"],
                 "distinctPostPaths": h.get("distinctPostPaths")}
                for h in dom_cc["hits"]
                if h["looksLikeExternalDomain"] and h["isNamedSource"]][:15],
        })

opp = {}
for name in ("podcasts", "newsletters", "quote-requests"):
    p = os.path.join(SEED, "opportunities", name + ".json")
    if not os.path.exists(p):
        continue
    d = json.load(open(p, encoding="utf-8"))
    key = {"podcasts": "podcasts", "newsletters": "newsletters",
           "quote-requests": "quoteRequests"}[name]
    files.append({
        "path": rel(p), "kind": "opportunity-inventory", "records": len(d[key]),
        "recordType": key, "bytes": size(p), "capturedAt": d["capturedAt"],
        "provenance": "synthetic" if d.get("synthetic") else "live-captured",
        "synthetic": bool(d.get("synthetic")),
        "sourceUrl": d.get("source") or (d.get("sources") or [{}])[0].get("rawUrl"),
        "method": "itunes-search-api + rss" if name == "podcasts"
                  else ("github-raw-markdown" if name == "newsletters" else "authored"),
    })
    opp[name] = len(d[key])
    if name == "podcasts":
        opp["podcastsEnriched"] = d["enrichedShows"]
        opp["podcastsEnrichmentOk"] = d["enrichmentOk"]
        ok = [s for s in d["podcasts"] if s["feedEnrichment"] and s["feedEnrichment"]["status"] == "OK"]
        opp["podcastsWithOwnerEmail"] = sum(1 for s in ok if s["feedEnrichment"]["ownerEmail"])
        opp["podcastsLikelyAcceptGuests"] = sum(
            1 for s in ok if s["feedEnrichment"]["guestPattern"]["likelyAcceptsGuests"])
    if name == "newsletters":
        opp["newslettersOnSubstack"] = d["substackCount"]

cc_log = json.load(open(os.path.join(RAW, "cc_fetch_log.json"), encoding="utf-8")) \
    if os.path.exists(os.path.join(RAW, "cc_fetch_log.json")) else []

manifest = {
    "product": "Offpage",
    "corpusVersion": "0.1.0",
    "generatedAt": NOW,
    "captureDate": "2026-07-25",
    "requiresApiKeys": False,
    "userAgent": "OffpageBot/0.1 (+https://github.com/anchitjaincfa/offpage)",
    "totals": {
        "files": len(files),
        "sites": len(sites_summary),
        "posts": sum(s["posts"] for s in sites_summary),
        "probeRuns": sum(p["probeRuns"] for p in probes_summary),
        "podcasts": opp.get("podcasts", 0),
        "newsletters": opp.get("newsletters", 0),
        "quoteRequests": opp.get("quote-requests", 0),
        "bytes": sum(f["bytes"] for f in files),
    },
    "files": files,
    "sites": sites_summary,
    "probes": {
        "byProbeAcrossAllSites": {k: dict(v) for k, v in probe_totals.items()},
        "bySite": probes_summary,
    },
    "commonCrawlReferralMining": {
        "headline": "This is the money signal for Offpage — named external referrers "
                    "recovered from ref= / utm_source= query strings in Common Crawl CDX "
                    "captures, per post path.",
        "indexesUsed": ["CC-MAIN-2026-25", "CC-MAIN-2026-21", "CC-MAIN-2026-17"],
        "indexDiscovery": "https://index.commoncrawl.org/collinfo.json",
        "paramsMined": ["ref", "utm_source", "source", "via", "referrer", "r"],
        "fetchLog": cc_log,
        "perSite": cc_headline,
    },
    "opportunities": opp,
    "sourceStatus": [
        {"source": "iTunes Search API", "url": "https://itunes.apple.com/search",
         "status": "LIVE", "keyRequired": False,
         "note": "10 topic queries, 50 results each, all returned 200."},
        {"source": "Podcast RSS feeds", "url": "(per-show feedUrl)", "status": "LIVE",
         "keyRequired": False,
         "note": f"{opp.get('podcastsEnriched', 0)} feeds fetched at ~1 req/sec; "
                 f"{opp.get('podcastsEnrichmentOk', 0)} parsed OK, the rest returned non-200 (dead/moved feeds)."},
        {"source": "HN Algolia", "url": "https://hn.algolia.com/api/v1/search",
         "status": "LIVE", "keyRequired": False, "note": "No blocking observed."},
        {"source": "Wikipedia exturlusage", "url": "https://en.wikipedia.org/w/api.php",
         "status": "LIVE", "keyRequired": False,
         "note": "One domain-level call per site covers all posts."},
        {"source": "Wayback CDX", "url": "https://web.archive.org/cdx/search/cdx",
         "status": "LIVE", "keyRequired": False,
         "note": "Slow (multi-second per call) but no blocking at ~1 req/sec."},
        {"source": "Common Crawl CDX", "url": "https://index.commoncrawl.org/",
         "status": "LIVE-WITH-FLAKINESS", "keyRequired": False,
         "note": "Frequent 502/504 under load; needed exponential backoff and retries, "
                 "and three responses arrived truncated mid-line and had to be re-fetched. "
                 "A production Offpage crawler MUST validate that the last CDX line parses."},
        {"source": "GitHub issue search", "url": "https://api.github.com/search/issues",
         "status": "LIVE", "keyRequired": False,
         "note": "Unauthenticated: 10 req/min and only the first 1000 results are reachable. "
                 "Results are noisy — the query is a substring match so unrelated repos surface."},
        {"source": "zudochkin/awesome-newsletters", "url":
         "https://raw.githubusercontent.com/zudochkin/awesome-newsletters/master/README.md",
         "status": "LIVE", "keyRequired": False, "note": "305 links parsed."},
        {"source": "jondot/awesome-weekly", "url":
         "https://raw.githubusercontent.com/jondot/awesome-weekly/master/README.md",
         "status": "LIVE", "keyRequired": False,
         "note": "97 links parsed; list is old, many URLs are http:// and may 404."},
        {"source": "HARO successors (Connectively / Featured / Qwoted / SourceBottle / "
                   "Help a B2B Writer)", "url": None, "status": "BLOCKED",
         "keyRequired": False,
         "note": "NOT CAPTURED. All are email-only, login-gated or bot-blocked. "
                 "seed/opportunities/quote-requests.json is therefore 100% synthetic and "
                 "every record carries synthetic:true plus a note. Do not present these as "
                 "real opportunities in the product."},
        {"source": "blog.plausible.io", "url": "https://blog.plausible.io/robots.txt",
         "status": "DEAD", "keyRequired": False,
         "note": "Considered as a mid-size candidate; DNS does not resolve. Substituted posthog.com."},
        {"source": "www.mattlayman.com", "url": "https://www.mattlayman.com/robots.txt",
         "status": "NO-SITEMAP", "keyRequired": False,
         "note": "Considered as the indie candidate; robots.txt has no Sitemap directive. "
                 "Substituted kentcdodds.com."},
    ],
    "knownLimitations": [
        "kentcdodds.com posts have no wordCount: its RSS carries no content:encoded and post "
        "bodies are client-rendered. publishedAt is date-only in the feed and is normalised to 00:00:00Z.",
        "posthog.com pubDate is also date-only (00:00:00Z) in the feed.",
        "Common Crawl coverage is a sample, not a census — a MISS means 'no evidence in these "
        "three crawls', never 'nobody linked to it'.",
        "Newsletter URLs from the awesome-lists were not liveness-checked; some are years stale.",
        "GitHub issue search is a raw substring match and includes false positives.",
        "Probe subset is the newest 25 posts per site, not the full inventory.",
    ],
}

p = os.path.join(SEED, "manifest.json")
json.dump(manifest, open(p, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
print("wrote", p)
print(json.dumps(manifest["totals"], indent=2))
print(json.dumps({k: dict(v) for k, v in probe_totals.items()}, indent=2))
for c in cc_headline:
    print(c["site"], c["distinctExternalNamedReferrers"], "external referrers,",
          c["postsWithReferralEvidence"], "posts with evidence")
