# Migrations

## `0000_init.sql` is hand-authored

This directory is `drizzle.config.ts`'s `out` target, but `0000_init.sql` was **not**
produced by `drizzle-kit generate`. This repository ships without `node_modules` by
design, so drizzle-kit cannot run here and there is no `meta/_journal.json` or
`meta/0000_snapshot.json` to go with the file.

That is not purely a workaround. The migration expresses two things the TypeScript
schema does not and drizzle-kit therefore could not have emitted:

1. **Composite tenant foreign keys.** Every tenant-scoped child references its parent
   through `(workspace_id, <parent_id>)` against the parent's `UNIQUE (workspace_id, id)`,
   so a row is structurally incapable of pointing at another workspace's data. Drizzle's
   `.references()` only models single-column FKs, so none of these appear in the TS.
   Nullable ones (`jobs.audit_id`, `campaigns.audit_id`, `pitches.campaign_id`,
   `pitches.contact_id`, `placements.pitch_id`, `placements.workspace_opportunity_id`,
   `placement_verifications.job_id`, `audits.parent_audit_id`, `crawl_runs.audit_id`)
   rely on `MATCH SIMPLE`, the Postgres default: the constraint is satisfied whenever any
   referencing column is NULL.
2. **Value constraints.** `text(..., { enum: [...] })` is a compile-time-only type in
   Drizzle; here each one becomes a `CHECK (col IN (...))`. Every `*_sha256 bytea`
   column additionally carries `CHECK (octet_length(col) = 32)`.

## Keeping it in sync — manually

There is no generator to fall back on. When you change `src/db/schema/*.ts` you must
hand-edit `0000_init.sql` (pre-launch) or add a new numbered `.sql` file (post-launch)
in the same commit. Checklist for any schema edit:

- column name (the snake_case string, not the TS property), type, `NOT NULL`, `DEFAULT`
- `text(..., { enum })` → add/update the matching `CHECK`
- `jsonb().default([])` → `DEFAULT '[]'::jsonb`
- `timestamp(..., { withTimezone: true })` → `timestamptz`
- new tenant table → give it `UNIQUE (workspace_id, id)` **and** a composite FK to its
  parent, and place its `CREATE TABLE` after every table it references
- constraint and index names must match the strings in `unique("…")` / `index("…")`

Once `node_modules` exists, the fastest audit is a differential check rather than a
re-read: point drizzle-kit at a scratch database that has had this file applied and
confirm it reports no pending changes.

```bash
npm install
npx drizzle-kit check      # config/journal consistency
npx drizzle-kit generate   # must produce an EMPTY diff against the applied DB
```

A non-empty diff means the SQL and the TS have drifted. Note that drizzle-kit will
still not see the composite FKs, the `CHECK` constraints or the digest-length
constraints, so it can confirm columns and indexes but never the tenant isolation —
that part stays a human review.

## Applying it

The migration is idempotent only in its first statement (`CREATE SCHEMA IF NOT EXISTS`);
everything else assumes an empty `offpage` schema. Run it once, inside a transaction, on
a **direct (session-mode)** connection — DDL against a transaction-pooled URL is
unreliable. `drizzle.config.ts` prefers `DATABASE_URL_UNPOOLED` for the same reason.

```bash
psql "$DATABASE_URL_UNPOOLED" --single-transaction -v ON_ERROR_STOP=1 -f drizzle/0000_init.sql
```

To start over on a scratch database:

```sql
DROP SCHEMA IF EXISTS offpage CASCADE;
```

Then seed:

```bash
npm run db:seed
```

Do **not** use `npm run db:push` against a database this file has been applied to.
`drizzle-kit push` diffs against the TS schema only, and would drop every composite
foreign key and `CHECK` constraint above as "not in the schema".

## Known gap: `pitches.match_id`

`matches` is the one tenant table that does **not** declare `UNIQUE (workspace_id, id)`
in `src/db/schema/growth.ts` — it only has `matches_uq` on
`(workspace_id, audit_id, post_id, workspace_opportunity_id, matcher_version)`. A
composite FK is therefore impossible, and `pitches.match_id` falls back to a plain
`REFERENCES offpage.matches (id)`. A pitch can consequently name a match belonging to
another workspace; nothing in the database prevents it.

The fix is a one-line addition to the TS (`unique("matches_ws_id_uq").on(t.workspaceId, t.id)`)
plus the corresponding constraint and composite FK here. It has deliberately not been
applied, so the TS schema remains the single source of truth for what it declares.
