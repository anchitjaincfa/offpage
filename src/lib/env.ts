import { z } from "zod";

/**
 * Environment contract for Offpage.
 *
 * Design rule: **nothing is required to boot.** With an empty environment the
 * app runs in demo mode (fixtures, deterministic copy, no outbound calls). We
 * never throw at import time — that would break `next build` on Vercel, where
 * secrets are frequently absent from the build step even though they exist at
 * runtime. Production requirements are enforced explicitly, at the call site,
 * via `assertProductionEnv()`.
 */

const optionalString = z
  .string()
  .trim()
  .min(1)
  .optional()
  .catch(undefined);

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development")
    .catch("development"),

  // Data
  DATABASE_URL: optionalString,
  DATABASE_URL_UNPOOLED: optionalString,

  // AI (optional everywhere — every AI path has a deterministic fallback)
  ANTHROPIC_API_KEY: optionalString,

  // App
  NEXT_PUBLIC_APP_URL: optionalString,
  SESSION_SECRET: optionalString,
  CRAWLER_USER_AGENT: optionalString,

  // Optional probe / enrichment credentials
  BING_WEBMASTER_API_KEY: optionalString,
  PODCAST_INDEX_API_KEY: optionalString,
  PODCAST_INDEX_API_SECRET: optionalString,
  OPENPAGERANK_API_KEY: optionalString,
});

export type Env = z.infer<typeof envSchema>;

/**
 * Read each key explicitly rather than passing `process.env` wholesale, so the
 * Next.js compiler can statically inline any `NEXT_PUBLIC_*` value.
 */
const rawEnv = {
  NODE_ENV: process.env.NODE_ENV,
  DATABASE_URL: process.env.DATABASE_URL,
  DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  SESSION_SECRET: process.env.SESSION_SECRET,
  CRAWLER_USER_AGENT: process.env.CRAWLER_USER_AGENT,
  BING_WEBMASTER_API_KEY: process.env.BING_WEBMASTER_API_KEY,
  PODCAST_INDEX_API_KEY: process.env.PODCAST_INDEX_API_KEY,
  PODCAST_INDEX_API_SECRET: process.env.PODCAST_INDEX_API_SECRET,
  OPENPAGERANK_API_KEY: process.env.OPENPAGERANK_API_KEY,
};

const parsed = envSchema.safeParse(rawEnv);

export const env: Env = parsed.success
  ? parsed.data
  : envSchema.parse({ NODE_ENV: rawEnv.NODE_ENV });

/** Keys that must be present for a real (non-demo) production deployment. */
export const PRODUCTION_REQUIRED_KEYS = [
  "DATABASE_URL",
  "SESSION_SECRET",
] as const;

export type ProductionRequiredKey = (typeof PRODUCTION_REQUIRED_KEYS)[number];

export function missingProductionKeys(): ProductionRequiredKey[] {
  return PRODUCTION_REQUIRED_KEYS.filter((key) => !env[key]);
}

/**
 * Throw when a production deployment is missing hard requirements. Call this
 * from request-time code paths that genuinely need them — never at module
 * import time.
 */
export function assertProductionEnv(): void {
  if (env.NODE_ENV !== "production") return;
  const missing = missingProductionKeys();
  if (missing.length > 0) {
    throw new Error(
      `Missing required production environment variables: ${missing.join(", ")}`,
    );
  }
}

export const isProduction = env.NODE_ENV === "production";
export const isDevelopment = env.NODE_ENV === "development";
export const isTest = env.NODE_ENV === "test";

export const hasDatabase = Boolean(env.DATABASE_URL);
export const hasDirectDatabase = Boolean(env.DATABASE_URL_UNPOOLED);
export const hasAnthropic = Boolean(env.ANTHROPIC_API_KEY);
export const hasSessionSecret = Boolean(env.SESSION_SECRET);
export const hasBingWebmaster = Boolean(env.BING_WEBMASTER_API_KEY);
export const hasPodcastIndex = Boolean(
  env.PODCAST_INDEX_API_KEY && env.PODCAST_INDEX_API_SECRET,
);
export const hasOpenPageRank = Boolean(env.OPENPAGERANK_API_KEY);

/** True when the app has no database and must serve fixtures instead. */
export const isDemoMode = !hasDatabase;

export const appUrl =
  env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

export const crawlerUserAgent =
  env.CRAWLER_USER_AGENT ?? "OffpageBot/0.1 (+https://offpage.dev/bot)";

/** Small, serialisable summary safe to render in the UI or a status endpoint. */
export function envSummary() {
  return {
    nodeEnv: env.NODE_ENV,
    demoMode: isDemoMode,
    hasDatabase,
    hasAnthropic,
    hasSessionSecret,
    probes: {
      bingWebmaster: hasBingWebmaster,
      podcastIndex: hasPodcastIndex,
      openPageRank: hasOpenPageRank,
    },
  };
}
