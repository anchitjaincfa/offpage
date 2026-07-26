/**
 * Approval Outbox vocabulary. Client-safe: pure data, no imports with side
 * effects, nothing that reaches the filesystem or the database.
 *
 * ── The one rule this file exists to encode ─────────────────────────────────
 * **Offpage never sends email.** `src/lib/pitch/export.ts` and
 * `src/db/schema/growth.ts` both say so; this is the third place, and it is the
 * one the UI reads. The state list below has no `sent` member and must not gain
 * one. `exported` and `handed_off` are terminal. What a person did with the file
 * afterwards is recorded as `marked_sent` — a separate, user-authored assertion,
 * never a state.
 */

/**
 * The queue columns. A subset of `pitches.state` in the schema: `replied` and
 * `declined` are inbound events recorded against a pitch, not places a draft
 * waits, so they are not columns here.
 */
export const OUTBOX_STATES = [
  "draft",
  "needs_review",
  "approved",
  "exported",
  "handed_off",
  "blocked",
] as const;

export type OutboxState = (typeof OUTBOX_STATES)[number];

export interface OutboxStatePresentation {
  readonly label: string;
  /** What being in this column actually means. Shown under the column heading. */
  readonly description: string;
}

export const OUTBOX_STATE_PRESENTATION: Record<
  OutboxState,
  OutboxStatePresentation
> = {
  draft: {
    label: "Draft",
    description:
      "Generated from facts we hold and passing every guardrail. Nobody has approved it yet.",
  },
  needs_review: {
    label: "Needs review",
    description:
      "A guardrail raised a warning. A human can still approve it — a heuristic does not get a veto.",
  },
  approved: {
    label: "Approved",
    description:
      "A named person signed off. This is the only state an export can be produced from.",
  },
  exported: {
    label: "Exported",
    description:
      "A file left the app: an .eml, a CSV row, or a mailto: draft opened in your client. Offpage did not send it.",
  },
  handed_off: {
    label: "Handed off",
    description:
      "Passed to a system outside Offpage. Terminal, and still not a claim that anything was sent.",
  },
  blocked: {
    label: "Blocked",
    description:
      "At least one guardrail refuses this pitch. Every block below states its code, its explanation and the rule it came from.",
  },
};

/**
 * The permanent notice. Rendered verbatim, undismissible, on the Outbox.
 *
 * Kept as a constant rather than as JSX so the identical sentence can appear in
 * an export header, an API error and the screen without three copies drifting.
 */
export const NO_SEND_NOTICE =
  "Offpage does not send email and has no sending capability. There is no `sent` state in this product. Every action here produces a file or a link that you send yourself, from your own mailbox.";

/** Where a person says they sent it. Mirrors `MARK_SENT_CHANNELS` in export.ts. */
export const MARK_SENT_CHANNEL_LABELS = {
  own_email_client: "My own email client",
  crm: "Our CRM or sequencer",
  other: "Somewhere else",
} as const;

export type MarkSentChannelId = keyof typeof MARK_SENT_CHANNEL_LABELS;

/** Severity → how the guardrail panel paints a finding. */
export const GUARDRAIL_SEVERITY_LABELS = {
  block: "Blocks",
  warn: "Warns",
  info: "Checked and passed",
} as const;
