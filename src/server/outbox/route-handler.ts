/**
 * The shared POST handler behind `/api/outbox/eml` and `/api/outbox/csv`.
 *
 * Both routes do exactly the same thing with a different `format`, so the logic
 * lives here rather than being copied twice and drifting on the third change.
 *
 * Errors are JSON and explain themselves. A 409 carries the guardrail findings
 * verbatim — code, explanation and the rule each came from — because a refusal
 * the caller cannot read is indistinguishable from a bug.
 */
import { NextResponse } from "next/server";

import {
  buildExport,
  exportHeaders,
  exportRequestSchema,
  type ExportFormat,
} from "./export-request";

export async function handleExportRequest(
  format: ExportFormat,
  request: Request,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Request body was not valid JSON.", findings: [] },
      { status: 400 },
    );
  }

  const parsed = exportRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "The export request is malformed and nothing was produced.",
        findings: [],
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  const outcome = await buildExport(format, parsed.data);
  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error, findings: outcome.findings },
      { status: outcome.status },
    );
  }

  return new NextResponse(outcome.content, {
    status: 200,
    headers: exportHeaders(outcome),
  });
}
