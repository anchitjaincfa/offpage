#!/usr/bin/env python3
"""Widen the two probes that cost one request per SITE (not per post) to cover the
full post inventory. HN Algolia / Wayback / GitHub stay on the 25-post subset
because they are one request per post.

Common Crawl referral mining and Wikipedia exturlusage both come from a single
domain-wide response, so restricting them to 25 posts threw away real evidence
for free. This re-derives them across every post in the inventory.
"""
import json, os, sys
from collections import defaultdict

RAW = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, RAW)
import probes as P

SEED = os.path.dirname(RAW)

for slug in ("posthog", "kentcdodds", "cloudflare"):
    pp = os.path.join(SEED, "probes", slug + ".json")
    site = json.load(open(os.path.join(SEED, "sites", slug + ".json"), encoding="utf-8"))
    d = json.load(open(pp, encoding="utf-8"))
    allposts = site["posts"]

    kept = [r for r in d["probeRuns"]
            if r["probe"] not in ("commoncrawl-referrals", "wikipedia-exturlusage")]
    print(f"== {slug}: kept {len(kept)} runs, re-deriving cc + wikipedia over {len(allposts)} posts")

    wiki = P.probe_wikipedia(site, allposts)
    cc = P.probe_commoncrawl(site, allposts)
    runs = kept + wiki + cc

    order = {"hn-algolia": 0, "wikipedia-exturlusage": 1, "wayback-cdx": 2,
             "commoncrawl-referrals": 3, "github-issues": 4}
    runs.sort(key=lambda r: (order.get(r["probe"], 9), 0 if r["scope"] == "domain" else 1,
                             r.get("postUrl") or ""))

    by = defaultdict(lambda: defaultdict(int))
    for r in runs:
        by[r["probe"]][r["status"]] += 1

    subset = [r["postUrl"] for r in runs
              if r["probe"] == "hn-algolia" and r["scope"] == "post"]
    d["probeCoverage"] = {
        "perPostRequestProbes": {
            "probes": ["hn-algolia", "wayback-cdx"],
            "posts": len(subset),
            "selection": "newest 25 posts in the inventory, by publishedAt descending",
            "reason": "one HTTP request per post; capped to stay polite",
        },
        "perSiteRequestProbes": {
            "probes": ["wikipedia-exturlusage", "commoncrawl-referrals"],
            "posts": len(allposts),
            "selection": "every post in the inventory",
            "reason": "a single domain-wide response covers all posts, so no extra requests were needed",
        },
        "domainOnlyProbes": {"probes": ["github-issues"], "posts": 0},
    }
    d["postsProbed"] = subset
    d["postsProbedCount"] = len(subset)
    d["summary"] = {k: dict(v) for k, v in by.items()}
    d["probeRuns"] = runs
    json.dump(d, open(pp, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    print("   wrote", pp, len(runs), "runs", json.dumps(d["summary"]))
