/**
 * OPTIONAL tone pass.
 *
 * The deterministic generator in `generate.ts` produces the pitch. This module
 * only offers to make it read better. It is strictly additive:
 *
 *   - with no `ANTHROPIC_API_KEY`, `rewriteTone()` returns the template output
 *     unchanged and reports why. The app is fully functional with zero keys.
 *   - with a key, we ask Claude to rewrite for tone only, then VERIFY the result
 *     before accepting it. Any failure — network, timeout, bad JSON, a refusal,
 *     an introduced claim, a missing "Why this person?" — falls back to the
 *     template. A tone pass must never be able to fail the request.
 *
 * The system prompt forbids adding any claim not present in `factsUsed`, and we
 * do not trust it to comply: `claims.ts` re-runs over the rewritten body and the
 * rewrite is rejected if it introduced a checkable claim we cannot source. The
 * prompt is the request; the checker is the enforcement.
 *
 * No SDK dependency — a single `fetch` against the Messages API.
 */
import { detectClaims } from "./claims";
import type { GeneratedPitch, PitchFact, PitchKind } from "./generate";
import { env, hasAnthropic } from "@/lib/env";
import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* API constants                                                               */
/* -------------------------------------------------------------------------- */

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";

/** Sonnet is the right tier for a bounded rewrite: fast, cheap, plenty smart. */
export const TONE_MODEL = "claude-sonnet-5";

/** A pitch is 120-180 words; this leaves generous headroom for the JSON envelope. */
const MAX_OUTPUT_TOKENS = 1500;

/** Hard ceiling on the tone pass. Past this the template is simply better. */
export const TONE_TIMEOUT_MS = 20_000;

/** True when a tone pass is available in this deployment. */
export const toneRewriteAvailable = hasAnthropic;

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

export interface ToneRewriteInput {
  readonly kind: PitchKind;
  readonly angle: string | null;
  readonly subject: string;
  readonly body: string;
  readonly factsUsed: readonly PitchFact[];
}

export type ToneRewriteFallbackReason =
  | "no_api_key"
  | "http_error"
  | "network_error"
  | "timeout"
  | "refusal"
  | "truncated"
  | "unparseable_response"
  | "missing_why_blocks"
  | "introduced_unsourced_claim"
  | "implausible_length";

export interface ToneRewriteResult {
  readonly subject: string;
  readonly body: string;
  /** Mirrors `pitches.generator`. */
  readonly generator: "template" | "llm_assisted";
  /** False when the template output was returned unchanged. */
  readonly changed: boolean;
  /** Why we fell back. Null when the rewrite was accepted. */
  readonly fallbackReason: ToneRewriteFallbackReason | null;
  /** Operator-facing detail; safe to log. Never contains the API key. */
  readonly detail: string | null;
}

/** Convenience: the template result, unchanged. */
function keepTemplate(
  input: ToneRewriteInput,
  fallbackReason: ToneRewriteFallbackReason,
  detail: string | null = null,
): ToneRewriteResult {
  return {
    subject: input.subject,
    body: input.body,
    generator: "template",
    changed: false,
    fallbackReason,
    detail,
  };
}

/* -------------------------------------------------------------------------- */
/* Prompt                                                                      */
/* -------------------------------------------------------------------------- */

const SYSTEM_PROMPT = [
  "You are an editor improving the TONE of an outreach email that has already been written and fact-checked.",
  "",
  "HARD RULES — a violation makes your output unusable:",
  "1. Do NOT introduce any fact, number, percentage, name, date, company, claim or superlative that is not in the FACTS list you are given. If it is not in the list, it does not exist.",
  "2. Do NOT remove any fact from the list that the draft already uses.",
  '3. Keep the literal lines "Why this person?" and "Why now?" as visible, labelled paragraphs. They are a product requirement, not a stylistic choice.',
  "4. Do not add links, tracking parameters, attachments, calls to book a meeting, or a postscript.",
  "5. Do not flatter the recipient, do not use exclamation marks, and do not use words like best, leading, fastest, revolutionary or world-class.",
  "6. Keep the length between 120 and 180 words and keep the paragraph structure.",
  "",
  "What you MAY change: sentence rhythm, word choice, transitions, and anything that reads like a template. Make it sound like one competent person wrote to another. Keep it plain and short.",
  "",
  'Reply with JSON only: {"subject": string, "body": string}.',
].join("\n");

function buildUserMessage(input: ToneRewriteInput): string {
  const facts = input.factsUsed
    .map((f) => `- ${f.label}: ${f.value} (source: ${f.provenance})`)
    .join("\n");
  return [
    `PITCH TYPE: ${input.kind}`,
    input.angle ? `ANGLE: ${input.angle}` : null,
    "",
    "FACTS (the complete set of things that are true and may be stated):",
    facts.length > 0 ? facts : "- (none)",
    "",
    "DRAFT SUBJECT:",
    input.subject,
    "",
    "DRAFT BODY:",
    input.body,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

/**
 * Structured output schema. Constrains the response shape so we are not parsing
 * prose, and keeps the fallback path for genuine failures rather than for
 * "the model wrapped the JSON in a code fence".
 */
const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    subject: { type: "string" },
    body: { type: "string" },
  },
  required: ["subject", "body"],
  additionalProperties: false,
} as const;

/* -------------------------------------------------------------------------- */
/* Response parsing                                                            */
/* -------------------------------------------------------------------------- */

const messageResponseSchema = z.object({
  stop_reason: z.string().nullable().optional(),
  content: z.array(
    z.object({
      type: z.string(),
      text: z.string().optional(),
    }),
  ),
});

const rewriteSchema = z.object({
  subject: z.string().min(1),
  body: z.string().min(1),
});

/* -------------------------------------------------------------------------- */
/* Verification                                                                */
/* -------------------------------------------------------------------------- */

function countWords(text: string): number {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length === 0 ? 0 : t.split(" ").length;
}

/**
 * Accepts a rewrite only if it is demonstrably no less grounded than the
 * template it replaces. The model is never trusted on its own word.
 */
function verifyRewrite(
  input: ToneRewriteInput,
  candidate: { subject: string; body: string },
): ToneRewriteFallbackReason | null {
  if (
    !/why this person\?/i.test(candidate.body) ||
    !/why now\?/i.test(candidate.body)
  ) {
    return "missing_why_blocks";
  }

  const originalWords = countWords(input.body);
  const rewrittenWords = countWords(candidate.body);
  if (
    rewrittenWords < Math.floor(originalWords * 0.5) ||
    rewrittenWords > Math.ceil(originalWords * 1.8)
  ) {
    return "implausible_length";
  }

  const before = new Set(
    detectClaims(input.body, input.factsUsed).unsourcedClaims,
  );
  const after = detectClaims(candidate.body, input.factsUsed).unsourcedClaims;
  // Only NEW unsourced claims disqualify the rewrite: a claim the template
  // already carried is the reviewer's problem, not the tone pass's.
  if (after.some((claim) => !before.has(claim))) {
    return "introduced_unsourced_claim";
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

export interface ToneRewriteOptions {
  readonly timeoutMs?: number;
  /** Injected in tests. Defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
}

/**
 * Offers a tone-improved version of a template pitch.
 *
 * Never throws and never rejects: every failure path returns the template
 * output with a `fallbackReason`. Callers can render the result unconditionally.
 */
export async function rewriteTone(
  input: ToneRewriteInput,
  options: ToneRewriteOptions = {},
): Promise<ToneRewriteResult> {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!hasAnthropic || !apiKey) {
    return keepTemplate(
      input,
      "no_api_key",
      "ANTHROPIC_API_KEY is not set. The template pitch is the final pitch.",
    );
  }

  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? TONE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onAbort);

  try {
    const response = await doFetch(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: TONE_MODEL,
        max_tokens: MAX_OUTPUT_TOKENS,
        // A tone pass needs no reasoning budget; disabling it keeps the
        // interaction fast and cheap.
        thinking: { type: "disabled" },
        output_config: {
          effort: "low",
          format: { type: "json_schema", schema: OUTPUT_SCHEMA },
        },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildUserMessage(input) }],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return keepTemplate(
        input,
        "http_error",
        `Anthropic API returned ${response.status}. Falling back to the template.`,
      );
    }

    const json: unknown = await response.json();
    const parsed = messageResponseSchema.safeParse(json);
    if (!parsed.success) {
      return keepTemplate(
        input,
        "unparseable_response",
        "Anthropic API response did not match the expected envelope.",
      );
    }

    if (parsed.data.stop_reason === "refusal") {
      return keepTemplate(
        input,
        "refusal",
        "The model declined to rewrite this draft. The template stands.",
      );
    }
    if (parsed.data.stop_reason === "max_tokens") {
      return keepTemplate(
        input,
        "truncated",
        "The rewrite hit the output cap and would be incomplete.",
      );
    }

    const textBlock = parsed.data.content.find(
      (block) => block.type === "text" && typeof block.text === "string",
    );
    if (!textBlock?.text) {
      return keepTemplate(
        input,
        "unparseable_response",
        "Anthropic API response contained no text block.",
      );
    }

    let candidate: unknown;
    try {
      candidate = JSON.parse(textBlock.text);
    } catch {
      return keepTemplate(
        input,
        "unparseable_response",
        "The rewrite was not valid JSON.",
      );
    }

    const rewrite = rewriteSchema.safeParse(candidate);
    if (!rewrite.success) {
      return keepTemplate(
        input,
        "unparseable_response",
        "The rewrite did not contain a subject and a body.",
      );
    }

    const problem = verifyRewrite(input, rewrite.data);
    if (problem) {
      return keepTemplate(
        input,
        problem,
        "The rewrite failed verification, so the grounded template was kept.",
      );
    }

    const changed =
      rewrite.data.subject !== input.subject ||
      rewrite.data.body !== input.body;

    return {
      subject: rewrite.data.subject,
      body: rewrite.data.body,
      generator: changed ? "llm_assisted" : "template",
      changed,
      fallbackReason: null,
      detail: null,
    };
  } catch (error) {
    const aborted =
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError");
    return keepTemplate(
      input,
      aborted ? "timeout" : "network_error",
      aborted
        ? `The tone pass exceeded ${timeoutMs}ms.`
        : "The tone pass could not reach the Anthropic API.",
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Applies an optional tone pass to a generated pitch, returning a pitch of the
 * same shape. `factsUsed` is carried through untouched — the tone pass cannot
 * add facts, so it cannot change provenance.
 */
export async function withToneRewrite(
  pitch: GeneratedPitch,
  options: ToneRewriteOptions = {},
): Promise<{
  readonly pitch: GeneratedPitch;
  readonly rewrite: ToneRewriteResult;
}> {
  const rewrite = await rewriteTone(
    {
      kind: pitch.kind,
      angle: pitch.angle,
      subject: pitch.subject,
      body: pitch.body,
      factsUsed: pitch.factsUsed,
    },
    options,
  );
  return {
    pitch: { ...pitch, subject: rewrite.subject, body: rewrite.body },
    rewrite,
  };
}
