#!/usr/bin/env python3
"""Robust Common Crawl CDX fetcher with backoff. Writes cc_<index>_<domain>.jsonl."""
import subprocess, os, sys, time, json

RAW = os.path.dirname(os.path.abspath(__file__))
UA = "OffpageBot/0.1 (+https://github.com/anchitjaincfa/offpage)"
DOMAINS = ["posthog.com", "kentcdodds.com", "blog.cloudflare.com"]
INDEXES = ["CC-MAIN-2026-25", "CC-MAIN-2026-21", "CC-MAIN-2026-17"]

log = []
for idx in INDEXES:
    for d in DOMAINS:
        f = os.path.join(RAW, f"cc_{idx}_{d}.jsonl")
        url = f"https://index.commoncrawl.org/{idx}-index?url={d}%2F*&output=json"
        if os.path.exists(f) and os.path.getsize(f) > 5000:
            print("skip (have)", f)
            log.append({"index": idx, "domain": d, "queryUrl": url, "status": "200", "cached": True})
            continue
        ok = False
        for attempt in range(6):
            r = subprocess.run(["curl", "-sS", "-A", UA, "-m", "300", "--compressed",
                                url, "-o", f, "-w", "%{http_code}"],
                               capture_output=True, text=True)
            code = r.stdout.strip()
            size = os.path.getsize(f) if os.path.exists(f) else 0
            print(f"{idx} {d} attempt{attempt} http={code} bytes={size}")
            if code == "200" and size > 500:
                ok = True
                log.append({"index": idx, "domain": d, "queryUrl": url, "status": code,
                            "bytes": size, "attempts": attempt + 1})
                break
            wait = 20 * (attempt + 1)
            print("   backoff", wait)
            time.sleep(wait)
        if not ok:
            log.append({"index": idx, "domain": d, "queryUrl": url, "status": code,
                        "error": "gave up after 6 attempts (Common Crawl index returned 5xx)"})
            if os.path.exists(f):
                os.remove(f)
        time.sleep(8)

json.dump(log, open(os.path.join(RAW, "cc_fetch_log.json"), "w"), indent=2)
print(json.dumps(log, indent=2))
