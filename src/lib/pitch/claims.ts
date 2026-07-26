/**
 * Claim detection — the machinery behind "claims requiring evidence are LOCKED
 * until sourced" (docs/DEBATE_round2_product.md, Guardrails).
 *
 * The rule we enforce is narrow on purpose: a sentence that asserts something a
 * journalist could check — a number, a percentage, a superlative, a research
 * finding — must be traceable to a fact we hold. Everything else is opinion or
 * an offer, and we do not police it.
 *
 * The check is deliberately conservative in the direction of *blocking*. A
 * false positive costs the user one click to attach a source; a false negative
 * puts an unverifiable number in a stranger's inbox under a client's name.
 *
 * Pure and synchronous — no I/O, no model.
 */
import type { PitchFact } from "./generate";

/** Why a sentence was flagged. Shown next to the locked claim in the studio. */
export const CLAIM_SIGNALS = [
  /** A bare number or quantity ("2,300 teams", "3.8x"). */
  "number",
  /** A percentage ("87%", "87 percent"). */
  "percentage",
  /** Money ("$38,400"). */
  "currency",
  /** A superlative or category-leadership claim ("the leading", "fastest"). */
  "superlative",
  /** A research assertion ("we found that", "our data shows"). */
  "research_assertion",
  /** A ranking claim ("#1", "number one", "top 3"). */
  "ranking",
] as const;

export type ClaimSignal = (typeof CLAIM_SIGNALS)[number];

export interface DetectedClaim {
  /** The sentence exactly as it appears in the body. */
  readonly sentence: string;
  readonly signals: readonly ClaimSignal[];
  /** The checkable tokens we extracted, e.g. `["87%", "leading"]`. */
  readonly tokens: readonly string[];
  /** `factsUsed` ids that cover this sentence. Empty means unsourced. */
  readonly sourcedBy: readonly string[];
  /** True when every extracted token is covered by a fact. */
  readonly sourced: boolean;
}

export interface ClaimAnalysis {
  readonly claims: readonly DetectedClaim[];
  /** Sentences that must be sourced before the pitch may leave `draft`. */
  readonly unsourcedClaims: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* Lexicons                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Superlatives and category-leadership words. These assert a comparison against
 * a field we have not measured, so they are checkable claims even without a
 * number attached. The deterministic generator never emits any of them.
 */
export const SUPERLATIVE_TERMS: readonly string[] = [
  "best",
  "biggest",
  "definitive",
  "fastest",
  "finest",
  "foremost",
  "greatest",
  "industry-leading",
  "largest",
  "leading",
  "most popular",
  "most trusted",
  "premier",
  "revolutionary",
  "unmatched",
  "unparalleled",
  "unrivaled",
  "unrivalled",
  "world-class",
];

/** Phrases that assert a research finding. */
const RESEARCH_PATTERNS: readonly RegExp[] = [
  /\bwe (found|discovered|measured|analy[sz]ed|surveyed|benchmarked|tested)\b/i,
  /\bour (research|data|analysis|study|survey|benchmark)s? (show|shows|found|indicates|proves)\b/i,
  /\b(studies|research|data) (show|shows|prove|proves|indicate|indicates)\b/i,
  /\bproven to\b/i,
  /\baccording to (our|my) (research|data|analysis|study)\b/i,
];

const RANKING_PATTERNS: readonly RegExp[] = [
  /#\s?\d+/,
  /\bnumber one\b/i,
  /\btop\s?\d+\b/i,
  /\brank(?:ed|s)? (?:first|#?\s?\d+)\b/i,
];

/* -------------------------------------------------------------------------- */
/* Sentence splitting                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Abbreviations that end in a period but do not end a sentence. Kept short —
 * over-splitting only makes the flagged span smaller, never wrong.
 */
const ABBREVIATIONS: readonly string[] = [
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "inc",
  "ltd",
  "co",
  "e.g",
  "i.e",
  "u.s",
  "approx",
  "fig",
  "no",
];

/** Splits a pitch body into sentences. Paragraph breaks always split. */
export function splitSentences(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;

    let start = 0;
    for (let i = 0; i < trimmedLine.length; i += 1) {
      const ch = trimmedLine[i];
      if (ch !== "." && ch !== "!" && ch !== "?") continue;

      // `charAt` yields "" past the end, so end-of-line needs no special case.
      const next = trimmedLine.charAt(i + 1);
      // A terminator must be followed by whitespace or end-of-line.
      if (next !== "" && !/\s/.test(next)) continue;

      const candidate = trimmedLine.slice(start, i + 1).trim();
      const lastWord = /([A-Za-z.]+)\.$/.exec(candidate);
      if (
        ch === "." &&
        lastWord &&
        ABBREVIATIONS.includes(lastWord[1].toLowerCase())
      ) {
        continue;
      }
      // A single trailing initial ("J.") is not a sentence end either.
      if (ch === "." && /(?:^|\s)[A-Za-z]\.$/.test(candidate)) continue;

      if (candidate) out.push(candidate);
      start = i + 1;
    }
    const tail = trimmedLine.slice(start).trim();
    if (tail) out.push(tail);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Token extraction                                                            */
/* -------------------------------------------------------------------------- */

/** Normalizes a token for comparison: lowercase, no thousands separators. */
function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Extracts checkable tokens from a sentence, along with why each was extracted.
 *
 * Only *numeric* and *lexical* assertions count. Ordinary words are ignored,
 * which is why "I would be glad to come on the show" is never a claim.
 */
function extractTokens(sentence: string): {
  tokens: string[];
  signals: ClaimSignal[];
} {
  const tokens: string[] = [];
  const signals = new Set<ClaimSignal>();

  for (const m of sentence.matchAll(/\$\s?\d[\d,]*(?:\.\d+)?[kmb]?/gi)) {
    tokens.push(m[0]);
    signals.add("currency");
  }
  for (const m of sentence.matchAll(
    /\d[\d,]*(?:\.\d+)?\s?(?:%|percent\b|percentage points?\b)/gi,
  )) {
    tokens.push(m[0]);
    signals.add("percentage");
  }
  // Bare quantities, including multipliers like "3.8x".
  for (const m of sentence.matchAll(/\b\d[\d,]*(?:\.\d+)?x?\b/gi)) {
    tokens.push(m[0]);
    signals.add("number");
  }
  for (const term of SUPERLATIVE_TERMS) {
    const re = new RegExp(`\\b${term.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\b`, "i");
    const m = re.exec(sentence);
    if (m) {
      tokens.push(m[0]);
      signals.add("superlative");
    }
  }
  for (const pattern of RESEARCH_PATTERNS) {
    const m = pattern.exec(sentence);
    if (m) {
      tokens.push(m[0]);
      signals.add("research_assertion");
    }
  }
  for (const pattern of RANKING_PATTERNS) {
    const m = pattern.exec(sentence);
    if (m) {
      tokens.push(m[0]);
      signals.add("ranking");
    }
  }

  // De-duplicate on the normalized form while keeping the first spelling.
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const token of tokens) {
    const key = normalizeToken(token);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    unique.push(token);
  }
  return { tokens: unique, signals: [...signals] };
}

/* -------------------------------------------------------------------------- */
/* Sourcing                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A token is sourced when its normalized form appears inside a fact's value.
 * A whole sentence is sourced only when EVERY extracted token is sourced —
 * a paragraph that mixes a real figure with an invented one stays locked.
 */
function factsCovering(
  token: string,
  facts: readonly PitchFact[],
): PitchFact[] {
  const needle = normalizeToken(token);
  return facts.filter((f) => normalizeToken(f.value).includes(needle));
}

/**
 * Detects checkable sentences in a pitch body and marks which ones are backed
 * by `factsUsed`.
 *
 * @param acknowledgedClaims sentences the user has attached a source to by
 *   hand. These are treated as sourced — that is the "unlock" action in the UI.
 */
export function detectClaims(
  body: string,
  factsUsed: readonly PitchFact[] = [],
  acknowledgedClaims: readonly string[] = [],
): ClaimAnalysis {
  const acknowledged = new Set(
    acknowledgedClaims.map((c) => c.replace(/\s+/g, " ").trim()),
  );

  const claims: DetectedClaim[] = [];
  for (const sentence of splitSentences(body)) {
    const { tokens, signals } = extractTokens(sentence);
    if (tokens.length === 0) continue;

    const sourcedBy = new Set<string>();
    let allCovered = true;
    for (const token of tokens) {
      const covering = factsCovering(token, factsUsed);
      if (covering.length === 0) {
        allCovered = false;
        continue;
      }
      for (const fact of covering) sourcedBy.add(fact.id);
    }

    const sourced = allCovered || acknowledged.has(sentence);
    claims.push({
      sentence,
      signals,
      tokens,
      sourcedBy: [...sourcedBy],
      sourced,
    });
  }

  return {
    claims,
    unsourcedClaims: claims.filter((c) => !c.sourced).map((c) => c.sentence),
  };
}

/**
 * Convenience wrapper for the guardrail engine and the `pitches.unsourced_claims`
 * column: just the sentences that are still locked.
 */
export function findUnsourcedClaims(
  body: string,
  factsUsed: readonly PitchFact[] = [],
  acknowledgedClaims: readonly string[] = [],
): readonly string[] {
  return detectClaims(body, factsUsed, acknowledgedClaims).unsourcedClaims;
}

/** Superlatives present in a body. Reused by `spamRisk()`. */
export function findSuperlatives(text: string): readonly string[] {
  const out: string[] = [];
  for (const term of SUPERLATIVE_TERMS) {
    const re = new RegExp(`\\b${term.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\b`, "gi");
    for (const m of text.matchAll(re)) out.push(m[0]);
  }
  return out;
}
