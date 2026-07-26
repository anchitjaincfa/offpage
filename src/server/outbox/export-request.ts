/**
 * The server half of "Export .eml" and "Export CSV".
 *
 * The route handlers are thin; this is where the decision lives, and the decision
 * is the point: **an export is the moment a pitch leaves the app**, so it is the
 * moment the guardrails are enforced for real rather than rendered as advice.
 *
 * What the client is allowed to influence: the subject, the body, the claims it
 * has attached a source to, the mailbox the message is from, the editorial
 * contact it found, and who approved it. Everything else — the match score, the
 * outlet, the grounded facts the claim checker measures against — is re-derived
 * from the corpus by `findOutboxPitch()`, so a hand-edited request cannot argue
 * its way past a rule by asserting a better score or a longer fact list.
 *
 * Offpage still sends nothing. This produces a file.
 */
import { z } from "zod";

import { NO_SEND_NOTICE } from "@/contracts/outbox";
import { appUrl } from "@/lib/env";
import {
  emlFilename,
  toCsv,
  toEml,
  type ExportableContact,
  type ExportablePitch,
} from "@/lib/pitch/export";
import { computeFollowUpDueAt } from "@/lib/pitch/followup";
import type { GuardrailFinding } from "@/lib/pitch/guardrails";
import {
  classifySuppliedContact,
  reviewPitch,
  type ReviewContact,
  type ReviewContext,
} from "@/lib/pitch/review";

import { findOutboxPitch } from "./queue";

export type ExportFormat = "eml" | "csv";

/* -------------------------------------------------------------------------- */
/* Request                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Deliberately hand-rolled rather than `z.string().email()`: the shape of Zod's
 * string formats moved between major versions, and an export route is not the
 * place to discover that. This is the conservative subset every mail client
 * accepts — one `@`, no whitespace, a dotted right-hand side.
 */
const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const emailField = z.string().trim().min(3).max(254).regex(EMAIL_PATTERN);

const httpUrlField = z.string().trim().min(8).max(2048).refine(isHttpUrl);

export const exportRequestSchema = z.object({
  siteSlug: z.string().trim().min(1).max(128),
  pitchId: z.string().trim().min(1).max(64),
  /** Which generated angle is being exported. Its facts are the ones we check. */
  angle: z.string().trim().min(1).max(64),
  subject: z.string().trim().min(1).max(998),
  body: z.string().min(1).max(50_000),
  acknowledgedClaims: z.array(z.string().max(4000)).max(100).optional(),
  /** Who signed off. An approval without a name is not an approval. */
  approvedBy: z.string().trim().min(1).max(120).optional(),
  approvedAt: z.string().trim().min(1).max(64).optional(),
  sender: z.object({
    name: z.string().trim().max(120).optional(),
    email: emailField,
  }),
  /** An address the reviewer found, with the page that publishes it. */
  contact: z
    .object({
      email: emailField.optional(),
      sourceUrl: httpUrlField.optional(),
    })
    .optional(),
});

export type ExportRequest = z.infer<typeof exportRequestSchema>;

/* -------------------------------------------------------------------------- */
/* Outcome                                                                     */
/* -------------------------------------------------------------------------- */

export type ExportOutcome =
  | {
      readonly ok: true;
      readonly content: string;
      readonly contentType: string;
      readonly filename: string;
      readonly guardrailStatus: "pass" | "warn";
      readonly spamRisk: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
      readonly findings: readonly GuardrailFinding[];
    };

function refuse(
  status: number,
  error: string,
  findings: readonly GuardrailFinding[] = [],
): ExportOutcome {
  return { ok: false, status, error, findings };
}

/** Message-ID right-hand side. Uses the deployment's own host, never a guess. */
function messageIdDomain(): string {
  try {
    return new URL(appUrl).hostname;
  } catch {
    return "offpage.local";
  }
}

/* -------------------------------------------------------------------------- */
/* The decision                                                                */
/* -------------------------------------------------------------------------- */

export async function buildExport(
  format: ExportFormat,
  request: ExportRequest,
): Promise<ExportOutcome> {
  const found = await findOutboxPitch(request.siteSlug, request.pitchId);
  if (!found) {
    return refuse(
      404,
      `No pitch "${request.pitchId}" exists in the outbox for "${request.siteSlug}". The queue is derived from the captured corpus, so an unknown id means the corpus changed under this tab — reload the Outbox.`,
    );
  }

  const { pitch } = found;
  const draft = pitch.drafts.find((entry) => entry.angle === request.angle);
  if (!draft) {
    return refuse(
      404,
      `Angle "${request.angle}" was never generated for this pitch, so there are no grounded facts to check the copy against. Nothing is exported without them.`,
    );
  }

  // A reviewer-supplied address wins over the captured one: if a person went and
  // found the outlet's published editorial contact, that is better evidence than
  // an RSS owner tag. It is classified by the same rule either way.
  const supplied = request.contact;
  const contact: ReviewContact | null =
    supplied?.email !== undefined
      ? {
          id: `${pitch.outlet.id}::supplied`,
          name: null,
          email: supplied.email,
          sourceKind: classifySuppliedContact(
            supplied.email,
            supplied.sourceUrl ?? null,
          ),
          sourceUrl: supplied.sourceUrl ?? null,
          lastPitchedAtIso: null,
        }
      : pitch.review.contact;

  const context: ReviewContext = {
    ...pitch.review,
    contact,
    approvedBy: request.approvedBy ?? null,
    approvedAtIso: request.approvedAt ?? null,
  };

  const review = reviewPitch(
    context,
    {
      subject: request.subject,
      body: request.body,
      factsUsed: draft.factsUsed,
      acknowledgedClaims: request.acknowledgedClaims ?? [],
    },
    "export",
  );

  // Held in a local so the narrowing below survives the intervening calls.
  const guardrailStatus = review.decision.status;
  if (guardrailStatus === "block") {
    return refuse(
      409,
      "This pitch is blocked and nothing was exported. Every reason is listed below, with the rule it came from.",
      review.decision.findings.filter((finding) => finding.severity === "block"),
    );
  }

  if (!contact?.email) {
    // Unreachable while CONTACT_MISSING is a block; kept because `toEml` cannot
    // address a message to nobody and a crash here would be a blank download.
    return refuse(
      409,
      "There is no contact address on this pitch, so no message can be addressed.",
    );
  }

  const exportableContact: ExportableContact = {
    name: contact.name,
    emailNormalized: contact.email.trim().toLowerCase(),
    sourceKind: contact.sourceKind,
    sourceUrl: contact.sourceUrl,
  };

  const exportedAt = new Date();
  const exportable: ExportablePitch = {
    id: pitch.id,
    kind: pitch.kind,
    angle: draft.angle,
    subject: request.subject,
    body: request.body,
    state: "exported",
    outletName: pitch.outlet.name,
    postUrl: pitch.postUrl,
    sender: {
      name: request.sender.name && request.sender.name.length > 0
        ? request.sender.name
        : null,
      email: request.sender.email.trim(),
    },
    contact: exportableContact,
    spamRisk: review.spam.score,
    unsourcedClaims: review.claims.unsourcedClaims,
    guardrailStatus,
    exportedAt: exportedAt.toISOString(),
    // The single permitted follow-up is dated from the export, not from approval.
    followUpDueAt: computeFollowUpDueAt(exportedAt).toISOString(),
  };

  if (format === "csv") {
    return {
      ok: true,
      content: toCsv([exportable]),
      contentType: "text/csv; charset=utf-8",
      filename: `offpage-pitch-${pitch.id}.csv`,
      guardrailStatus,
      spamRisk: review.spam.score,
    };
  }

  return {
    ok: true,
    content: toEml(exportable, exportableContact, {
      date: exportedAt,
      messageIdDomain: messageIdDomain(),
    }),
    contentType: "message/rfc822; charset=utf-8",
    filename: emlFilename(exportable),
    guardrailStatus,
    spamRisk: review.spam.score,
  };
}

/**
 * Headers every outbox download carries.
 *
 * `X-Offpage-No-Send` is not decoration. A file that leaves this app has to say,
 * in its own transport metadata, that the app did not send anything — the claim
 * cannot live only in the UI the reviewer already closed.
 */
export function exportHeaders(outcome: {
  readonly contentType: string;
  readonly filename: string;
}): Headers {
  const headers = new Headers();
  headers.set("content-type", outcome.contentType);
  headers.set(
    "content-disposition",
    `attachment; filename="${outcome.filename}"`,
  );
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-offpage-no-send", NO_SEND_NOTICE);
  return headers;
}
