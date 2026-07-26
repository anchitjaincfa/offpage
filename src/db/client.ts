import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { env, hasDatabase } from "@/lib/env";
import * as schema from "./schema";

/**
 * Postgres access for Offpage.
 *
 * Two hard requirements shape this file:
 *
 * 1. **Importing it must never throw.** The app has to render in demo mode with
 *    no `DATABASE_URL`, and Vercel builds routinely run without secrets.
 *    Connections are therefore created lazily, on first `getDb()`.
 * 2. **Pooler compatibility.** Supabase's transaction-mode pooler (port 6543)
 *    cannot serve prepared statements, so `prepare: false` is mandatory.
 *
 * The client is cached on `globalThis` so Next.js hot reloads and reused
 * serverless invocations do not open a new pool every time.
 */

function createSql(url: string) {
  return postgres(url, {
    // Required for Supabase/PgBouncer transaction pooling.
    prepare: false,
    max: 10,
    idle_timeout: 20,
    connect_timeout: 15,
    onnotice: () => {},
  });
}

type SqlClient = ReturnType<typeof createSql>;

function createDb(client: SqlClient) {
  return drizzle(client, { schema });
}

export type Database = ReturnType<typeof createDb>;

type DbGlobal = typeof globalThis & {
  __offpageSql?: SqlClient;
  __offpageDb?: Database;
};

const globalForDb = globalThis as DbGlobal;

export class MissingDatabaseError extends Error {
  constructor() {
    super(
      "DATABASE_URL is not set. Offpage is running in demo mode; this code path requires a database.",
    );
    this.name = "MissingDatabaseError";
  }
}

/** Raw postgres.js client — use for `sql.unsafe()`, LISTEN/NOTIFY, or COPY. */
export function getSql(): SqlClient {
  const url = env.DATABASE_URL;
  if (!url) throw new MissingDatabaseError();

  if (!globalForDb.__offpageSql) {
    globalForDb.__offpageSql = createSql(url);
  }
  return globalForDb.__offpageSql;
}

/** Drizzle instance. Throws `MissingDatabaseError` when there is no database. */
export function getDb(): Database {
  if (!globalForDb.__offpageDb) {
    globalForDb.__offpageDb = createDb(getSql());
  }
  return globalForDb.__offpageDb;
}

/** Non-throwing variant for code that should silently fall back to fixtures. */
export function tryGetDb(): Database | null {
  if (!hasDatabase) return null;
  try {
    return getDb();
  } catch {
    return null;
  }
}

/** True when a real database connection is configured. */
export const databaseConfigured = hasDatabase;

/** Close the pool. Only useful in scripts and tests; a no-op if never opened. */
export async function closeDb(): Promise<void> {
  const client = globalForDb.__offpageSql;
  if (!client) return;
  globalForDb.__offpageSql = undefined;
  globalForDb.__offpageDb = undefined;
  await client.end({ timeout: 5 });
}
