"use client";

/**
 * The placement tracker.
 *
 * Two things happen here. The board moves a pairing along the pipeline, which is
 * bookkeeping. And the verifier goes and reads somebody else's page, which is
 * proof — the only thing in this product allowed to change what a post's verdict
 * currently says.
 *
 * ── The override, and why it is not an edit ─────────────────────────────────
 * A terminal audit is immutable (see `AUDIT_TRANSITIONS` in `@/contracts/audit`).
 * When a placement verifies, we do NOT rewrite the post's verdict. We record an
 * override on top of it and render both: what the audit concluded, on the date it
 * concluded it, and what is true now, with the verified placement that makes it
 * true. A reader can always see the original claim and the reason it was
 * superseded.
 *
 * State is session-scoped — this build ships no database — and the screen says
 * so. The verification itself is not: `/api/placements/verify` really fetches.
 */

import { useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  History,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";

import type { Verdict } from "@/contracts/audit";
import {
  PLACEMENT_STAGES,
  PLACEMENT_STAGE_PRESENTATION,
  VERIFICATION_STATUS_PRESENTATION,
  movesVerdict,
  type PlacementStage,
  type VerificationStatus,
} from "@/contracts/placements";
import { Badge, VerdictBadge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

import { OPPORTUNITY_KIND_LABELS } from "../../_data/labels";
import { formatDate, shortenUrl } from "../../_data/format";
import type {
  PlacementBoardData,
  PlacementVerification,
} from "../../_data/placements";

/* -------------------------------------------------------------------------- */
/* Session state                                                               */
/* -------------------------------------------------------------------------- */

interface PlacementRecord {
  readonly id: string;
  readonly postUrl: string;
  readonly postTitle: string;
  readonly outletName: string | null;
  readonly outletKindLabel: string | null;
  readonly outletHomepageUrl: string | null;
  readonly matchScore: number | null;
  readonly matchRationale: string | null;
  readonly stage: PlacementStage;
  readonly placementUrl: string | null;
  readonly pageTitle: string | null;
  /** Where the row came from: the matcher, or a person pasting a URL. */
  readonly origin: "matcher" | "manual";
}

interface VerificationRecord extends PlacementVerification {
  readonly id: string;
}

/**
 * A post whose current answer differs from the audit's, and the verified
 * placement that makes it differ. Derived on every render — never written back
 * onto the audit, which is immutable by design.
 */
interface VerdictOverride {
  readonly postUrl: string;
  readonly placement: PlacementRecord;
  readonly verification: VerificationRecord;
}

const STAGE_BADGE: Record<PlacementStage, BadgeVariant> = {
  queued: "secondary",
  pitched: "accent",
  replied: "accent",
  booked: "warning",
  live: "warning",
  verified: "success",
};

const STATUS_BADGE: Record<VerificationStatus, BadgeVariant> = {
  verified: "success",
  link_missing: "danger",
  page_gone: "danger",
  blocked: "warning",
  error: "warning",
};

export interface PlacementBoardProps {
  data: PlacementBoardData;
  siteSlug: string;
}

export function PlacementBoard({ data, siteSlug }: PlacementBoardProps) {
  const [placements, setPlacements] = useState<readonly PlacementRecord[]>(() =>
    data.seeds.map((seed) => ({
      id: seed.id,
      postUrl: seed.postUrl,
      postTitle: seed.postTitle,
      outletName: seed.outletName,
      outletKindLabel: OPPORTUNITY_KIND_LABELS[seed.outletKind],
      outletHomepageUrl: seed.outletHomepageUrl,
      matchScore: seed.matchScore,
      matchRationale: seed.matchRationale,
      stage: "queued",
      placementUrl: null,
      pageTitle: null,
      origin: "matcher",
    })),
  );
  const [historyById, setHistoryById] = useState<
    Record<string, readonly VerificationRecord[]>
  >({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const postsByUrl = useMemo(
    () => new Map(data.posts.map((post) => [post.postUrl, post])),
    [data.posts],
  );

  /**
   * The override layer. Derived, never stored on top of the audit: a post appears
   * here only because a verification we performed said `verified`.
   */
  const overrides = useMemo<readonly VerdictOverride[]>(() => {
    const byPost = new Map<string, VerdictOverride>();
    for (const placement of placements) {
      const history = historyById[placement.id] ?? [];
      const latestVerified = [...history]
        .reverse()
        .find((entry) => movesVerdict(entry.status));
      if (!latestVerified) continue;
      // The first verified placement carries the explanation; any others stay
      // listed under their own card.
      if (byPost.has(placement.postUrl)) continue;
      byPost.set(placement.postUrl, {
        postUrl: placement.postUrl,
        placement,
        verification: latestVerified,
      });
    }
    return [...byPost.values()];
  }, [placements, historyById]);

  async function verify(
    placementId: string,
    postUrl: string,
    placementUrl: string,
  ): Promise<VerificationRecord | null> {
    setBusyId(placementId);
    setError(null);
    try {
      const response = await fetch("/api/placements/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteSlug, targetUrl: postUrl, placementUrl }),
      });
      const payload: unknown = await response.json().catch(() => null);

      if (!response.ok) {
        setError(readError(payload, response.status));
        return null;
      }

      const verification = readVerification(payload);
      if (!verification) {
        setError(
          "The verifier answered with a payload this screen could not read. Nothing was recorded.",
        );
        return null;
      }

      const record: VerificationRecord = {
        ...verification,
        id: `${placementId}-${verification.checkedAtIso}`,
      };
      setHistoryById((current) => ({
        ...current,
        [placementId]: [...(current[placementId] ?? []), record],
      }));
      return record;
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `The verification request never completed: ${caught.message}`
          : "The verification request never completed.",
      );
      return null;
    } finally {
      setBusyId(null);
    }
  }

  /** A verified page moves the row to `verified`; anything else moves it to `live`. */
  function stageAfter(status: VerificationStatus): PlacementStage {
    return movesVerdict(status) ? "verified" : "live";
  }

  async function attachUrl(placement: PlacementRecord, url: string) {
    const record = await verify(placement.id, placement.postUrl, url);
    setPlacements((current) =>
      current.map((entry) =>
        entry.id === placement.id
          ? {
              ...entry,
              placementUrl: url,
              pageTitle: record?.pageTitle ?? entry.pageTitle,
              stage: record ? stageAfter(record.status) : entry.stage,
            }
          : entry,
      ),
    );
  }

  async function addPlacement(args: {
    postUrl: string;
    placementUrl: string;
    outletName: string;
  }) {
    const post = postsByUrl.get(args.postUrl);
    if (!post) return;
    const id = `manual:${args.postUrl}::${args.placementUrl}`;
    const record: PlacementRecord = {
      id,
      postUrl: args.postUrl,
      postTitle: post.title,
      outletName: args.outletName.trim().length > 0 ? args.outletName.trim() : null,
      outletKindLabel: null,
      outletHomepageUrl: null,
      matchScore: null,
      matchRationale: null,
      stage: "live",
      placementUrl: args.placementUrl,
      pageTitle: null,
      origin: "manual",
    };
    setPlacements((current) =>
      current.some((entry) => entry.id === id) ? current : [record, ...current],
    );
    const verification = await verify(id, args.postUrl, args.placementUrl);
    setPlacements((current) =>
      current.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              pageTitle: verification?.pageTitle ?? null,
              stage: verification ? stageAfter(verification.status) : entry.stage,
            }
          : entry,
      ),
    );
  }

  function setStage(placementId: string, stage: PlacementStage) {
    setPlacements((current) =>
      current.map((entry) =>
        entry.id === placementId ? { ...entry, stage } : entry,
      ),
    );
  }

  return (
    <div className="space-y-6">
      <AddPlacementForm
        posts={data.posts}
        busy={busyId !== null}
        onSubmit={(values) => void addPlacement(values)}
      />

      {error ? (
        <div className="rounded-xl border border-noevidence/40 bg-noevidence-soft/30 px-4 py-3">
          <p className="flex items-start gap-2 text-sm text-noevidence-foreground">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {error}
          </p>
        </div>
      ) : null}

      {/* ── The payoff: verdict overrides ──────────────────────────────────── */}
      <OverridePanel
        overrides={overrides}
        auditCapturedAt={data.auditCapturedAt}
        postsByUrl={postsByUrl}
      />

      {/* ── The board ──────────────────────────────────────────────────────── */}
      <section aria-label="Placement pipeline">
        <div className="w-full overflow-x-auto overscroll-x-contain pb-2">
          <div className="flex min-w-max gap-3">
            {PLACEMENT_STAGES.map((stage) => {
              const column = placements.filter((entry) => entry.stage === stage);
              const presentation = PLACEMENT_STAGE_PRESENTATION[stage];
              return (
                <div
                  key={stage}
                  className="flex w-[19rem] shrink-0 flex-col rounded-xl border border-border bg-surface-inset"
                >
                  <div className="border-b border-border px-3 py-2.5">
                    <p className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                      <Badge variant={STAGE_BADGE[stage]} dot>
                        {presentation.label}
                      </Badge>
                      <span className="font-mono text-xs text-muted-foreground tabular-nums">
                        {column.length}
                      </span>
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {presentation.description}
                    </p>
                  </div>
                  <ul className="flex flex-1 flex-col gap-2 p-2">
                    {column.map((placement) => (
                      <li key={placement.id}>
                        <PlacementCard
                          placement={placement}
                          post={postsByUrl.get(placement.postUrl) ?? null}
                          history={historyById[placement.id] ?? []}
                          busy={busyId === placement.id}
                          onStage={(next) => setStage(placement.id, next)}
                          onAttach={(url) => void attachUrl(placement, url)}
                          onReverify={() =>
                            placement.placementUrl
                              ? void verify(
                                  placement.id,
                                  placement.postUrl,
                                  placement.placementUrl,
                                )
                              : undefined
                          }
                        />
                      </li>
                    ))}
                    {column.length === 0 ? (
                      <li className="rounded-lg border border-dashed border-border px-3 py-4 text-xs text-subtle-foreground">
                        Nothing here.
                      </li>
                    ) : null}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <p className="text-xs text-muted-foreground">
        Stages, verifications and overrides on this screen live in this browser
        session only — this build ships no database. The verification itself is
        real: the page was fetched, parsed and reported on at the timestamp shown.
      </p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Add a placement                                                             */
/* -------------------------------------------------------------------------- */

function AddPlacementForm({
  posts,
  busy,
  onSubmit,
}: {
  posts: PlacementBoardData["posts"];
  busy: boolean;
  onSubmit: (values: {
    postUrl: string;
    placementUrl: string;
    outletName: string;
  }) => void;
}) {
  const [postUrl, setPostUrl] = useState(posts[0]?.postUrl ?? "");
  const [placementUrl, setPlacementUrl] = useState("");
  const [outletName, setOutletName] = useState("");

  const urlOk = /^https?:\/\/\S+\.\S+/i.test(placementUrl.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!urlOk || postUrl.length === 0) return;
    onSubmit({ postUrl, placementUrl: placementUrl.trim(), outletName });
    setPlacementUrl("");
    setOutletName("");
  }

  return (
    <form
      onSubmit={submit}
      className="rounded-xl border border-border bg-surface p-5 shadow-card"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <Link2 aria-hidden="true" className="size-4 shrink-0" />
        Add a placement URL
      </h2>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Paste the page that is supposed to carry the link. Offpage fetches it,
        parses it, and tells you what it actually found — including when the answer
        is “that page loaded fine and the link is not on it”.
      </p>

      <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)_auto] lg:items-end">
        <div>
          <Label htmlFor="placement-post" required>
            Post it should link to
          </Label>
          <Select
            id="placement-post"
            value={postUrl}
            onChange={(event) => setPostUrl(event.target.value)}
            className="mt-1"
            options={posts.map((post) => ({
              value: post.postUrl,
              label: post.title,
            }))}
          />
        </div>
        <div>
          <Label htmlFor="placement-url" required>
            Placement URL
          </Label>
          <Input
            id="placement-url"
            type="url"
            inputMode="url"
            placeholder="https://outlet.example/issue-14"
            value={placementUrl}
            onChange={(event) => setPlacementUrl(event.target.value)}
            aria-invalid={placementUrl.length > 0 && !urlOk}
            className="mt-1"
          />
        </div>
        <div>
          <Label htmlFor="placement-outlet" hint="optional">
            Outlet
          </Label>
          <Input
            id="placement-outlet"
            placeholder="Newsletter name"
            value={outletName}
            onChange={(event) => setOutletName(event.target.value)}
            className="mt-1"
          />
        </div>
        <Button type="submit" disabled={!urlOk || busy}>
          {busy ? (
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          ) : (
            <Plus className="size-4" />
          )}
          Verify it
        </Button>
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        The fetch is robots-gated and address-validated, capped at 1 MB and 8
        seconds, and follows at most three redirects. Query strings and trailing
        slashes are ignored when matching the anchor, so a tracked link still counts.
      </p>
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* Overrides — the payoff                                                      */
/* -------------------------------------------------------------------------- */

function OverridePanel({
  overrides,
  auditCapturedAt,
  postsByUrl,
}: {
  overrides: readonly VerdictOverride[];
  auditCapturedAt: string;
  postsByUrl: Map<string, PlacementBoardData["posts"][number]>;
}) {
  return (
    <section
      aria-label="Verdict overrides"
      className="rounded-2xl border border-border bg-surface shadow-card"
    >
      <div className="border-b border-border px-5 py-4">
        <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <ShieldCheck aria-hidden="true" className="size-5 shrink-0 text-observed" />
          Verdict overrides
        </h2>
        <p className="mt-1.5 max-w-4xl text-sm text-muted-foreground">
          Append-only. The audit is not edited — it stays exactly as it was on{" "}
          {formatDate(auditCapturedAt)}, and an override sits on top of it with the
          verified placement that justifies it.
        </p>
      </div>

      {overrides.length === 0 ? (
        <p className="px-5 py-6 text-sm text-muted-foreground">
          No placement has verified yet, so no verdict has been overridden. Verify
          one above and this is where the flip appears —{" "}
          <span className="font-mono">NO_EVIDENCE_FOUND → OBSERVED</span>, with both
          facts shown side by side.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {overrides.map((entry) => {
            const post = postsByUrl.get(entry.postUrl);
            const auditVerdict: Verdict = post?.auditVerdict ?? "INCOMPLETE";
            const anchor = entry.verification.matches[0] ?? null;
            return (
              <li key={entry.postUrl} className="px-5 py-4">
                <a
                  href={entry.postUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm font-semibold hover:underline"
                >
                  {entry.placement.postTitle}
                </a>

                <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
                  {/* What the audit said, and when. Unchanged. */}
                  <div className="rounded-lg border border-border bg-surface-inset p-3">
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      The audit said, on {formatDate(auditCapturedAt)}
                    </p>
                    <p className="mt-1.5">
                      <VerdictBadge verdict={auditVerdict} />
                    </p>
                    <p className="mt-1.5 font-mono text-xs text-muted-foreground">
                      {post?.auditReceipt ?? "—"}
                    </p>
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      This record is immutable and still says exactly this.
                    </p>
                  </div>

                  <ArrowRight
                    aria-hidden="true"
                    className="mx-auto hidden size-5 text-muted-foreground md:block"
                  />

                  {/* What is true now, and why. */}
                  <div className="rounded-lg border border-observed/40 bg-observed-soft/30 p-3">
                    <p className="text-xs font-medium tracking-wide text-observed-foreground uppercase">
                      Current, as of {utc(entry.verification.checkedAtIso)}
                    </p>
                    <p className="mt-1.5">
                      <VerdictBadge verdict="OBSERVED" />
                    </p>
                    <p className="mt-1.5 text-xs">
                      Because we fetched{" "}
                      <a
                        href={entry.verification.placementUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-primary hover:underline"
                      >
                        {shortenUrl(entry.verification.placementUrl, 48)}
                      </a>{" "}
                      (HTTP {entry.verification.httpStatus ?? "—"}) and found{" "}
                      {entry.verification.matchCount}{" "}
                      {entry.verification.matchCount === 1 ? "anchor" : "anchors"}{" "}
                      resolving to this post
                      {anchor ? (
                        <>
                          , the first reading{" "}
                          <span className="font-mono">
                            “{anchor.anchorText}”
                          </span>{" "}
                          with{" "}
                          <span className="font-mono">
                            rel={anchor.rel ?? "(none)"}
                          </span>{" "}
                          ({anchor.isDofollow ? "dofollow" : "nofollow"})
                        </>
                      ) : null}
                      .
                    </p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Card                                                                        */
/* -------------------------------------------------------------------------- */

function PlacementCard({
  placement,
  post,
  history,
  busy,
  onStage,
  onAttach,
  onReverify,
}: {
  placement: PlacementRecord;
  post: PlacementBoardData["posts"][number] | null;
  history: readonly VerificationRecord[];
  busy: boolean;
  onStage: (stage: PlacementStage) => void;
  onAttach: (url: string) => void;
  onReverify: () => void;
}) {
  const [url, setUrl] = useState("");
  const latest = history.length > 0 ? history[history.length - 1] : null;
  const urlOk = /^https?:\/\/\S+\.\S+/i.test(url.trim());

  return (
    <article className="rounded-lg border border-border bg-surface p-3 shadow-card">
      <p className="line-clamp-2 text-sm leading-snug font-medium">
        {placement.outletName ?? "Outlet not named"}
      </p>
      <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
        {placement.postTitle}
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {placement.outletKindLabel ? (
          <Badge variant="outline">{placement.outletKindLabel}</Badge>
        ) : null}
        {placement.matchScore !== null ? (
          <Badge variant="secondary">{placement.matchScore} fit</Badge>
        ) : null}
        {placement.origin === "manual" ? (
          <Badge variant="outline">Added by hand</Badge>
        ) : null}
        {post ? <VerdictBadge verdict={post.auditVerdict} /> : null}
      </div>

      {placement.placementUrl ? (
        <p className="mt-2 truncate text-xs">
          <a
            href={placement.placementUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            {shortenUrl(placement.placementUrl, 34)}
            <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
          </a>
        </p>
      ) : null}

      {latest ? (
        <div
          className={cn(
            "mt-2 rounded-md border px-2 py-1.5",
            latest.status === "verified"
              ? "border-observed/40 bg-observed-soft/30"
              : "border-border bg-surface-inset",
          )}
        >
          <p className="flex items-center gap-1.5">
            <Badge variant={STATUS_BADGE[latest.status]}>
              {VERIFICATION_STATUS_PRESENTATION[latest.status].label}
            </Badge>
            {latest.status === "verified" ? (
              <CheckCircle2 aria-hidden="true" className="size-3.5 text-observed" />
            ) : (
              <XCircle aria-hidden="true" className="size-3.5 text-muted-foreground" />
            )}
          </p>
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
            {latest.detail}
          </p>
        </div>
      ) : null}

      {/* Stage control */}
      <div className="mt-2">
        <Label htmlFor={`stage-${placement.id}`} className="text-[11px]">
          Stage
        </Label>
        <Select
          id={`stage-${placement.id}`}
          value={placement.stage}
          onChange={(event) => onStage(event.target.value as PlacementStage)}
          className="mt-1 h-8 text-xs"
          options={PLACEMENT_STAGES.map((stage) => ({
            value: stage,
            label: PLACEMENT_STAGE_PRESENTATION[stage].label,
          }))}
        />
      </div>

      {/* Verify / re-verify */}
      {placement.placementUrl ? (
        <Button
          variant="outline"
          size="sm"
          className="mt-2 w-full"
          disabled={busy}
          onClick={onReverify}
        >
          {busy ? (
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          ) : (
            <RefreshCw className="size-4" />
          )}
          Re-verify
        </Button>
      ) : (
        <div className="mt-2 flex gap-1.5">
          <Input
            aria-label={`Placement URL for ${placement.outletName ?? placement.postTitle}`}
            type="url"
            inputMode="url"
            placeholder="https://…"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            className="h-8 text-xs"
          />
          <Button
            size="sm"
            disabled={!urlOk || busy}
            onClick={() => onAttach(url.trim())}
          >
            {busy ? (
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              "Verify"
            )}
          </Button>
        </div>
      )}

      {history.length > 0 ? <VerificationHistory history={history} /> : null}
    </article>
  );
}

/* -------------------------------------------------------------------------- */
/* History                                                                     */
/* -------------------------------------------------------------------------- */

function VerificationHistory({
  history,
}: {
  history: readonly VerificationRecord[];
}) {
  return (
    <details className="mt-2 rounded-md border border-border bg-surface-inset px-2 py-1.5">
      <summary className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <History aria-hidden="true" className="size-3.5" />
        Verification history ({history.length})
      </summary>
      <ol className="mt-2 space-y-2">
        {[...history].reverse().map((entry) => (
          <li key={entry.id} className="text-[11px] leading-snug">
            <p className="flex flex-wrap items-center gap-1.5">
              <Badge variant={STATUS_BADGE[entry.status]}>
                {VERIFICATION_STATUS_PRESENTATION[entry.status].label}
              </Badge>
              <span className="font-mono text-subtle-foreground tabular-nums">
                {utc(entry.checkedAtIso)}
              </span>
            </p>
            <p className="mt-1 text-muted-foreground">{entry.detail}</p>
            <dl className="mt-1 grid grid-cols-2 gap-x-2 font-mono text-subtle-foreground">
              <div>
                <dt className="inline">HTTP </dt>
                <dd className="inline">{entry.httpStatus ?? "—"}</dd>
              </div>
              <div>
                <dt className="inline">links </dt>
                <dd className="inline">{entry.totalLinks}</dd>
              </div>
              <div>
                <dt className="inline">anchor </dt>
                <dd className="inline">{entry.anchorText ?? "—"}</dd>
              </div>
              <div>
                <dt className="inline">rel </dt>
                <dd className="inline">{entry.relAttributes ?? "(none)"}</dd>
              </div>
              <div>
                <dt className="inline">dofollow </dt>
                <dd className="inline">
                  {entry.isDofollow === null ? "—" : String(entry.isDofollow)}
                </dd>
              </div>
              <div>
                <dt className="inline">redirects </dt>
                <dd className="inline">{entry.redirects.length}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ol>
    </details>
  );
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function utc(iso: string): string {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return iso;
  return `${value.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

function readError(payload: unknown, status: number): string {
  if (typeof payload === "object" && payload !== null) {
    const record = payload as { error?: unknown };
    if (typeof record.error === "string") return record.error;
  }
  return `The verifier refused the request (HTTP ${status}).`;
}

/**
 * Reads the verification off the response defensively.
 *
 * The shape is ours, but it arrives over the wire, and a screen that trusts a
 * network payload structurally is a screen that crashes when the route changes.
 */
function readVerification(payload: unknown): PlacementVerification | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = (payload as { verification?: unknown }).verification;
  if (typeof record !== "object" || record === null) return null;
  const candidate = record as Partial<PlacementVerification>;
  if (
    typeof candidate.status !== "string" ||
    typeof candidate.checkedAtIso !== "string" ||
    typeof candidate.placementUrl !== "string" ||
    typeof candidate.detail !== "string" ||
    !Array.isArray(candidate.matches) ||
    !Array.isArray(candidate.redirects)
  ) {
    return null;
  }
  return candidate as PlacementVerification;
}
