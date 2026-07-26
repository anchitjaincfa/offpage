/**
 * The Approval Outbox.
 *
 * **This application never sends email.** It renders an approved pitch into
 * something the human can send themselves: an RFC 5322 `.eml` they open in
 * their own client, a CSV for a CRM, or a `mailto:` link. The terminal states
 * are `exported` and `handed_off` — there is deliberately no `sent` state, and
 * one must not be added. Recording a `sent` we did not perform would be a lie
 * told by software (src/db/schema/growth.ts says the same thing at the schema
 * level).
 *
 * When the user later tells us they actually sent it, that is recorded as
 * `markSent()` — a MANUAL, user-asserted `pitch_events` row, clearly labelled
 * as an assertion by a person rather than an action by the app.
 *
 * Everything here is pure and deterministic: no clock is read (timestamps are
 * passed in), no randomness is used (the Message-ID is derived from the pitch
 * id), so the same pitch always exports byte-identically.
 */
import type { PitchKind } from "./generate";

/* -------------------------------------------------------------------------- */
/* States                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The only states an export can produce.
 *
 * `exported`   — the user downloaded an `.eml`/CSV or opened a `mailto:` link.
 * `handed_off` — the pitch was passed to a system outside Offpage.
 *
 * There is no `sent`. Do not add one.
 */
export const EXPORT_STATES = ["exported", "handed_off"] as const;
export type ExportState = (typeof EXPORT_STATES)[number];

/** How the pitch left the app. Determines which of the two states applies. */
export const EXPORT_CHANNELS = ["eml", "csv", "mailto", "handoff"] as const;
export type ExportChannel = (typeof EXPORT_CHANNELS)[number];

export function stateForChannel(channel: ExportChannel): ExportState {
  return channel === "handoff" ? "handed_off" : "exported";
}

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

export interface Mailbox {
  readonly name: string | null;
  readonly email: string;
}

export interface ExportableContact {
  readonly name: string | null;
  readonly emailNormalized: string;
  /** Provenance travels with the export so a CSV row is still auditable. */
  readonly sourceKind: string;
  readonly sourceUrl: string | null;
}

export interface ExportablePitch {
  readonly id: string;
  readonly kind: PitchKind;
  readonly angle: string | null;
  readonly subject: string;
  readonly body: string;
  readonly state: ExportState;
  readonly outletName: string;
  readonly postUrl: string;
  /** The approving human's own mailbox — the message is from them, not from us. */
  readonly sender: Mailbox;
  readonly contact: ExportableContact | null;
  readonly spamRisk: number | null;
  readonly unsourcedClaims: readonly string[];
  readonly guardrailStatus: "pass" | "warn" | "block";
  /** ISO 8601. */
  readonly exportedAt: string | null;
  /** ISO 8601. */
  readonly followUpDueAt: string | null;
}

/* -------------------------------------------------------------------------- */
/* Primitives: base64, UTF-8, CRLF                                             */
/* -------------------------------------------------------------------------- */

const B64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Base64 over raw bytes. Hand-rolled rather than `Buffer` or `btoa` so this
 * module works unchanged in Node, in an edge runtime and in a test harness.
 */
function toBase64(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i + 2 < bytes.length) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64_ALPHABET[(n >>> 18) & 63] +
      B64_ALPHABET[(n >>> 12) & 63] +
      B64_ALPHABET[(n >>> 6) & 63] +
      B64_ALPHABET[n & 63];
    i += 3;
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const n = bytes[i] << 16;
    out += `${B64_ALPHABET[(n >>> 18) & 63]}${B64_ALPHABET[(n >>> 12) & 63]}==`;
  } else if (remaining === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += `${B64_ALPHABET[(n >>> 18) & 63]}${B64_ALPHABET[(n >>> 12) & 63]}${
      B64_ALPHABET[(n >>> 6) & 63]
    }=`;
  }
  return out;
}

const encoder = new TextEncoder();

function isAscii(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(text);
}

/** Normalizes any mix of CR, LF and CRLF to the CRLF required by RFC 5322. */
export function toCrlf(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "\r\n");
}

/* -------------------------------------------------------------------------- */
/* RFC 2047 encoded-words and RFC 5322 header folding                          */
/* -------------------------------------------------------------------------- */

/**
 * Encoded-word budget. An encoded-word may not exceed 75 characters including
 * the `=?UTF-8?B?` prefix (10) and the `?=` suffix (2), leaving 63 for base64.
 * Rounded down to a multiple of 4 gives 60 base64 characters = 45 input bytes.
 */
const ENCODED_WORD_INPUT_BYTES = 45;

/**
 * B-encodes a non-ASCII header value as one or more RFC 2047 encoded-words,
 * splitting on UTF-8 code-point boundaries so a multi-byte character is never
 * cut in half.
 */
export function encodeHeaderWords(value: string): string {
  const words: string[] = [];
  let buffer: number[] = [];

  const flush = (): void => {
    if (buffer.length === 0) return;
    words.push(`=?UTF-8?B?${toBase64(Uint8Array.from(buffer))}?=`);
    buffer = [];
  };

  for (const char of value) {
    const bytes = encoder.encode(char);
    if (buffer.length + bytes.length > ENCODED_WORD_INPUT_BYTES) flush();
    for (const byte of bytes) buffer.push(byte);
  }
  flush();
  return words.join(" ");
}

/** Header line budget: 78 characters is the SHOULD limit in RFC 5322 §2.1.1. */
const MAX_HEADER_LINE = 78;

/**
 * Folds a header into CRLF + single-space continuation lines at whitespace.
 * A token longer than the budget is left intact on its own line — breaking it
 * would corrupt an encoded-word or a URL.
 */
export function foldHeader(name: string, value: string): string {
  const tokens = value.split(" ").filter((t) => t.length > 0);
  const lines: string[] = [];
  let current = `${name}:`;

  for (const token of tokens) {
    if (current.length + 1 + token.length <= MAX_HEADER_LINE) {
      current = `${current} ${token}`;
      continue;
    }
    lines.push(current);
    current = ` ${token}`;
  }
  lines.push(current);
  return lines.join("\r\n");
}

/** Characters that force a quoted-string display name (RFC 5322 `specials`). */
const SPECIALS = /[()<>@,;:\\".[\]]/;

/** Renders a mailbox as `Display Name <local@domain>`, encoding when needed. */
export function formatMailbox(mailbox: Mailbox): string {
  const name = mailbox.name?.trim();
  if (!name) return mailbox.email;
  if (!isAscii(name)) return `${encodeHeaderWords(name)} <${mailbox.email}>`;
  if (SPECIALS.test(name)) {
    return `"${name.replace(/([\\"])/g, "\\$1")}" <${mailbox.email}>`;
  }
  return `${name} <${mailbox.email}>`;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** RFC 5322 §3.3 date, always in UTC (`+0000`) so exports are reproducible. */
export function formatRfc5322Date(date: Date): string {
  return [
    `${DAY_NAMES[date.getUTCDay()]},`,
    `${pad2(date.getUTCDate())}`,
    MONTH_NAMES[date.getUTCMonth()],
    `${date.getUTCFullYear()}`,
    `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`,
    "+0000",
  ].join(" ");
}

/* -------------------------------------------------------------------------- */
/* .eml                                                                        */
/* -------------------------------------------------------------------------- */

export interface EmlOptions {
  /** Date header. Defaults to the epoch so output stays deterministic. */
  readonly date?: Date;
  /** Overrides the derived Message-ID entirely. */
  readonly messageId?: string;
  /** Right-hand side of the derived Message-ID. */
  readonly messageIdDomain?: string;
  /** Adds a Reply-To distinct from the sender. */
  readonly replyTo?: Mailbox;
}

const DEFAULT_MESSAGE_ID_DOMAIN = "offpage.local";

/** Longest permitted line in a message body before folding is required. */
const MAX_BODY_LINE = 998;

/**
 * Renders an approved pitch as an RFC 5322 `.eml` file.
 *
 * - CRLF line endings throughout, including the blank line before the body.
 * - Headers folded at 78 columns on whitespace.
 * - Non-ASCII subjects and display names use RFC 2047 `B` encoded-words.
 * - The body is `7bit` when it is pure ASCII with short lines, and base64
 *   otherwise, so UTF-8 content and long URLs survive intact.
 * - `X-Unsent: 1` makes Outlook and several other clients open the file as a
 *   composable draft rather than as a received message. That is the whole
 *   point: the human sends it, we do not.
 */
export function toEml(
  pitch: ExportablePitch,
  contact: ExportableContact,
  options: EmlOptions = {},
): string {
  const date = options.date ?? new Date(0);
  const domain = options.messageIdDomain ?? DEFAULT_MESSAGE_ID_DOMAIN;
  const messageId = options.messageId ?? `<pitch.${pitch.id}@${domain}>`;

  const subject = isAscii(pitch.subject)
    ? pitch.subject
    : encodeHeaderWords(pitch.subject);

  const body = toCrlf(pitch.body);
  const needsBase64 =
    !isAscii(body) || body.split("\r\n").some((l) => l.length > MAX_BODY_LINE);

  const headers: string[] = [
    foldHeader("From", formatMailbox(pitch.sender)),
    foldHeader(
      "To",
      formatMailbox({ name: contact.name, email: contact.emailNormalized }),
    ),
  ];
  if (options.replyTo) {
    headers.push(foldHeader("Reply-To", formatMailbox(options.replyTo)));
  }
  headers.push(
    foldHeader("Subject", subject),
    foldHeader("Date", formatRfc5322Date(date)),
    foldHeader("Message-ID", messageId),
    foldHeader("MIME-Version", "1.0"),
    foldHeader("Content-Type", 'text/plain; charset="utf-8"'),
    foldHeader(
      "Content-Transfer-Encoding",
      needsBase64 ? "base64" : "7bit",
    ),
    // Opens as an unsent draft rather than as a message that already went out.
    foldHeader("X-Unsent", "1"),
    foldHeader("X-Offpage-Pitch-Id", pitch.id),
    foldHeader("X-Offpage-Outlet", pitch.outletName),
    foldHeader(
      "X-Offpage-Contact-Source",
      `${contact.sourceKind}${contact.sourceUrl ? ` ${contact.sourceUrl}` : ""}`,
    ),
    foldHeader(
      "X-Offpage-Export",
      "approval-outbox; this message was NOT sent by Offpage",
    ),
  );

  const renderedBody = needsBase64
    ? wrapBase64(toBase64(encoder.encode(body)))
    : body;

  return `${headers.join("\r\n")}\r\n\r\n${renderedBody}\r\n`;
}

/** Base64 bodies are wrapped at 76 characters, per RFC 2045 §6.8. */
function wrapBase64(encoded: string): string {
  const lines: string[] = [];
  for (let i = 0; i < encoded.length; i += 76) {
    lines.push(encoded.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

/** Suggested filename for a downloaded `.eml`. Safe on every filesystem. */
export function emlFilename(pitch: ExportablePitch): string {
  const slug = pitch.outletName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `offpage-${slug || "pitch"}-${pitch.id}.eml`;
}

/* -------------------------------------------------------------------------- */
/* CSV (RFC 4180)                                                              */
/* -------------------------------------------------------------------------- */

export const CSV_COLUMNS = [
  "pitch_id",
  "state",
  "kind",
  "angle",
  "outlet",
  "contact_name",
  "contact_email",
  "contact_source_kind",
  "contact_source_url",
  "subject",
  "body",
  "post_url",
  "sender_email",
  "guardrail_status",
  "spam_risk",
  "unsourced_claims",
  "exported_at",
  "follow_up_due_at",
] as const;

export interface CsvOptions {
  /**
   * Prefixes a value that begins with `=`, `+`, `-`, `@`, tab or CR with a
   * single quote, so a spreadsheet treats it as text rather than a formula.
   *
   * This is a deliberate deviation from RFC 4180 — the file is a little less
   * pure, and a pitch body starting with "-" gains a leading apostrophe — but
   * an outbox export is opened in Excel by definition, and CSV injection there
   * is a real attack, not a theoretical one. Set to false for machine-to-machine
   * transfer.
   */
  readonly formulaGuard?: boolean;
  /** Emits the header row. Default true. */
  readonly header?: boolean;
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function csvField(value: string, guard: boolean): string {
  const guarded = guard && FORMULA_PREFIX.test(value) ? `'${value}` : value;
  const needsQuotes = /[",\r\n]/.test(guarded);
  if (!needsQuotes) return guarded;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function csvRow(values: readonly string[], guard: boolean): string {
  return values.map((v) => csvField(v, guard)).join(",");
}

/**
 * RFC 4180 CSV of the outbox: CRLF row terminators, `"` doubled inside quoted
 * fields, and quoting applied to any field containing a comma, a quote or a
 * line break. Multi-line pitch bodies are quoted, not flattened.
 */
export function toCsv(
  pitches: readonly ExportablePitch[],
  options: CsvOptions = {},
): string {
  const guard = options.formulaGuard ?? true;
  const rows: string[] = [];
  if (options.header ?? true) {
    rows.push(csvRow(CSV_COLUMNS, false));
  }
  for (const p of pitches) {
    rows.push(
      csvRow(
        [
          p.id,
          p.state,
          p.kind,
          p.angle ?? "",
          p.outletName,
          p.contact?.name ?? "",
          p.contact?.emailNormalized ?? "",
          p.contact?.sourceKind ?? "",
          p.contact?.sourceUrl ?? "",
          p.subject,
          p.body,
          p.postUrl,
          p.sender.email,
          p.guardrailStatus,
          p.spamRisk === null ? "" : String(p.spamRisk),
          p.unsourcedClaims.join(" | "),
          p.exportedAt ?? "",
          p.followUpDueAt ?? "",
        ],
        guard,
      ),
    );
  }
  return `${rows.join("\r\n")}\r\n`;
}

/* -------------------------------------------------------------------------- */
/* mailto:                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Practical ceiling for a `mailto:` URL.
 *
 * There is no limit in RFC 6068 itself, but the chain that has to carry the URL
 * does impose one: older Internet Explorer / Windows shell handlers truncate
 * around 2083 characters, several macOS and Linux handlers pass the URL through
 * a command line, and some webmail handlers silently drop the `body` parameter
 * when it grows. 2000 characters is the widely used safe ceiling.
 *
 * A 120-180 word pitch percent-encodes to roughly 900-1400 characters, so a
 * normal draft fits — but an edited one may not, which is why
 * `mailtoExceedsPracticalLimit()` exists and the UI should fall back to the
 * `.eml` download rather than hand the user a silently truncated draft.
 */
export const MAILTO_PRACTICAL_URL_LIMIT = 2000;

/**
 * Builds a correctly percent-encoded `mailto:` URL.
 *
 * `encodeURIComponent` is used for the subject and body — it encodes spaces as
 * `%20` (not `+`, which `mailto:` does not decode) and escapes `&`, `?` and `#`
 * so a pitch containing a URL with query parameters cannot break out of its
 * own parameter.
 */
export function toMailtoUrl(
  pitch: ExportablePitch,
  contact: ExportableContact,
): string {
  const to = encodeURIComponent(contact.emailNormalized).replace(/%40/g, "@");
  const params = [
    `subject=${encodeURIComponent(pitch.subject)}`,
    `body=${encodeURIComponent(pitch.body)}`,
  ].join("&");
  return `mailto:${to}?${params}`;
}

/** True when the URL is long enough that clients may truncate it. */
export function mailtoExceedsPracticalLimit(url: string): boolean {
  return url.length > MAILTO_PRACTICAL_URL_LIMIT;
}

/* -------------------------------------------------------------------------- */
/* Manual "I sent this" assertion                                              */
/* -------------------------------------------------------------------------- */

/** Where the user says they sent it from. Recorded for the audit trail only. */
export const MARK_SENT_CHANNELS = [
  "own_email_client",
  "crm",
  "other",
] as const;
export type MarkSentChannel = (typeof MARK_SENT_CHANNELS)[number];

export interface MarkSentArgs {
  readonly workspaceId: string;
  readonly pitchId: string;
  /** The person making the assertion. Required — an assertion needs an author. */
  readonly actorUserId: string;
  readonly channel: MarkSentChannel;
  /** When the user says they sent it. */
  readonly occurredAt: Date;
  readonly note?: string;
}

/**
 * A `pitch_events` row asserting that a HUMAN sent the pitch.
 *
 * `appSent: false` is written into the payload on purpose. Six months later,
 * when someone queries the event log, the row itself has to say that Offpage
 * did not send anything — the distinction cannot live only in documentation.
 */
export interface ManualSendAssertion {
  readonly workspaceId: string;
  readonly pitchId: string;
  /** Matches `pitch_events.kind`. Note: `marked_sent`, never `sent`. */
  readonly kind: "marked_sent";
  readonly actorUserId: string;
  readonly note: string;
  readonly createdAt: Date;
  readonly data: {
    readonly assertedBy: "user";
    readonly channel: MarkSentChannel;
    /** Always false. Offpage has no sending capability. */
    readonly appSent: false;
    readonly occurredAt: string;
  };
}

/**
 * Records a manual, user-asserted send.
 *
 * This is NOT a state transition to a `sent` state — no such state exists. The
 * pitch stays `exported` or `handed_off`; this event is the user's own claim
 * about what they did outside the app, attributed to them by name.
 */
export function markSent(args: MarkSentArgs): ManualSendAssertion {
  return {
    workspaceId: args.workspaceId,
    pitchId: args.pitchId,
    kind: "marked_sent",
    actorUserId: args.actorUserId,
    note:
      args.note ??
      "User asserted this pitch was sent manually. Offpage did not send it.",
    createdAt: args.occurredAt,
    data: {
      assertedBy: "user",
      channel: args.channel,
      appSent: false,
      occurredAt: args.occurredAt.toISOString(),
    },
  };
}

/**
 * Records the export itself. Separate from `markSent()` because exporting is
 * something the app really did, and sending is something only a person can do.
 */
export interface ExportAssertion {
  readonly workspaceId: string;
  readonly pitchId: string;
  readonly kind: "exported";
  readonly actorUserId: string;
  readonly note: string;
  readonly createdAt: Date;
  readonly data: {
    readonly channel: ExportChannel;
    readonly resultingState: ExportState;
    readonly appSent: false;
  };
}

export function recordExport(args: {
  readonly workspaceId: string;
  readonly pitchId: string;
  readonly actorUserId: string;
  readonly channel: ExportChannel;
  readonly occurredAt: Date;
}): ExportAssertion {
  const resultingState = stateForChannel(args.channel);
  return {
    workspaceId: args.workspaceId,
    pitchId: args.pitchId,
    kind: "exported",
    actorUserId: args.actorUserId,
    note: `Pitch ${resultingState} via ${args.channel}. No email was sent by Offpage.`,
    createdAt: args.occurredAt,
    data: { channel: args.channel, resultingState, appSent: false },
  };
}
