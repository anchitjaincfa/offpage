/**
 * Every Offpage table lives in a dedicated Postgres schema so the app can share
 * a Supabase project with other work without colliding with `public`.
 *
 * `offpageSchema` is declared in `./_shared` rather than here: the table modules
 * import it and this barrel re-exports them, so declaring it here would route that
 * cycle through a `const` in its temporal dead zone.
 *
 * drizzle.config.ts globs `./src/db/schema/*.ts`.
 */
export { bytea, offpage, offpageSchema, timestamps } from "./_shared";
export type { InferInsert, InferSelect } from "./_shared";

export * from "./core";
export * from "./audit";
export * from "./growth";
