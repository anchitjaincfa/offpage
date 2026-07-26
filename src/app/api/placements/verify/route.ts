import { NextResponse } from "next/server";
import { z } from "zod";

import { getPostsWithVerdicts, getSites } from "@/server/corpus/derive";
import { verifyPlacement } from "@/server/placements/verify";

/**
 * Fetches a live page with `node:dns` + `node:fs` behind it (address validation
 * and the corpus read), so this cannot run on the edge.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const verifyRequestSchema = z.object({
  siteSlug: z.string().trim().min(1).max(128),
  /** Must be a post in the captured corpus — see the comment on the handler. */
  targetUrl: z.string().trim().min(8).max(2048),
  /** The page that is supposed to carry the link. Arbitrary by definition. */
  placementUrl: z.string().trim().min(8).max(2048),
});

/**
 * Verifies one placement, for real.
 *
 * `targetUrl` is checked against the corpus rather than taken on trust. The
 * placement URL has to be arbitrary — that is the whole feature, and `safeFetch`
 * is what makes it safe — but the *target* is always a post this deployment
 * audited, so this endpoint cannot be pointed at two unrelated addresses and used
 * as a general-purpose link checker.
 */
export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Request body was not valid JSON." },
      { status: 400 },
    );
  }

  const parsed = verifyRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "The verification request is malformed.",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  const { siteSlug, targetUrl, placementUrl } = parsed.data;

  const sites = await getSites();
  if (!sites.some((site) => site.slug === siteSlug)) {
    return NextResponse.json(
      { error: `No site "${siteSlug}" exists in this corpus.` },
      { status: 404 },
    );
  }

  const posts = await getPostsWithVerdicts(siteSlug);
  const post = posts.find((candidate) => candidate.postUrl === targetUrl);
  if (!post) {
    return NextResponse.json(
      {
        error:
          "That target URL is not one of the posts this audit covers. A placement can only be verified against a post Offpage actually inspected.",
      },
      { status: 400 },
    );
  }

  const verification = await verifyPlacement({ placementUrl, targetUrl });

  return NextResponse.json(
    {
      verification,
      // Echoed back so the override the client renders quotes the audit's own
      // verdict rather than whatever the page happened to be holding.
      auditVerdict: post.verdict,
      postTitle: post.title,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
