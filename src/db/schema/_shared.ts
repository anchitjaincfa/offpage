/**
 * Shared schema primitives.
 *
 * Every table in Offpage is defined against `offpage` (a `pgSchema`), never the
 * default `public` schema, so this app can share a Supabase project safely.
 *
 * The schema object is declared HERE rather than in `index.ts` on purpose: table
 * modules import it, and `index.ts` re-exports the table modules. Declaring it in
 * `index.ts` would make that cycle run through a `const` in its temporal dead zone.
 */
import { customType, pgSchema, timestamp } from "drizzle-orm/pg-core";
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

export const offpageSchema = pgSchema("offpage");

/** Short alias — table definitions read better as `offpage.table(...)`. */
export const offpage = offpageSchema;

/**
 * `bytea` for SHA-256 digests.
 *
 * We hash URLs rather than indexing their text: a pathological URL can exceed the
 * B-tree index row limit, which would turn a hostile sitemap into a write outage.
 * Store the digest for uniqueness, keep the text in a sibling column, and verify
 * equality after a conflict.
 */
export const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Uint8Array): Buffer {
    return Buffer.from(value);
  },
  fromDriver(value: Buffer): Uint8Array {
    return new Uint8Array(value);
  },
});

/** `created_at` / `updated_at`, spread into every table. */
export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export type InferSelect<T extends PgTable> = InferSelectModel<T>;
export type InferInsert<T extends PgTable> = InferInsertModel<T>;
