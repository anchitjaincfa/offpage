/**
 * The guardrail engine.
 *
 * Every number in this file is a shipped product requirement from
 * docs/DEBATE_round2_product.md ("Guardrails — shipping as literal enforced
 * numbers"), not a tunable. They are exported as named constants so the UI can
 * render the rule it is about to enforce, and so a reader can diff the code
 * against the brief.
 *
 * The engine is pure: every piece of state it needs — counts, timestamps, the
 * suppression list — is passed in. It reads no clock and touches no database,
 * which is what makes the decisions reproducible in a test and explainable in
 * the UI.
 *
 * A `block` ALWAYS carries at least one finding explaining itself. There is no
 * silent refusal anywhere in this module.
 */
// Type-only namespace import: erased at compile time, so pinning `MIN_MATCH_SCORE` to the
// matcher's literal does not drag BM25F into the client bundles that import this module.
import type * as Matcher from "@/lib/matcher/match";

import { findSuperlatives, findUnsourcedClaims } from "./claims";
import {
  FOLLOW_UP_CANCELLING_EVENTS,
  FOLLOW_UP_DELAY_BUSINESS_DAYS,
  MAX_FOLLOW_UPS,
} from "./followup";
import { wordCount, type PitchFact, type PitchKind } from "./generate";
import { getDomain } from "tldts";

/* Re-exported so every enforced guardrail number is reachable from one module. */
export { FOLLOW_UP_DELAY_BUSINESS_DAYS, MAX_FOLLOW_UPS };

/* -------------------------------------------------------------------------- */
/* Enforced constants                                                          */
/* -------------------------------------------------------------------------- */

/** Product rule: "human approval required before every first send". */
export const HUMAN_APPROVAL_REQUIRED_BEFORE_FIRST_SEND = true;

/**
 * Product rule: "min match score N/100". Below this we refuse to pitch.
 *
 * The value is OWNED by `MIN_PITCHABLE_SCORE` in `@/lib/matcher/match`, because the
 * number is only meaningful against the scale the matcher produces: the rule was written
 * as 75/100 when the composite was believed to span 0-100, and measurement showed it
 * spanned 4-72 with nothing above 75 — the floor blocked every pitch that could ever be
 * generated. The scale was recalibrated and the floor re-derived from the measured
 * distribution; see `MIN_PITCHABLE_SCORE` for that distribution, the precision curve and
 * the justification.
 *
 * Repeated as a literal rather than re-exported because client components import this
 * module and must not pull the BM25F index into their bundle. The annotation pins it to
 * the matcher's literal type, so the two cannot drift: change one without the other and
 * this line stops compiling.
 */
export const MIN_MATCH_SCORE: typeof Matcher.MIN_PITCHABLE_SCORE = 35;

/** Product rule: "max 10 new pitches per sender per business day". */
export const MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY = 10;

/** Product rule: "max 1 pitch per outlet / 30 days". */
export const OUTLET_COOLDOWN_DAYS = 30;

/** Product rule: "max 1 pitch per contact / 90 days". */
export const CONTACT_COOLDOWN_DAYS = 90;

/**
 * Product rule: "public editorial contacts only with visible provenance".
 * `user_supplied` is deliberately excluded: we cannot show a source URL for it,
 * so we cannot prove the address was published for editorial contact.
 */
export const ALLOWED_CONTACT_SOURCE_KINDS = [
  "feed_owner",
  "public_page",
] as const;

export type ContactSourceKind = "feed_owner" | "public_page" | "user_supplied";

/**
 * Spam-risk warning threshold. NOT a product literal — a judgment call, and the
 * only number in this file that is. It warns; it never blocks, because a
 * heuristic should not be able to veto a human reviewer.
 */
export const SPAM_RISK_WARN_THRESHOLD = 45;

/* -------------------------------------------------------------------------- */
/* Findings                                                                    */
/* -------------------------------------------------------------------------- */

export const GUARDRAIL_CODES = [
  "APPROVAL_REQUIRED",
  "APPROVAL_RECORDED",
  "MATCH_SCORE_BELOW_MINIMUM",
  "SENDER_DAILY_CAP_REACHED",
  "OUTLET_COOLDOWN_ACTIVE",
  "CONTACT_COOLDOWN_ACTIVE",
  "CONTACT_MISSING",
  "CONTACT_NOT_PUBLIC",
  "SUPPRESSED_EMAIL",
  "SUPPRESSED_DOMAIN",
  "CONVERSATION_CLOSED",
  "FOLLOW_UP_LIMIT_REACHED",
  "FOLLOW_UP_TOO_EARLY",
  "UNSOURCED_CLAIM",
  "MISSING_WHY_THIS_PERSON",
  "MISSING_WHY_NOW",
  "CROSS_CLIENT_OUTLET_COLLISION",
  "SPAM_RISK_ELEVATED",
] as const;

export type GuardrailCode = (typeof GUARDRAIL_CODES)[number];

export type GuardrailSeverity = "block" | "warn" | "info";

export interface GuardrailFinding {
  readonly code: GuardrailCode;
  readonly severity: GuardrailSeverity;
  /** Plain English, addressed to the reviewer. Never a bare code. */
  readonly explanation: string;
  /** The product rule this came from, quoted so the UI can cite it. */
  readonly rule: string;
}

export type GuardrailStatus = "pass" | "warn" | "block";

export interface GuardrailDecision {
  readonly status: GuardrailStatus;
  readonly findings: readonly GuardrailFinding[];
}

const SOURCE_DOC = "docs/DEBATE_round2_product.md — Guardrails";

/** The rule text quoted in findings. One entry per enforced literal. */
export const GUARDRAIL_RULES = {
  approval: `Human approval required before every first send (${SOURCE_DOC}).`,
  // The doc states the floor as 75/100 against a 0-100 composite. The composite was
  // measured to span 4-72, so 75 refused every pitch; the scale was recalibrated and the
  // floor re-derived from the measured distribution. The rule is quoted with both numbers
  // rather than silently showing a reviewer a figure the source document does not contain.
  matchScore: `Minimum match score ${MIN_MATCH_SCORE}/100, recalibrated from the 75/100 stated in ${SOURCE_DOC} against a matcher scale that could not reach it (see MIN_PITCHABLE_SCORE).`,
  senderCap: `Maximum ${MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY} new pitches per sender per business day (${SOURCE_DOC}).`,
  outletCooldown: `Maximum 1 pitch per outlet per ${OUTLET_COOLDOWN_DAYS} days (${SOURCE_DOC}).`,
  contactCooldown: `Maximum 1 pitch per contact per ${CONTACT_COOLDOWN_DAYS} days (${SOURCE_DOC}).`,
  followUp: `Maximum ${MAX_FOLLOW_UPS} follow-up, after ${FOLLOW_UP_DELAY_BUSINESS_DAYS} business days (${SOURCE_DOC}).`,
  stopOnReply: `Immediate stop on reply, bounce or unsubscribe (${SOURCE_DOC}).`,
  suppression: `Global suppression list checked on both email and domain before every pitch (${SOURCE_DOC}).`,
  publicContacts: `Public editorial contacts only, with visible provenance (${SOURCE_DOC}).`,
  collision: `Cross-client outlet collision warning (${SOURCE_DOC}).`,
  claimsLocked: `Claims requiring evidence are locked until sourced (${SOURCE_DOC}).`,
  whyBlocks: `Every pitch shows "Why this person?" and "Why now?" (${SOURCE_DOC}).`,
  spamRisk:
    "Internal heuristic: elevated spam-signal density. Advisory only, never a block.",
} as const;

/* -------------------------------------------------------------------------- */
/* Inputs                                                                      */
/* -------------------------------------------------------------------------- */

export interface SuppressionEntry {
  /** Already normalized (lowercased, trimmed) by the repository layer. */
  readonly emailNormalized: string | null;
  readonly domain: string | null;
  readonly reason: "unsubscribed" | "bounced" | "complained" | "manual";
}

export interface GuardrailContact {
  readonly id: string;
  readonly name: string | null;
  readonly emailNormalized: string | null;
  readonly sourceKind: ContactSourceKind;
  readonly sourceUrl: string | null;
  /** From `opportunity_contacts.last_pitched_at`. */
  readonly lastPitchedAt: Date | null;
}

export interface GuardrailOutlet {
  readonly workspaceOpportunityId: string;
  readonly name: string;
  /** From `workspace_opportunities.last_pitched_at`. */
  readonly lastPitchedAt: Date | null;
}

export interface GuardrailSender {
  readonly id: string;
  /** New pitches this sender has already created during the current business day. */
  readonly newPitchesThisBusinessDay: number;
}

export interface CrossClientOutletUse {
  /** A label, never another workspace's identifiers or contact data. */
  readonly workspaceLabel: string;
  readonly lastPitchedAt: Date | null;
}

export interface GuardrailPitch {
  readonly id: string;
  readonly kind: PitchKind;
  readonly subject: string;
  readonly body: string;
  readonly factsUsed: readonly PitchFact[];
  /** Claims the reviewer has attached a source to — the "unlock" action. */
  readonly acknowledgedClaims?: readonly string[];
  readonly isFollowUp: boolean;
  readonly approvedAt: Date | null;
  readonly approvedByUserId: string | null;
  /** From `followUpPlan()`. Required when `isFollowUp` is true. */
  readonly followUpDueAt: Date | null;
}

/**
 * What the caller is trying to do. `draft_review` runs the same checks but is
 * allowed to be un-approved — approval is only demanded at the point where the
 * pitch would leave the app.
 */
export type GuardrailIntent = "draft_review" | "approve" | "export";

export interface GuardrailInput {
  readonly now: Date;
  readonly intent: GuardrailIntent;
  readonly pitch: GuardrailPitch;
  readonly match: { readonly score: number };
  readonly contact: GuardrailContact | null;
  readonly outlet: GuardrailOutlet;
  readonly sender: GuardrailSender;
  readonly suppression: readonly SuppressionEntry[];
  /** Events already recorded against this contact/pitch (`pitch_events.kind`). */
  readonly contactEvents: readonly { readonly kind: string; readonly createdAt: Date }[];
  readonly followUpsAlreadySent: number;
  readonly crossClientOutletUsage: readonly CrossClientOutletUse[];
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

const MS_PER_DAY = 86_400_000;

function daysBetween(earlier: Date, later: Date): number {
  return (later.getTime() - earlier.getTime()) / MS_PER_DAY;
}

function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return null;
  return email.slice(at + 1).toLowerCase();
}

/**
 * Domain suppression matches on the registrable domain (eTLD+1) as well as the
 * literal host, so suppressing `example.com` also stops `news.example.com`.
 * Uses `tldts` rather than string suffix matching, which would wrongly match
 * `notexample.com` against `example.com`.
 */
function domainMatches(host: string, suppressed: string): boolean {
  const a = host.toLowerCase();
  const b = suppressed.toLowerCase();
  if (a === b) return true;
  const aRoot = getDomain(a);
  const bRoot = getDomain(b);
  if (aRoot && bRoot && aRoot === bRoot) return true;
  return a.endsWith(`.${b}`);
}

function finding(
  code: GuardrailCode,
  severity: GuardrailSeverity,
  explanation: string,
  rule: string,
): GuardrailFinding {
  return { code, severity, explanation, rule };
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* Spam risk                                                                   */
/* -------------------------------------------------------------------------- */

export interface SpamRiskInput {
  readonly subject: string;
  readonly body: string;
  readonly factsUsed: readonly PitchFact[];
}

export interface SpamRiskFactor {
  readonly id: string;
  /** What was measured, e.g. "3 links". */
  readonly detail: string;
  /** Points contributed, already capped. */
  readonly points: number;
  readonly max: number;
}

export interface SpamRiskBreakdown {
  readonly score: number;
  readonly factors: readonly SpamRiskFactor[];
}

/** Salutations that address nobody. Every one of these is a real spam signal. */
const GENERIC_SALUTATIONS: readonly RegExp[] = [
  /^\s*(hi|hello|hey|greetings)\s+there\b/im,
  /^\s*dear\s+(sir|madam|sir or madam|sirs)\b/im,
  /^\s*to\s+whom\s+it\s+may\s+concern\b/im,
  /^\s*(hi|hello|hey)\s*[,!.]/im,
  /^\s*dear\s+(team|editor|webmaster|blogger|friend)\b/im,
];

/** Acronyms that are legitimately all-caps in this domain. */
const ALLOWED_ALLCAPS = new Set([
  "AI",
  "API",
  "B2B",
  "CEO",
  "CFO",
  "CI",
  "CTO",
  "FAQ",
  "GDPR",
  "HR",
  "IT",
  "KPI",
  "LLM",
  "ROI",
  "SaaS",
  "SDK",
  "SEO",
  "SOC",
  "SQL",
  "UK",
  "URL",
  "US",
  "VP",
]);

function countLinks(text: string): number {
  return [...text.matchAll(/https?:\/\/\S+/gi)].length;
}

function countAllCapsWords(text: string): number {
  let n = 0;
  for (const m of text.matchAll(/\b[A-Z][A-Z0-9-]{2,}\b/g)) {
    if (!ALLOWED_ALLCAPS.has(m[0])) n += 1;
  }
  return n;
}

/**
 * `spamRisk(pitch)` — 0 (clean) to 100 (looks like bulk mail).
 *
 * Every contributing factor is a concrete, countable signal. Weights are chosen
 * so that no single factor can dominate, and the caps are exported in the
 * breakdown so the meter in the UI can show *why* a draft scores what it does.
 *
 *  | Factor                | Signal                                            | Max |
 *  |-----------------------|---------------------------------------------------|----:|
 *  | links                 | 8 points per link beyond the first                |  24 |
 *  | superlatives          | 8 points per superlative (see claims.ts lexicon)  |  24 |
 *  | generic salutation    | flat penalty for "Hi there" / "Dear Sir"          |  15 |
 *  | length                | too short (<80w) or too long (>260w / >350w)      |  18 |
 *  | personalization       | share of `factsUsed` actually present in the text |  20 |
 *  | all-caps words        | 5 points per shouted word (known acronyms exempt) |  15 |
 *  | exclamation marks     | 6 points each                                     |  18 |
 *
 * Personalization density is the one inverted factor: a pitch that names the
 * outlet, the host, their recent episode and the spokesperson scores 0 here,
 * while a pitch with no specifics takes the full 20.
 */
export function spamRiskBreakdown(pitch: SpamRiskInput): SpamRiskBreakdown {
  const text = `${pitch.subject}\n${pitch.body}`;
  const factors: SpamRiskFactor[] = [];

  const links = countLinks(pitch.body);
  factors.push({
    id: "links",
    detail: `${links} link${links === 1 ? "" : "s"} in the body`,
    points: Math.min(Math.max(links - 1, 0) * 8, 24),
    max: 24,
  });

  const superlatives = findSuperlatives(text);
  factors.push({
    id: "superlatives",
    detail:
      superlatives.length === 0
        ? "no superlatives"
        : `superlatives: ${superlatives.join(", ")}`,
    points: Math.min(superlatives.length * 8, 24),
    max: 24,
  });

  const generic = GENERIC_SALUTATIONS.some((re) => re.test(pitch.body));
  factors.push({
    id: "generic_salutation",
    detail: generic
      ? "opens with a salutation that addresses nobody"
      : "addressed to a named person or outlet",
    points: generic ? 15 : 0,
    max: 15,
  });

  const words = wordCount(pitch.body);
  const lengthPoints = words < 80 ? 10 : words > 350 ? 18 : words > 260 ? 10 : 0;
  factors.push({
    id: "length",
    detail: `${words} words (target 120-180)`,
    points: lengthPoints,
    max: 18,
  });

  const facts = pitch.factsUsed;
  const present = facts.filter((f) => text.includes(f.value)).length;
  const density = facts.length === 0 ? 0 : present / facts.length;
  factors.push({
    id: "personalization",
    detail:
      facts.length === 0
        ? "no grounded facts attached to this draft"
        : `${present} of ${facts.length} attached facts appear in the text`,
    points: Math.round((1 - density) * 20),
    max: 20,
  });

  const shouted = countAllCapsWords(text);
  factors.push({
    id: "all_caps",
    detail: `${shouted} all-caps word${shouted === 1 ? "" : "s"} (known acronyms excluded)`,
    points: Math.min(shouted * 5, 15),
    max: 15,
  });

  const bangs = [...text.matchAll(/!/g)].length;
  factors.push({
    id: "exclamations",
    detail: `${bangs} exclamation mark${bangs === 1 ? "" : "s"}`,
    points: Math.min(bangs * 6, 18),
    max: 18,
  });

  const total = factors.reduce((sum, f) => sum + f.points, 0);
  return { score: Math.max(0, Math.min(100, Math.round(total))), factors };
}

/** 0-100 spam-signal score. See `spamRiskBreakdown` for the contributing factors. */
export function spamRisk(pitch: SpamRiskInput): number {
  return spamRiskBreakdown(pitch).score;
}

/* -------------------------------------------------------------------------- */
/* The engine                                                                  */
/* -------------------------------------------------------------------------- */

function checkContact(
  input: GuardrailInput,
  findings: GuardrailFinding[],
): void {
  const contact = input.contact;
  if (!contact) {
    findings.push(
      finding(
        "CONTACT_MISSING",
        "block",
        "No contact is attached to this pitch, so the suppression list and the per-contact cooldown cannot be checked. Attach a public editorial contact first.",
        GUARDRAIL_RULES.publicContacts,
      ),
    );
    return;
  }

  if (
    !(ALLOWED_CONTACT_SOURCE_KINDS as readonly string[]).includes(
      contact.sourceKind,
    )
  ) {
    findings.push(
      finding(
        "CONTACT_NOT_PUBLIC",
        "block",
        `"${contact.name ?? contact.emailNormalized ?? contact.id}" has source kind "${contact.sourceKind}". Offpage pitches public editorial contacts only — addresses discovered from a feed owner or a public contact page, where we can show the reviewer the URL it came from. Find a published editorial address for ${input.outlet.name}.`,
        GUARDRAIL_RULES.publicContacts,
      ),
    );
  }

  if (contact.lastPitchedAt) {
    const elapsed = daysBetween(contact.lastPitchedAt, input.now);
    if (elapsed < CONTACT_COOLDOWN_DAYS) {
      const remaining = Math.ceil(CONTACT_COOLDOWN_DAYS - elapsed);
      findings.push(
        finding(
          "CONTACT_COOLDOWN_ACTIVE",
          "block",
          `This contact was last pitched on ${formatDate(contact.lastPitchedAt)}, ${Math.floor(elapsed)} days ago. The limit is one pitch per contact per ${CONTACT_COOLDOWN_DAYS} days, so this one unlocks in ${remaining} day${remaining === 1 ? "" : "s"}.`,
          GUARDRAIL_RULES.contactCooldown,
        ),
      );
    }
  }

  const email = contact.emailNormalized?.trim().toLowerCase() ?? null;
  if (!email) return;

  for (const entry of input.suppression) {
    if (entry.emailNormalized && entry.emailNormalized.toLowerCase() === email) {
      findings.push(
        finding(
          "SUPPRESSED_EMAIL",
          "block",
          `${email} is on the global suppression list (reason: ${entry.reason}). It will never be pitched again from this deployment.`,
          GUARDRAIL_RULES.suppression,
        ),
      );
    }
  }

  const host = emailDomain(email);
  if (!host) return;
  for (const entry of input.suppression) {
    if (entry.domain && domainMatches(host, entry.domain)) {
      findings.push(
        finding(
          "SUPPRESSED_DOMAIN",
          "block",
          `The domain ${host} is covered by a suppression entry for ${entry.domain} (reason: ${entry.reason}). Every address at that domain is blocked, not just the one that triggered it.`,
          GUARDRAIL_RULES.suppression,
        ),
      );
    }
  }
}

function checkCadence(
  input: GuardrailInput,
  findings: GuardrailFinding[],
): void {
  if (input.match.score < MIN_MATCH_SCORE) {
    findings.push(
      finding(
        "MATCH_SCORE_BELOW_MINIMUM",
        "block",
        `The match score is ${input.match.score}/100 and the floor is ${MIN_MATCH_SCORE}. A weak match is how a relevance-based programme turns into spam, so this is refused rather than warned about. Pick a better-matched opportunity for this post.`,
        GUARDRAIL_RULES.matchScore,
      ),
    );
  }

  if (
    input.sender.newPitchesThisBusinessDay >=
    MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY
  ) {
    findings.push(
      finding(
        "SENDER_DAILY_CAP_REACHED",
        "block",
        `This sender has already created ${input.sender.newPitchesThisBusinessDay} new pitches today, and the cap is ${MAX_NEW_PITCHES_PER_SENDER_PER_BUSINESS_DAY} per business day. The remaining drafts stay in the outbox until the next business day.`,
        GUARDRAIL_RULES.senderCap,
      ),
    );
  }

  if (input.outlet.lastPitchedAt) {
    const elapsed = daysBetween(input.outlet.lastPitchedAt, input.now);
    if (elapsed < OUTLET_COOLDOWN_DAYS) {
      const remaining = Math.ceil(OUTLET_COOLDOWN_DAYS - elapsed);
      findings.push(
        finding(
          "OUTLET_COOLDOWN_ACTIVE",
          "block",
          `${input.outlet.name} was last pitched on ${formatDate(input.outlet.lastPitchedAt)}, ${Math.floor(elapsed)} days ago. The limit is one pitch per outlet per ${OUTLET_COOLDOWN_DAYS} days; this one unlocks in ${remaining} day${remaining === 1 ? "" : "s"}.`,
          GUARDRAIL_RULES.outletCooldown,
        ),
      );
    }
  }
}

function checkConversationState(
  input: GuardrailInput,
  findings: GuardrailFinding[],
): void {
  const stopper = input.contactEvents.find((e) =>
    (FOLLOW_UP_CANCELLING_EVENTS as readonly string[]).includes(e.kind),
  );
  if (stopper) {
    findings.push(
      finding(
        "CONVERSATION_CLOSED",
        "block",
        `This conversation recorded "${stopper.kind}" on ${formatDate(stopper.createdAt)}. Reply, bounce, unsubscribe and decline all stop the sequence immediately — there is no further contact, including the follow-up.`,
        GUARDRAIL_RULES.stopOnReply,
      ),
    );
  }

  if (!input.pitch.isFollowUp) return;

  if (input.followUpsAlreadySent >= MAX_FOLLOW_UPS) {
    findings.push(
      finding(
        "FOLLOW_UP_LIMIT_REACHED",
        "block",
        `${input.followUpsAlreadySent} follow-up${input.followUpsAlreadySent === 1 ? " has" : "s have"} already been recorded and the limit is ${MAX_FOLLOW_UPS}. There is no second nudge.`,
        GUARDRAIL_RULES.followUp,
      ),
    );
    return;
  }

  if (!input.pitch.followUpDueAt) {
    findings.push(
      finding(
        "FOLLOW_UP_TOO_EARLY",
        "block",
        `This is marked as a follow-up but has no due date. A follow-up becomes available ${FOLLOW_UP_DELAY_BUSINESS_DAYS} business days after the original was exported; compute it with followUpPlan() first.`,
        GUARDRAIL_RULES.followUp,
      ),
    );
    return;
  }

  if (input.now.getTime() < input.pitch.followUpDueAt.getTime()) {
    findings.push(
      finding(
        "FOLLOW_UP_TOO_EARLY",
        "block",
        `The follow-up is not due until ${formatDate(input.pitch.followUpDueAt)} (${FOLLOW_UP_DELAY_BUSINESS_DAYS} business days after the original went out). Sending sooner reads as pressure.`,
        GUARDRAIL_RULES.followUp,
      ),
    );
  }
}

function checkContent(
  input: GuardrailInput,
  findings: GuardrailFinding[],
): void {
  const { pitch } = input;

  const unsourced = findUnsourcedClaims(
    pitch.body,
    pitch.factsUsed,
    pitch.acknowledgedClaims ?? [],
  );
  for (const claim of unsourced) {
    findings.push(
      finding(
        "UNSOURCED_CLAIM",
        "block",
        `This sentence asserts something a journalist could check, and nothing in the attached facts backs it: "${claim}". Attach a source or remove the claim — the pitch stays locked until one of those happens.`,
        GUARDRAIL_RULES.claimsLocked,
      ),
    );
  }

  if (!/why this person\?/i.test(pitch.body)) {
    findings.push(
      finding(
        "MISSING_WHY_THIS_PERSON",
        "block",
        'The pitch no longer contains a visible "Why this person?" line. It is a shipped product requirement: a recipient must be able to see the spokesperson\'s specific relevance without asking.',
        GUARDRAIL_RULES.whyBlocks,
      ),
    );
  }
  if (!/why now\?/i.test(pitch.body)) {
    findings.push(
      finding(
        "MISSING_WHY_NOW",
        "block",
        'The pitch no longer contains a visible "Why now?" line. It is a shipped product requirement: the timely hook must be stated, not implied.',
        GUARDRAIL_RULES.whyBlocks,
      ),
    );
  }

  const risk = spamRisk({
    subject: pitch.subject,
    body: pitch.body,
    factsUsed: pitch.factsUsed,
  });
  if (risk >= SPAM_RISK_WARN_THRESHOLD) {
    findings.push(
      finding(
        "SPAM_RISK_ELEVATED",
        "warn",
        `Spam-signal score is ${risk}/100 (warning threshold ${SPAM_RISK_WARN_THRESHOLD}). Open the meter to see which signals fired. This is advice, not a veto — a human can still approve it.`,
        GUARDRAIL_RULES.spamRisk,
      ),
    );
  }
}

function checkApproval(
  input: GuardrailInput,
  findings: GuardrailFinding[],
): void {
  const approved = Boolean(
    input.pitch.approvedAt && input.pitch.approvedByUserId,
  );
  if (input.intent === "draft_review") return;

  if (!approved && HUMAN_APPROVAL_REQUIRED_BEFORE_FIRST_SEND) {
    findings.push(
      finding(
        "APPROVAL_REQUIRED",
        "block",
        "No human approval is recorded on this pitch. Nothing leaves the outbox — not an export, not a hand-off — until a named person has approved it.",
        GUARDRAIL_RULES.approval,
      ),
    );
    return;
  }

  if (approved && input.pitch.approvedAt) {
    findings.push(
      finding(
        "APPROVAL_RECORDED",
        "info",
        `Approved by ${input.pitch.approvedByUserId ?? "a workspace member"} on ${formatDate(input.pitch.approvedAt)}.`,
        GUARDRAIL_RULES.approval,
      ),
    );
  }
}

function checkCollisions(
  input: GuardrailInput,
  findings: GuardrailFinding[],
): void {
  for (const use of input.crossClientOutletUsage) {
    const when = use.lastPitchedAt
      ? ` on ${formatDate(use.lastPitchedAt)}`
      : "";
    findings.push(
      finding(
        "CROSS_CLIENT_OUTLET_COLLISION",
        "warn",
        `${input.outlet.name} has also been pitched by ${use.workspaceLabel}${when}. Two clients landing in the same editor's inbox in the same week is how an agency burns an outlet. Consider staggering, or picking a different target for one of them.`,
        GUARDRAIL_RULES.collision,
      ),
    );
  }
}

/**
 * Runs every guardrail and returns a typed decision.
 *
 * `status` is the worst severity present: any `block` finding blocks, any
 * `warn` warns, otherwise `pass`. `info` findings never change the status but
 * are returned so the UI can show what was checked and passed.
 */
export function evaluateGuardrails(input: GuardrailInput): GuardrailDecision {
  const findings: GuardrailFinding[] = [];

  checkApproval(input, findings);
  checkCadence(input, findings);
  checkContact(input, findings);
  checkConversationState(input, findings);
  checkContent(input, findings);
  checkCollisions(input, findings);

  const status: GuardrailStatus = findings.some((f) => f.severity === "block")
    ? "block"
    : findings.some((f) => f.severity === "warn")
      ? "warn"
      : "pass";

  return { status, findings };
}

/** Findings the UI should surface first: the reasons a pitch cannot proceed. */
export function blockingFindings(
  decision: GuardrailDecision,
): readonly GuardrailFinding[] {
  return decision.findings.filter((f) => f.severity === "block");
}

/** One-line summary for a table cell or a log line. */
export function summarizeDecision(decision: GuardrailDecision): string {
  if (decision.status === "pass") return "All guardrails passed.";
  const blocks = blockingFindings(decision);
  if (blocks.length > 0) {
    return `Blocked: ${blocks.map((f) => f.code).join(", ")}.`;
  }
  const warns = decision.findings.filter((f) => f.severity === "warn");
  return `Warnings: ${warns.map((f) => f.code).join(", ")}.`;
}
