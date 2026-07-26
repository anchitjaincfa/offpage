import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";

import { OFFPAGE_MODE } from "@/lib/env";
import { tryGetDb } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Proves the deployed runtime can actually reach Postgres.
 *
 * A DB failure is reported explicitly rather than being silently absorbed into
 * "demo mode" — an app that quietly renders an empty scaffold when its database is
 * unreachable is much harder to debug than one that says so.
 */
export async function GET() {
  const startedAt = Date.now();

  const db = tryGetDb();
  if (!db) {
    return NextResponse.json(
      {
        status: "ok",
        mode: OFFPAGE_MODE,
        database: { configured: false, reachable: false },
        note: "DATABASE_URL is not set; running from the shipped corpus.",
      },
      { status: 200 },
    );
  }

  try {
    const rows = await db.execute<{ table_count: number }>(
      sql`select count(*)::int as table_count
          from information_schema.tables
          where table_schema = 'offpage'`,
    );
    const tableCount = Number(rows[0]?.table_count ?? 0);

    return NextResponse.json({
      status: tableCount > 0 ? "ok" : "degraded",
      mode: OFFPAGE_MODE,
      database: {
        configured: true,
        reachable: true,
        schema: "offpage",
        tableCount,
        latencyMs: Date.now() - startedAt,
      },
      note:
        tableCount > 0
          ? undefined
          : "Connected, but the offpage schema has no tables. Apply drizzle/0000_init.sql.",
    });
  } catch (error) {
    return NextResponse.json(
      {
        status: "error",
        mode: OFFPAGE_MODE,
        database: {
          configured: true,
          reachable: false,
          latencyMs: Date.now() - startedAt,
        },
        error: error instanceof Error ? error.message : "unknown error",
      },
      { status: 503 },
    );
  }
}
