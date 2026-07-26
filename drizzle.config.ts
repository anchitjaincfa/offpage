import { defineConfig } from "drizzle-kit";

// drizzle-kit does not load .env files itself. Node 22 can, so do it here.
for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // file missing or unreadable — env may already be provided by the shell
  }
}

// Migrations prefer a direct (session-mode) connection; fall back to the pooled
// URL so a single DATABASE_URL is enough to get started.
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "";

export default defineConfig({
  schema: "./src/db/schema/*.ts",
  out: "./drizzle",
  dialect: "postgresql",
  schemaFilter: ["offpage"],
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
