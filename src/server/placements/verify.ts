/**
 * Placement verification — the one place in this product that goes and looks.
 *
 * Everything else in Offpage reports what a captured snapshot said. This fetches
 * a live page the user names, parses it, and answers a single question: **is
 * there an anchor on it that actually points at this post?** That answer is the
 * only thing allowed to override a verdict, which is why it is established by
 * reading the HTML rather than by trusting a form field.
 *
 * ── Rules it inherits ───────────────────────────────────────────────────────
 *  - The fetch goes through `safeFetch`, the only network path in the app: HTTPS
 *    or HTTP on 80/443, every resolved address validated before every hop, three
 *    redirects, one 8-second budget, a capped body read incrementally.
 *  - robots.txt is consulted. Verification is a crawl of somebody else's page, so
 *    it is gated like one, and a disallow is reported as `blocked` — which is
 *    explicitly NOT "no link found".
 *  - `link_missing`, `page_gone`, `blocked` and `error` are four different facts
 *    and are never collapsed into one. Only `verified` moves anything.
 */
import { Parser } from "htmlparser2";

import type { VerificationStatus } from "@/contracts/placements";
import { createRobotsGate } from "@/lib/net/robots";
import { bodyText, safeFetch } from "@/lib/net/safe-fetch";

/** Anchors kept per page. Enough to prove the link; not enough to blow up a payload. */
const MAX_ANCHORS_RECORDED = 20;
/** A verification is interactive: the user is watching a spinner. */
const VERIFY_TIMEOUT_MS = 8_000;
/** Articles are small. A 1 MB cap keeps a hostile page from occupying a function. */
const VERIFY_MAX_BYTES = 1024 * 1024;

export interface AnchorObservation {
  /** The `href` exactly as written in the document. */
  readonly href: string;
  /** Resolved against `<base href>` or the final URL. */
  readonly resolvedUrl: string;
  readonly anchorText: string;
  /** The literal `rel` attribute, or null when the anchor carries none. */
  readonly rel: string | null;
  readonly relTokens: readonly string[];
  /**
   * True when `rel` does not contain `nofollow`. Reported alongside `sponsored`
   * and `ugc` rather than folded into them: all three are different declarations
   * and a tracker that shows only "dofollow: yes" hides two of them.
   */
  readonly isDofollow: boolean;
  readonly isSponsored: boolean;
  readonly isUgc: boolean;
}

export interface PlacementVerification {
  readonly status: VerificationStatus;
  readonly checkedAtIso: string;
  readonly placementUrl: string;
  readonly targetUrl: string;
  /** After redirects. Null when no HTTP exchange completed. */
  readonly finalUrl: string | null;
  readonly httpStatus: number | null;
  readonly redirects: readonly {
    readonly from: string;
    readonly to: string;
    readonly status: number;
  }[];
  readonly pageTitle: string | null;
  /** Anchors on the page that resolve to the target post. */
  readonly matches: readonly AnchorObservation[];
  readonly matchCount: number;
  /** Every `<a href>` on the page, matching or not. Context for a miss. */
  readonly totalLinks: number;
  /** Denormalised from the first match, mirroring `placement_verifications`. */
  readonly anchorText: string | null;
  readonly relAttributes: string | null;
  readonly isDofollow: boolean | null;
  readonly bytes: number | null;
  readonly elapsedMs: number | null;
  /** Plain English, addressed to the person who pasted the URL. */
  readonly detail: string;
}

/* -------------------------------------------------------------------------- */
/* URL comparison                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The comparison key: host without `www.`, path without a trailing slash.
 *
 * Scheme, query and fragment are deliberately ignored. A newsletter that links
 * `http://example.com/post/?utm_source=issue-14#intro` has linked the post, and
 * an equality test that says otherwise would report a real placement as missing —
 * the expensive direction of a false answer here.
 */
export function comparisonKey(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const path = url.pathname.replace(/\/+$/, "");
    return `${host}${path === "" ? "/" : path}`;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Parsing                                                                     */
/* -------------------------------------------------------------------------- */

interface ParsedPage {
  readonly title: string | null;
  readonly matches: readonly AnchorObservation[];
  readonly matchCount: number;
  readonly totalLinks: number;
}

function relTokensOf(rel: string | null): string[] {
  if (!rel) return [];
  return rel
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((token) => token.length > 0);
}

/**
 * Streams the document once, collecting anchors that resolve to `targetUrl`.
 *
 * `htmlparser2` rather than a regex because an `href` can be single-quoted,
 * unquoted, entity-encoded or split across lines, and because `<base href>` moves
 * the resolution root for every relative link on the page.
 */
export function findAnchors(
  html: string,
  baseUrl: string,
  targetUrl: string,
): ParsedPage {
  const targetKey = comparisonKey(targetUrl);
  const matches: AnchorObservation[] = [];

  let resolutionBase = baseUrl;
  let totalLinks = 0;
  let matchCount = 0;
  // An array rather than a `string | null` let: the value is assigned inside a
  // parser callback, and a captured union read back in this scope is exactly the
  // shape that trips control-flow narrowing.
  const titles: string[] = [];

  let inTitle = false;
  let titleText = "";

  let openHref: string | null = null;
  let openRel: string | null = null;
  let anchorText = "";
  let inAnchor = false;

  const closeAnchor = (): void => {
    if (!inAnchor) return;
    inAnchor = false;
    const href = openHref;
    openHref = null;
    const rel = openRel;
    openRel = null;
    const text = anchorText.replace(/\s+/g, " ").trim();
    anchorText = "";
    if (!href) return;

    let resolved: string;
    try {
      resolved = new URL(href, resolutionBase).href;
    } catch {
      return;
    }
    if (targetKey === null || comparisonKey(resolved) !== targetKey) return;

    matchCount += 1;
    if (matches.length >= MAX_ANCHORS_RECORDED) return;

    const tokens = relTokensOf(rel);
    matches.push({
      href,
      resolvedUrl: resolved,
      // An image-only link legitimately has no text; say so rather than "".
      anchorText: text.length > 0 ? text : "(no anchor text — image or empty link)",
      rel,
      relTokens: tokens,
      isDofollow: !tokens.includes("nofollow"),
      isSponsored: tokens.includes("sponsored"),
      isUgc: tokens.includes("ugc"),
    });
  };

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === "base" && typeof attribs.href === "string") {
          try {
            resolutionBase = new URL(attribs.href, baseUrl).href;
          } catch {
            // A malformed <base> is ignored; the final URL stays the root.
          }
          return;
        }
        if (name === "title") {
          inTitle = true;
          titleText = "";
          return;
        }
        if (name !== "a") return;
        // Nested anchors are invalid HTML but do occur; close the outer one
        // rather than silently discarding both.
        closeAnchor();
        if (typeof attribs.href !== "string") return;
        totalLinks += 1;
        inAnchor = true;
        openHref = attribs.href;
        openRel = typeof attribs.rel === "string" ? attribs.rel : null;
        anchorText = "";
      },
      ontext(chunk) {
        if (inTitle) titleText += chunk;
        if (inAnchor) anchorText += chunk;
      },
      onclosetag(name) {
        if (name === "title") {
          inTitle = false;
          const trimmed = titleText.replace(/\s+/g, " ").trim();
          if (titles.length === 0 && trimmed.length > 0) titles.push(trimmed);
          return;
        }
        if (name === "a") closeAnchor();
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );

  parser.write(html);
  parser.end();
  // An unterminated final anchor still counts.
  closeAnchor();

  return {
    title: titles.length > 0 ? titles[0] : null,
    matches,
    matchCount,
    totalLinks,
  };
}

/* -------------------------------------------------------------------------- */
/* Verification                                                                */
/* -------------------------------------------------------------------------- */

function isHtml(contentType: string | null): boolean {
  if (!contentType) return true; // No declaration: try to parse it.
  const type = contentType.split(";")[0].trim().toLowerCase();
  return (
    type === "text/html" ||
    type === "application/xhtml+xml" ||
    type === "application/xml" ||
    type === "text/xml"
  );
}

function base(
  placementUrl: string,
  targetUrl: string,
  checkedAtIso: string,
): Omit<PlacementVerification, "status" | "detail"> {
  return {
    checkedAtIso,
    placementUrl,
    targetUrl,
    finalUrl: null,
    httpStatus: null,
    redirects: [],
    pageTitle: null,
    matches: [],
    matchCount: 0,
    totalLinks: 0,
    anchorText: null,
    relAttributes: null,
    isDofollow: null,
    bytes: null,
    elapsedMs: null,
  };
}

/**
 * Fetches the placement page and decides whether it really carries the link.
 *
 * Never throws for ordinary internet weather: a timeout, a 404 and a robots
 * disallow are all outcomes, each with its own status and its own sentence.
 */
export async function verifyPlacement(args: {
  readonly placementUrl: string;
  readonly targetUrl: string;
  readonly now?: Date;
}): Promise<PlacementVerification> {
  const checkedAtIso = (args.now ?? new Date()).toISOString();
  const skeleton = base(args.placementUrl, args.targetUrl, checkedAtIso);

  if (comparisonKey(args.targetUrl) === null) {
    return {
      ...skeleton,
      status: "error",
      detail:
        "The target post URL is not an absolute http(s) address, so there is nothing to compare an anchor against.",
    };
  }
  if (comparisonKey(args.placementUrl) === null) {
    return {
      ...skeleton,
      status: "error",
      detail:
        "That placement URL is not an absolute http(s) address. Paste the full address of the page that carries the link.",
    };
  }

  const result = await safeFetch(args.placementUrl, {
    timeoutMs: VERIFY_TIMEOUT_MS,
    maxBytes: VERIFY_MAX_BYTES,
    robots: createRobotsGate(),
  });

  if (result.kind === "robots_denied") {
    return {
      ...skeleton,
      status: "blocked",
      detail: `robots.txt would not let us fetch this page (${result.detail}). We do not crawl around a disallow, so nothing was established either way — this is not "no link found".`,
    };
  }

  if (result.kind === "blocked_by_policy") {
    return {
      ...skeleton,
      status: "blocked",
      detail: `The outbound network policy refused this address (${result.reason}: ${result.detail}). Only public http(s) hosts on ports 80 and 443 are fetched.`,
    };
  }

  if (result.kind === "timeout") {
    return {
      ...skeleton,
      status: "error",
      detail: `The page did not respond within ${result.timeoutMs} ms. Absence of a link was never established — try again.`,
    };
  }

  if (result.kind === "too_large") {
    return {
      ...skeleton,
      status: "error",
      detail: `The page exceeded the ${result.limitBytes} byte read cap (we stopped after ${result.observedBytes}), so it was never fully parsed and no conclusion is drawn from it.`,
    };
  }

  if (result.kind === "network_error") {
    return {
      ...skeleton,
      status: "error",
      detail: `The request failed: ${result.detail}. Nothing about the link was established.`,
    };
  }

  const transport = {
    ...skeleton,
    finalUrl: result.finalUrl,
    httpStatus: result.status,
    redirects: result.redirects.map((hop) => ({
      from: hop.from,
      to: hop.to,
      status: hop.status,
    })),
    bytes: result.bytes.byteLength,
    elapsedMs: result.elapsedMs,
  };

  if (result.kind === "http_error") {
    if (result.status === 404 || result.status === 410) {
      return {
        ...transport,
        status: "page_gone",
        detail: `The server answered HTTP ${result.status}. The page is not there, so there is no placement to verify.`,
      };
    }
    if (result.status === 401 || result.status === 403 || result.status === 429) {
      return {
        ...transport,
        status: "blocked",
        detail: `The server answered HTTP ${result.status}. It refused us rather than telling us anything about the page, so nothing was established.`,
      };
    }
    return {
      ...transport,
      status: "error",
      detail: `The server answered HTTP ${result.status} ${result.statusText}. Absence of a link was never established.`,
    };
  }

  const contentType = result.headers.get("content-type");
  if (!isHtml(contentType)) {
    return {
      ...transport,
      status: "error",
      detail: `The response was ${contentType ?? "an unlabelled type"}, not an HTML document, so there was nothing to parse for anchors.`,
    };
  }

  const parsed = findAnchors(bodyText(result), result.finalUrl, args.targetUrl);
  const first = parsed.matches[0] ?? null;

  const withPage = {
    ...transport,
    pageTitle: parsed.title,
    matches: parsed.matches,
    matchCount: parsed.matchCount,
    totalLinks: parsed.totalLinks,
    anchorText: first?.anchorText ?? null,
    relAttributes: first?.rel ?? null,
    isDofollow: first?.isDofollow ?? null,
  };

  if (parsed.matchCount === 0) {
    return {
      ...withPage,
      status: "link_missing",
      detail: `The page loaded (HTTP ${result.status}) and parsed cleanly. Of its ${parsed.totalLinks} links, none resolves to this post. Query strings and trailing slashes were ignored in the comparison, so a tracked link would still have matched.`,
    };
  }

  const followed = parsed.matches.filter((anchor) => anchor.isDofollow).length;
  return {
    ...withPage,
    status: "verified",
    detail: `Found ${parsed.matchCount} ${parsed.matchCount === 1 ? "anchor" : "anchors"} on this page resolving to the post, out of ${parsed.totalLinks} links total. ${followed} of them ${followed === 1 ? "carries" : "carry"} no rel="nofollow".`,
  };
}
