/**
 * Audits, the probe engine, scoring, and the durable job queue.
 *
 * The separation here is deliberate and was the main correction from the architecture
 * review: a probe *cell* (this post × this probe, in this audit) is distinct from its
 * *attempts* (each network try) and from its *result* (the immutable outcome). Collapsing
 * them loses the ability to tell "we looked and found nothing" apart from "we never
 * successfully looked" — which is the difference between an honest audit and a liar.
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
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/* -------------------------------------------------------------------------- */
/* Audits                                                                      */
/* -------------------------------------------------------------------------- */

export const AUDIT_STATES = [
  "queued",
  "crawling",
  "probing",
  "scoring",
  "succeeded",
  "succeeded_with_warnings",
  "cancel_requested",
  "cancelled",
  "failed",
] as const;

export const audits = offpage.table(
  "audits",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    siteId: uuid("site_id").notNull(),
    /** A rerun never mutates the old audit; it creates a child. Terminal audits are immutable. */
    parentAuditId: uuid("parent_audit_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestSha256: bytea("request_sha256").notNull(),
    state: text("state", { enum: AUDIT_STATES }).notNull().default("queued"),
    /** Which probes ran, and under which scoring rules. Both are versioned and stored. */
    probeSetVersion: text("probe_set_version").notNull(),
    scoringPolicyVersion: text("scoring_policy_version").notNull(),
    /** Tier: the free teaser runs a reduced probe set over fewer posts. */
    tier: text("tier", { enum: ["teaser", "full"] }).notNull().default("full"),
    /** Buyer-confirmed AI rollout date — kept strictly separate from the detected changepoint. */
    aiRolloutDate: timestamp("ai_rollout_date", { withTimezone: true }),
    maxPosts: integer("max_posts").notNull().default(100),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("audits_ws_id_uq").on(t.workspaceId, t.id),
    unique("audits_idem_uq").on(t.workspaceId, t.idempotencyKey),
    index("audits_site_created_idx").on(t.workspaceId, t.siteId, t.createdAt),
  ],
);

/** Frozen snapshot of exactly which post versions this audit judged. */
export const auditPosts = offpage.table(
  "audit_posts",
  {
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    postId: uuid("post_id").notNull(),
    postVersionId: uuid("post_version_id").notNull(),
  },
  (t) => [
    primaryKey({
      name: "audit_posts_pk",
      columns: [t.workspaceId, t.auditId, t.postId],
    }),
  ],
);

/** Append-only progress stream. SSE observes this; it never drives the work. */
export const auditEvents = offpage.table(
  "audit_events",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    message: text("message").notNull(),
    data: jsonb("data"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("audit_events_seq_uq").on(t.auditId, t.seq),
    index("audit_events_audit_idx").on(t.workspaceId, t.auditId, t.seq),
  ],
);

/* -------------------------------------------------------------------------- */
/* Probe cells, attempts, results                                              */
/* -------------------------------------------------------------------------- */

export const PROBE_KEYS = [
  "commoncrawl-referral",
  "wikipedia-exturlusage",
  "hn-algolia",
  "wayback-firstseen",
  "github-issues",
  "bing-wmt",
] as const;

export type ProbeKey = (typeof PROBE_KEYS)[number];

export const auditProbeCells = offpage.table(
  "audit_probe_cells",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    postId: uuid("post_id").notNull(),
    probeKey: text("probe_key", { enum: PROBE_KEYS }).notNull(),
    probeVersion: text("probe_version").notNull(),
    state: text("state", {
      enum: ["ready", "running", "result", "error", "unsupported", "cancelled"],
    })
      .notNull()
      .default("ready"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("probe_cells_ws_id_uq").on(t.workspaceId, t.id),
    unique("probe_cells_uq").on(
      t.workspaceId,
      t.auditId,
      t.postId,
      t.probeKey,
      t.probeVersion,
    ),
    index("probe_cells_pending_idx").on(t.workspaceId, t.auditId, t.state),
  ],
);

/**
 * The immutable outcome of a cell.
 *
 * Two independent confidence numbers, which is the distinction the whole product
 * rests on:
 *  - `confidenceEvidence` — how likely a returned positive is genuinely relevant
 *  - `confidenceCoverage` — how complete THIS QUERY was. Not the internet.
 */
export const probeResults = offpage.table(
  "probe_results",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    cellId: uuid("cell_id").notNull(),
    status: text("status", { enum: ["hit", "miss"] }).notNull(),
    confidenceEvidence: numeric("confidence_evidence", { precision: 5, scale: 4 }),
    confidenceCoverage: numeric("confidence_coverage", { precision: 5, scale: 4 }).notNull(),
    /** Every piece of evidence carries the sourceUrl that proves it. */
    evidence: jsonb("evidence").notNull(),
    coverage: jsonb("coverage").notNull(),
    /** The exact URL we queried, so the UI can link to the raw source. */
    queryUrl: text("query_url"),
    rawSanitized: jsonb("raw_sanitized"),
    sourceObservedAt: timestamp("source_observed_at", { withTimezone: true }).notNull(),
    cacheHit: boolean("cache_hit").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("probe_results_ws_id_uq").on(t.workspaceId, t.id),
    unique("probe_results_cell_uq").on(t.cellId),
  ],
);

export const probeAttempts = offpage.table(
  "probe_attempts",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    cellId: uuid("cell_id").notNull(),
    attemptNo: smallint("attempt_no").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    durationMs: integer("duration_ms"),
    outcome: text("outcome").notNull(),
    httpStatus: integer("http_status"),
    errorCode: text("error_code"),
    retryAfterAt: timestamp("retry_after_at", { withTimezone: true }),
    responseMetadata: jsonb("response_metadata"),
  },
  (t) => [unique("probe_attempts_uq").on(t.cellId, t.attemptNo)],
);

/**
 * Two cache tables, never one with a nullable tenant column.
 *
 * A private Bing Webmaster result must be physically incapable of landing in the
 * shared cache, and Postgres uniqueness over nullable columns is too easy to get
 * wrong to rely on here.
 */
export const probePublicCache = offpage.table(
  "probe_public_cache",
  {
    cacheKey: bytea("cache_key").primaryKey(),
    probeKey: text("probe_key").notNull(),
    probeVersion: text("probe_version").notNull(),
    result: jsonb("result").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("probe_public_cache_expiry_idx").on(t.expiresAt)],
);

export const probeWorkspaceCache = offpage.table(
  "probe_workspace_cache",
  {
    workspaceId: uuid("workspace_id").notNull(),
    cacheKey: bytea("cache_key").notNull(),
    probeKey: text("probe_key").notNull(),
    probeVersion: text("probe_version").notNull(),
    /** Non-secret fingerprint of the credential used, so a key rotation invalidates the cache. */
    credentialFingerprint: text("credential_fingerprint").notNull(),
    result: jsonb("result").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: "probe_ws_cache_pk", columns: [t.workspaceId, t.cacheKey] }),
  ],
);

/**
 * Circuit-breaker state lives in Postgres, not process memory — serverless functions
 * do not share memory, so an in-process breaker protects nothing. Scoped by provider
 * AND credential fingerprint so one bad Bing key cannot disable every workspace.
 */
export const probeCircuitState = offpage.table(
  "probe_circuit_state",
  {
    scopeKey: text("scope_key").primaryKey(),
    probeKey: text("probe_key").notNull(),
    state: text("state", { enum: ["closed", "open", "half_open"] })
      .notNull()
      .default("closed"),
    failureCount: integer("failure_count").notNull().default(0),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    cooldownUntil: timestamp("cooldown_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/* -------------------------------------------------------------------------- */
/* Scoring                                                                     */
/* -------------------------------------------------------------------------- */

export const VERDICTS = [
  "OBSERVED",
  "WEAK",
  "NO_EVIDENCE_FOUND",
  "INCOMPLETE",
] as const;

export type Verdict = (typeof VERDICTS)[number];

export const GRAVEYARD_BUCKETS = [
  "worth_rescuing",
  "needs_stronger_angle",
  "too_promotional",
  "outdated",
  "not_pitchable",
] as const;

export const auditPostVerdicts = offpage.table(
  "audit_post_verdicts",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    postId: uuid("post_id").notNull(),
    policyVersion: text("policy_version").notNull(),
    verdict: text("verdict", { enum: VERDICTS }).notNull(),
    /** Probes that completed vs. probes that were applicable. Drives the receipt line. */
    probesCompleted: smallint("probes_completed").notNull(),
    probesApplicable: smallint("probes_applicable").notNull(),
    hitCount: smallint("hit_count").notNull().default(0),
    /** 0-100. Higher = more worth promoting. */
    promotionReadiness: smallint("promotion_readiness"),
    commercialValue: smallint("commercial_value"),
    graveyardBucket: text("graveyard_bucket", { enum: GRAVEYARD_BUCKETS }),
    /** One-sentence pitchable insight surfaced on the Recovery Plan screen. */
    pitchableInsight: text("pitchable_insight"),
    rationale: jsonb("rationale"),
    ...timestamps,
  },
  (t) => [
    unique("audit_post_verdicts_uq").on(
      t.workspaceId,
      t.auditId,
      t.postId,
      t.policyVersion,
    ),
    index("audit_post_verdicts_audit_idx").on(t.workspaceId, t.auditId, t.verdict),
  ],
);

export const auditScores = offpage.table(
  "audit_scores",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    policyVersion: text("policy_version").notNull(),
    postsTotal: integer("posts_total").notNull(),
    postsObserved: integer("posts_observed").notNull(),
    postsWeak: integer("posts_weak").notNull(),
    postsNoEvidence: integer("posts_no_evidence").notNull(),
    postsIncomplete: integer("posts_incomplete").notNull(),
    /**
     * 0-100 share of DETERMINATE posts for which every completed verdict-bearing probe
     * came back empty.
     *
     * NULLABLE, deliberately. `invisibilityScore()` in `@/lib/scoring/score` returns
     * `number | null` and the null is load-bearing: when no post reached a determinate
     * verdict — every post INCOMPLETE, which is exactly what happens when a site's probe
     * file is missing or the probe budget ran out — there is no share to report. Storing
     * 0 there would render as "0% invisible", i.e. "nothing is invisible", which is the
     * strongest possible claim from the weakest possible evidence and the one thing
     * `score.ts` opens by forbidding.
     *
     * The alternative — skipping the row — was rejected: every other column in it is
     * still true and useful (the verdict counts, `evidence_confidence`, the changepoint
     * and cadence fields), and an absent row cannot be distinguished from "this audit has
     * not been scored yet", which the job queue needs to tell apart. A null in one column
     * says precisely what happened; a missing row destroys the rest of the measurement to
     * avoid admitting one unknown.
     */
    invisibilityScore: smallint("invisibility_score"),
    /** 0-100 — how much of the intended probe matrix actually completed. */
    evidenceConfidence: smallint("evidence_confidence").notNull(),
    invisibleSpendCents: integer("invisible_spend_cents"),
    /** Poisson changepoint output. Null when the statistical gates were not met. */
    changepointDate: timestamp("changepoint_date", { withTimezone: true }),
    changepointRatio: numeric("changepoint_ratio", { precision: 6, scale: 3 }),
    changepointBicDelta: numeric("changepoint_bic_delta", { precision: 8, scale: 3 }),
    changepointStatus: text("changepoint_status", {
      enum: ["detected", "insufficient_history", "no_change_detected"],
    }).notNull(),
    cadenceLast90: integer("cadence_last_90"),
    cadencePrior90: integer("cadence_prior_90"),
    medianIntervalDays: numeric("median_interval_days", { precision: 8, scale: 2 }),
    ...timestamps,
  },
  (t) => [unique("audit_scores_uq").on(t.workspaceId, t.auditId, t.policyVersion)],
);

/* -------------------------------------------------------------------------- */
/* Durable job queue                                                           */
/* -------------------------------------------------------------------------- */

export const JOB_KINDS = [
  "audit.discover",
  "crawl.fetch-page",
  "crawl.close",
  "probe.batch",
  "audit.score",
  "match.build",
  "report.render",
  "placement.verify",
] as const;

export const jobs = offpage.table(
  "jobs",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    auditId: uuid("audit_id"),
    kind: text("kind", { enum: JOB_KINDS }).notNull(),
    /** Conflict on this key with a DIFFERENT payload hash is a 409, never a silent reuse. */
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").notNull(),
    payloadSha256: bytea("payload_sha256").notNull(),
    state: text("state", {
      enum: ["ready", "running", "retry_wait", "succeeded", "dead", "cancelled"],
    })
      .notNull()
      .default("ready"),
    priority: smallint("priority").notNull().default(0),
    attempts: smallint("attempts").notNull().default(0),
    maxAttempts: smallint("max_attempts").notNull().default(3),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    /** Random per-claim token; completion updates must present it or they are rejected. */
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastError: jsonb("last_error"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("jobs_ws_id_uq").on(t.workspaceId, t.id),
    unique("jobs_idem_uq").on(t.workspaceId, t.idempotencyKey),
    index("jobs_claim_idx").on(t.state, t.priority, t.availableAt),
    index("jobs_lease_idx").on(t.leaseExpiresAt),
    index("jobs_audit_idx").on(t.workspaceId, t.auditId, t.state),
  ],
);

export type Audit = InferSelect<typeof audits>;
export type NewAudit = InferInsert<typeof audits>;
export type AuditProbeCell = InferSelect<typeof auditProbeCells>;
export type ProbeResultRow = InferSelect<typeof probeResults>;
export type AuditPostVerdict = InferSelect<typeof auditPostVerdicts>;
export type AuditScore = InferSelect<typeof auditScores>;
export type Job = InferSelect<typeof jobs>;
export type NewJob = InferInsert<typeof jobs>;
