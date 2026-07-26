/**
 * Seed entrypoint (`npm run db:seed`).
 *
 * At this stage the schema is still empty, so this script does the one thing
 * that is always safe and always necessary: make sure the dedicated `offpage`
 * Postgres schema exists before drizzle-kit pushes tables into it. Fixture
 * loading is appended here as tables land.
 *
 * Run with a *direct* (session-mode) connection when possible.
 */

import postgres from "postgres";

for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // not present — env may already come from the shell
  }
}

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

async function main(): Promise<void> {
  if (!url) {
    console.error(
      "[seed] DATABASE_URL is not set. Nothing to seed — the app runs on fixtures in demo mode.",
    );
    process.exitCode = 1;
    return;
  }

  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });

  try {
    await sql.unsafe('create schema if not exists "offpage"');
    console.log('[seed] schema "offpage" is present.');
    console.log("[seed] no fixtures defined yet — nothing else to do.");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error: unknown) => {
  console.error("[seed] failed:", error);
  process.exitCode = 1;
});
