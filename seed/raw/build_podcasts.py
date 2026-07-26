#!/usr/bin/env python3
"""iTunes Search API -> real podcast inventory, then enrich a subset from live RSS."""
import json, os, re, time, html, subprocess, urllib.parse, sys
from datetime import datetime, timezone

RAW = os.path.dirname(os.path.abspath(__file__))
SEED = os.path.dirname(RAW)
OUT = os.path.join(SEED, "opportunities")
os.makedirs(OUT, exist_ok=True)
UA = "OffpageBot/0.1 (+https://github.com/anchitjaincfa/offpage)"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

TOPICS = ["b2b saas", "content marketing", "seo", "indie hacker", "devtools",
          "product management", "startup", "ecommerce", "developer experience",
          "web performance"]


def curl(url, out=None, timeout="40"):
    args = ["curl", "-sS", "-L", "-A", UA, "-m", timeout, "--compressed", url,
            "-w", "\n__HTTP__%{http_code}"]
    if out:
        args = ["curl", "-sS", "-L", "-A", UA, "-m", timeout, "--compressed", url,
                "-o", out, "-w", "%{http_code}"]
    r = subprocess.run(args, capture_output=True, text=True)
    if out:
        return r.stdout.strip(), None
    body = r.stdout
    m = re.search(r"\n__HTTP__(\d+)$", body)
    code = m.group(1) if m else "000"
    return code, body[: m.start()] if m else body


def search():
    shows = {}
    failures = []
    for t in TOPICS:
        url = ("https://itunes.apple.com/search?term=" + urllib.parse.quote(t) +
               "&entity=podcast&limit=50&country=US")
        code, body = curl(url)
        if code != "200" or not body:
            failures.append({"topic": t, "queryUrl": url, "status": code})
            print("  FAIL", t, code)
            time.sleep(1.2)
            continue
        try:
            data = json.loads(body)
        except Exception as e:
            failures.append({"topic": t, "queryUrl": url, "status": "PARSE_ERROR"})
            print("  PARSE", t, e)
            time.sleep(1.2)
            continue
        n = 0
        for r in data.get("results", []):
            feed = r.get("feedUrl")
            if not feed:
                continue
            key = feed.strip()
            if key in shows:
                if t not in shows[key]["matchedTopics"]:
                    shows[key]["matchedTopics"].append(t)
                continue
            shows[key] = {
                "id": "pod-" + str(r.get("collectionId")),
                "collectionId": r.get("collectionId"),
                "collectionName": r.get("collectionName"),
                "artistName": r.get("artistName"),
                "feedUrl": key,
                "genres": r.get("genres", []),
                "primaryGenre": r.get("primaryGenreName"),
                "trackCount": r.get("trackCount"),
                "releaseDate": r.get("releaseDate"),
                "country": r.get("country"),
                "artworkUrl600": r.get("artworkUrl600"),
                "collectionViewUrl": r.get("collectionViewUrl"),
                "contentAdvisoryRating": r.get("contentAdvisoryRating"),
                "matchedTopics": [t],
                "source": "itunes-search-api",
                "sourceUrl": url,
                "capturedAt": NOW,
                "feedEnrichment": None,
            }
            n += 1
        print(f"  {t}: +{n} (total {len(shows)})")
        time.sleep(1.2)
    return shows, failures


GUEST_PAT = re.compile(r"\b(with |w/ |ft\.?\s|feat\.?\s|featuring |interview|guest|\bAMA\b|Q&A)", re.I)


def cd(m):
    if m is None:
        return ""
    v = m.group(1)
    c = re.match(r"\s*<!\[CDATA\[(.*?)\]\]>\s*$", v, re.S)
    return (c.group(1) if c else html.unescape(v)).strip()


def strip_tags(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def enrich(show, tmp):
    code, _ = curl(show["feedUrl"], out=tmp, timeout="25")
    if code != "200":
        return {"status": "ERROR", "httpStatus": code, "fetchedAt": NOW}
    try:
        d = open(tmp, encoding="utf-8", errors="replace").read()
    except Exception:
        return {"status": "ERROR", "httpStatus": "READ_ERROR", "fetchedAt": NOW}
    if len(d) < 200:
        return {"status": "ERROR", "httpStatus": code, "note": "empty body", "fetchedAt": NOW}
    chan = d.split("<item", 1)[0]
    desc = cd(re.search(r"<description>(.*?)</description>", chan, re.S)) or \
        cd(re.search(r"<itunes:summary>(.*?)</itunes:summary>", chan, re.S))
    email = cd(re.search(r"<itunes:owner>.*?<itunes:email>(.*?)</itunes:email>", chan, re.S))
    ownername = cd(re.search(r"<itunes:owner>.*?<itunes:name>(.*?)</itunes:name>", chan, re.S))
    link = cd(re.search(r"<link>(.*?)</link>", chan, re.S))
    items = re.findall(r"<item[ >](.*?)</item>", d, re.S)[:8]
    eps = []
    for b in items:
        eps.append({
            "title": cd(re.search(r"<title>(.*?)</title>", b, re.S)),
            "pubDate": cd(re.search(r"<pubDate>(.*?)</pubDate>", b, re.S)),
        })
    titles = [e["title"] for e in eps if e["title"]]
    guest = [t for t in titles if GUEST_PAT.search(t)]
    return {
        "status": "OK",
        "httpStatus": code,
        "fetchedAt": NOW,
        "description": strip_tags(desc)[:900] or None,
        "homepage": link or None,
        "ownerName": ownername or None,
        "ownerEmail": email or None,
        "totalItemsInFeed": len(re.findall(r"<item[ >]", d)),
        "lastPublishedAt": eps[0]["pubDate"] if eps else None,
        "recentEpisodeTitles": titles,
        "guestPattern": {
            "matches": guest,
            "matchCount": len(guest),
            "sampleSize": len(titles),
            "likelyAcceptsGuests": len(titles) > 0 and len(guest) / len(titles) >= 0.35,
        },
    }


if __name__ == "__main__":
    print("searching itunes...")
    shows, failures = search()
    ordered = sorted(shows.values(), key=lambda s: -(s.get("trackCount") or 0))
    n_enrich = int(sys.argv[1]) if len(sys.argv) > 1 else 45
    tmp = os.path.join(RAW, "_feed.xml")
    print(f"enriching {n_enrich} feeds...")
    done = 0
    for s in ordered:
        if done >= n_enrich:
            break
        s["feedEnrichment"] = enrich(s, tmp)
        done += 1
        st = s["feedEnrichment"]["status"]
        print(f"  [{done}] {st} {s['collectionName'][:50]}")
        time.sleep(1.0)
    obj = {
        "capturedAt": NOW,
        "source": "iTunes Search API (https://itunes.apple.com/search) — no API key required",
        "topicsQueried": TOPICS,
        "dedupedBy": "feedUrl",
        "totalShows": len(ordered),
        "enrichedShows": sum(1 for s in ordered if s["feedEnrichment"]),
        "enrichmentOk": sum(1 for s in ordered if s["feedEnrichment"] and s["feedEnrichment"]["status"] == "OK"),
        "failedTopicQueries": failures,
        "synthetic": False,
        "podcasts": ordered,
    }
    p = os.path.join(OUT, "podcasts.json")
    json.dump(obj, open(p, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    print("wrote", p, len(ordered), "shows; enriched ok:", obj["enrichmentOk"])
