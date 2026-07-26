/**
 * Deterministic pitch generation — the ground truth of the Pitch Studio (M5).
 *
 * There is NO model in this file. Every sentence is assembled from slot-filling
 * templates over facts we actually hold, which is what makes the "visible source
 * facts" promise in docs/DEBATE_round2_product.md keepable: if a claim is not in
 * `factsUsed`, it is not in the pitch.
 *
 * Two product requirements are structural, not stylistic:
 *   - every pitch shows **"Why this person?"** — the spokesperson's specific relevance
 *   - every pitch shows **"Why now?"** — the timely hook
 * They are emitted as their own labelled paragraphs so the UI can highlight them
 * and so `guardrails.ts` can refuse a pitch that lost them during hand-editing.
 *
 * Provenance is computed, not asserted: `factsUsed` is derived by checking which
 * candidate facts literally appear in the rendered text. A fact cannot drift out
 * of sync with the copy, and `claims.ts` can use the same strings to decide
 * whether a checkable sentence is sourced.
 */

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                  */
/* -------------------------------------------------------------------------- */

/** Mirrors `pitches.kind` in src/db/schema/growth.ts. */
export const PITCH_KINDS = [
  "podcast_guest",
  "newsletter_link",
  "expert_quote",
  "resource_add",
] as const;

export type PitchKind = (typeof PITCH_KINDS)[number];

/**
 * Angles, in the order they are offered. The product asks for 2-3 distinct
 * angles per post/opportunity pair; we generate every angle whose required
 * facts exist and return the first `maxAngles` of them.
 */
export const PITCH_ANGLES = [
  "recent_work_hook",
  "data_first",
  "insight_first",
  "practitioner_lens",
] as const;

export type PitchAngle = (typeof PITCH_ANGLES)[number];

export const PITCH_ANGLE_LABELS: Record<PitchAngle, string> = {
  recent_work_hook: "Their recent work",
  data_first: "Lead with the number",
  insight_first: "Lead with the argument",
  practitioner_lens: "Practitioner introduction",
};

export const PITCH_ANGLE_DESCRIPTIONS: Record<PitchAngle, string> = {
  recent_work_hook:
    "Opens on the outlet's most recent episode, issue or page, then connects the post to it.",
  data_first:
    "Opens on the post's single checkable claim and offers to defend it.",
  insight_first:
    "Opens on the post's one-sentence argument, with no outlet-specific hook.",
  practitioner_lens:
    "Opens by introducing the spokesperson and the job the argument comes from.",
};

export type FactSource = "post" | "opportunity" | "spokesperson";

/**
 * One concrete fact used in a pitch, with where it came from. Rendered by the
 * UI beside the draft so a reviewer can check every specific before approving.
 */
export interface PitchFact {
  /** Stable identifier, e.g. `post.title`. Safe to use as a React key. */
  readonly id: string;
  readonly label: string;
  /** The exact string that appears in the pitch. */
  readonly value: string;
  readonly source: FactSource;
  /** A URL where possible, otherwise the record the value was read from. */
  readonly provenance: string;
}

/* -------------------------------------------------------------------------- */
/* Inputs                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Everything we know about the post. Nullable fields are nullable on purpose —
 * a caller must decide what it holds rather than letting a template invent it.
 */
export interface PostFacts {
  readonly title: string;
  readonly url: string;
  /** ISO 8601, or null when the crawler found no trustworthy date. */
  readonly publishedAt: string | null;
  /** One-sentence pitchable insight, as shown in the Content Recovery Plan. */
  readonly insight: string;
  /** The single checkable claim (a number, a measured result). Null if none. */
  readonly keyClaim: string | null;
  /** Where the key claim can be verified. Falls back to the post URL. */
  readonly keyClaimSourceUrl: string | null;
}

export interface OpportunityFacts {
  readonly name: string;
  /** Host / editor, when the catalog record carries one. */
  readonly host: string | null;
  /** A specific recent episode, issue or resource-page title. */
  readonly recentItemTitle: string | null;
  readonly recentItemPublishedAt: string | null;
  /** Quote-request query text. Only used by `expert_quote`. */
  readonly requestQuery: string | null;
  /** Quote-request deadline, ISO 8601. Only used by `expert_quote`. */
  readonly requestDeadline: string | null;
  readonly homepageUrl: string | null;
}

export interface SpokespersonFacts {
  readonly name: string;
  readonly title: string;
  readonly bio: string;
}

export interface PitchGenerationInput {
  readonly kind: PitchKind;
  readonly post: PostFacts;
  readonly opportunity: OpportunityFacts;
  readonly spokesperson: SpokespersonFacts;
  /** Product asks for 2-3. Clamped to 1..4. */
  readonly maxAngles?: number;
}

export interface GeneratedPitch {
  readonly kind: PitchKind;
  /** Stored in `pitches.angle`. */
  readonly angle: PitchAngle;
  readonly angleLabel: string;
  readonly subject: string;
  readonly body: string;
  readonly factsUsed: readonly PitchFact[];
}

/** Default number of angles offered per post/opportunity pair. */
export const DEFAULT_MAX_ANGLES = 3;

/* -------------------------------------------------------------------------- */
/* Small deterministic text helpers                                            */
/* -------------------------------------------------------------------------- */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * Formats an ISO instant as a plain English date **in UTC**.
 *
 * Deliberately not `date-fns`/`toLocaleDateString`: both render in the host's
 * timezone, so the same pitch would differ between a developer's laptop and a
 * Vercel function. Pitch text has to be reproducible.
 */
export function formatDayUtc(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Trims and guarantees terminal punctuation, so templates can concatenate. */
function ensureSentence(text: string): string {
  const t = collapse(text);
  if (!t) return t;
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** First sentence of a bio, capped. Keeps pitches inside 120-180 words. */
function firstSentence(text: string, maxChars: number): string {
  const t = collapse(text);
  if (!t) return "";
  const match = /^(.*?[.!?])(\s|$)/.exec(t);
  const candidate = match ? match[1] : t;
  if (candidate.length <= maxChars) return ensureSentence(candidate);
  return ensureSentence(truncateAtWord(candidate, maxChars));
}

function truncateAtWord(text: string, maxChars: number): string {
  const t = collapse(text);
  if (t.length <= maxChars) return t;
  const cut = t.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > maxChars * 0.5 ? cut.slice(0, lastSpace) : cut).trimEnd();
}

/** Adds an ASCII ellipsis only when the string was actually shortened. */
function shorten(text: string, maxChars: number): string {
  const t = collapse(text);
  if (t.length <= maxChars) return t;
  return `${truncateAtWord(t, maxChars - 3).replace(/[.,;:]$/, "")}...`;
}

function firstName(fullName: string): string {
  const parts = collapse(fullName).split(" ");
  return parts.length > 0 && parts[0].length > 0 ? parts[0] : collapse(fullName);
}

/** Subject lines are folded at 78 columns in `.eml`; keep them well under. */
const MAX_SUBJECT_CHARS = 72;

/* -------------------------------------------------------------------------- */
/* Internal render context                                                     */
/* -------------------------------------------------------------------------- */

interface Ctx {
  readonly kind: PitchKind;
  readonly angle: PitchAngle;
  readonly post: PostFacts;
  readonly opp: OpportunityFacts;
  readonly person: SpokespersonFacts;
  /** Normalized once so `factsUsed` matching is exact. */
  readonly insight: string;
  readonly keyClaim: string | null;
  readonly bio: string;
  readonly postDate: string | null;
  readonly recentDate: string | null;
  readonly deadlineDate: string | null;
  /** The outlet-side hook: a recent title, or a quote request's query. */
  readonly hook: string | null;
}

function buildCtx(input: PitchGenerationInput, angle: PitchAngle): Ctx {
  const { kind, post, opportunity: opp, spokesperson: person } = input;
  const recentTitle = opp.recentItemTitle ? collapse(opp.recentItemTitle) : null;
  const requestQuery = opp.requestQuery ? collapse(opp.requestQuery) : null;
  return {
    kind,
    angle,
    post,
    opp,
    person,
    insight: ensureSentence(post.insight),
    keyClaim: post.keyClaim ? ensureSentence(post.keyClaim) : null,
    bio: firstSentence(person.bio, 160),
    postDate: formatDayUtc(post.publishedAt),
    recentDate: formatDayUtc(opp.recentItemPublishedAt),
    deadlineDate: formatDayUtc(opp.requestDeadline),
    hook: kind === "expert_quote" ? (requestQuery ?? recentTitle) : recentTitle,
  };
}

/** Which angles this pair can actually support, given the facts we hold. */
function availableAngles(ctx: Omit<Ctx, "angle">): PitchAngle[] {
  const out: PitchAngle[] = [];
  if (ctx.hook) out.push("recent_work_hook");
  if (ctx.keyClaim) out.push("data_first");
  if (ctx.insight) out.push("insight_first");
  if (ctx.bio) out.push("practitioner_lens");
  return out;
}

/* -------------------------------------------------------------------------- */
/* Copy                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Never "Hi there" — a generic salutation is one of the concrete signals
 * `spamRisk()` penalises, so the generator does not emit one.
 */
function salutation(ctx: Ctx): string {
  return ctx.opp.host
    ? `Hi ${firstName(ctx.opp.host)},`
    : `Hello ${ctx.opp.name} team,`;
}

function onDate(ctx: Ctx): string {
  return ctx.postDate ? ` on ${ctx.postDate}` : "";
}

function recentParen(ctx: Ctx): string {
  return ctx.recentDate ? ` (${ctx.recentDate})` : "";
}

/** Opens on the outlet's most recent episode / issue / page / request. */
function leadRecentWorkHook(ctx: Ctx): string {
  const t = ctx.post.title;
  const d = onDate(ctx);
  const hook = ctx.hook ?? "";
  const rp = recentParen(ctx);
  switch (ctx.kind) {
    case "podcast_guest":
      return `Your most recent episode is "${hook}"${rp}. I published "${t}"${d}, and it makes a related argument: ${ctx.insight}`;
    case "newsletter_link":
      return `Your latest issue was "${hook}"${rp}. I wrote "${t}"${d} on the same question, and its argument is this: ${ctx.insight}`;
    case "expert_quote":
      return `You are looking for sources on ${hook}. I have written on exactly that in "${t}"${d}. The argument: ${ctx.insight}`;
    case "resource_add":
      return `Your page "${hook}"${rp} collects work on this topic. One candidate for it is "${t}"${d}. The argument: ${ctx.insight}`;
  }
}

/** Opens on the post's single checkable claim. */
function leadDataFirst(ctx: Ctx): string {
  const t = ctx.post.title;
  const d = onDate(ctx);
  const claim = ctx.keyClaim ?? "";
  switch (ctx.kind) {
    case "podcast_guest":
      return `Here is a number I would be glad to defend on air: ${claim} It comes from "${t}"${d}.`;
    case "newsletter_link":
      return `One line from "${t}"${d} that might earn a slot in ${ctx.opp.name}: ${claim}`;
    case "expert_quote":
      return `The short version: ${claim} That figure is from "${t}"${d}, and I can walk you through the method behind it.`;
    case "resource_add":
      return `The reason "${t}"${d} might belong on your list: ${claim}`;
  }
}

/** Opens on the post's one-sentence argument. */
function leadInsightFirst(ctx: Ctx): string {
  const t = ctx.post.title;
  const d = onDate(ctx);
  switch (ctx.kind) {
    case "podcast_guest":
      return `I published "${t}"${d}. Its argument in one line: ${ctx.insight} It holds up better in conversation than it does on the page.`;
    case "newsletter_link":
      return `"${t}"${d} makes a single argument: ${ctx.insight} If that is useful to ${ctx.opp.name} readers, it is yours to link.`;
    case "expert_quote":
      return `${ctx.insight} That is the case I made in "${t}"${d}, and I can put it on the record for you.`;
    case "resource_add":
      return `"${t}"${d} argues one thing: ${ctx.insight} That is the whole case for adding it to your list.`;
  }
}

/** Opens by introducing the spokesperson and the job the argument comes from. */
function leadPractitionerLens(ctx: Ctx): string {
  const t = ctx.post.title;
  const d = onDate(ctx);
  const { name, title } = ctx.person;
  switch (ctx.kind) {
    case "podcast_guest":
      return `I am ${name}, ${title}. ${ctx.bio} I recently wrote "${t}"${d}: ${ctx.insight}`;
    case "newsletter_link":
      return `Quick note from ${name}, ${title}. ${ctx.bio} I wrote "${t}"${d}, and the argument is this: ${ctx.insight}`;
    case "expert_quote":
      return `I am ${name}, ${title}, so I can speak to this from the operator's side. ${ctx.bio} My write-up is "${t}"${d}: ${ctx.insight}`;
    case "resource_add":
      return `I am ${name}, ${title}. ${ctx.bio} I would like to put one page in front of you: "${t}"${d}. Its argument: ${ctx.insight}`;
  }
}

/**
 * The opening paragraph. Sentence structure genuinely differs per angle *and*
 * per kind — the point of offering angles is that the reviewer sees three
 * different emails, not three permutations of one.
 */
function lead(ctx: Ctx): string {
  switch (ctx.angle) {
    case "recent_work_hook":
      return leadRecentWorkHook(ctx);
    case "data_first":
      return leadDataFirst(ctx);
    case "insight_first":
      return leadInsightFirst(ctx);
    case "practitioner_lens":
      return leadPractitionerLens(ctx);
  }
}

function ask(ctx: Ctx): string {
  switch (ctx.kind) {
    case "podcast_guest":
      return ctx.angle === "data_first"
        ? "If that is a fit, I will send the method and two counter-arguments before we record."
        : "Format is yours, a full episode or a short segment. I will send three talking points before you commit to anything.";
    case "newsletter_link":
      return `The link is ${ctx.post.url}. There are no tracking parameters on it and no ask beyond a read.`;
    case "expert_quote":
      return `I can turn a quote around the same day, on the record, with a source for anything I claim. The full piece is ${ctx.post.url}.`;
    case "resource_add":
      return `The URL is ${ctx.post.url}. It is a plain page, with no gate and no signup.`;
  }
}

/** Product requirement: "Why this person?" is visible in every pitch. */
function whyPerson(ctx: Ctx): string {
  const { name, title } = ctx.person;
  switch (ctx.angle) {
    case "recent_work_hook":
      return `Why this person? ${name}, ${title}. ${ctx.bio}`;
    case "data_first":
      return `Why this person? The number is ${name}'s own work, and ${title} is the job it came out of. ${ctx.bio}`;
    case "insight_first":
      return `Why this person? ${name} wrote the piece and owns the argument in it: ${title}. ${ctx.bio}`;
    case "practitioner_lens":
      return `Why this person? ${name} is ${title}, which is where the argument comes from.`;
  }
}

/** Product requirement: "Why now?" is visible in every pitch. */
function whyNow(ctx: Ctx): string {
  if (ctx.kind === "expert_quote" && ctx.deadlineDate) {
    return `Why now? The request closes ${ctx.deadlineDate}, and the piece is already published, so nothing here has to be written from scratch.`;
  }
  switch (ctx.angle) {
    case "recent_work_hook":
      return ctx.recentDate
        ? `Why now? "${ctx.hook}" ran ${ctx.recentDate}, so ${ctx.opp.name} is on this topic right now.`
        : `Why now? "${ctx.hook}" is your most recent one, so ${ctx.opp.name} is on this topic right now.`;
    case "data_first":
      return ctx.postDate
        ? `Why now? The figure comes from work published ${ctx.postDate}. It is current, and I would rather put it in front of people while it still is.`
        : "Why now? The figure is current and the piece is already live, so nothing here is a draft.";
    case "insight_first":
      return ctx.postDate
        ? `Why now? It went out ${ctx.postDate}, which is recent enough to matter and settled enough that I am not pitching you a draft.`
        : "Why now? The piece is finished and live, so nothing here is speculative.";
    case "practitioner_lens":
      if (ctx.hook) {
        return `Why now? "${ctx.hook}"${recentParen(ctx)} shows ${ctx.opp.name} is publishing on this now.`;
      }
      return ctx.postDate
        ? `Why now? The piece went live ${ctx.postDate} and the question is still open.`
        : "Why now? The piece is live and I would rather place it while the question is still open.";
  }
}

function politeOut(ctx: Ctx): string {
  switch (ctx.kind) {
    case "podcast_guest":
      return "If it is not a fit, a one-line no is completely fine.";
    case "newsletter_link":
      return `If it is not right for ${ctx.opp.name}, no reply needed.`;
    case "expert_quote":
      return "If you have already filled this one, ignore me and I will watch for the next.";
    case "resource_add":
      return "If the page is closed to additions, just say so and I will leave it there.";
  }
}

function signature(ctx: Ctx): string {
  // ASCII on purpose: a generated pitch stays 7bit, so the exported .eml is
  // readable in a text editor instead of being base64-wrapped.
  return `${ctx.person.name}, ${ctx.person.title}`;
}

function rawSubject(ctx: Ctx): string {
  const t = ctx.post.title;
  const hook = ctx.hook ?? "";
  const claim = ctx.keyClaim ?? "";

  switch (ctx.angle) {
    case "recent_work_hook":
      return ctx.kind === "podcast_guest"
        ? `Guest idea after "${shorten(hook, 40)}"`
        : ctx.kind === "newsletter_link"
          ? `Follow-on to "${shorten(hook, 44)}"`
          : ctx.kind === "expert_quote"
            ? `Re: ${shorten(hook, 56)}`
            : `Addition for "${shorten(hook, 44)}"`;
    case "data_first":
      return ctx.kind === "podcast_guest"
        ? `Guest pitch: ${shorten(claim, 52)}`
        : ctx.kind === "newsletter_link"
          ? `A data point for ${ctx.opp.name}: ${shorten(claim, 40)}`
          : ctx.kind === "expert_quote"
            ? `Source with numbers: ${shorten(claim, 44)}`
            : `For your resource list: ${shorten(claim, 40)}`;
    case "insight_first":
      return ctx.kind === "podcast_guest"
        ? `Guest idea: ${shorten(t, 56)}`
        : ctx.kind === "newsletter_link"
          ? `Link suggestion for ${ctx.opp.name}: ${shorten(t, 36)}`
          : ctx.kind === "expert_quote"
            ? `Quote available: ${shorten(t, 48)}`
            : `Suggested addition: ${shorten(t, 46)}`;
    case "practitioner_lens":
      return ctx.kind === "podcast_guest"
        ? `${ctx.person.title} available for ${ctx.opp.name}`
        : ctx.kind === "newsletter_link"
          ? `From a ${ctx.person.title}: link idea for ${ctx.opp.name}`
          : ctx.kind === "expert_quote"
            ? `${ctx.person.title} available to comment`
            : `Resource suggestion from a ${ctx.person.title}`;
  }
}

function subjectLine(ctx: Ctx): string {
  return shorten(rawSubject(ctx), MAX_SUBJECT_CHARS);
}

function renderBody(ctx: Ctx): string {
  return [
    salutation(ctx),
    lead(ctx),
    ask(ctx),
    whyPerson(ctx),
    whyNow(ctx),
    politeOut(ctx),
    signature(ctx),
  ]
    .map((p) => collapse(p))
    .filter((p) => p.length > 0)
    .join("\n\n");
}

/* -------------------------------------------------------------------------- */
/* Provenance                                                                  */
/* -------------------------------------------------------------------------- */

interface FactCandidate extends PitchFact {
  /** Extra strings that also count as "this fact was used" (e.g. a first name). */
  readonly aliases?: readonly string[];
}

function candidateFacts(ctx: Ctx): FactCandidate[] {
  const postProvenance = ctx.post.url;
  const oppProvenance = ctx.opp.homepageUrl
    ? ctx.opp.homepageUrl
    : `Opportunity catalog record for ${ctx.opp.name}`;
  const personProvenance = "Campaign spokesperson profile";

  const out: FactCandidate[] = [
    {
      id: "post.title",
      label: "Post title",
      value: ctx.post.title,
      source: "post",
      provenance: postProvenance,
    },
    {
      id: "post.url",
      label: "Post URL",
      value: ctx.post.url,
      source: "post",
      provenance: postProvenance,
    },
    {
      id: "post.insight",
      label: "Pitchable insight",
      value: ctx.insight,
      source: "post",
      provenance: postProvenance,
    },
    {
      id: "spokesperson.name",
      label: "Spokesperson",
      value: ctx.person.name,
      source: "spokesperson",
      provenance: personProvenance,
      aliases: [firstName(ctx.person.name)],
    },
    {
      id: "spokesperson.title",
      label: "Spokesperson title",
      value: ctx.person.title,
      source: "spokesperson",
      provenance: personProvenance,
    },
    {
      id: "opportunity.name",
      label: "Outlet",
      value: ctx.opp.name,
      source: "opportunity",
      provenance: oppProvenance,
    },
  ];

  if (ctx.postDate) {
    out.push({
      id: "post.publishedAt",
      label: "Publication date",
      value: ctx.postDate,
      source: "post",
      provenance: `${postProvenance} (published ${ctx.post.publishedAt ?? "unknown"})`,
    });
  }
  if (ctx.keyClaim) {
    out.push({
      id: "post.keyClaim",
      label: "Key claim",
      value: ctx.keyClaim,
      source: "post",
      provenance: ctx.post.keyClaimSourceUrl ?? postProvenance,
    });
  }
  if (ctx.bio) {
    out.push({
      id: "spokesperson.bio",
      label: "Spokesperson background",
      value: ctx.bio,
      source: "spokesperson",
      provenance: personProvenance,
    });
  }
  if (ctx.opp.host) {
    out.push({
      id: "opportunity.host",
      label: "Host / editor",
      value: ctx.opp.host,
      source: "opportunity",
      provenance: oppProvenance,
      aliases: [firstName(ctx.opp.host)],
    });
  }
  if (ctx.opp.recentItemTitle) {
    out.push({
      id: "opportunity.recentItemTitle",
      label: "Recent episode / issue",
      value: collapse(ctx.opp.recentItemTitle),
      source: "opportunity",
      provenance: oppProvenance,
    });
  }
  if (ctx.recentDate) {
    out.push({
      id: "opportunity.recentItemPublishedAt",
      label: "Recent item date",
      value: ctx.recentDate,
      source: "opportunity",
      provenance: oppProvenance,
    });
  }
  if (ctx.opp.requestQuery) {
    out.push({
      id: "opportunity.requestQuery",
      label: "Quote request",
      value: collapse(ctx.opp.requestQuery),
      source: "opportunity",
      provenance: oppProvenance,
    });
  }
  if (ctx.deadlineDate) {
    out.push({
      id: "opportunity.requestDeadline",
      label: "Request deadline",
      value: ctx.deadlineDate,
      source: "opportunity",
      provenance: oppProvenance,
    });
  }
  return out;
}

/**
 * A fact is "used" only if it (or a declared alias) literally appears in the
 * rendered text. Derived rather than declared so the panel can never claim a
 * fact the copy does not actually contain.
 */
function usedFacts(ctx: Ctx, rendered: string): PitchFact[] {
  const haystack = rendered;
  const out: PitchFact[] = [];
  for (const candidate of candidateFacts(ctx)) {
    const needles = [candidate.value, ...(candidate.aliases ?? [])];
    const hit = needles.some((n) => n.length > 0 && haystack.includes(n));
    if (!hit) continue;
    const { id, label, value, source, provenance } = candidate;
    out.push({ id, label, value, source, provenance });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

/** Renders one angle. Returns null when the facts for that angle are missing. */
export function generatePitch(
  input: PitchGenerationInput,
  angle: PitchAngle,
): GeneratedPitch | null {
  const probe = buildCtx(input, angle);
  if (!availableAngles(probe).includes(angle)) return null;

  const ctx = probe;
  const subject = subjectLine(ctx);
  const body = renderBody(ctx);
  return {
    kind: ctx.kind,
    angle,
    angleLabel: PITCH_ANGLE_LABELS[angle],
    subject,
    body,
    factsUsed: usedFacts(ctx, `${subject}\n${body}`),
  };
}

/**
 * Produces the 2-3 distinct angles the reviewer chooses between.
 *
 * Angles are offered in `PITCH_ANGLES` order and capped at `maxAngles`. If the
 * facts only support one angle, one is returned — padding the list would mean
 * generating copy we cannot ground.
 */
export function generatePitches(
  input: PitchGenerationInput,
): readonly GeneratedPitch[] {
  const cap = Math.max(1, Math.min(input.maxAngles ?? DEFAULT_MAX_ANGLES, 4));
  const probe = buildCtx(input, "insight_first");
  const angles = availableAngles(probe).slice(0, cap);

  const out: GeneratedPitch[] = [];
  for (const angle of angles) {
    const pitch = generatePitch(input, angle);
    if (pitch) out.push(pitch);
  }
  return out;
}

/** Word count of a pitch body. Used by the studio's length meter and by spamRisk. */
export function wordCount(text: string): number {
  const t = collapse(text);
  return t.length === 0 ? 0 : t.split(" ").length;
}

/** Target range from the product brief: a real pitch is 120-180 words. */
export const PITCH_TARGET_WORDS = { min: 120, max: 180 } as const;
