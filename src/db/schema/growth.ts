/**
 * The fulfillment half of Offpage: opportunity catalog, matching, pitches,
 * the approval outbox, placements and reports.
 *
 * Note the catalog/overlay split. `catalogOpportunities` is shared, deduped, provenance-
 * carrying reference data (podcasts, newsletters, quote requests). `workspaceOpportunities`
 * is the tenant's private view of one — their notes, their status, their pitch history.
 * Mixing the two is how a shared cache leaks one client's research to another.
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
  index,
  integer,
  jsonb,
  numeric,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/* -------------------------------------------------------------------------- */
/* Opportunity catalog                                                         */
/* -------------------------------------------------------------------------- */

export const OPPORTUNITY_KINDS = [
  "podcast",
  "newsletter",
  "quote_request",
  "resource_page",
  "roundup",
] as const;

export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number];

export const catalogOpportunities = offpage.table(
  "catalog_opportunities",
  {
    id: uuid("id").primaryKey(),
    kind: text("kind", { enum: OPPORTUNITY_KINDS }).notNull(),
    /** Where this record came from: 'itunes', 'podcastindex', 'awesome-newsletters', 'seed'. */
    source: text("source").notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    publisher: text("publisher"),
    homepageUrl: text("homepage_url"),
    feedUrl: text("feed_url"),
    description: text("description"),
    /** Free-text topics used by the BM25F matcher. */
    topics: jsonb("topics").$type<string[]>().notNull().default([]),
    categories: jsonb("categories").$type<string[]>().notNull().default([]),
    /** Recent episode/issue titles — a heavily weighted matcher field. */
    recentTitles: jsonb("recent_titles").$type<string[]>().notNull().default([]),
    audienceEstimate: integer("audience_estimate"),
    authorityScore: smallint("authority_score"),
    /** 0-100 inferred from guest patterns in episode titles; never asserted as fact. */
    guestLikelihood: smallint("guest_likelihood"),
    difficultyTier: text("difficulty_tier", {
      enum: ["accessible", "moderate", "competitive", "elite"],
    }),
    lastPublishedAt: timestamp("last_published_at", { withTimezone: true }),
    itemCount: integer("item_count"),
    artworkUrl: text("artwork_url"),
    /** Public editorial contact only, with the URL that proves where we found it. */
    contactEmail: text("contact_email"),
    contactSourceUrl: text("contact_source_url"),
    /** Illustrative records (quote requests) are flagged in the data AND in the UI. */
    isSynthetic: boolean("is_synthetic").notNull().default(false),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    raw: jsonb("raw"),
    ...timestamps,
  },
  (t) => [
    unique("catalog_opportunities_src_uq").on(t.source, t.externalId),
    index("catalog_opportunities_kind_idx").on(t.kind),
  ],
);

/** Quote requests expire; podcasts do not. Kept separate so freshness rules differ. */
export const quoteRequests = offpage.table(
  "quote_requests",
  {
    id: uuid("id").primaryKey(),
    catalogOpportunityId: uuid("catalog_opportunity_id").notNull(),
    outlet: text("outlet").notNull(),
    journalistName: text("journalist_name"),
    query: text("query").notNull(),
    requirements: text("requirements"),
    deadline: timestamp("deadline", { withTimezone: true }),
    isSynthetic: boolean("is_synthetic").notNull().default(true),
    ...timestamps,
  },
  (t) => [index("quote_requests_deadline_idx").on(t.deadline)],
);

export const workspaceOpportunities = offpage.table(
  "workspace_opportunities",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    catalogOpportunityId: uuid("catalog_opportunity_id"),
    status: text("status", {
      enum: ["available", "shortlisted", "pitched", "won", "declined", "suppressed"],
    })
      .notNull()
      .default("available"),
    notes: text("notes"),
    /** Enforces the "1 pitch per outlet / 30 days" guardrail. */
    lastPitchedAt: timestamp("last_pitched_at", { withTimezone: true }),
    suppressedReason: text("suppressed_reason"),
    ...timestamps,
  },
  (t) => [
    unique("workspace_opportunities_ws_id_uq").on(t.workspaceId, t.id),
    unique("workspace_opportunities_catalog_uq").on(t.workspaceId, t.catalogOpportunityId),
    index("workspace_opportunities_status_idx").on(t.workspaceId, t.status),
  ],
);

export const opportunityContacts = offpage.table(
  "opportunity_contacts",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    workspaceOpportunityId: uuid("workspace_opportunity_id").notNull(),
    name: text("name"),
    role: text("role"),
    emailNormalized: text("email_normalized"),
    /** Provenance is mandatory: we show the user where a contact came from. */
    sourceUrl: text("source_url"),
    sourceKind: text("source_kind", {
      enum: ["feed_owner", "public_page", "user_supplied"],
    }).notNull(),
    /** Enforces the "1 pitch per contact / 90 days" guardrail. */
    lastPitchedAt: timestamp("last_pitched_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("opportunity_contacts_ws_id_uq").on(t.workspaceId, t.id),
    unique("opportunity_contacts_email_uq").on(
      t.workspaceOpportunityId,
      t.emailNormalized,
    ),
  ],
);

/** Global do-not-contact list. Checked before every pitch, no exceptions. */
export const suppressionList = offpage.table(
  "suppression_list",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id"),
    emailNormalized: text("email_normalized"),
    domain: text("domain"),
    reason: text("reason", {
      enum: ["unsubscribed", "bounced", "complained", "manual"],
    }).notNull(),
    ...timestamps,
  },
  (t) => [index("suppression_email_idx").on(t.emailNormalized)],
);

/* -------------------------------------------------------------------------- */
/* Matching                                                                    */
/* -------------------------------------------------------------------------- */

export const matches = offpage.table(
  "matches",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    postId: uuid("post_id").notNull(),
    workspaceOpportunityId: uuid("workspace_opportunity_id").notNull(),
    matcherVersion: text("matcher_version").notNull(),
    /**
     * 0-100 composite. Below `MIN_PITCHABLE_SCORE` the guardrail engine refuses to
     * pitch. Only comparable within one `matcherVersion` — the v2 scale is not the
     * v1 scale, which is why the unique key below includes the version.
     */
    score: smallint("score").notNull(),
    /** Always produced: the hard gate guarantees a real lexical match. */
    lexicalScore: numeric("lexical_score", { precision: 7, scale: 4 }).notNull(),
    /**
     * NULL means NOT APPLICABLE, never 0. The matcher returns null when neither side
     * offers a discriminative taxonomy token, and null when the opportunity does not
     * take a guest pitch or nothing is known about whether it books guests. Writing 0
     * for those would record "measured, and it was nothing", which is a different and
     * false claim — and, when it was the shipped behaviour, the reason no pairing could
     * clear the pitch floor. See `MatchComponents` in `@/lib/matcher/match`.
     */
    taxonomyScore: numeric("taxonomy_score", { precision: 7, scale: 4 }),
    guestScore: numeric("guest_score", { precision: 7, scale: 4 }),
    /**
     * Days since the outlet's last item; null when it publishes no dates. Recency is
     * NOT a scoring component — dormancy is a gate (`DORMANT_AFTER_DAYS`) — so this is
     * recorded as the observation it is rather than as a 0-1 "freshness score".
     */
    daysSinceLastItem: numeric("days_since_last_item", { precision: 8, scale: 2 }),
    /** Plain-English "why this matches", assembled from the matched terms. */
    rationale: text("rationale").notNull(),
    matchedTerms: jsonb("matched_terms").$type<string[]>().notNull().default([]),
    ...timestamps,
  },
  (t) => [
    // Required so `pitches.match_id` can use a COMPOSITE tenant FK. Without it a
    // pitch could reference a match belonging to another workspace.
    unique("matches_ws_id_uq").on(t.workspaceId, t.id),
    unique("matches_uq").on(
      t.workspaceId,
      t.auditId,
      t.postId,
      t.workspaceOpportunityId,
      t.matcherVersion,
    ),
    index("matches_post_score_idx").on(t.workspaceId, t.postId, t.score),
  ],
);

/* -------------------------------------------------------------------------- */
/* Campaigns, pitches, outbox                                                  */
/* -------------------------------------------------------------------------- */

export const campaigns = offpage.table(
  "campaigns",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id"),
    name: text("name").notNull(),
    status: text("status", { enum: ["draft", "active", "paused", "completed"] })
      .notNull()
      .default("draft"),
    /** Spokesperson details used to ground pitch drafts. */
    spokespersonName: text("spokesperson_name"),
    spokespersonTitle: text("spokesperson_title"),
    spokespersonBio: text("spokesperson_bio"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique("campaigns_ws_id_uq").on(t.workspaceId, t.id)],
);

export const PITCH_STATES = [
  "draft",
  "needs_review",
  "approved",
  "exported",
  "handed_off",
  "replied",
  "declined",
  "blocked",
] as const;

/**
 * A pitch is never "sent" by this app. It reaches `exported` or `handed_off`.
 * Recording a false `sent` would be a lie told by software, so the state does not exist.
 */
export const pitches = offpage.table(
  "pitches",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id"),
    matchId: uuid("match_id").notNull(),
    postId: uuid("post_id").notNull(),
    workspaceOpportunityId: uuid("workspace_opportunity_id").notNull(),
    contactId: uuid("contact_id"),
    kind: text("kind", {
      enum: ["podcast_guest", "newsletter_link", "expert_quote", "resource_add"],
    }).notNull(),
    angle: text("angle"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    state: text("state", { enum: PITCH_STATES }).notNull().default("draft"),
    /** Which generator produced this: deterministic templates, or an LLM tone pass. */
    generator: text("generator", { enum: ["template", "llm_assisted"] })
      .notNull()
      .default("template"),
    /** Guardrail verdict at approval time — blocks are explained, never silent. */
    guardrailStatus: text("guardrail_status", {
      enum: ["pass", "warn", "block"],
    })
      .notNull()
      .default("pass"),
    guardrailFindings: jsonb("guardrail_findings").$type<string[]>().notNull().default([]),
    /** 0-100; shown as a visible meter in the Pitch Studio. */
    spamRisk: smallint("spam_risk"),
    /** Claims needing a source are locked until one is attached. */
    unsourcedClaims: jsonb("unsourced_claims").$type<string[]>().notNull().default([]),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    exportedAt: timestamp("exported_at", { withTimezone: true }),
    followUpDueAt: timestamp("follow_up_due_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("pitches_ws_id_uq").on(t.workspaceId, t.id),
    unique("pitches_match_uq").on(t.workspaceId, t.matchId),
    index("pitches_state_idx").on(t.workspaceId, t.state),
  ],
);

export const pitchEvents = offpage.table(
  "pitch_events",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    pitchId: uuid("pitch_id").notNull(),
    kind: text("kind", {
      enum: [
        "created",
        "edited",
        "approved",
        "exported",
        "marked_sent",
        "replied",
        "bounced",
        "unsubscribed",
        "declined",
        "blocked",
      ],
    }).notNull(),
    note: text("note"),
    actorUserId: uuid("actor_user_id"),
    data: jsonb("data"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("pitch_events_pitch_idx").on(t.workspaceId, t.pitchId, t.createdAt)],
);

/* -------------------------------------------------------------------------- */
/* Placements and proof                                                        */
/* -------------------------------------------------------------------------- */

export const placements = offpage.table(
  "placements",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    pitchId: uuid("pitch_id"),
    postId: uuid("post_id").notNull(),
    workspaceOpportunityId: uuid("workspace_opportunity_id"),
    stage: text("stage", {
      enum: ["queued", "pitched", "replied", "booked", "live", "verified"],
    })
      .notNull()
      .default("queued"),
    placementUrl: text("placement_url"),
    placementUrlSha256: bytea("placement_url_sha256"),
    title: text("title"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("placements_ws_id_uq").on(t.workspaceId, t.id),
    unique("placements_url_uq").on(t.workspaceId, t.postId, t.placementUrlSha256),
    index("placements_stage_idx").on(t.workspaceId, t.stage),
  ],
);

/** Re-fetches the live page and proves the link is really there. This is the payoff. */
export const placementVerifications = offpage.table(
  "placement_verifications",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    jobId: uuid("job_id"),
    status: text("status", {
      enum: ["verified", "link_missing", "page_gone", "blocked", "error"],
    }).notNull(),
    httpStatus: integer("http_status"),
    anchorText: text("anchor_text"),
    relAttributes: text("rel_attributes"),
    isDofollow: boolean("is_dofollow"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    evidence: jsonb("evidence"),
  },
  (t) => [
    unique("placement_verifications_uq").on(t.placementId, t.jobId),
    index("placement_verifications_placement_idx").on(t.workspaceId, t.placementId),
  ],
);

/* -------------------------------------------------------------------------- */
/* Reports and sharing                                                         */
/* -------------------------------------------------------------------------- */

export const reports = offpage.table(
  "reports",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    version: integer("version").notNull(),
    /** The rendered 14-section payload, frozen at render time. */
    payload: jsonb("payload").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [unique("reports_version_uq").on(t.auditId, t.version)],
);

/** Public shares are looked up by TOKEN DIGEST, never by report id. */
export const publicReportShares = offpage.table(
  "public_report_shares",
  {
    id: uuid("id").primaryKey(),
    reportId: uuid("report_id").notNull(),
    tokenSha256: bytea("token_sha256").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    ...timestamps,
  },
);

/** Append-only. Never a mutable "credits remaining" column. */
export const usageLedger = offpage.table(
  "usage_ledger",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    kind: text("kind").notNull(),
    delta: integer("delta").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("usage_ledger_idem_uq").on(t.workspaceId, t.idempotencyKey)],
);

export const auditLog = offpage.table(
  "audit_log",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id"),
    actorUserId: uuid("actor_user_id"),
    action: text("action").notNull(),
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    data: jsonb("data"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_ws_created_idx").on(t.workspaceId, t.createdAt)],
);

export type CatalogOpportunity = InferSelect<typeof catalogOpportunities>;
export type NewCatalogOpportunity = InferInsert<typeof catalogOpportunities>;
export type WorkspaceOpportunity = InferSelect<typeof workspaceOpportunities>;
export type Match = InferSelect<typeof matches>;
export type NewMatch = InferInsert<typeof matches>;
export type Pitch = InferSelect<typeof pitches>;
export type NewPitch = InferInsert<typeof pitches>;
export type Placement = InferSelect<typeof placements>;
export type Report = InferSelect<typeof reports>;
