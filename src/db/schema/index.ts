import { pgSchema } from "drizzle-orm/pg-core";

/**
 * Every Offpage table lives in a dedicated Postgres schema so the app can share
 * a Supabase project with other work without colliding with `public`.
 *
 * Define tables as `offpageSchema.table("posts", { ... })` and re-export them
 * from this file (drizzle.config.ts globs `./src/db/schema/*.ts`).
 */
export const offpageSchema = pgSchema("offpage");
