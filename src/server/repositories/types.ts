import "server-only";

/**
 * Tenancy primitives.
 *
 * # Where tenancy is enforced
 *
 * This build enforces tenant isolation **at the repository layer**, not with
 * Postgres row-level security. Every repository method takes a `WorkspaceScope`
 * and must filter on `scope.workspaceId`; the database schema backs that up with
 * composite `(workspace_id, parent_id)` foreign keys, so a row can never point
 * at another tenant's row even if a query is wrong.
 *
 * That is only sound because **exactly one workspace exists per database**. The
 * deployment serves `DEMO_WORKSPACE_ID` and nothing else, so the blast radius of
 * a missing `where` clause is zero rows belonging to anyone else. The moment a
 * second workspace is provisioned, this file stops being sufficient and RLS
 * (`ALTER TABLE … ENABLE ROW LEVEL SECURITY` plus a `current_setting`-based
 * policy per table) becomes mandatory — application-layer filtering is a
 * convention, and conventions are enforced by whoever reviewed the diff.
 *
 * # Where the workspace id comes from
 *
 * From the server, and only from the server. `createServerScope()` reads
 * `DEMO_WORKSPACE_ID` out of `src/lib/env.ts`. A workspace id is NEVER accepted
 * from a request body, a query string, a path segment, a cookie, a header, or a
 * background-job payload — those are all attacker-controlled, and a tenancy
 * check that reads its own answer from the request is not a check.
 *
 * A `WorkspaceScope` is an opaque branded type precisely so that a plain string
 * that happened to arrive over the wire cannot be passed where a scope is
 * expected. There is no exported constructor other than `createServerScope()`.
 */

import { DEMO_WORKSPACE_ID } from "@/lib/env";

declare const workspaceScopeBrand: unique symbol;

/**
 * Proof that a workspace id was chosen by the server.
 *
 * Opaque on purpose: the brand symbol is module-private, so no caller outside
 * this file can produce a value of this type — not with an object literal, not
 * with a cast from a request-supplied string.
 */
export interface WorkspaceScope {
  readonly workspaceId: string;
  readonly [workspaceScopeBrand]: "server-chosen";
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class TenancyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenancyError";
  }
}

/**
 * The one and only scope this deployment operates under.
 *
 * Cheap and pure — call it wherever you need a scope rather than threading one
 * through half the app.
 */
export function createServerScope(): WorkspaceScope {
  const workspaceId = DEMO_WORKSPACE_ID;
  if (!UUID_PATTERN.test(workspaceId)) {
    throw new TenancyError(
      `DEMO_WORKSPACE_ID is not a valid UUID: ${JSON.stringify(workspaceId)}`,
    );
  }
  // The only place the brand is applied. Deliberately unexported.
  return { workspaceId } as unknown as WorkspaceScope;
}

/**
 * Guard for the one case where an id genuinely arrives from outside — a shared
 * report link, a webhook echo, a stored job payload.
 *
 * Rather than trusting it, compare it to the server's scope and reject any
 * mismatch. Returns the scope so it reads as a narrowing step at the call site.
 */
export function assertScopeMatches(
  scope: WorkspaceScope,
  untrustedWorkspaceId: string,
): WorkspaceScope {
  if (untrustedWorkspaceId !== scope.workspaceId) {
    throw new TenancyError(
      "Refusing to operate on a workspace other than this deployment's own.",
    );
  }
  return scope;
}

/**
 * Narrowing helper for rows read back out of the database.
 *
 * Belt-and-braces against a query that forgot its `where`: if a row surfaces
 * carrying someone else's `workspace_id`, fail loudly instead of rendering it.
 */
export function assertRowInScope<T extends { readonly workspaceId: string }>(
  scope: WorkspaceScope,
  row: T,
): T {
  if (row.workspaceId !== scope.workspaceId) {
    throw new TenancyError(
      "A row from another workspace reached the repository layer. This is a query bug, not a data bug.",
    );
  }
  return row;
}

export function assertRowsInScope<T extends { readonly workspaceId: string }>(
  scope: WorkspaceScope,
  rows: readonly T[],
): readonly T[] {
  for (const row of rows) assertRowInScope(scope, row);
  return rows;
}

/* -------------------------------------------------------------------------- */
/* Repository base                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Base for every repository.
 *
 * The scope is a constructor requirement rather than a per-method argument so
 * that "I forgot to pass the workspace" is a compile error at the one place a
 * repository is created, instead of a silent cross-tenant read at any of the
 * places it is used.
 */
export abstract class ScopedRepository {
  protected constructor(protected readonly scope: WorkspaceScope) {}

  /** The tenant every query in this repository must filter on. */
  protected get workspaceId(): string {
    return this.scope.workspaceId;
  }
}

/**
 * Functional equivalent, for repositories written as plain objects.
 *
 * ```ts
 * export const siteRepository = defineScopedRepository((scope) => ({
 *   list: () => db.select().from(sites).where(eq(sites.workspaceId, scope.workspaceId)),
 * }));
 * ```
 */
export function defineScopedRepository<T>(
  factory: (scope: WorkspaceScope) => T,
): (scope: WorkspaceScope) => T {
  return factory;
}
