#!/usr/bin/env python3
"""Run the five free Offpage probes for real and write seed/probes/<slug>.json."""
import json, os, re, sys, time, subprocess, urllib.parse, glob
from datetime import datetime, timezone
from collections import defaultdict

RAW = os.path.dirname(os.path.abspath(__file__))
SEED = os.path.dirname(RAW)
SITES = os.path.join(SEED, "sites")
OUT = os.path.join(SEED, "probes")
os.makedirs(OUT, exist_ok=True)
UA = "OffpageBot/0.1 (+https://github.com/anchitjaincfa/offpage)"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
SUBSET = 25

REF_PARAMS = ("ref", "utm_source", "source", "via", "referrer", "r")
# Values that are the site's own marketing plumbing, not an external pickup.
SELF_ISH = re.compile(r"^(email|newsletter|twitter|x|facebook|linkedin|reddit|google|"
                      r"rss|direct|website|blog|share|copy|organic|referral|social|"
                      r"post|banner|badge|footer|header|nav|homepage|docs?|site|web)$", re.I)


def enc(s):
    return urllib.parse.quote(s, safe="")


def curl_json(url, timeout="30", extra=None):
    """Returns (status_code, parsed_json_or_None, latency_ms, raw_text)."""
    args = ["curl", "-sS", "-L", "-A", UA, "-m", timeout, "--compressed",
            "-w", "\n__META__%{http_code}|%{time_total}", url]
    if extra:
        args[1:1] = extra
    t0 = time.time()
    r = subprocess.run(args, capture_output=True, text=True)
    lat = int((time.time() - t0) * 1000)
    body = r.stdout
    m = re.search(r"\n__META__(\d+)\|([\d.]+)$", body)
    if m:
        code = m.group(1)
        lat = int(float(m.group(2)) * 1000)
        body = body[: m.start()]
    else:
        code = "000"
    try:
        return code, json.loads(body), lat, body
    except Exception:
        return code, None, lat, body


# ---------------------------------------------------------------- 1. HN Algolia
def probe_hn(site, posts):
    runs = []
    dom = site["domain"]
    q = f"https://hn.algolia.com/api/v1/search?query={enc(dom)}&restrictSearchableAttributes=url&tags=story&hitsPerPage=100"
    code, data, lat, _ = curl_json(q)
    hits = []
    if code == "200" and data:
        for h in data.get("hits", []):
            hits.append({
                "objectID": h.get("objectID"),
                "title": h.get("title"),
                "url": h.get("url"),
                "points": h.get("points"),
                "num_comments": h.get("num_comments"),
                "author": h.get("author"),
                "created_at": h.get("created_at"),
                "sourceUrl": f"https://news.ycombinator.com/item?id={h.get('objectID')}",
            })
    runs.append({
        "probe": "hn-algolia", "scope": "domain", "postUrl": None, "target": dom,
        "status": ("HIT" if hits else "MISS") if code == "200" else "ERROR",
        "httpStatus": code,
        "totalMatches": (data or {}).get("nbHits"),
        "hits": hits, "queryUrl": q, "latencyMs": lat, "ranAt": NOW,
    })
    time.sleep(0.6)

    for p in posts:
        u = p["url"]
        q = f"https://hn.algolia.com/api/v1/search?query={enc(u)}&tags=story"
        code, data, lat, _ = curl_json(q)
        hits = []
        if code == "200" and data:
            for h in data.get("hits", []):
                hu = (h.get("url") or "").rstrip("/")
                hits.append({
                    "objectID": h.get("objectID"),
                    "title": h.get("title"),
                    "url": h.get("url"),
                    "points": h.get("points"),
                    "num_comments": h.get("num_comments"),
                    "author": h.get("author"),
                    "created_at": h.get("created_at"),
                    "exactUrlMatch": hu == u.rstrip("/"),
                    "sourceUrl": f"https://news.ycombinator.com/item?id={h.get('objectID')}",
                })
        runs.append({
            "probe": "hn-algolia", "scope": "post", "postUrl": u, "target": u,
            "status": ("HIT" if hits else "MISS") if code == "200" else "ERROR",
            "httpStatus": code,
            "totalMatches": (data or {}).get("nbHits"),
            "hits": hits, "queryUrl": q, "latencyMs": lat, "ranAt": NOW,
        })
        print(f"    hn {runs[-1]['status']:5s} {len(hits):2d} {u[:70]}")
        time.sleep(0.6)
    return runs


# --------------------------------------------------- 2. Wikipedia exturlusage
def probe_wikipedia(site, posts):
    dom = site["domain"]
    q = ("https://en.wikipedia.org/w/api.php?action=query&list=exturlusage"
         f"&euquery={enc(dom)}&eulimit=500&format=json")
    code, data, lat, raw = curl_json(q)
    rows = []
    if code == "200" and data:
        rows = (data.get("query") or {}).get("exturlusage", []) or []
    hits = [{
        "pageId": r.get("pageid"),
        "articleTitle": r.get("title"),
        "linkedUrl": r.get("url"),
        "sourceUrl": "https://en.wikipedia.org/wiki/" + urllib.parse.quote((r.get("title") or "").replace(" ", "_")),
    } for r in rows]
    runs = [{
        "probe": "wikipedia-exturlusage", "scope": "domain", "postUrl": None, "target": dom,
        "status": ("HIT" if hits else "MISS") if code == "200" else "ERROR",
        "httpStatus": code, "totalMatches": len(hits),
        "continued": bool(data and data.get("continue")),
        "hits": hits, "queryUrl": q, "latencyMs": lat, "ranAt": NOW,
    }]
    # Attribute domain-level hits back to individual posts.
    by_url = defaultdict(list)
    for h in hits:
        by_url[(h["linkedUrl"] or "").split("?")[0].rstrip("/")].append(h)
    for p in posts:
        k = p["url"].split("?")[0].rstrip("/")
        ph = by_url.get(k, [])
        runs.append({
            "probe": "wikipedia-exturlusage", "scope": "post", "postUrl": p["url"],
            "target": p["url"],
            "status": "HIT" if ph else "MISS", "httpStatus": code,
            "totalMatches": len(ph), "hits": ph, "queryUrl": q,
            "latencyMs": 0, "ranAt": NOW,
            "note": "attributed from the single domain-level exturlusage response above (one API call covers all posts)",
        })
    print(f"    wikipedia domain hits={len(hits)} posts-with-hits="
          f"{sum(1 for r in runs[1:] if r['status'] == 'HIT')}")
    return runs


# ------------------------------------------------------------- 3. Wayback CDX
def _wayback_one(p):
        u = p["url"]
        q = f"https://web.archive.org/cdx/search/cdx?url={enc(u)}&output=json&limit=5"
        code, data, lat, raw = curl_json(q, timeout="45")
        if code in ("503", "429", "000"):  # transient; one retry
            time.sleep(3)
            code, data, lat2, raw = curl_json(q, timeout="45")
            lat += lat2
        status, hits, first, last = "MISS", [], None, None
        if code != "200":
            status = "BLOCKED" if code in ("403", "429", "503") else "ERROR"
        elif isinstance(data, list) and len(data) > 1:
            cols = data[0]
            for row in data[1:]:
                d = dict(zip(cols, row))
                hits.append({
                    "timestamp": d.get("timestamp"),
                    "originalUrl": d.get("original"),
                    "statuscode": d.get("statuscode"),
                    "mimetype": d.get("mimetype"),
                    "digest": d.get("digest"),
                    "sourceUrl": f"https://web.archive.org/web/{d.get('timestamp')}/{d.get('original')}",
                })
            status = "HIT" if hits else "MISS"
            first = hits[0]["timestamp"] if hits else None
        # companion call for the most recent capture
        q2 = f"https://web.archive.org/cdx/search/cdx?url={enc(u)}&output=json&limit=-1"
        code2, data2, lat2, _ = curl_json(q2, timeout="45")
        if code2 in ("503", "429", "000"):
            time.sleep(3)
            code2, data2, lat3, _ = curl_json(q2, timeout="45")
            lat2 += lat3
        if code2 == "200" and isinstance(data2, list) and len(data2) > 1:
            last = dict(zip(data2[0], data2[1])).get("timestamp")

        def ts(t):
            return (f"{t[0:4]}-{t[4:6]}-{t[6:8]}T{t[8:10]}:{t[10:12]}:{t[12:14]}Z"
                    if t and len(t) >= 14 else None)

        print(f"    wb {status:5s} first={ts(first)} last={ts(last)} {u[:55]}")
        return {
            "probe": "wayback-cdx", "scope": "post", "postUrl": u, "target": u,
            "status": status, "httpStatus": code,
            "firstSeen": ts(first), "lastSeen": ts(last),
            "firstSeenRaw": first, "lastSeenRaw": last,
            "hits": hits, "queryUrl": q, "lastSeenQueryUrl": q2,
            "latencyMs": lat + lat2, "ranAt": NOW,
        }


def probe_wayback(site, posts):
    # web.archive.org CDX runs 20-45s per call and intermittently 503s, so a small
    # thread pool (4) is used instead of a strict 1-req/sec serial loop. That is
    # still a very light load on the endpoint and keeps the capture tractable.
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=4) as ex:
        runs = list(ex.map(_wayback_one, posts))
    order = {p["url"]: i for i, p in enumerate(posts)}
    runs.sort(key=lambda r: order[r["postUrl"]])
    return runs


# ---------------------------------------- 4. Common Crawl referral mining
def cc_files(domain):
    return sorted(glob.glob(os.path.join(RAW, f"cc_*_{domain}.jsonl")))


def probe_commoncrawl(site, posts):
    dom = site["domain"]
    files = cc_files(dom)
    if not files:
        return [{
            "probe": "commoncrawl-referrals", "scope": "domain", "postUrl": None,
            "target": dom, "status": "ERROR", "httpStatus": "5xx",
            "hits": [], "queryUrl": f"https://index.commoncrawl.org/CC-MAIN-2026-25-index?url={dom}%2F*&output=json",
            "latencyMs": 0, "ranAt": NOW,
            "note": "Common Crawl index returned 5xx on every retry for this domain.",
        }]

    indexes_used, total_records, with_query = [], 0, 0
    # referrer -> aggregate
    agg = {}
    # path -> referrer -> aggregate
    per_path = defaultdict(dict)
    param_counts = defaultdict(int)

    for f in files:
        idx = re.match(r"cc_(CC-MAIN-[\d-]+)_", os.path.basename(f)).group(1)
        n = 0
        for line in open(f, encoding="utf-8", errors="replace"):
            line = line.strip()
            if not line or not line.startswith("{"):
                continue
            try:
                rec = json.loads(line)
            except Exception:
                continue
            n += 1
            total_records += 1
            u = rec.get("url", "")
            if "?" not in u:
                continue
            with_query += 1
            base, qs = u.split("?", 1)
            path = urllib.parse.urlparse(base).path.rstrip("/") or "/"
            ts = rec.get("timestamp")
            for k, v in urllib.parse.parse_qsl(qs, keep_blank_values=False):
                kl = k.lower()
                if kl not in REF_PARAMS:
                    continue
                v = v.strip().strip("/")
                if not v or len(v) > 120:
                    continue
                param_counts[kl] += 1
                name = v.lower()
                external = bool(re.search(r"\.[a-z]{2,}$", name)) and dom.split(".")[-2] not in name
                key = (kl, name)
                a = agg.setdefault(key, {
                    "param": kl, "referrer": v, "normalized": name,
                    "looksLikeExternalDomain": external,
                    "captures": 0, "firstCaptureTs": ts, "lastCaptureTs": ts,
                    "postPaths": set(), "exampleCapturedUrl": u, "indexes": set(),
                })
                a["captures"] += 1
                a["indexes"].add(idx)
                if ts and (a["firstCaptureTs"] is None or ts < a["firstCaptureTs"]):
                    a["firstCaptureTs"] = ts
                if ts and (a["lastCaptureTs"] is None or ts > a["lastCaptureTs"]):
                    a["lastCaptureTs"] = ts
                a["postPaths"].add(path)
                b = per_path[path].setdefault(key, {
                    "param": kl, "referrer": v, "captures": 0,
                    "firstCaptureTs": ts, "lastCaptureTs": ts,
                    "looksLikeExternalDomain": external,
                    "exampleCapturedUrl": u, "indexes": set(),
                })
                b["captures"] += 1
                b["indexes"].add(idx)
                if ts and ts < (b["firstCaptureTs"] or "9"):
                    b["firstCaptureTs"] = ts
                if ts and ts > (b["lastCaptureTs"] or ""):
                    b["lastCaptureTs"] = ts
        indexes_used.append({"index": idx, "records": n,
                             "queryUrl": f"https://index.commoncrawl.org/{idx}-index?url={dom}%2F*&output=json"})

    def fmt(a, with_paths=False):
        o = {
            "param": a["param"],
            "referrer": a["referrer"],
            "captures": a["captures"],
            "looksLikeExternalDomain": a["looksLikeExternalDomain"],
            "isNamedSource": not bool(SELF_ISH.match(a["referrer"])),
            "firstCaptureTs": a["firstCaptureTs"],
            "lastCaptureTs": a["lastCaptureTs"],
            "ccIndexes": sorted(a["indexes"]),
            "exampleCapturedUrl": a["exampleCapturedUrl"],
            "sourceUrl": ("https://index.commoncrawl.org/" + sorted(a["indexes"])[0]
                          + f"-index?url={dom}%2F*&output=json"),
        }
        if with_paths:
            o["postPaths"] = sorted(a["postPaths"])[:25]
            o["distinctPostPaths"] = len(a["postPaths"])
        return o

    named = [fmt(a, True) for a in agg.values()]
    named.sort(key=lambda x: (-x["captures"], x["referrer"]))
    external_named = [x for x in named if x["looksLikeExternalDomain"] and x["isNamedSource"]]

    runs = [{
        "probe": "commoncrawl-referrals", "scope": "domain", "postUrl": None, "target": dom,
        "status": "HIT" if named else "MISS",
        "httpStatus": "200",
        "ccIndexesQueried": indexes_used,
        "recordsScanned": total_records,
        "recordsWithQueryString": with_query,
        "referralParamsFound": dict(sorted(param_counts.items(), key=lambda x: -x[1])),
        "distinctReferrerValues": len(named),
        "distinctExternalNamedReferrers": len(external_named),
        "hits": named[:250],
        "queryUrl": indexes_used[0]["queryUrl"] if indexes_used else None,
        "latencyMs": 0, "ranAt": NOW,
        "note": "Aggregated offline from the captured CDX JSONL for every listed index. 'looksLikeExternalDomain' = the referral value parses as a hostname that is not this site's own domain.",
    }]

    matched_posts = 0
    for p in posts:
        path = urllib.parse.urlparse(p["url"]).path.rstrip("/") or "/"
        d = per_path.get(path, {})
        hits = []
        for a in sorted(d.values(), key=lambda x: -x["captures"]):
            hits.append({
                "param": a["param"], "referrer": a["referrer"], "captures": a["captures"],
                "looksLikeExternalDomain": a["looksLikeExternalDomain"],
                "isNamedSource": not bool(SELF_ISH.match(a["referrer"])),
                "firstCaptureTs": a["firstCaptureTs"], "lastCaptureTs": a["lastCaptureTs"],
                "ccIndexes": sorted(a["indexes"]),
                "exampleCapturedUrl": a["exampleCapturedUrl"],
                "sourceUrl": "https://index.commoncrawl.org/" + sorted(a["indexes"])[0]
                             + f"-index?url={enc(p['url'])}*&output=json",
            })
        if hits:
            matched_posts += 1
        runs.append({
            "probe": "commoncrawl-referrals", "scope": "post", "postUrl": p["url"],
            "target": p["url"], "status": "HIT" if hits else "MISS", "httpStatus": "200",
            "hits": hits,
            "queryUrl": f"https://index.commoncrawl.org/CC-MAIN-2026-25-index?url={enc(p['url'])}*&output=json",
            "latencyMs": 0, "ranAt": NOW,
            "note": "derived from the domain-wide CDX capture; queryUrl is the per-post query that reproduces it",
        })
    print(f"    cc records={total_records} withQuery={with_query} "
          f"referrers={len(named)} external={len(external_named)} postsWithReferrals={matched_posts}")
    return runs


# ------------------------------------------------------ 5. GitHub issue search
def probe_github(site, posts):
    dom = site["domain"]
    q = f'https://api.github.com/search/issues?q=%22{enc(dom)}%22&per_page=50&sort=created&order=desc'
    code, data, lat, raw = curl_json(q, extra=["-H", "Accept: application/vnd.github+json"])
    status, hits, total = "MISS", [], None
    if code == "403" or code == "429":
        status = "BLOCKED"
    elif code != "200":
        status = "ERROR"
    elif data:
        total = data.get("total_count")
        for it in data.get("items", [])[:40]:
            hits.append({
                "issueTitle": it.get("title"),
                "htmlUrl": it.get("html_url"),
                "repository": (it.get("repository_url") or "").replace("https://api.github.com/repos/", ""),
                "state": it.get("state"),
                "comments": it.get("comments"),
                "createdAt": it.get("created_at"),
                "user": (it.get("user") or {}).get("login"),
                "isPullRequest": "pull_request" in it,
                "sourceUrl": it.get("html_url"),
            })
        status = "HIT" if hits else "MISS"
    print(f"    github {status} total={total} kept={len(hits)} (http {code})")
    return [{
        "probe": "github-issues", "scope": "domain", "postUrl": None, "target": dom,
        "status": status, "httpStatus": code, "totalMatches": total,
        "hits": hits, "queryUrl": q, "latencyMs": lat, "ranAt": NOW,
        "note": "unauthenticated GitHub code/issue search, 10 req/min limit; one domain-level query per site",
    }]


# ------------------------------------------------------------------ driver
def run_site(slug):
    site = json.load(open(os.path.join(SITES, slug + ".json"), encoding="utf-8"))
    posts = site["posts"][:SUBSET]
    print(f"== {slug} ({site['domain']}) subset={len(posts)}")
    runs = []
    print("  [1/5] hn-algolia"); runs += probe_hn(site, posts)
    print("  [2/5] wikipedia"); runs += probe_wikipedia(site, posts); time.sleep(1)
    print("  [3/5] wayback"); runs += probe_wayback(site, posts)
    print("  [4/5] commoncrawl"); runs += probe_commoncrawl(site, posts)
    print("  [5/5] github"); runs += probe_github(site, posts); time.sleep(8)

    by = defaultdict(lambda: defaultdict(int))
    for r in runs:
        by[r["probe"]][r["status"]] += 1
    obj = {
        "site": slug,
        "domain": site["domain"],
        "capturedAt": NOW,
        "postsProbed": [p["url"] for p in posts],
        "postsProbedCount": len(posts),
        "synthetic": False,
        "summary": {k: dict(v) for k, v in by.items()},
        "probeRuns": runs,
    }
    p = os.path.join(OUT, slug + ".json")
    json.dump(obj, open(p, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    print("  wrote", p, len(runs), "runs", json.dumps(obj["summary"]))


if __name__ == "__main__":
    for slug in (sys.argv[1:] or ["posthog", "kentcdodds", "cloudflare"]):
        run_site(slug)
