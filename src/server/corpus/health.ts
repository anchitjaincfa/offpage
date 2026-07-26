import "server-only";

/**
 * Corpus health — what loaded, how much of it, when it was captured, and what
 * could not be captured at all.
 *
 * This backs the ops panel. Its job is to make a degraded snapshot *visible*
 * rather than letting the product quietly render fewer rows: an empty
 * `seed/probes/` looks exactly like "nobody links to this site" unless
 * something says otherwise out loud.
 *
 * `blockedSources` is real recorded evidence, not a footnote — the HARO
 * successors were genuinely attempted and genuinely refused, and the capture
 * files say so.
 */

import { CORPUS_VERSION } from "@/contracts/fixtures";

import { loadCorpus } from "./load";
import type { CorpusBlockedSource, CorpusFileDiagnostic } from "./read";

export interface CorpusCounts {
  readonly sites: number;
  readonly posts: number;
  readonly probeFiles: number;
  readonly probeRuns: number;
  readonly domainProbeRuns: number;
  readonly podcasts: number;
  readonly newsletters: number;
  readonly quoteRequests: number;
}

export interface CorpusCaptureWindow {
  readonly earliest: string;
  readonly latest: string;
}

export type CorpusHealthStatus = "ok" | "degraded" | "empty";

export interface CorpusHealth {
  readonly status: CorpusHealthStatus;
  readonly corpusVersion: string;
  readonly rootDir: string;
  readonly generatedAt: string | null;
  readonly counts: CorpusCounts;
  readonly capture: CorpusCaptureWindow | null;
  readonly files: readonly CorpusFileDiagnostic[];
  /** Files that were expected and are not there, or that failed to parse. */
  readonly missing: readonly CorpusFileDiagnostic[];
  readonly blockedSources: readonly CorpusBlockedSource[];
  /** Records flagged `synthetic` in the data itself. Never presented as real. */
  readonly syntheticRecordCount: number;
  readonly warnings: readonly string[];
}

function compareIso(a: string, b: string): number {
  const left = Date.parse(a);
  const right = Date.parse(b);
  if (Number.isNaN(left) || Number.isNaN(right)) return a.localeCompare(b);
  return left - right;
}

function captureWindow(
  files: readonly CorpusFileDiagnostic[],
): CorpusCaptureWindow | null {
  const stamps = files
    .map((file) => file.capturedAt)
    .filter((stamp): stamp is string => typeof stamp === "string")
    .sort(compareIso);
  const earliest = stamps[0];
  const latest = stamps[stamps.length - 1];
  if (!earliest || !latest) return null;
  return { earliest, latest };
}

/**
 * Reads the snapshot and reports on it. Cheap after the first call — it goes
 * through the same cached `loadCorpus()` the pages use, so the ops panel never
 * costs an extra disk read.
 */
export async function corpusHealth(): Promise<CorpusHealth> {
  const snapshot = await loadCorpus();

  const missing = snapshot.files.filter((file) => file.status !== "loaded");
  const required = missing.filter((file) => !file.optional);

  const probeRuns = snapshot.probeFiles.reduce(
    (total, file) => total + file.probeRuns.length,
    0,
  );
  const domainProbeRuns = snapshot.probeFiles.reduce(
    (total, file) => total + file.domainRuns.length,
    0,
  );

  const counts: CorpusCounts = {
    sites: snapshot.sites.length,
    posts: snapshot.sites.reduce((total, site) => total + site.posts.length, 0),
    probeFiles: snapshot.probeFiles.length,
    probeRuns,
    domainProbeRuns,
    podcasts: snapshot.podcasts.podcasts.length,
    newsletters: snapshot.newsletters.newsletters.length,
    quoteRequests: snapshot.quoteRequests.quoteRequests.length,
  };

  const blockedSources: CorpusBlockedSource[] = [
    ...snapshot.quoteRequests.blockedSources,
  ];
  for (const source of snapshot.manifest?.blockedSources ?? []) {
    if (!blockedSources.some((entry) => entry.source === source)) {
      blockedSources.push({
        source,
        reason: "Recorded as blocked or unavailable in seed/manifest.json.",
      });
    }
  }
  if (snapshot.podcasts.enrichmentFailures.length > 0) {
    blockedSources.push({
      source: "Podcast RSS feeds",
      reason: `${snapshot.podcasts.enrichmentFailures.length} of ${snapshot.podcasts.enrichmentAttempted} attempted feeds did not return a parseable response.`,
    });
  }

  const warnings: string[] = [];
  for (const file of missing) {
    warnings.push(
      `${file.path}: ${file.status}${file.error ? ` — ${file.error}` : ""}`,
    );
  }
  for (const file of snapshot.probeFiles) {
    for (const id of file.unknownProbeIds) {
      warnings.push(
        `${file.site}: probe id "${id}" is not in the frozen probe set; its runs were discarded.`,
      );
    }
    for (const id of file.renamedProbeIds) {
      warnings.push(
        `${file.site}: probe id "${id}" was rewritten to its canonical spelling.`,
      );
    }
  }
  if (counts.probeRuns === 0) {
    warnings.push(
      "No per-post probe runs are present, so no post can be scored better than INCOMPLETE.",
    );
  }
  if (snapshot.quoteRequests.quoteRequests.length > 0) {
    warnings.push(
      `${snapshot.quoteRequests.quoteRequests.length} quote requests are synthetic and must be labelled as illustrative wherever they are shown.`,
    );
  }

  const status: CorpusHealthStatus =
    counts.sites === 0
      ? "empty"
      : required.length > 0 || missing.length > 0
        ? "degraded"
        : "ok";

  return {
    status,
    corpusVersion: snapshot.version || CORPUS_VERSION,
    rootDir: snapshot.rootDir,
    generatedAt: snapshot.manifest?.generatedAt ?? null,
    counts,
    capture: captureWindow(snapshot.files),
    files: snapshot.files,
    missing,
    blockedSources,
    syntheticRecordCount: snapshot.quoteRequests.quoteRequests.length,
    warnings,
  };
}
