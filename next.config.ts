import type { NextConfig } from "next";

/**
 * Seed corpus file tracing.
 *
 * `src/server/corpus/read.ts` reads `seed/` at runtime with `node:fs`, so the
 * bundler cannot see those files and would not ship them to a Vercel Function.
 * The globs below add them to the trace explicitly. The `"/**"` key matches
 * every route, which is deliberate: a per-route list is a thing you forget to
 * update, and the failure mode is an empty page in production.
 *
 * The alternative was generating a single TypeScript module from `seed/`.
 * Rejected, for three reasons:
 *
 *  1. `corpusHealth()` has to be able to report that a file is *missing*, and
 *     which sources were blocked. Codegen freezes that answer at build time and
 *     the ops panel becomes a static claim rather than an observation.
 *  2. The corpus is ~1.6 MB of JSON (`podcasts.json` is 548 KB, the three probe
 *     files another 840 KB). As a TS literal that is parsed into the JS heap on
 *     every cold start and re-checked by `tsc --strict` on every typecheck, for
 *     data that is only ever read.
 *  3. `npm run db:seed` runs the same reader under `tsx`, outside the Next.js
 *     bundler. `node:fs` works in both places; a bundler-generated module does
 *     not, and duplicating the reader is how the two copies drift.
 *
 * The include list names the four data locations rather than all of `seed/`
 * because `seed/raw/` holds ~43 MB of capture inputs (Common Crawl CDX dumps,
 * sitemaps, feeds) that must never reach a deployment.
 * `outputFileTracingExcludes` re-states that as a hard stop in case the include
 * globs are ever loosened.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // postgres.js is a pure-JS driver but must stay out of the client bundle and
  // must not be bundled into the server build (it uses dynamic requires).
  serverExternalPackages: ["postgres"],
  outputFileTracingIncludes: {
    "/**": [
      "./seed/manifest.json",
      "./seed/sites/*.json",
      "./seed/probes/*.json",
      "./seed/opportunities/*.json",
    ],
  },
  outputFileTracingExcludes: {
    "/**": ["./seed/raw/**"],
  },
};

export default nextConfig;
