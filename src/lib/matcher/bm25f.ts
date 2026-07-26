/**
 * A small, self-contained BM25F index over opportunity documents.
 *
 * WHY BM25F AND NOT EMBEDDINGS
 * ----------------------------
 * The architecture review killed "hashed embeddings": feature hashing is not semantic
 * embedding and would not have solved synonyms, only pretended to. BM25F is the honest
 * alternative — it is a lexical ranker that is very good at what it does and makes no
 * claim about meaning. Everything it cannot do (synonyms, morphology beyond the tiny
 * stemmer below, translation) is documented rather than papered over.
 *
 * THE SCORING FUNCTION
 * --------------------
 * Classic BM25F (Robertson & Zaragoza): per-field term frequencies are length-normalised
 * and boosted, summed into ONE pseudo-frequency, and only then saturated. Saturating each
 * field separately would let a term repeated in a long description out-score the same
 * term in the show title, which is exactly the failure BM25F was invented to fix.
 *
 *     tf̃(t,d) = Σ_f  boost_f · tf(t,d,f) / (1 − b + b · len(d,f) / avglen(f))
 *     score(q,d) = Σ_t  w(t) · idf(t) · tf̃(t,d) / (k₁ + tf̃(t,d))
 *
 * with `idf(t) = ln(1 + (N − df + 0.5) / (df + 0.5))` (the Lucene form, always positive,
 * so a term present in every document cannot drag a score negative).
 *
 * NORMALISATION TO 0-1
 * --------------------
 * The composite matcher needs a bounded lexical component. Normalising by the best score
 * in the candidate set would make scores incomparable between queries (a bad match in a
 * bad field would look perfect), so the divisor is instead a fixed, query-dependent
 * ceiling: what a document would score if the query's `CEILING_TERM_LIMIT` most valuable
 * matchable terms each appeared once in its title. Terms absent from the entire corpus
 * (df = 0) are excluded — no document could ever match them, so charging every document
 * for them would punish documents for the query's vocabulary. See `Bm25fIndex.ceiling`
 * for why the term limit exists and what it measurably fixed.
 */

/* -------------------------------------------------------------------------- */
/* Tokenisation                                                                */
/* -------------------------------------------------------------------------- */

/**
 * FUNCTION WORDS ONLY — pronouns, auxiliaries, prepositions, determiners, degree adverbs
 * and the bare numbers one/two/three.
 *
 * The restriction matters. A topical stopword list ("data", "web", "tools") silently
 * encodes editorial choices and quietly stops a lexical matcher from matching the things
 * it was built to match. A function-word list encodes only English grammar. The first
 * eval run made the case for having one at all: without it, the top "matched terms" for
 * a post about container runtimes were 'than', 'time' and 'each'.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  "a", "about", "above", "after", "again", "against", "all", "also", "am", "an", "and",
  "any", "are", "as", "at", "be", "because", "been", "before", "being", "below",
  "between", "both", "but", "by", "can", "cannot", "could", "did", "do", "does",
  "doing", "don", "down", "during", "each", "else", "few", "for", "from", "further",
  "had", "has", "have", "having", "he", "her", "here", "hers", "herself", "him",
  "himself", "his", "how", "i", "if", "in", "into", "is", "it", "its", "itself",
  "just", "me", "more", "most", "much", "many", "must", "my", "myself", "no", "nor",
  "not", "now", "of", "off", "on", "once", "one", "only", "or", "other", "others",
  "ought", "our", "ours", "ourselves", "out", "over", "own", "same", "shall", "she",
  "should", "so", "some", "such", "than", "that", "the", "their", "theirs", "them",
  "themselves", "then", "there", "these", "they", "this", "those", "three", "through",
  "to", "too", "two", "under", "until", "up", "very", "was", "we", "were", "what",
  "when", "where", "whether", "which", "while", "who", "whom", "why", "will", "with",
  "would", "you", "your", "yours", "yourself", "yourselves",

  // Non-topical general-purpose verbs, quantifiers and comparatives. These are not
  // function words in the strict grammatical sense, which is why they survived the
  // first pass — but they carry no subject matter, and in a 419-document catalogue
  // they are rare enough to clear the df/N discriminative test. Production proved
  // the point by rendering "Covers 'zero', 'know' and 'need'" next to a real number,
  // which makes the real number look invented too.
  //
  // Deliberately NOT added: domain terms that only look generic. "zero" and "trust"
  // stay, because "zero trust" is a security topic; "edge", "cloud" and "data" stay
  // for the same reason. The bar is "means nothing on its own in any domain".
  "know", "knows", "need", "needs", "want", "wants", "get", "gets", "got",
  "make", "makes", "made", "use", "used", "using", "take", "takes", "come", "comes",
  "give", "gives", "look", "looks", "thing", "things", "everything", "anything",
  "something", "nothing", "everyone", "someone", "way", "ways", "lot", "lots",
  "better", "best", "worse", "worst", "faster", "fastest", "slower", "bigger",
  "good", "great", "bad", "big", "small", "new", "old", "easy", "hard", "simple",
  "really", "actually", "maybe", "perhaps", "always", "never", "often", "sometimes",
  "let", "lets", "keep", "keeps", "put", "puts", "find", "finds", "help", "helps",
  "start", "starts", "stop", "stops", "going", "doesn", "isn", "aren", "wasn",
]);

/**
 * Tokens of one or two characters are dropped as noise ("re" from "they're", "vs", "3x")
 * unless they are one of these, where the short form is the real name of the thing.
 */
const SHORT_ALLOWLIST: ReadonlySet<string> = new Set([
  "ai",
  "ux",
  "go",
  "ml",
  "qa",
  "db",
  "vr",
  "ar",
]);

/**
 * Hand-built alias table — the poor man's substitute for a synonym model.
 *
 * An alias is REPLACED by its canonical tokens in both documents and queries, so
 * "devtools" and "developer tools" meet at the same terms. It is applied before stemming
 * so plural forms collapse consistently afterwards. Keep it short and obvious: every
 * entry is an editorial claim that two strings mean the same thing.
 */
const ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ["devtool", ["developer", "tools"]],
  ["devtools", ["developer", "tools"]],
  ["dev", ["developer"]],
  ["devs", ["developer"]],
  ["devrel", ["developer", "relations"]],
  ["devex", ["developer", "experience"]],
  ["dx", ["developer", "experience"]],
  ["ecommerce", ["commerce"]],
  ["webperf", ["web", "performance"]],
  ["perf", ["performance"]],
  ["js", ["javascript"]],
  ["ts", ["typescript"]],
  ["k8s", ["kubernetes"]],
  ["oss", ["open", "source"]],
  ["ux", ["user", "experience"]],
  ["llms", ["llm"]],
  // NOT included, deliberately: seo→search. Search-engine optimisation and in-product
  // search are different topics, and collapsing them sent every engineering post to the
  // SEO shows during eval.
]);

/**
 * A five-rule suffix stripper. NOT a stemmer in the Porter sense.
 *
 * Handles: -ies→-y, -sses→-ss, plural -s, -ing, -ed, plus collapsing a doubled final
 * consonant left behind by -ing/-ed.
 *
 * KNOWN LIMITS, since an under-documented stemmer is worse than none:
 *  - irregular plurals and verbs are untouched: "indices"≠"index", "built"≠"build"
 *  - Latinate forms are untouched: "analyses"≠"analysis"
 *  - it over-strips genuine words ending in the target suffixes: "ring"→"r" is prevented
 *    only by the minimum-stem length, so short words are left alone entirely
 *  - it is English-only. German and French shows in the corpus are effectively matched on
 *    raw tokens, which is the correct conservative behaviour: no false confidence.
 */
const MIN_STEM_LENGTH = 4;

function stripSuffix(token: string): string {
  if (token.length <= MIN_STEM_LENGTH) return token;

  if (token.endsWith("ies") && token.length >= 5) return `${token.slice(0, -3)}y`;
  if (token.endsWith("sses")) return token.slice(0, -2);
  // "ss", "us" and "is" endings are not plurals: business, status, analysis.
  if (token.endsWith("ss") || token.endsWith("us") || token.endsWith("is")) return token;
  if (token.endsWith("s")) {
    const stem = token.slice(0, -1);
    if (stem.length >= MIN_STEM_LENGTH) return stem;
  }
  if (token.endsWith("ing")) {
    const stem = token.slice(0, -3);
    if (stem.length >= MIN_STEM_LENGTH) return collapseDouble(stem);
  }
  if (token.endsWith("ed")) {
    const stem = token.slice(0, -2);
    if (stem.length >= MIN_STEM_LENGTH) return collapseDouble(stem);
  }
  return token;
}

/** "runn" → "run". Only for a doubled final consonant, never for "ss" or vowels. */
function collapseDouble(stem: string): string {
  const last = stem.slice(-1);
  const previous = stem.slice(-2, -1);
  if (last === previous && !"aeiousl".includes(last)) return stem.slice(0, -1);
  return stem;
}

const SPLIT_PATTERN = /[^\p{L}\p{N}+#]+/u;

export interface SurfaceToken {
  /** The indexed form: alias-expanded and suffix-stripped. */
  readonly token: string;
  /** The word as it appeared, lowercased. Used only to render human rationales. */
  readonly surface: string;
}

/**
 * Strip punctuation → split → drop stopwords and short noise → expand aliases →
 * suffix-strip, keeping the original word alongside each token.
 *
 * Note the ordering consequence: stopwords are removed BEFORE bigrams are formed, so
 * "state of the art" yields the bigram "state art". That is intentional (it makes phrase
 * matching robust to filler words) but it does mean a bigram is a proximity signal, not a
 * literal quoted phrase.
 */
export function tokenizeWithSurface(text: string): SurfaceToken[] {
  const cleaned = text.replace(/[‘’“”]/g, "");
  const out: SurfaceToken[] = [];
  for (const raw of cleaned.split(SPLIT_PATTERN)) {
    const lower = raw.toLowerCase();
    if (STOPWORDS.has(lower)) continue;
    if (
      lower.length <= 2 &&
      !SHORT_ALLOWLIST.has(lower) &&
      !ALIASES.has(lower)
    ) {
      continue;
    }
    const expansion = ALIASES.get(lower);
    if (expansion !== undefined) {
      for (const canonical of expansion) {
        out.push({ token: stripSuffix(canonical), surface: lower });
      }
    } else {
      out.push({ token: stripSuffix(lower), surface: lower });
    }
  }
  return out;
}

export function tokenize(text: string): string[] {
  return tokenizeWithSurface(text).map((entry) => entry.token);
}

/**
 * term → the words it came from, for rationale copy. Quoting a stem ("monitor") back at a
 * buyer who wrote "monitoring" looks like a bug, so the surface form is carried along.
 * Bigrams whose two tokens came from the same source word (an alias expansion) are
 * skipped: "devtools devtools" is not a phrase anyone wrote.
 */
export function surfaceForms(text: string): Map<string, string> {
  const tokens = tokenizeWithSurface(text);
  const map = new Map<string, string>();
  for (const entry of tokens) {
    if (!map.has(entry.token)) map.set(entry.token, entry.surface);
  }
  for (let i = 1; i < tokens.length; i += 1) {
    const previous = tokens[i - 1];
    const current = tokens[i];
    if (previous.surface === current.surface) continue;
    const key = `${previous.token} ${current.token}`;
    if (!map.has(key)) map.set(key, `${previous.surface} ${current.surface}`);
  }
  return map;
}

/** Adjacent token pairs, joined by a space. `["a","b","c"]` → `["a b","b c"]`. */
export function bigrams(tokens: readonly string[]): string[] {
  const pairs: string[] = [];
  for (let i = 1; i < tokens.length; i += 1) pairs.push(`${tokens[i - 1]} ${tokens[i]}`);
  return pairs;
}

/* -------------------------------------------------------------------------- */
/* Index                                                                       */
/* -------------------------------------------------------------------------- */

export type Bm25Field = "title" | "categories" | "recentTitles" | "description";

export const BM25_FIELDS: readonly Bm25Field[] = [
  "title",
  "categories",
  "recentTitles",
  "description",
];

/**
 * Field boosts, fixed by product decision (docs/PLAN_v2.md):
 * show/newsletter title ×5, categories ×4, recent episode/issue titles ×3, description ×1.
 */
export const FIELD_BOOSTS: Readonly<Record<Bm25Field, number>> = {
  title: 5,
  categories: 4,
  recentTitles: 3,
  description: 1,
};

/** Standard BM25 constants. k₁ controls saturation, b controls length normalisation. */
export const K1 = 1.2;
export const B = 0.75;

/**
 * The pseudo-frequency used to define a "perfect" match when normalising to 0-1: one
 * occurrence in a title of average length, i.e. exactly `FIELD_BOOSTS.title`. A document
 * can exceed it (the term also appears in the description, or the title is short), which
 * is why the normalised score is clamped at 1.
 */
export const TF_REFERENCE = FIELD_BOOSTS.title;

/** Phrase matches are a bonus, not a second vote — hence a fractional weight. */
export const BIGRAM_WEIGHT = 0.5;

/**
 * How many query terms define a "complete" match when normalising to 0-1. See
 * `Bm25fIndex.ceiling` for why this is capped rather than summed over the whole query.
 *
 * CALIBRATED, NOT GUESSED — was 8, which no real document could reach.
 *
 * Measured over the shipped corpus (170 posts × 419 opportunities, 3,323 pairs that
 * pass the hard gate), counting distinct unigram query terms a document actually
 * matches: median 1, p90 3, p95 4, p99 6, max 11. In the hand-labelled set the
 * strongest positive of all (The Content 10x Podcast against the social-metrics post)
 * matches 5 unigrams and 1 bigram. A ceiling of 8 therefore asked every document to
 * cover more of the query than the 99th-percentile document in the catalogue does, and
 * the normalised lexical score topped out at 0.376 (p99) — the reason the composite
 * could never approach 100.
 *
 * 5 is the measured "as good as it gets": exactly what the best hand-labelled positive
 * achieves. At 5, one corpus pair in 2,852 (0.04%) clamps at 1.0, so the top of the
 * scale is reachable without being crowded.
 *
 * Note this constant CANNOT change ordering: the ceiling is computed per query and is
 * identical for every candidate document, so it rescales a post's scores without
 * permuting them. precision@5 is provably unaffected by it; it exists so the 0-100
 * scale means something, and so a threshold can be set on that scale.
 */
export const CEILING_TERM_LIMIT = 5;

export interface OpportunityDocument {
  readonly id: string;
  /** Show or newsletter name. */
  readonly title: string;
  readonly categories: readonly string[];
  /** Recent episode or issue titles — the freshest evidence of what a show covers. */
  readonly recentTitles: readonly string[];
  readonly description: string;
}

export interface QueryTerm {
  readonly term: string;
  readonly isBigram: boolean;
  /** Query-side weight: title terms should outrank terms scraped from an excerpt. */
  readonly weight: number;
}

export interface TermContribution {
  readonly term: string;
  readonly isBigram: boolean;
  readonly idf: number;
  readonly contribution: number;
  readonly fields: readonly Bm25Field[];
}

export interface Bm25fScore {
  readonly docId: string;
  readonly raw: number;
  /** 0-1, comparable across queries. See the normalisation note at the top of the file. */
  readonly normalized: number;
  /** Distinct query terms that matched, ordered by how much they contributed. */
  readonly matchedTerms: readonly string[];
  readonly contributions: readonly TermContribution[];
  readonly fieldMatches: Readonly<Record<Bm25Field, readonly string[]>>;
  /** How many of the document's `recentTitles` contained at least one matched term. */
  readonly recentTitleHits: number;
  readonly recentTitleCount: number;
}

interface FieldIndex {
  /** term → frequency, unigrams and bigrams together. */
  readonly frequencies: ReadonlyMap<string, number>;
  /** Unigram count. Bigrams reuse it; the off-by-one is constant and normalises out. */
  readonly length: number;
}

interface IndexedDocument {
  readonly id: string;
  readonly fields: Readonly<Record<Bm25Field, FieldIndex>>;
  readonly recentTitleTokens: readonly ReadonlySet<string>[];
}

function indexField(texts: readonly string[]): FieldIndex {
  const frequencies = new Map<string, number>();
  let length = 0;
  for (const text of texts) {
    const tokens = tokenize(text);
    length += tokens.length;
    for (const token of tokens) {
      frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    }
    for (const pair of bigrams(tokens)) {
      frequencies.set(pair, (frequencies.get(pair) ?? 0) + 1);
    }
  }
  return { frequencies, length };
}

export class Bm25fIndex {
  private readonly documents: readonly IndexedDocument[];
  private readonly byId: ReadonlyMap<string, IndexedDocument>;
  private readonly documentFrequency: ReadonlyMap<string, number>;
  private readonly averageFieldLength: Readonly<Record<Bm25Field, number>>;
  private readonly idfCache = new Map<string, number>();

  constructor(documents: readonly OpportunityDocument[]) {
    const indexed: IndexedDocument[] = [];
    const documentFrequency = new Map<string, number>();
    const totals: Record<Bm25Field, number> = {
      title: 0,
      categories: 0,
      recentTitles: 0,
      description: 0,
    };

    for (const document of documents) {
      const fields: Record<Bm25Field, FieldIndex> = {
        title: indexField([document.title]),
        categories: indexField(document.categories),
        recentTitles: indexField(document.recentTitles),
        description: indexField([document.description]),
      };

      const seen = new Set<string>();
      for (const field of BM25_FIELDS) {
        totals[field] += fields[field].length;
        for (const term of fields[field].frequencies.keys()) seen.add(term);
      }
      for (const term of seen) {
        documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
      }

      indexed.push({
        id: document.id,
        fields,
        recentTitleTokens: document.recentTitles.map(
          (title) => new Set(tokenize(title)),
        ),
      });
    }

    const count = Math.max(1, indexed.length);
    this.documents = indexed;
    this.byId = new Map(indexed.map((document) => [document.id, document]));
    this.documentFrequency = documentFrequency;
    this.averageFieldLength = {
      // Guard against a zero divisor when a whole field is empty across the corpus.
      title: Math.max(1, totals.title / count),
      categories: Math.max(1, totals.categories / count),
      recentTitles: Math.max(1, totals.recentTitles / count),
      description: Math.max(1, totals.description / count),
    };
  }

  get size(): number {
    return this.documents.length;
  }

  /** `ln(1 + (N − df + 0.5) / (df + 0.5))`. Zero for terms absent from the corpus. */
  idf(term: string): number {
    const cached = this.idfCache.get(term);
    if (cached !== undefined) return cached;
    const df = this.documentFrequency.get(term) ?? 0;
    const value =
      df === 0
        ? 0
        : Math.log(1 + (this.documents.length - df + 0.5) / (df + 0.5));
    this.idfCache.set(term, value);
    return value;
  }

  /** Share of documents containing a term. The corpus-relative version of "generic". */
  documentRatio(term: string): number {
    if (this.documents.length === 0) return 0;
    return (this.documentFrequency.get(term) ?? 0) / this.documents.length;
  }

  /**
   * The divisor that turns a raw score into 0-1: the CEILING_TERM_LIMIT most valuable
   * matchable query terms, each appearing once in the document's title.
   *
   * The limit is the important part. A 4,000-word post yields 60+ query terms, and
   * requiring a document to cover all of them put every real match in the 0.15-0.30 band
   * — the first eval run produced a top score of 21/100 for a podcast whose most recent
   * episode was literally about the post's subject. Covering a post's `CEILING_TERM_LIMIT`
   * most distinctive terms is what "this show covers this topic" actually looks like; see
   * that constant for the measurement that fixes its value.
   *
   * Terms absent from the corpus (df = 0) are skipped: no document could match them, so
   * charging every document for them would punish documents for the query's vocabulary.
   */
  private ceiling(query: readonly QueryTerm[]): number {
    const saturation = TF_REFERENCE / (K1 + TF_REFERENCE);
    const values: number[] = [];
    for (const term of query) {
      const idf = this.idf(term.term);
      if (idf === 0) continue;
      values.push(
        term.weight * (term.isBigram ? BIGRAM_WEIGHT : 1) * idf * saturation,
      );
    }
    values.sort((a, b) => b - a);
    let total = 0;
    for (const value of values.slice(0, CEILING_TERM_LIMIT)) total += value;
    return total;
  }

  scoreDocument(docId: string, query: readonly QueryTerm[]): Bm25fScore | null {
    const document = this.byId.get(docId);
    if (document === undefined) return null;
    return this.scoreIndexed(document, query, this.ceiling(query));
  }

  /** Every document with a non-zero score, best first. */
  search(query: readonly QueryTerm[]): Bm25fScore[] {
    const ceiling = this.ceiling(query);
    const results: Bm25fScore[] = [];
    for (const document of this.documents) {
      const scored = this.scoreIndexed(document, query, ceiling);
      if (scored.raw > 0) results.push(scored);
    }
    // Ties broken by id so the ranking is stable and reproducible.
    return results.sort((a, b) => b.raw - a.raw || a.docId.localeCompare(b.docId));
  }

  private scoreIndexed(
    document: IndexedDocument,
    query: readonly QueryTerm[],
    ceiling: number,
  ): Bm25fScore {
    const fieldMatches: Record<Bm25Field, string[]> = {
      title: [],
      categories: [],
      recentTitles: [],
      description: [],
    };
    const contributions: TermContribution[] = [];
    const matchedUnigrams = new Set<string>();
    let raw = 0;

    // Distinct query terms only: repeating a term in the query must not double its idf.
    const seen = new Set<string>();

    for (const queryTerm of query) {
      if (seen.has(queryTerm.term)) continue;
      seen.add(queryTerm.term);

      const idf = this.idf(queryTerm.term);
      if (idf === 0) continue;

      let pseudoFrequency = 0;
      const fields: Bm25Field[] = [];
      for (const field of BM25_FIELDS) {
        const index = document.fields[field];
        const frequency = index.frequencies.get(queryTerm.term) ?? 0;
        if (frequency === 0) continue;
        fields.push(field);
        fieldMatches[field].push(queryTerm.term);
        const normalizer =
          1 - B + (B * index.length) / this.averageFieldLength[field];
        pseudoFrequency += (FIELD_BOOSTS[field] * frequency) / normalizer;
      }

      if (pseudoFrequency === 0) continue;

      const weight = queryTerm.weight * (queryTerm.isBigram ? BIGRAM_WEIGHT : 1);
      const contribution =
        weight * idf * (pseudoFrequency / (K1 + pseudoFrequency));
      raw += contribution;
      contributions.push({
        term: queryTerm.term,
        isBigram: queryTerm.isBigram,
        idf,
        contribution,
        fields,
      });
      if (!queryTerm.isBigram) matchedUnigrams.add(queryTerm.term);
    }

    contributions.sort((a, b) => b.contribution - a.contribution);

    let recentTitleHits = 0;
    for (const tokens of document.recentTitleTokens) {
      for (const term of matchedUnigrams) {
        if (tokens.has(term)) {
          recentTitleHits += 1;
          break;
        }
      }
    }

    return {
      docId: document.id,
      raw,
      normalized: ceiling === 0 ? 0 : Math.min(1, raw / ceiling),
      matchedTerms: contributions.map((entry) => entry.term),
      contributions,
      fieldMatches,
      recentTitleHits,
      recentTitleCount: document.recentTitleTokens.length,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Query construction                                                          */
/* -------------------------------------------------------------------------- */

export interface QueryPart {
  readonly text: string;
  /** Relative importance of this source of query terms. */
  readonly weight: number;
}

/**
 * Builds a weighted query from several sources (post title, topics, excerpt). A term
 * appearing in more than one part keeps its HIGHEST weight rather than accumulating, so a
 * word repeated in a long excerpt cannot outweigh the title.
 */
export function buildQuery(parts: readonly QueryPart[]): QueryTerm[] {
  const best = new Map<string, QueryTerm>();

  const consider = (term: string, isBigram: boolean, weight: number): void => {
    const existing = best.get(term);
    if (existing === undefined || weight > existing.weight) {
      best.set(term, { term, isBigram, weight });
    }
  };

  for (const part of parts) {
    const tokens = tokenize(part.text);
    for (const token of tokens) consider(token, false, part.weight);
    for (const pair of bigrams(tokens)) consider(pair, true, part.weight);
  }

  // Deterministic order: unigrams before bigrams, then alphabetical.
  return [...best.values()].sort(
    (a, b) =>
      Number(a.isBigram) - Number(b.isBigram) || a.term.localeCompare(b.term),
  );
}
