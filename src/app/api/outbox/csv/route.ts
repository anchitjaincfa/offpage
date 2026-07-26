import { handleExportRequest } from "@/server/outbox/route-handler";

/** Reads the shipped corpus with `node:fs`, so it cannot run on the edge. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Renders one approved pitch as an RFC 4180 CSV row for a CRM or a sequencer.
 *
 * The row carries the contact's provenance and the guardrail verdict alongside
 * the copy, so an export that leaves this app is still auditable in the tool it
 * lands in. Formula-injection guarding is on: this file gets opened in Excel.
 */
export function POST(request: Request): Promise<Response> {
  return handleExportRequest("csv", request);
}
