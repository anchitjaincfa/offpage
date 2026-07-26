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

const optionalString = z.string().min(1).optional();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),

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

/** Treat blank / whitespace-only values as "not set" — `.env.example` copies
 * leave keys present but empty, and that must not read as configured. */
function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function readNodeEnv(value: string | undefined): Env["NODE_ENV"] {
  return value === "production" || value === "test" ? value : "development";
}

/**
 * Read each key explicitly rather than passing `process.env` wholesale, so the
 * Next.js compiler can statically inline any `NEXT_PUBLIC_*` value.
 */
const rawEnv = {
  NODE_ENV: readNodeEnv(process.env.NODE_ENV),
  DATABASE_URL: clean(process.env.DATABASE_URL),
  DATABASE_URL_UNPOOLED: clean(process.env.DATABASE_URL_UNPOOLED),
  ANTHROPIC_API_KEY: clean(process.env.ANTHROPIC_API_KEY),
  NEXT_PUBLIC_APP_URL: clean(process.env.NEXT_PUBLIC_APP_URL),
  SESSION_SECRET: clean(process.env.SESSION_SECRET),
  CRAWLER_USER_AGENT: clean(process.env.CRAWLER_USER_AGENT),
  BING_WEBMASTER_API_KEY: clean(process.env.BING_WEBMASTER_API_KEY),
  PODCAST_INDEX_API_KEY: clean(process.env.PODCAST_INDEX_API_KEY),
  PODCAST_INDEX_API_SECRET: clean(process.env.PODCAST_INDEX_API_SECRET),
  OPENPAGERANK_API_KEY: clean(process.env.OPENPAGERANK_API_KEY),
} satisfies Env;

const parsed = envSchema.safeParse(rawEnv);

// Blank-safe by construction, so this can only fall back if the schema and the
// reader above drift apart. Never throw: demo mode must always be reachable.
export const env: Env = parsed.success ? parsed.data : rawEnv;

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

const DEFAULT_APP_URL = "http://localhost:3000";

function normalizeAppUrl(value: string | undefined): string {
  if (!value) return DEFAULT_APP_URL;
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    return new URL(candidate).origin;
  } catch {
    return DEFAULT_APP_URL;
  }
}

/** Absolute origin of this deployment. Always a valid, parseable URL. */
export const appUrl = normalizeAppUrl(env.NEXT_PUBLIC_APP_URL);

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
