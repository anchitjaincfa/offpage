#!/usr/bin/env python3
"""Parse awesome-newsletters / awesome-weekly READMEs into a real newsletter inventory."""
import re, os, json, urllib.parse
from datetime import datetime, timezone

RAW = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(RAW), "opportunities")
os.makedirs(OUT, exist_ok=True)
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

SOURCES = [
    ("zudochkin/awesome-newsletters", "nl_zudochkin.md",
     "https://raw.githubusercontent.com/zudochkin/awesome-newsletters/master/README.md",
     "https://github.com/zudochkin/awesome-newsletters"),
    ("jondot/awesome-weekly", "nl_jondot.md",
     "https://raw.githubusercontent.com/jondot/awesome-weekly/master/README.md",
     "https://github.com/jondot/awesome-weekly"),
]

# Topic buckets we actually care about for Offpage matching (posthog/kcd/cloudflare).
RELEVANT = {
    "general web development", "javascript", "react", "css", "design", "html5",
    "graphql", "general section", "node.js", "python", "go", "rust", "devops",
    "security", "startups", "marketing", "product", "data science", "machine learning",
    "programming", "languages", "web", "devops & cloud", "front end", "frontend",
    "testing", "mobile", "business", "seo", "growth", "saas", "management", "ai",
    "svelte", "vuejs", "typescript", "databases", "misc", "other", "tools",
    "cloud", "sre", "performance", "accessibility", "engineering",
}

LINK = re.compile(r"^\s*[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*[-–—:.,]?\s*(.*)$")
HEAD = re.compile(r"^(#{2,4})\s+(.+?)\s*$")
TOC = re.compile(r"\]\(#")


def parse(path):
    rows = []
    cat, sub = None, None
    in_toc = True
    for line in open(os.path.join(RAW, path), encoding="utf-8", errors="replace"):
        h = HEAD.match(line)
        if h:
            in_toc = False
            lvl, name = len(h.group(1)), h.group(2).strip()
            name = re.sub(r"\[|\]|\(#.*?\)", "", name).strip()
            if lvl <= 2:
                cat, sub = name, None
            elif lvl == 3:
                sub = name
            else:
                sub = name
            continue
        m = LINK.match(line)
        if not m:
            continue
        name, url, desc = m.group(1).strip(), m.group(2).strip(), (m.group(3) or "").strip()
        if url.startswith("#") or TOC.search(line):
            continue
        if in_toc:
            continue
        if not url.startswith("http"):
            continue
        rows.append({"name": name, "url": url, "category": cat, "subcategory": sub,
                     "description": desc or None})
    return rows


def substack_sub(url):
    try:
        host = urllib.parse.urlparse(url).netloc.lower()
    except Exception:
        return None
    if host.endswith(".substack.com"):
        return host.split(".substack.com")[0]
    return None


def score(r):
    """Prefer entries relevant to the three seeded sites' topics."""
    blob = " ".join(filter(None, [r["name"], r["category"], r["subcategory"], r["description"] or ""])).lower()
    s = 0
    for kw in ("javascript", "react", "web", "front", "css", "node", "python", "go ",
               "rust", "devops", "cloud", "security", "startup", "saas", "market",
               "product", "design", "data", "ai", "seo", "growth", "engineer",
               "developer", "typescript", "performance", "test"):
        if kw in blob:
            s += 1
    cs = (r["subcategory"] or r["category"] or "").lower()
    if cs in RELEVANT:
        s += 3
    if substack_sub(r["url"]):
        s += 1
    return s


if __name__ == "__main__":
    all_rows, per_source = [], {}
    for slug, path, rawurl, repo in SOURCES:
        rows = parse(path)
        per_source[slug] = len(rows)
        for r in rows:
            r["sourceList"] = slug
            r["sourceUrl"] = rawurl
            r["sourceRepo"] = repo
        all_rows += rows
        print(slug, len(rows))

    seen, deduped = set(), []
    for r in sorted(all_rows, key=score, reverse=True):
        host = urllib.parse.urlparse(r["url"]).netloc.lower().replace("www.", "")
        key = (host, r["name"].lower())
        if host in seen:
            continue
        seen.add(host)
        sub = substack_sub(r["url"])
        deduped.append({
            "id": "nl-" + re.sub(r"[^a-z0-9]+", "-", host).strip("-"),
            "name": r["name"],
            "url": r["url"],
            "domain": host,
            "topic": r["subcategory"] or r["category"],
            "category": r["category"] or r["subcategory"],
            "description": r["description"],
            "substackSubdomain": sub,
            "platform": "substack" if sub else None,
            "sourceList": r["sourceList"],
            "sourceUrl": r["sourceUrl"],
            "sourceRepo": r["sourceRepo"],
            "capturedAt": NOW,
        })

    # Stratified pick: round-robin across topics so the inventory spans all three
    # seeded sites' subject areas instead of collapsing into frontend-only.
    buckets = {}
    for d0 in deduped:
        buckets.setdefault((d0["topic"] or d0["category"] or "Other"), []).append(d0)
    keep, rnd = [], 0
    while len(keep) < 80 and rnd < 30:
        added = False
        for k in sorted(buckets):
            if rnd < len(buckets[k]) and len(keep) < 80:
                keep.append(buckets[k][rnd])
                added = True
        if not added:
            break
        rnd += 1
    keep.sort(key=lambda x: (x["category"] or "", x["topic"] or "", x["name"]))
    obj = {
        "capturedAt": NOW,
        "synthetic": False,
        "sources": [
            {"list": s, "repo": repo, "rawUrl": rawurl, "linksParsed": per_source[s]}
            for s, path, rawurl, repo in SOURCES
        ],
        "note": "Parsed from the public awesome-list READMEs on raw.githubusercontent.com. Entries are real, community-curated newsletters; URLs were NOT liveness-checked (some awesome-list entries are years old and may 404).",
        "totalParsed": len(all_rows),
        "totalAfterDedupe": len(deduped),
        "count": len(keep),
        "substackCount": sum(1 for k in keep if k["substackSubdomain"]),
        "newsletters": keep,
    }
    p = os.path.join(OUT, "newsletters.json")
    json.dump(obj, open(p, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    print("wrote", p, len(keep))
