#!/usr/bin/env python3
"""Build seed/sites/<slug>.json from already-captured RSS/sitemap snapshots."""
import re, json, os, html, sys, time, subprocess
from email.utils import parsedate_to_datetime
from datetime import datetime, timezone

RAW = os.path.dirname(os.path.abspath(__file__))
SEED = os.path.dirname(RAW)
SITES = os.path.join(SEED, "sites")
os.makedirs(SITES, exist_ok=True)
UA = "OffpageBot/0.1 (+https://github.com/anchitjaincfa/offpage)"
CAPTURED_AT = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def strip_tags(s):
    s = re.sub(r"<script[^>]*>.*?</script>", " ", s, flags=re.S | re.I)
    s = re.sub(r"<style[^>]*>.*?</style>", " ", s, flags=re.S | re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def excerpt(text, n=240):
    t = strip_tags(text)
    if len(t) <= n:
        return t
    return t[:n].rsplit(" ", 1)[0] + "…"


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_date(raw):
    raw = raw.strip()
    try:
        return iso(parsedate_to_datetime(raw))
    except Exception:
        pass
    for fmt in ("%Y-%m-%d", "%Y-%m-%dT%H:%M:%S.%fZ", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S%z"):
        try:
            d = datetime.strptime(raw, fmt)
            if d.tzinfo is None:
                d = d.replace(tzinfo=timezone.utc)
            return iso(d)
        except Exception:
            continue
    return None


def cdata(m):
    if m is None:
        return ""
    v = m.group(1)
    c = re.match(r"\s*<!\[CDATA\[(.*?)\]\]>\s*$", v, re.S)
    return c.group(1) if c else html.unescape(v)


def rss_items(path):
    d = open(path, encoding="utf-8", errors="replace").read()
    for m in re.finditer(r"<item>(.*?)</item>", d, re.S):
        b = m.group(1)
        yield {
            "title": cdata(re.search(r"<title>(.*?)</title>", b, re.S)),
            "link": cdata(re.search(r"<link>(.*?)</link>", b, re.S)).strip(),
            "description": cdata(re.search(r"<description>(.*?)</description>", b, re.S)),
            "pubDate": cdata(re.search(r"<pubDate>(.*?)</pubDate>", b, re.S)),
            "content": cdata(re.search(r"<content:encoded>(.*?)</content:encoded>", b, re.S)),
            "creator": cdata(re.search(r"<dc:creator>(.*?)</dc:creator>", b, re.S)),
        }


def write_site(obj):
    p = os.path.join(SITES, obj["slug"] + ".json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
    print(f"wrote {p}  posts={len(obj['posts'])}")


# ---------------- PostHog ----------------
def posthog(limit=60):
    posts = []
    for it in rss_items(os.path.join(RAW, "ph_rss.xml")):
        url = it["link"]
        if "/blog/" not in url:
            continue
        pub = parse_date(it["pubDate"])
        if not pub:
            continue
        body = strip_tags(it["content"]) if it["content"] else ""
        posts.append({
            "url": url,
            "title": it["title"].strip(),
            "publishedAt": pub,
            "author": it["creator"].strip() or None,
            "wordCount": len(body.split()) if body else None,
            "excerpt": excerpt(it["description"] or body),
        })
        if len(posts) >= limit:
            break
    write_site({
        "slug": "posthog",
        "domain": "posthog.com",
        "name": "PostHog Blog",
        "sizeClass": "mid-size B2B SaaS blog",
        "capturedAt": CAPTURED_AT,
        "discovery": {
            "method": "rss",
            "sourceUrl": "https://posthog.com/rss.xml",
            "robotsUrl": "https://posthog.com/robots.txt",
            "sitemapUrl": "https://posthog.com/sitemap/sitemap-index.xml",
            "note": "robots.txt advertises sitemap-index.xml; RSS used because it carries real pubDate + full content:encoded for word counts. 273 items in feed, newest 60 kept.",
        },
        "posts": posts,
    })
    return posts


# ---------------- Kent C. Dodds ----------------
def kcd(limit=60):
    posts = []
    for it in rss_items(os.path.join(RAW, "kcd_rss.xml")):
        url = it["link"]
        if "/blog/" not in url:
            continue
        pub = parse_date(it["pubDate"])
        if not pub:
            continue
        posts.append({
            "url": url,
            "title": it["title"].strip(),
            "publishedAt": pub,
            "author": "Kent C. Dodds",
            "wordCount": None,
            "excerpt": excerpt(it["description"]),
        })
        if len(posts) >= limit:
            break
    write_site({
        "slug": "kentcdodds",
        "domain": "kentcdodds.com",
        "name": "Kent C. Dodds Blog",
        "sizeClass": "solo operator / indie blog",
        "capturedAt": CAPTURED_AT,
        "discovery": {
            "method": "rss",
            "sourceUrl": "https://kentcdodds.com/blog/rss.xml",
            "robotsUrl": "https://kentcdodds.com/robots.txt",
            "sitemapUrl": "https://kentcdodds.com/sitemap.xml",
            "note": "robots.txt -> sitemap.xml (flat urlset, no publish dates). Blog RSS carries real pubDate (date-only granularity, normalised to 00:00:00Z). 212 items in feed, newest 60 kept. wordCount null: feed has no content:encoded and post bodies are client-rendered.",
        },
        "posts": posts,
    })
    return posts


# ---------------- Cloudflare ----------------
def cloudflare_urls(n):
    d = open(os.path.join(RAW, "cf_sitemap_posts.xml"), encoding="utf-8", errors="replace").read()
    locs = re.findall(r"<loc>(https://blog\.cloudflare\.com/[^<]+)</loc>", d)
    seen, out = set(), []
    for u in locs:
        if re.match(r"https://blog\.cloudflare\.com/[a-z]{2}-[a-z]{2}/", u):
            continue  # skip localised variants
        if u in seen:
            continue
        seen.add(u)
        out.append(u)
        if len(out) >= n:
            break
    return out


def fetch(url, out):
    r = subprocess.run(
        ["curl", "-sS", "-L", "-A", UA, "-m", "30", "--compressed", url, "-o", out,
         "-w", "%{http_code}"], capture_output=True, text=True)
    return r.stdout.strip()


META = {
    "published": [r'<meta[^>]+property=["\']article:published_time["\'][^>]+content=["\']([^"\']+)',
                  r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']article:published_time["\']',
                  r'"datePublished"\s*:\s*"([^"]+)"'],
    "title": [r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)',
              r"<title>(.*?)</title>"],
    "desc": [r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']*)',
             r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']*)'],
    "author": [r'<meta[^>]+name=["\']author["\'][^>]+content=["\']([^"\']*)'],
}


def pick(d, key):
    for pat in META[key]:
        m = re.search(pat, d, re.S | re.I)
        if m and m.group(1).strip():
            return html.unescape(m.group(1).strip())
    return None


def cloudflare(limit=50, candidates=62):
    posts = []
    tmp = os.path.join(RAW, "_cf_page.html")
    for i, url in enumerate(cloudflare_urls(candidates)):
        code = fetch(url, tmp)
        if code != "200":
            print("  cf skip", code, url)
            time.sleep(1.0)
            continue
        d = open(tmp, encoding="utf-8", errors="replace").read()
        pub = parse_date(pick(d, "published") or "")
        title = pick(d, "title")
        if not pub or not title:
            print("  cf nometa", url)
            time.sleep(1.0)
            continue
        art = re.search(r"<article[^>]*>(.*?)</article>", d, re.S | re.I)
        body = strip_tags(art.group(1)) if art else strip_tags(d)
        title = re.sub(r"\s*\|\s*The Cloudflare Blog\s*$", "", title)
        posts.append({
            "url": url,
            "title": title,
            "publishedAt": pub,
            "author": pick(d, "author"),
            "wordCount": len(body.split()) if body else None,
            "excerpt": excerpt(pick(d, "desc") or body),
        })
        print(f"  cf {len(posts):3d} {pub[:10]} {title[:60]}")
        if len(posts) >= limit:
            break
        time.sleep(1.0)
    posts.sort(key=lambda p: p["publishedAt"], reverse=True)
    write_site({
        "slug": "cloudflare",
        "domain": "blog.cloudflare.com",
        "name": "The Cloudflare Blog",
        "sizeClass": "high-authority enterprise blog",
        "capturedAt": CAPTURED_AT,
        "discovery": {
            "method": "sitemap",
            "sourceUrl": "https://blog.cloudflare.com/sitemap-posts.xml",
            "robotsUrl": "https://blog.cloudflare.com/robots.txt",
            "sitemapIndexUrl": "https://blog.cloudflare.com/sitemap.xml",
            "note": "robots.txt -> sitemap.xml (index) -> sitemap-posts.xml (7633 urls, all sharing one synthetic lastmod). Localised /xx-xx/ variants skipped. Real publishedAt, wordCount and excerpt extracted per-post from article:published_time / <article> body / meta description. RSS (https://blog.cloudflare.com/rss/) only exposes 20 items so it was insufficient on its own.",
        },
        "posts": posts,
    })
    return posts


if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    if which in ("all", "posthog"):
        posthog()
    if which in ("all", "kcd"):
        kcd()
    if which in ("all", "cloudflare"):
        cloudflare()
