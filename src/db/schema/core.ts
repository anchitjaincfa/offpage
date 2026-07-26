/**
 * Core identity, site and content-inventory tables.
 *
 * Design rules (from the architecture review, docs/DEBATE_round3_architecture.md):
 *  - Every tenant table carries `workspaceId` and a `UNIQUE (workspace_id, id)` so that
 *    child rows can use a COMPOSITE foreign key and can never point across tenants.
 *  - URL text is never indexed directly (a pathological URL exceeds the B-tree limit).
 *    We store `urlSha256 bytea` for uniqueness and keep the text alongside it.
 *  - Post *versions* are separate from crawl *observations*, so an unchanged page seen in
 *    fifty recrawls stores its content once.
 */
import {
  bytea,
  offpage,
  timestamps,
  type InferInsert,
  type InferSelect,
} from "./_shared";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/* -------------------------------------------------------------------------- */
/* Identity                                                                    */
/* -------------------------------------------------------------------------- */

export const workspaces = offpage.table("workspaces", {
  id: uuid("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  /** Buyer-supplied average cost per post, in USD cents. Powers "invisible content spend". */
  costPerPostCents: integer("cost_per_post_cents"),
  isDemo: boolean("is_demo").notNull().default(false),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  ...timestamps,
});

export const users = offpage.table("users", {
  id: uuid("id").primaryKey(),
  emailNormalized: text("email_normalized").notNull().unique(),
  displayName: text("display_name").notNull(),
  /** scrypt; see src/lib/auth/password.ts. Never argon2 (native binary risk on Vercel). */
  passwordHash: text("password_hash").notNull(),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  ...timestamps,
});

export const memberships = offpage.table(
  "memberships",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role", { enum: ["owner", "member", "viewer"] }).notNull(),
    ...timestamps,
  },
  (t) => [
    primaryKey({ name: "memberships_pk", columns: [t.workspaceId, t.userId] }),
    index("memberships_user_idx").on(t.userId, t.workspaceId),
  ],
);

export const sessions = offpage.table(
  "sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** SHA-256 of the opaque 256-bit token. The token itself is never stored. */
    tokenSha256: bytea("token_sha256").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("sessions_user_idx").on(t.userId, t.expiresAt)],
);

/* -------------------------------------------------------------------------- */
/* Sites and content inventory                                                 */
/* -------------------------------------------------------------------------- */

export const sites = offpage.table(
  "sites",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    canonicalOrigin: text("canonical_origin").notNull(),
    basePath: text("base_path").notNull().default("/"),
    /** IANA zone used to interpret date-only publication values. */
    defaultTimezone: text("default_timezone"),
    normalizationVersion: integer("normalization_version").notNull().default(1),
    /** True when this site is a competitor benchmarked against a client site. */
    isCompetitor: boolean("is_competitor").notNull().default(false),
    /** Marks a site backed by a shipped corpus snapshot rather than a live crawl. */
    corpusSlug: text("corpus_slug"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("sites_ws_id_uq").on(t.workspaceId, t.id),
    unique("sites_ws_origin_uq").on(t.workspaceId, t.canonicalOrigin, t.basePath),
  ],
);

export const posts = offpage.table(
  "posts",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    siteId: uuid("site_id").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    canonicalUrlSha256: bytea("canonical_url_sha256").notNull(),
    normalizationVersion: integer("normalization_version").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    /** Excluded from audits: docs, changelogs, landing pages, press releases. */
    excludedReason: text("excluded_reason"),
    ...timestamps,
  },
  (t) => [
    unique("posts_ws_id_uq").on(t.workspaceId, t.id),
    unique("posts_site_url_uq").on(t.siteId, t.canonicalUrlSha256),
    index("posts_site_seen_idx").on(t.workspaceId, t.siteId, t.lastSeenAt),
  ],
);

export const postUrlAliases = offpage.table(
  "post_url_aliases",
  {
    workspaceId: uuid("workspace_id").notNull(),
    postId: uuid("post_id").notNull(),
    url: text("url").notNull(),
    urlSha256: bytea("url_sha256").notNull(),
    aliasKind: text("alias_kind", {
      enum: ["redirect", "canonical", "sitemap", "feed"],
    }).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({
      name: "post_url_aliases_pk",
      columns: [t.workspaceId, t.postId, t.urlSha256],
    }),
  ],
);

/**
 * Immutable extracted content for a given page state, keyed by content hash.
 *
 * Publication dates keep their provenance: a date without an offset is NOT UTC, and a
 * sitemap `lastmod` is NOT a publication time.
 */
export const postVersions = offpage.table(
  "post_versions",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    postId: uuid("post_id").notNull(),
    contentSha256: bytea("content_sha256").notNull(),
    title: text("title"),
    author: text("author"),
    excerpt: text("excerpt"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedDate: date("published_date"),
    publishedTimezone: text("published_timezone"),
    publishedPrecision: text("published_precision", {
      enum: ["instant", "date", "unknown"],
    })
      .notNull()
      .default("unknown"),
    publishedRaw: text("published_raw"),
    publishedSource: text("published_source", {
      enum: ["jsonld", "meta", "time", "feed", "sitemap-lastmod", "url-path", "none"],
    })
      .notNull()
      .default("none"),
    wordCount: integer("word_count"),
    outboundLinkCount: integer("outbound_link_count"),
    /** Topic terms, headings, JSON-LD remnants — used by the matcher. */
    extracted: jsonb("extracted").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("post_versions_ws_id_uq").on(t.workspaceId, t.id),
    unique("post_versions_content_uq").on(t.postId, t.contentSha256),
  ],
);

/* -------------------------------------------------------------------------- */
/* Crawls                                                                      */
/* -------------------------------------------------------------------------- */

export const crawlRuns = offpage.table(
  "crawl_runs",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    siteId: uuid("site_id").notNull(),
    auditId: uuid("audit_id"),
    state: text("state", {
      enum: ["ready", "running", "succeeded", "failed", "cancelled"],
    })
      .notNull()
      .default("ready"),
    discoveryMethod: text("discovery_method", {
      enum: ["sitemap", "feed", "corpus", "manual"],
    }),
    discoverySourceUrl: text("discovery_source_url"),
    robotsSnapshot: jsonb("robots_snapshot"),
    pagesDiscovered: integer("pages_discovered").notNull().default(0),
    pagesFetched: integer("pages_fetched").notNull().default(0),
    pagesFailed: integer("pages_failed").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique("crawl_runs_ws_id_uq").on(t.workspaceId, t.id)],
);

export const crawlFrontier = offpage.table(
  "crawl_frontier",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    crawlRunId: uuid("crawl_run_id").notNull(),
    url: text("url").notNull(),
    urlSha256: bytea("url_sha256").notNull(),
    state: text("state", {
      enum: ["ready", "fetching", "fetched", "skipped", "failed"],
    })
      .notNull()
      .default("ready"),
    depth: smallint("depth").notNull().default(0),
    httpStatus: integer("http_status"),
    finalUrl: text("final_url"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    attempts: smallint("attempts").notNull().default(0),
    errorCode: text("error_code"),
    ...timestamps,
  },
  (t) => [
    unique("crawl_frontier_ws_id_uq").on(t.workspaceId, t.id),
    unique("crawl_frontier_url_uq").on(t.crawlRunId, t.urlSha256),
    index("crawl_frontier_claim_idx").on(t.crawlRunId, t.state, t.depth),
  ],
);

/** Which post version a given crawl observed. Keeps recrawls cheap. */
export const crawlPostObservations = offpage.table(
  "crawl_post_observations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    crawlRunId: uuid("crawl_run_id").notNull(),
    postId: uuid("post_id").notNull(),
    postVersionId: uuid("post_version_id").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({
      name: "crawl_post_observations_pk",
      columns: [t.workspaceId, t.crawlRunId, t.postId],
    }),
  ],
);

export type Workspace = InferSelect<typeof workspaces>;
export type NewWorkspace = InferInsert<typeof workspaces>;
export type User = InferSelect<typeof users>;
export type Site = InferSelect<typeof sites>;
export type NewSite = InferInsert<typeof sites>;
export type Post = InferSelect<typeof posts>;
export type NewPost = InferInsert<typeof posts>;
export type PostVersion = InferSelect<typeof postVersions>;
export type NewPostVersion = InferInsert<typeof postVersions>;
export type CrawlRun = InferSelect<typeof crawlRuns>;
