-- ---------------------------------------------------------------------------
-- Offpage — initial schema (hand-authored; see drizzle/README.md).
--
-- Mirrors src/db/schema/{_shared,core,audit,growth}.ts exactly.
--
-- Two invariants this file exists to enforce, which drizzle-kit could not have
-- generated on its own because the TS schema does not declare them:
--
--   1. COMPOSITE TENANT FOREIGN KEYS. Every child row that carries a
--      `workspace_id` points at its parent through (workspace_id, <parent_id>),
--      so a row can never reference a parent in a different workspace. The
--      parents each declare a matching UNIQUE (workspace_id, id).
--   2. sha256 digest columns are `bytea` and are length-checked at 32 bytes.
--
-- Nullable composite FKs rely on MATCH SIMPLE (the Postgres default): the
-- constraint is satisfied whenever ANY referencing column is NULL, which is the
-- desired behaviour for optional parents such as jobs.audit_id.
-- ---------------------------------------------------------------------------

CREATE SCHEMA IF NOT EXISTS offpage;

-- ===========================================================================
-- Identity
-- ===========================================================================

CREATE TABLE offpage.workspaces (
  id                    uuid        PRIMARY KEY,
  slug                  text        NOT NULL,
  name                  text        NOT NULL,
  -- Buyer-supplied average cost per post, in USD cents.
  cost_per_post_cents   integer,
  is_demo               boolean     NOT NULL DEFAULT false,
  deleted_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspaces_slug_unique UNIQUE (slug)
);

CREATE TABLE offpage.users (
  id                uuid        PRIMARY KEY,
  email_normalized  text        NOT NULL,
  display_name      text        NOT NULL,
  -- scrypt; see src/lib/auth/password.ts.
  password_hash     text        NOT NULL,
  disabled_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_normalized_unique UNIQUE (email_normalized)
);

CREATE TABLE offpage.memberships (
  workspace_id  uuid        NOT NULL,
  user_id       uuid        NOT NULL,
  role          text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memberships_pk PRIMARY KEY (workspace_id, user_id),
  CONSTRAINT memberships_role_check CHECK (role IN ('owner', 'member', 'viewer')),
  FOREIGN KEY (workspace_id) REFERENCES offpage.workspaces (id),
  FOREIGN KEY (user_id)      REFERENCES offpage.users (id)
);

CREATE INDEX memberships_user_idx ON offpage.memberships (user_id, workspace_id);

CREATE TABLE offpage.sessions (
  id            uuid        PRIMARY KEY,
  user_id       uuid        NOT NULL,
  -- SHA-256 of the opaque 256-bit token. The token itself is never stored.
  token_sha256  bytea       NOT NULL,
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sessions_token_sha256_unique UNIQUE (token_sha256),
  CONSTRAINT sessions_token_sha256_len_check CHECK (octet_length(token_sha256) = 32),
  FOREIGN KEY (user_id) REFERENCES offpage.users (id)
);

CREATE INDEX sessions_user_idx ON offpage.sessions (user_id, expires_at);

-- ===========================================================================
-- Sites and content inventory
-- ===========================================================================

CREATE TABLE offpage.sites (
  id                     uuid        PRIMARY KEY,
  workspace_id           uuid        NOT NULL,
  name                   text        NOT NULL,
  canonical_origin       text        NOT NULL,
  base_path              text        NOT NULL DEFAULT '/',
  -- IANA zone used to interpret date-only publication values.
  default_timezone       text,
  normalization_version  integer     NOT NULL DEFAULT 1,
  is_competitor          boolean     NOT NULL DEFAULT false,
  corpus_slug            text,
  deleted_at             timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sites_ws_id_uq     UNIQUE (workspace_id, id),
  CONSTRAINT sites_ws_origin_uq UNIQUE (workspace_id, canonical_origin, base_path),
  FOREIGN KEY (workspace_id) REFERENCES offpage.workspaces (id)
);

CREATE TABLE offpage.posts (
  id                     uuid        PRIMARY KEY,
  workspace_id           uuid        NOT NULL,
  site_id                uuid        NOT NULL,
  canonical_url          text        NOT NULL,
  canonical_url_sha256   bytea       NOT NULL,
  normalization_version  integer     NOT NULL DEFAULT 1,
  first_seen_at          timestamptz NOT NULL,
  last_seen_at           timestamptz NOT NULL,
  retired_at             timestamptz,
  -- Excluded from audits: docs, changelogs, landing pages, press releases.
  excluded_reason        text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT posts_ws_id_uq     UNIQUE (workspace_id, id),
  CONSTRAINT posts_site_url_uq  UNIQUE (site_id, canonical_url_sha256),
  CONSTRAINT posts_canonical_url_sha256_len_check CHECK (octet_length(canonical_url_sha256) = 32),
  -- composite tenant FK: a post can only belong to a site in the same workspace
  FOREIGN KEY (workspace_id, site_id) REFERENCES offpage.sites (workspace_id, id)
);

CREATE INDEX posts_site_seen_idx ON offpage.posts (workspace_id, site_id, last_seen_at);

CREATE TABLE offpage.post_url_aliases (
  workspace_id   uuid        NOT NULL,
  post_id        uuid        NOT NULL,
  url            text        NOT NULL,
  url_sha256     bytea       NOT NULL,
  alias_kind     text        NOT NULL,
  first_seen_at  timestamptz NOT NULL,
  last_seen_at   timestamptz NOT NULL,
  CONSTRAINT post_url_aliases_pk PRIMARY KEY (workspace_id, post_id, url_sha256),
  CONSTRAINT post_url_aliases_alias_kind_check
    CHECK (alias_kind IN ('redirect', 'canonical', 'sitemap', 'feed')),
  CONSTRAINT post_url_aliases_url_sha256_len_check CHECK (octet_length(url_sha256) = 32),
  FOREIGN KEY (workspace_id, post_id) REFERENCES offpage.posts (workspace_id, id)
);

CREATE TABLE offpage.post_versions (
  id                   uuid        PRIMARY KEY,
  workspace_id         uuid        NOT NULL,
  post_id              uuid        NOT NULL,
  content_sha256       bytea       NOT NULL,
  title                text,
  author               text,
  excerpt              text,
  published_at         timestamptz,
  published_date       date,
  published_timezone   text,
  published_precision  text        NOT NULL DEFAULT 'unknown',
  published_raw        text,
  published_source     text        NOT NULL DEFAULT 'none',
  word_count           integer,
  outbound_link_count  integer,
  -- Topic terms, headings, JSON-LD remnants — used by the matcher.
  extracted            jsonb       NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT post_versions_ws_id_uq    UNIQUE (workspace_id, id),
  CONSTRAINT post_versions_content_uq  UNIQUE (post_id, content_sha256),
  CONSTRAINT post_versions_published_precision_check
    CHECK (published_precision IN ('instant', 'date', 'unknown')),
  CONSTRAINT post_versions_published_source_check
    CHECK (published_source IN ('jsonld', 'meta', 'time', 'feed', 'sitemap-lastmod', 'url-path', 'none')),
  CONSTRAINT post_versions_content_sha256_len_check CHECK (octet_length(content_sha256) = 32),
  FOREIGN KEY (workspace_id, post_id) REFERENCES offpage.posts (workspace_id, id)
);

-- ===========================================================================
-- Audits
-- ===========================================================================

CREATE TABLE offpage.audits (
  id                      uuid        PRIMARY KEY,
  workspace_id            uuid        NOT NULL,
  site_id                 uuid        NOT NULL,
  -- A rerun never mutates the old audit; it creates a child.
  parent_audit_id         uuid,
  idempotency_key         text        NOT NULL,
  request_sha256          bytea       NOT NULL,
  state                   text        NOT NULL DEFAULT 'queued',
  probe_set_version       text        NOT NULL,
  scoring_policy_version  text        NOT NULL,
  tier                    text        NOT NULL DEFAULT 'full',
  -- Buyer-confirmed AI rollout date — kept strictly separate from the detected changepoint.
  ai_rollout_date         timestamptz,
  max_posts               integer     NOT NULL DEFAULT 100,
  warnings                jsonb       NOT NULL DEFAULT '[]'::jsonb,
  cancel_requested_at     timestamptz,
  deleted_at              timestamptz,
  finished_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audits_ws_id_uq  UNIQUE (workspace_id, id),
  CONSTRAINT audits_idem_uq   UNIQUE (workspace_id, idempotency_key),
  CONSTRAINT audits_state_check CHECK (state IN (
    'queued', 'crawling', 'probing', 'scoring', 'succeeded',
    'succeeded_with_warnings', 'cancel_requested', 'cancelled', 'failed'
  )),
  CONSTRAINT audits_tier_check CHECK (tier IN ('teaser', 'full')),
  CONSTRAINT audits_request_sha256_len_check CHECK (octet_length(request_sha256) = 32),
  FOREIGN KEY (workspace_id, site_id) REFERENCES offpage.sites (workspace_id, id),
  -- self-reference: a rerun's parent must live in the same workspace
  FOREIGN KEY (workspace_id, parent_audit_id) REFERENCES offpage.audits (workspace_id, id)
);

CREATE INDEX audits_site_created_idx ON offpage.audits (workspace_id, site_id, created_at);

-- ===========================================================================
-- Crawls
-- ===========================================================================

CREATE TABLE offpage.crawl_runs (
  id                    uuid        PRIMARY KEY,
  workspace_id          uuid        NOT NULL,
  site_id               uuid        NOT NULL,
  audit_id              uuid,
  state                 text        NOT NULL DEFAULT 'ready',
  discovery_method      text,
  discovery_source_url  text,
  robots_snapshot       jsonb,
  pages_discovered      integer     NOT NULL DEFAULT 0,
  pages_fetched         integer     NOT NULL DEFAULT 0,
  pages_failed          integer     NOT NULL DEFAULT 0,
  started_at            timestamptz,
  finished_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crawl_runs_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT crawl_runs_state_check
    CHECK (state IN ('ready', 'running', 'succeeded', 'failed', 'cancelled')),
  CONSTRAINT crawl_runs_discovery_method_check
    CHECK (discovery_method IN ('sitemap', 'feed', 'corpus', 'manual')),
  FOREIGN KEY (workspace_id, site_id)  REFERENCES offpage.sites (workspace_id, id),
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id)
);

CREATE TABLE offpage.crawl_frontier (
  id                uuid        PRIMARY KEY,
  workspace_id      uuid        NOT NULL,
  crawl_run_id      uuid        NOT NULL,
  url               text        NOT NULL,
  url_sha256        bytea       NOT NULL,
  state             text        NOT NULL DEFAULT 'ready',
  depth             smallint    NOT NULL DEFAULT 0,
  http_status       integer,
  final_url         text,
  lease_expires_at  timestamptz,
  attempts          smallint    NOT NULL DEFAULT 0,
  error_code        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crawl_frontier_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT crawl_frontier_url_uq   UNIQUE (crawl_run_id, url_sha256),
  CONSTRAINT crawl_frontier_state_check
    CHECK (state IN ('ready', 'fetching', 'fetched', 'skipped', 'failed')),
  CONSTRAINT crawl_frontier_url_sha256_len_check CHECK (octet_length(url_sha256) = 32),
  FOREIGN KEY (workspace_id, crawl_run_id) REFERENCES offpage.crawl_runs (workspace_id, id)
);

CREATE INDEX crawl_frontier_claim_idx ON offpage.crawl_frontier (crawl_run_id, state, depth);

CREATE TABLE offpage.crawl_post_observations (
  workspace_id     uuid        NOT NULL,
  crawl_run_id     uuid        NOT NULL,
  post_id          uuid        NOT NULL,
  post_version_id  uuid        NOT NULL,
  observed_at      timestamptz NOT NULL,
  CONSTRAINT crawl_post_observations_pk PRIMARY KEY (workspace_id, crawl_run_id, post_id),
  FOREIGN KEY (workspace_id, crawl_run_id)    REFERENCES offpage.crawl_runs (workspace_id, id),
  FOREIGN KEY (workspace_id, post_id)         REFERENCES offpage.posts (workspace_id, id),
  FOREIGN KEY (workspace_id, post_version_id) REFERENCES offpage.post_versions (workspace_id, id)
);

-- Frozen snapshot of exactly which post versions this audit judged.
CREATE TABLE offpage.audit_posts (
  workspace_id     uuid NOT NULL,
  audit_id         uuid NOT NULL,
  post_id          uuid NOT NULL,
  post_version_id  uuid NOT NULL,
  CONSTRAINT audit_posts_pk PRIMARY KEY (workspace_id, audit_id, post_id),
  FOREIGN KEY (workspace_id, audit_id)        REFERENCES offpage.audits (workspace_id, id),
  FOREIGN KEY (workspace_id, post_id)         REFERENCES offpage.posts (workspace_id, id),
  FOREIGN KEY (workspace_id, post_version_id) REFERENCES offpage.post_versions (workspace_id, id)
);

-- Append-only progress stream. SSE observes this; it never drives the work.
CREATE TABLE offpage.audit_events (
  id            uuid        PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  audit_id      uuid        NOT NULL,
  seq           integer     NOT NULL,
  kind          text        NOT NULL,
  message       text        NOT NULL,
  data          jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_events_seq_uq UNIQUE (audit_id, seq),
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id)
);

CREATE INDEX audit_events_audit_idx ON offpage.audit_events (workspace_id, audit_id, seq);

-- ===========================================================================
-- Probe cells, attempts, results
-- ===========================================================================

CREATE TABLE offpage.audit_probe_cells (
  id             uuid        PRIMARY KEY,
  workspace_id   uuid        NOT NULL,
  audit_id       uuid        NOT NULL,
  post_id        uuid        NOT NULL,
  probe_key      text        NOT NULL,
  probe_version  text        NOT NULL,
  state          text        NOT NULL DEFAULT 'ready',
  started_at     timestamptz,
  finished_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT probe_cells_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT probe_cells_uq       UNIQUE (workspace_id, audit_id, post_id, probe_key, probe_version),
  CONSTRAINT audit_probe_cells_probe_key_check CHECK (probe_key IN (
    'commoncrawl-referral', 'wikipedia-exturlusage', 'hn-algolia',
    'wayback-firstseen', 'github-issues', 'bing-wmt'
  )),
  CONSTRAINT audit_probe_cells_state_check
    CHECK (state IN ('ready', 'running', 'result', 'error', 'unsupported', 'cancelled')),
  -- a cell may only exist for a (audit, post) pair frozen into audit_posts
  FOREIGN KEY (workspace_id, audit_id, post_id)
    REFERENCES offpage.audit_posts (workspace_id, audit_id, post_id)
);

CREATE INDEX probe_cells_pending_idx ON offpage.audit_probe_cells (workspace_id, audit_id, state);

CREATE TABLE offpage.probe_results (
  id                   uuid          PRIMARY KEY,
  workspace_id         uuid          NOT NULL,
  cell_id              uuid          NOT NULL,
  status               text          NOT NULL,
  confidence_evidence  numeric(5, 4),
  confidence_coverage  numeric(5, 4) NOT NULL,
  -- Every piece of evidence carries the sourceUrl that proves it.
  evidence             jsonb         NOT NULL,
  coverage             jsonb         NOT NULL,
  -- The exact URL we queried, so the UI can link to the raw source.
  query_url            text,
  raw_sanitized        jsonb,
  source_observed_at   timestamptz   NOT NULL,
  cache_hit            boolean       NOT NULL DEFAULT false,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT probe_results_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT probe_results_cell_uq  UNIQUE (cell_id),
  CONSTRAINT probe_results_status_check CHECK (status IN ('hit', 'miss')),
  FOREIGN KEY (workspace_id, cell_id) REFERENCES offpage.audit_probe_cells (workspace_id, id)
);

CREATE TABLE offpage.probe_attempts (
  id                 uuid        PRIMARY KEY,
  workspace_id       uuid        NOT NULL,
  cell_id            uuid        NOT NULL,
  attempt_no         smallint    NOT NULL,
  started_at         timestamptz NOT NULL,
  duration_ms        integer,
  outcome            text        NOT NULL,
  http_status        integer,
  error_code         text,
  retry_after_at     timestamptz,
  response_metadata  jsonb,
  CONSTRAINT probe_attempts_uq UNIQUE (cell_id, attempt_no),
  FOREIGN KEY (workspace_id, cell_id) REFERENCES offpage.audit_probe_cells (workspace_id, id)
);

-- Two cache tables, never one with a nullable tenant column.
CREATE TABLE offpage.probe_public_cache (
  cache_key      bytea       PRIMARY KEY,
  probe_key      text        NOT NULL,
  probe_version  text        NOT NULL,
  result         jsonb       NOT NULL,
  observed_at    timestamptz NOT NULL,
  expires_at     timestamptz NOT NULL,
  CONSTRAINT probe_public_cache_cache_key_len_check CHECK (octet_length(cache_key) = 32)
);

CREATE INDEX probe_public_cache_expiry_idx ON offpage.probe_public_cache (expires_at);

CREATE TABLE offpage.probe_workspace_cache (
  workspace_id            uuid        NOT NULL,
  cache_key               bytea       NOT NULL,
  probe_key               text        NOT NULL,
  probe_version           text        NOT NULL,
  -- Non-secret fingerprint of the credential used, so a key rotation invalidates the cache.
  credential_fingerprint  text        NOT NULL,
  result                  jsonb       NOT NULL,
  observed_at             timestamptz NOT NULL,
  expires_at              timestamptz NOT NULL,
  CONSTRAINT probe_ws_cache_pk PRIMARY KEY (workspace_id, cache_key),
  CONSTRAINT probe_workspace_cache_cache_key_len_check CHECK (octet_length(cache_key) = 32),
  FOREIGN KEY (workspace_id) REFERENCES offpage.workspaces (id)
);

-- Circuit-breaker state lives in Postgres, not process memory.
CREATE TABLE offpage.probe_circuit_state (
  scope_key          text        PRIMARY KEY,
  probe_key          text        NOT NULL,
  state              text        NOT NULL DEFAULT 'closed',
  failure_count      integer     NOT NULL DEFAULT 0,
  window_started_at  timestamptz,
  opened_at          timestamptz,
  cooldown_until     timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT probe_circuit_state_state_check CHECK (state IN ('closed', 'open', 'half_open'))
);

-- ===========================================================================
-- Scoring
-- ===========================================================================

CREATE TABLE offpage.audit_post_verdicts (
  id                   uuid        PRIMARY KEY,
  workspace_id         uuid        NOT NULL,
  audit_id             uuid        NOT NULL,
  post_id              uuid        NOT NULL,
  policy_version       text        NOT NULL,
  verdict              text        NOT NULL,
  -- Probes that completed vs. probes that were applicable. Drives the receipt line.
  probes_completed     smallint    NOT NULL,
  probes_applicable    smallint    NOT NULL,
  hit_count            smallint    NOT NULL DEFAULT 0,
  -- 0-100. Higher = more worth promoting.
  promotion_readiness  smallint,
  commercial_value     smallint,
  graveyard_bucket     text,
  -- One-sentence pitchable insight surfaced on the Recovery Plan screen.
  pitchable_insight    text,
  rationale            jsonb,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_post_verdicts_uq UNIQUE (workspace_id, audit_id, post_id, policy_version),
  CONSTRAINT audit_post_verdicts_verdict_check
    CHECK (verdict IN ('OBSERVED', 'WEAK', 'NO_EVIDENCE_FOUND', 'INCOMPLETE')),
  CONSTRAINT audit_post_verdicts_graveyard_bucket_check CHECK (graveyard_bucket IN (
    'worth_rescuing', 'needs_stronger_angle', 'too_promotional', 'outdated', 'not_pitchable'
  )),
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id),
  FOREIGN KEY (workspace_id, post_id)  REFERENCES offpage.posts (workspace_id, id)
);

CREATE INDEX audit_post_verdicts_audit_idx
  ON offpage.audit_post_verdicts (workspace_id, audit_id, verdict);

CREATE TABLE offpage.audit_scores (
  id                     uuid          PRIMARY KEY,
  workspace_id           uuid          NOT NULL,
  audit_id               uuid          NOT NULL,
  policy_version         text          NOT NULL,
  posts_total            integer       NOT NULL,
  posts_observed         integer       NOT NULL,
  posts_weak             integer       NOT NULL,
  posts_no_evidence      integer       NOT NULL,
  posts_incomplete       integer       NOT NULL,
  -- 0-100 share of DETERMINATE posts for which every completed verdict-bearing
  -- probe came back empty.
  --
  -- NULLABLE on purpose. invisibilityScore() returns number | null and the null is
  -- load-bearing: with no determinate post there is no share to report, and storing
  -- 0 would render as "0% invisible" -- nothing is invisible -- which is the
  -- strongest claim from the weakest evidence. Skipping the row instead would throw
  -- away the verdict counts, evidence_confidence, changepoint and cadence values that
  -- ARE known, and would make "scored, nothing determinate" indistinguishable from
  -- "not scored yet".
  invisibility_score     smallint,
  -- 0-100 — how much of the intended probe matrix actually completed.
  evidence_confidence    smallint      NOT NULL,
  invisible_spend_cents  integer,
  -- Poisson changepoint output. Null when the statistical gates were not met.
  changepoint_date       timestamptz,
  changepoint_ratio      numeric(6, 3),
  changepoint_bic_delta  numeric(8, 3),
  changepoint_status     text          NOT NULL,
  cadence_last_90        integer,
  cadence_prior_90       integer,
  median_interval_days   numeric(8, 2),
  created_at             timestamptz   NOT NULL DEFAULT now(),
  updated_at             timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT audit_scores_uq UNIQUE (workspace_id, audit_id, policy_version),
  CONSTRAINT audit_scores_changepoint_status_check
    CHECK (changepoint_status IN ('detected', 'insufficient_history', 'no_change_detected')),
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id)
);

-- ===========================================================================
-- Durable job queue
-- ===========================================================================

CREATE TABLE offpage.jobs (
  id                uuid        PRIMARY KEY,
  workspace_id      uuid        NOT NULL,
  audit_id          uuid,
  kind              text        NOT NULL,
  -- Conflict on this key with a DIFFERENT payload hash is a 409, never a silent reuse.
  idempotency_key   text        NOT NULL,
  payload           jsonb       NOT NULL,
  payload_sha256    bytea       NOT NULL,
  state             text        NOT NULL DEFAULT 'ready',
  priority          smallint    NOT NULL DEFAULT 0,
  attempts          smallint    NOT NULL DEFAULT 0,
  max_attempts      smallint    NOT NULL DEFAULT 3,
  available_at      timestamptz NOT NULL DEFAULT now(),
  -- Random per-claim token; completion updates must present it or they are rejected.
  lease_token       uuid,
  lease_expires_at  timestamptz,
  last_error        jsonb,
  finished_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT jobs_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT jobs_idem_uq  UNIQUE (workspace_id, idempotency_key),
  CONSTRAINT jobs_kind_check CHECK (kind IN (
    'audit.discover', 'crawl.fetch-page', 'crawl.close', 'probe.batch',
    'audit.score', 'match.build', 'report.render', 'placement.verify'
  )),
  CONSTRAINT jobs_state_check
    CHECK (state IN ('ready', 'running', 'retry_wait', 'succeeded', 'dead', 'cancelled')),
  CONSTRAINT jobs_payload_sha256_len_check CHECK (octet_length(payload_sha256) = 32),
  FOREIGN KEY (workspace_id)           REFERENCES offpage.workspaces (id),
  -- nullable composite FK; MATCH SIMPLE treats a NULL audit_id as satisfied
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id)
);

CREATE INDEX jobs_claim_idx ON offpage.jobs (state, priority, available_at);
CREATE INDEX jobs_lease_idx ON offpage.jobs (lease_expires_at);
CREATE INDEX jobs_audit_idx ON offpage.jobs (workspace_id, audit_id, state);

-- ===========================================================================
-- Opportunity catalog
-- ===========================================================================

CREATE TABLE offpage.catalog_opportunities (
  id                  uuid        PRIMARY KEY,
  kind                text        NOT NULL,
  -- Where this record came from: 'itunes', 'podcastindex', 'awesome-newsletters', 'seed'.
  source              text        NOT NULL,
  external_id         text        NOT NULL,
  name                text        NOT NULL,
  publisher           text,
  homepage_url        text,
  feed_url            text,
  description         text,
  -- Free-text topics used by the BM25F matcher.
  topics              jsonb       NOT NULL DEFAULT '[]'::jsonb,
  categories          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  -- Recent episode/issue titles — a heavily weighted matcher field.
  recent_titles       jsonb       NOT NULL DEFAULT '[]'::jsonb,
  audience_estimate   integer,
  authority_score     smallint,
  -- 0-100 inferred from guest patterns in episode titles; never asserted as fact.
  guest_likelihood    smallint,
  difficulty_tier     text,
  last_published_at   timestamptz,
  item_count          integer,
  artwork_url         text,
  -- Public editorial contact only, with the URL that proves where we found it.
  contact_email       text,
  contact_source_url  text,
  is_synthetic        boolean     NOT NULL DEFAULT false,
  captured_at         timestamptz,
  raw                 jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT catalog_opportunities_src_uq UNIQUE (source, external_id),
  CONSTRAINT catalog_opportunities_kind_check
    CHECK (kind IN ('podcast', 'newsletter', 'quote_request', 'resource_page', 'roundup')),
  CONSTRAINT catalog_opportunities_difficulty_tier_check
    CHECK (difficulty_tier IN ('accessible', 'moderate', 'competitive', 'elite'))
);

CREATE INDEX catalog_opportunities_kind_idx ON offpage.catalog_opportunities (kind);

-- Quote requests expire; podcasts do not.
CREATE TABLE offpage.quote_requests (
  id                       uuid        PRIMARY KEY,
  catalog_opportunity_id   uuid        NOT NULL,
  outlet                   text        NOT NULL,
  journalist_name          text,
  query                    text        NOT NULL,
  requirements             text,
  deadline                 timestamptz,
  is_synthetic             boolean     NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (catalog_opportunity_id) REFERENCES offpage.catalog_opportunities (id)
);

CREATE INDEX quote_requests_deadline_idx ON offpage.quote_requests (deadline);

CREATE TABLE offpage.workspace_opportunities (
  id                      uuid        PRIMARY KEY,
  workspace_id            uuid        NOT NULL,
  catalog_opportunity_id  uuid,
  status                  text        NOT NULL DEFAULT 'available',
  notes                   text,
  -- Enforces the "1 pitch per outlet / 30 days" guardrail.
  last_pitched_at         timestamptz,
  suppressed_reason       text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_opportunities_ws_id_uq   UNIQUE (workspace_id, id),
  CONSTRAINT workspace_opportunities_catalog_uq UNIQUE (workspace_id, catalog_opportunity_id),
  CONSTRAINT workspace_opportunities_status_check CHECK (status IN (
    'available', 'shortlisted', 'pitched', 'won', 'declined', 'suppressed'
  )),
  FOREIGN KEY (workspace_id)           REFERENCES offpage.workspaces (id),
  -- catalog_opportunities is shared reference data: plain (non-tenant) FK
  FOREIGN KEY (catalog_opportunity_id) REFERENCES offpage.catalog_opportunities (id)
);

CREATE INDEX workspace_opportunities_status_idx
  ON offpage.workspace_opportunities (workspace_id, status);

CREATE TABLE offpage.opportunity_contacts (
  id                        uuid        PRIMARY KEY,
  workspace_id              uuid        NOT NULL,
  workspace_opportunity_id  uuid        NOT NULL,
  name                      text,
  role                      text,
  email_normalized          text,
  -- Provenance is mandatory: we show the user where a contact came from.
  source_url                text,
  source_kind               text        NOT NULL,
  -- Enforces the "1 pitch per contact / 90 days" guardrail.
  last_pitched_at           timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opportunity_contacts_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT opportunity_contacts_email_uq UNIQUE (workspace_opportunity_id, email_normalized),
  CONSTRAINT opportunity_contacts_source_kind_check
    CHECK (source_kind IN ('feed_owner', 'public_page', 'user_supplied')),
  FOREIGN KEY (workspace_id, workspace_opportunity_id)
    REFERENCES offpage.workspace_opportunities (workspace_id, id)
);

-- Global do-not-contact list. Checked before every pitch, no exceptions.
CREATE TABLE offpage.suppression_list (
  id                uuid        PRIMARY KEY,
  workspace_id      uuid,
  email_normalized  text,
  domain            text,
  reason            text        NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT suppression_list_reason_check
    CHECK (reason IN ('unsubscribed', 'bounced', 'complained', 'manual')),
  FOREIGN KEY (workspace_id) REFERENCES offpage.workspaces (id)
);

CREATE INDEX suppression_email_idx ON offpage.suppression_list (email_normalized);

-- ===========================================================================
-- Matching
-- ===========================================================================

CREATE TABLE offpage.matches (
  id                        uuid          PRIMARY KEY,
  workspace_id              uuid          NOT NULL,
  audit_id                  uuid          NOT NULL,
  post_id                   uuid          NOT NULL,
  workspace_opportunity_id  uuid          NOT NULL,
  matcher_version           text          NOT NULL,
  -- 0-100 composite. Below MIN_PITCHABLE_SCORE the guardrail engine refuses to
  -- pitch. Only comparable within one matcher_version.
  score                     smallint      NOT NULL,
  -- Always produced: the hard gate guarantees a real lexical match.
  lexical_score             numeric(7, 4) NOT NULL,
  -- NULLABLE, and NULL means NOT APPLICABLE rather than 0. Taxonomy is null when
  -- neither side offers a discriminative token; guest is null for outlets that take
  -- no guest pitch, and for podcasts with no guest evidence. Writing 0 there would
  -- assert "we measured, and it was nothing".
  taxonomy_score            numeric(7, 4),
  guest_score               numeric(7, 4),
  -- Days since the outlet's last item; NULL when it publishes no dates. Recency is
  -- not a scoring component -- dormancy is a gate -- so this records the observation,
  -- not a 0-1 "freshness score".
  days_since_last_item      numeric(8, 2),
  -- Plain-English "why this matches", assembled from the matched terms.
  rationale                 text          NOT NULL,
  matched_terms             jsonb         NOT NULL DEFAULT '[]'::jsonb,
  created_at                timestamptz   NOT NULL DEFAULT now(),
  updated_at                timestamptz   NOT NULL DEFAULT now(),
  -- Required so `pitches.match_id` can use a COMPOSITE tenant FK. Without it a
  -- pitch could reference a match belonging to another workspace.
  CONSTRAINT matches_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT matches_uq UNIQUE (workspace_id, audit_id, post_id, workspace_opportunity_id, matcher_version),
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id),
  FOREIGN KEY (workspace_id, post_id)  REFERENCES offpage.posts (workspace_id, id),
  FOREIGN KEY (workspace_id, workspace_opportunity_id)
    REFERENCES offpage.workspace_opportunities (workspace_id, id)
);

CREATE INDEX matches_post_score_idx ON offpage.matches (workspace_id, post_id, score);

-- ===========================================================================
-- Campaigns, pitches, outbox
-- ===========================================================================

CREATE TABLE offpage.campaigns (
  id                  uuid        PRIMARY KEY,
  workspace_id        uuid        NOT NULL,
  audit_id            uuid,
  name                text        NOT NULL,
  status              text        NOT NULL DEFAULT 'draft',
  -- Spokesperson details used to ground pitch drafts.
  spokesperson_name   text,
  spokesperson_title  text,
  spokesperson_bio    text,
  deleted_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaigns_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT campaigns_status_check CHECK (status IN ('draft', 'active', 'paused', 'completed')),
  FOREIGN KEY (workspace_id)           REFERENCES offpage.workspaces (id),
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id)
);

-- A pitch is never "sent" by this app. It reaches `exported` or `handed_off`.
CREATE TABLE offpage.pitches (
  id                        uuid        PRIMARY KEY,
  workspace_id              uuid        NOT NULL,
  campaign_id               uuid,
  match_id                  uuid        NOT NULL,
  post_id                   uuid        NOT NULL,
  workspace_opportunity_id  uuid        NOT NULL,
  contact_id                uuid,
  kind                      text        NOT NULL,
  angle                     text,
  subject                   text        NOT NULL,
  body                      text        NOT NULL,
  state                     text        NOT NULL DEFAULT 'draft',
  -- Which generator produced this: deterministic templates, or an LLM tone pass.
  generator                 text        NOT NULL DEFAULT 'template',
  -- Guardrail verdict at approval time — blocks are explained, never silent.
  guardrail_status          text        NOT NULL DEFAULT 'pass',
  guardrail_findings        jsonb       NOT NULL DEFAULT '[]'::jsonb,
  -- 0-100; shown as a visible meter in the Pitch Studio.
  spam_risk                 smallint,
  -- Claims needing a source are locked until one is attached.
  unsourced_claims          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  approved_at               timestamptz,
  exported_at               timestamptz,
  follow_up_due_at          timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pitches_ws_id_uq  UNIQUE (workspace_id, id),
  CONSTRAINT pitches_match_uq  UNIQUE (workspace_id, match_id),
  CONSTRAINT pitches_kind_check CHECK (kind IN (
    'podcast_guest', 'newsletter_link', 'expert_quote', 'resource_add'
  )),
  CONSTRAINT pitches_state_check CHECK (state IN (
    'draft', 'needs_review', 'approved', 'exported', 'handed_off',
    'replied', 'declined', 'blocked'
  )),
  CONSTRAINT pitches_generator_check CHECK (generator IN ('template', 'llm_assisted')),
  CONSTRAINT pitches_guardrail_status_check CHECK (guardrail_status IN ('pass', 'warn', 'block')),
  FOREIGN KEY (workspace_id, match_id)    REFERENCES offpage.matches (workspace_id, id),
  FOREIGN KEY (workspace_id, post_id)     REFERENCES offpage.posts (workspace_id, id),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES offpage.campaigns (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id)  REFERENCES offpage.opportunity_contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, workspace_opportunity_id)
    REFERENCES offpage.workspace_opportunities (workspace_id, id)
);

CREATE INDEX pitches_state_idx ON offpage.pitches (workspace_id, state);

CREATE TABLE offpage.pitch_events (
  id             uuid        PRIMARY KEY,
  workspace_id   uuid        NOT NULL,
  pitch_id       uuid        NOT NULL,
  kind           text        NOT NULL,
  note           text,
  actor_user_id  uuid,
  data           jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pitch_events_kind_check CHECK (kind IN (
    'created', 'edited', 'approved', 'exported', 'marked_sent',
    'replied', 'bounced', 'unsubscribed', 'declined', 'blocked'
  )),
  FOREIGN KEY (workspace_id, pitch_id) REFERENCES offpage.pitches (workspace_id, id)
);

CREATE INDEX pitch_events_pitch_idx ON offpage.pitch_events (workspace_id, pitch_id, created_at);

-- ===========================================================================
-- Placements and proof
-- ===========================================================================

CREATE TABLE offpage.placements (
  id                        uuid        PRIMARY KEY,
  workspace_id              uuid        NOT NULL,
  pitch_id                  uuid,
  post_id                   uuid        NOT NULL,
  workspace_opportunity_id  uuid,
  stage                     text        NOT NULL DEFAULT 'queued',
  placement_url             text,
  placement_url_sha256      bytea,
  title                     text,
  published_at              timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT placements_ws_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT placements_url_uq   UNIQUE (workspace_id, post_id, placement_url_sha256),
  CONSTRAINT placements_stage_check CHECK (stage IN (
    'queued', 'pitched', 'replied', 'booked', 'live', 'verified'
  )),
  CONSTRAINT placements_placement_url_sha256_len_check
    CHECK (placement_url_sha256 IS NULL OR octet_length(placement_url_sha256) = 32),
  FOREIGN KEY (workspace_id, post_id)  REFERENCES offpage.posts (workspace_id, id),
  FOREIGN KEY (workspace_id, pitch_id) REFERENCES offpage.pitches (workspace_id, id),
  FOREIGN KEY (workspace_id, workspace_opportunity_id)
    REFERENCES offpage.workspace_opportunities (workspace_id, id)
);

CREATE INDEX placements_stage_idx ON offpage.placements (workspace_id, stage);

-- Re-fetches the live page and proves the link is really there.
CREATE TABLE offpage.placement_verifications (
  id              uuid        PRIMARY KEY,
  workspace_id    uuid        NOT NULL,
  placement_id    uuid        NOT NULL,
  job_id          uuid,
  status          text        NOT NULL,
  http_status     integer,
  anchor_text     text,
  rel_attributes  text,
  is_dofollow     boolean,
  checked_at      timestamptz NOT NULL DEFAULT now(),
  evidence        jsonb,
  CONSTRAINT placement_verifications_uq UNIQUE (placement_id, job_id),
  CONSTRAINT placement_verifications_status_check CHECK (status IN (
    'verified', 'link_missing', 'page_gone', 'blocked', 'error'
  )),
  FOREIGN KEY (workspace_id, placement_id) REFERENCES offpage.placements (workspace_id, id),
  FOREIGN KEY (workspace_id, job_id)       REFERENCES offpage.jobs (workspace_id, id)
);

CREATE INDEX placement_verifications_placement_idx
  ON offpage.placement_verifications (workspace_id, placement_id);

-- ===========================================================================
-- Reports and sharing
-- ===========================================================================

CREATE TABLE offpage.reports (
  id            uuid        PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  audit_id      uuid        NOT NULL,
  version       integer     NOT NULL,
  -- The rendered 14-section payload, frozen at render time.
  payload       jsonb       NOT NULL,
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reports_version_uq UNIQUE (audit_id, version),
  FOREIGN KEY (workspace_id, audit_id) REFERENCES offpage.audits (workspace_id, id)
);

-- Public shares are looked up by TOKEN DIGEST, never by report id.
-- NOTE: no workspace_id column in the TS, so the FK to reports is a plain one.
CREATE TABLE offpage.public_report_shares (
  id            uuid        PRIMARY KEY,
  report_id     uuid        NOT NULL,
  token_sha256  bytea       NOT NULL,
  expires_at    timestamptz,
  revoked_at    timestamptz,
  view_count    integer     NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT public_report_shares_token_sha256_unique UNIQUE (token_sha256),
  CONSTRAINT public_report_shares_token_sha256_len_check CHECK (octet_length(token_sha256) = 32),
  FOREIGN KEY (report_id) REFERENCES offpage.reports (id)
);

-- Append-only. Never a mutable "credits remaining" column.
CREATE TABLE offpage.usage_ledger (
  id               uuid        PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  idempotency_key  text        NOT NULL,
  kind             text        NOT NULL,
  delta            integer     NOT NULL,
  note             text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT usage_ledger_idem_uq UNIQUE (workspace_id, idempotency_key),
  FOREIGN KEY (workspace_id) REFERENCES offpage.workspaces (id)
);

CREATE TABLE offpage.audit_log (
  id             uuid        PRIMARY KEY,
  workspace_id   uuid,
  actor_user_id  uuid,
  action         text        NOT NULL,
  subject_type   text,
  subject_id     uuid,
  data           jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id) REFERENCES offpage.workspaces (id)
);

CREATE INDEX audit_log_ws_created_idx ON offpage.audit_log (workspace_id, created_at);

-- ---------------------------------------------------------------------------
-- Deferred foreign keys
--
-- None required: the dependency graph above is acyclic. `crawl_runs.audit_id`
-- looked like a cycle with `audits`, but `audits` never references
-- `crawl_runs`, so ordering audits before crawl_runs is sufficient. The only
-- self-reference (audits.parent_audit_id) resolves inside its own CREATE TABLE.
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- Documentation
-- ===========================================================================

COMMENT ON TABLE offpage.workspaces IS
  'Tenant root. Every tenant-scoped table carries workspace_id and reaches its parent through a composite (workspace_id, id) foreign key, so a row can never reference another tenant''s data.';

COMMENT ON TABLE offpage.posts IS
  'Content inventory: one row per canonical URL per site. URL text is never indexed directly (a pathological URL exceeds the B-tree row limit) — uniqueness is on canonical_url_sha256 and the text is kept alongside.';

COMMENT ON TABLE offpage.audits IS
  'One immutable run of the probe matrix over a frozen set of post versions. A rerun never mutates a terminal audit; it creates a child via parent_audit_id. probe_set_version and scoring_policy_version are recorded so a verdict can always be reproduced.';

COMMENT ON TABLE offpage.audit_probe_cells IS
  'One (audit x post x probe x probe_version) unit of work. Deliberately separate from probe_attempts (each network try) and probe_results (the immutable outcome): collapsing them would lose the difference between "we looked and found nothing" and "we never successfully looked".';

COMMENT ON TABLE offpage.probe_results IS
  'The immutable outcome of a probe cell. Carries two independent numbers: confidence_evidence (is a returned positive genuinely relevant) and confidence_coverage (how complete THIS QUERY was — not the internet).';

COMMENT ON TABLE offpage.jobs IS
  'Durable queue. Claims are leased with a random lease_token that completion updates must present, so a resumed function cannot overwrite work that was reassigned after its lease expired.';
