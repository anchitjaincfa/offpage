import { handleExportRequest } from "@/server/outbox/route-handler";

/** Reads the shipped corpus with `node:fs`, so it cannot run on the edge. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Renders one approved pitch as an RFC 5322 `.eml` the reviewer sends themselves.
 *
 * The file carries `X-Unsent: 1`, so Outlook and friends open it as a composable
 * draft rather than as a message that already went out. That is the whole design:
 * the human sends it, Offpage does not.
 */
export function POST(request: Request): Promise<Response> {
  return handleExportRequest("eml", request);
}
