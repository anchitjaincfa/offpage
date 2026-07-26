#!/usr/bin/env python3
"""Second enrichment pass: round-robin across matched topics so the enriched set
spans all 10 topics instead of only the highest-trackCount news shows."""
import json, os, time, sys
from collections import defaultdict

RAW = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, RAW)
import build_podcasts as bp

P = os.path.join(os.path.dirname(RAW), "opportunities", "podcasts.json")
d = json.load(open(P, encoding="utf-8"))
shows = d["podcasts"]

buckets = defaultdict(list)
for s in shows:
    if s["feedEnrichment"]:
        continue
    buckets[s["matchedTopics"][0]].append(s)
for k in buckets:
    buckets[k].sort(key=lambda s: -(s.get("trackCount") or 0))

target = int(sys.argv[1]) if len(sys.argv) > 1 else 40
queue, r = [], 0
while len(queue) < target and r < 200:
    added = False
    for k in sorted(buckets):
        if r < len(buckets[k]) and len(queue) < target:
            queue.append(buckets[k][r]); added = True
    if not added:
        break
    r += 1

tmp = os.path.join(RAW, "_feed2.xml")
for i, s in enumerate(queue, 1):
    s["feedEnrichment"] = bp.enrich(s, tmp)
    print(f"[{i}/{len(queue)}] {s['feedEnrichment']['status']} {s['matchedTopics'][0]:22s} {s['collectionName'][:45]}")
    time.sleep(1.0)

d["enrichedShows"] = sum(1 for s in shows if s["feedEnrichment"])
d["enrichmentOk"] = sum(1 for s in shows if s["feedEnrichment"] and s["feedEnrichment"]["status"] == "OK")
d["enrichmentStrategy"] = ("pass 1: top 48 shows by trackCount; pass 2: round-robin "
                           "across the 10 matched topics for breadth. Feeds fetched live at ~1 req/sec.")
json.dump(d, open(P, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
print("enriched", d["enrichedShows"], "ok", d["enrichmentOk"])
