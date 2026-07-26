"use client";

/**
 * The Content Recovery Plan working surface.
 *
 * Selection is the only client state here — the post you are looking at, the pitch
 * angle you picked, and which opportunities are in the plan. All data arrives as
 * serializable props from the server component; this file never fetches anything.
 *
 * The emotional shape of the screen is deliberate: the left column is the damage
 * (ranked, unflinching), the right column is the way out (named, dated, sourced).
 */

import { useMemo, useState } from "react";
import {
  BadgeCheck,
  Calendar,
  Check,
  ExternalLink,
  Gauge,
  Info,
  Mic,
  Newspaper,
  Plus,
  Quote,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  type LucideIcon,
} from "lucide-react";

import { GRAVEYARD_LABELS, VERDICT_PRESENTATION } from "@/contracts/audit";
import { getProbe } from "@/contracts/probes";
import { Badge, VerdictBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

import {
  CONTACT_SOURCE_LABELS,
  MIN_MATCH_SCORE,
  OPPORTUNITY_KIND_LABELS,
} from "../../_data/labels";
import {
  formatCompact,
  formatDate,
  formatNumber,
  hostOf,
  shortenUrl,
} from "../../_data/format";
import type {
  DerivedProbeCell,
  RecoveryOpportunityCard,
  RecoveryPost,
} from "../../_data/view-models";

export interface RecoveryWorkspaceProps {
  posts: readonly RecoveryPost[];
  cardsByPost: Readonly<Record<string, readonly RecoveryOpportunityCard[]>>;
  siteDomain: string;
}

export function RecoveryWorkspace({
  posts,
  cardsByPost,
  siteDomain,
}: RecoveryWorkspaceProps) {
  const [selectedUrl, setSelectedUrl] = useState<string>(posts[0]?.postUrl ?? "");
  const [angleByPost, setAngleByPost] = useState<Record<string, string>>({});
  const [planned, setPlanned] = useState<readonly string[]>([]);
  const [previewMatchId, setPreviewMatchId] = useState<string | null>(null);
  const [approveOpen, setApproveOpen] = useState(false);

  const selected = useMemo(
    () => posts.find((post) => post.postUrl === selectedUrl) ?? posts[0] ?? null,
    [posts, selectedUrl],
  );

  const cards = selected ? (cardsByPost[selected.postUrl] ?? []) : [];
  const plannedSet = useMemo(() => new Set(planned), [planned]);

  const allCards = useMemo(
    () => Object.values(cardsByPost).flatMap((list) => [...list]),
    [cardsByPost],
  );
  const plannedCards = allCards.filter((card) => plannedSet.has(card.matchId));
  const previewCard = allCards.find((card) => card.matchId === previewMatchId) ?? null;
  const previewPostId = previewCard?.matchId ?? null;
  const previewPost =
    previewPostId === null
      ? null
      : (posts.find((post) =>
          (cardsByPost[post.postUrl] ?? []).some(
            (card) => card.matchId === previewPostId,
          ),
        ) ?? null);
  const previewAngleLabel =
    previewPost === null
      ? null
      : (previewPost.pitchAngles.find(
          (angle) =>
            angle.id ===
            (angleByPost[previewPost.postUrl] ?? previewPost.pitchAngles[0]?.id),
        )?.label ?? null);

  function togglePlanned(matchId: string) {
    setPlanned((current) =>
      current.includes(matchId)
        ? current.filter((id) => id !== matchId)
        : [...current, matchId],
    );
  }

  if (!selected) {
    return (
      <EmptyState
        icon={Sparkles}
        title="No posts in this audit"
        description="The captured crawl found no eligible posts for this site, so there is nothing to rank."
      />
    );
  }

  const activeAngleId = angleByPost[selected.postUrl] ?? selected.pitchAngles[0]?.id;

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,35fr)_minmax(0,65fr)]">
        {/* ── Left: the damage, ranked ─────────────────────────────────────── */}
        <section aria-label="Ranked posts" className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 px-1 pb-2">
            <h2 className="text-sm font-semibold tracking-tight">
              Rescue ranking
            </h2>
            <p className="text-xs text-muted-foreground">
              {formatNumber(posts.length)} posts · unverified first
            </p>
          </div>

          <ul className="max-h-[calc(100dvh-13rem)] divide-y divide-border overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface">
            {posts.map((post, index) => (
              <li key={post.postUrl}>
                <PostRow
                  post={post}
                  rank={index + 1}
                  active={post.postUrl === selected.postUrl}
                  plannedCount={
                    (cardsByPost[post.postUrl] ?? []).filter((card) =>
                      plannedSet.has(card.matchId),
                    ).length
                  }
                  onSelect={() => setSelectedUrl(post.postUrl)}
                />
              </li>
            ))}
          </ul>
        </section>

        {/* ── Right: the way out ───────────────────────────────────────────── */}
        <section aria-label="Selected post" className="min-w-0 space-y-5 pb-24">
          <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
            <div className="flex flex-wrap items-center gap-2">
              <VerdictBadge verdict={selected.verdict} />
              {selected.graveyardBucket ? (
                <Badge variant="secondary">
                  {GRAVEYARD_LABELS[selected.graveyardBucket]}
                </Badge>
              ) : null}
              <span className="text-xs text-muted-foreground tabular-nums">
                Published {formatDate(selected.publishedAt)}
              </span>
            </div>

            <h2 className="mt-3 text-xl font-semibold tracking-tight text-balance">
              {selected.title}
            </h2>

            <a
              href={selected.postUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              {shortenUrl(selected.postUrl, 72)}
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>

            {/* The one sentence a stranger would actually repeat. */}
            <div className="mt-4 rounded-lg border-l-2 border-primary bg-primary-soft/35 py-3 pr-4 pl-4">
              <p className="text-xs font-medium tracking-wide text-primary-soft-foreground uppercase">
                Pitchable insight
              </p>
              {selected.pitchableInsight ? (
                <p className="mt-1 text-base leading-relaxed font-medium text-balance">
                  {selected.pitchableInsight}
                </p>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">
                  No single-sentence insight was extracted for this post. It is
                  ranked on its scores alone, and needs a human angle before it is
                  worth pitching.
                </p>
              )}
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <ScoreCell
                label="Commercial value"
                value={selected.commercialValue}
                tone="primary"
              />
              <ScoreCell
                label="Promotion readiness"
                value={selected.promotionReadiness}
                tone="primary"
              />
              <div className="rounded-lg border border-border bg-surface-inset px-3 py-2.5">
                <p className="text-xs tracking-wide text-muted-foreground uppercase">
                  Matched opportunities
                </p>
                <p className="mt-1 font-mono text-2xl leading-none font-semibold tabular-nums">
                  {formatNumber(selected.matchCount)}
                </p>
              </div>
            </div>
          </div>

          <EvidenceReceipt post={selected} />

          <PitchAngles
            post={selected}
            activeAngleId={activeAngleId}
            onSelect={(angleId) =>
              setAngleByPost((current) => ({
                ...current,
                [selected.postUrl]: angleId,
              }))
            }
          />

          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-1 pb-2">
              <h3 className="text-sm font-semibold tracking-tight">
                Where this post should go
              </h3>
              <p className="text-xs text-muted-foreground">
                Ranked by fit · {MIN_MATCH_SCORE}/100 minimum before a pitch is
                allowed
              </p>
            </div>

            {cards.length === 0 ? (
              <EmptyState
                icon={Radio}
                decorated={false}
                title={
                  selected.matchesLoaded
                    ? "No opportunity cleared the relevance gate"
                    : "Matches not loaded for this post"
                }
                description={
                  selected.matchesLoaded
                    ? "The matcher requires at least one meaningful category or title overlap. Nothing in the catalog cleared it, and a weak match is worse than none."
                    : "This screen loads matches for the top-ranked rescue candidates. Select one of those to see its named targets."
                }
              />
            ) : (
              <ul className="space-y-3">
                {cards.map((card) => (
                  <li key={card.matchId}>
                    <OpportunityCardView
                      card={card}
                      planned={plannedSet.has(card.matchId)}
                      onToggle={() => togglePlanned(card.matchId)}
                      onPreview={() => setPreviewMatchId(card.matchId)}
                      siteDomain={siteDomain}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <PlanFooter
        count={planned.length}
        onApprove={() => setApproveOpen(true)}
        onClear={() => setPlanned([])}
      />

      <PitchPreviewDialog
        open={previewCard !== null}
        onOpenChange={(open) => setPreviewMatchId(open ? previewMatchId : null)}
        card={previewCard}
        post={previewPost}
        angleLabel={previewAngleLabel}
      />

      <ApprovePlanDialog
        open={approveOpen}
        onOpenChange={setApproveOpen}
        cards={plannedCards}
      />
    </>
  );
}

/* ── Left column row ─────────────────────────────────────────────────────── */

function PostRow({
  post,
  rank,
  active,
  plannedCount,
  onSelect,
}: {
  post: RecoveryPost;
  rank: number;
  active: boolean;
  plannedCount: number;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      className={cn(
        "w-full px-3.5 py-3 text-left transition-colors outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
        active ? "bg-primary-soft/45" : "hover:bg-surface-muted/70",
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          className={cn(
            "mt-0.5 w-5 shrink-0 text-right font-mono text-xs tabular-nums",
            active ? "text-primary-soft-foreground" : "text-subtle-foreground",
          )}
        >
          {rank}
        </span>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-sm leading-snug font-medium">
            {post.title}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <VerdictBadge verdict={post.verdict} />
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatDate(post.publishedAt)}
            </span>
          </div>
          <dl className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs tabular-nums">
            <div className="flex items-center gap-1">
              <dt className="text-subtle-foreground">CV</dt>
              <dd className="font-semibold">{post.commercialValue ?? "—"}</dd>
            </div>
            <div className="flex items-center gap-1">
              <dt className="text-subtle-foreground">PR</dt>
              <dd className="font-semibold">{post.promotionReadiness ?? "—"}</dd>
            </div>
            <div className="flex items-center gap-1">
              <dt className="text-subtle-foreground">matches</dt>
              <dd className="font-semibold">{post.matchCount}</dd>
            </div>
            {plannedCount > 0 ? (
              <div>
                <Badge variant="accent" className="font-sans">
                  {plannedCount} in plan
                </Badge>
              </div>
            ) : null}
          </dl>
        </div>
      </div>
    </button>
  );
}

function ScoreCell({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | null;
  tone: "primary";
}) {
  return (
    <div className="rounded-lg border border-border bg-surface-inset px-3 py-2.5">
      <p className="text-xs tracking-wide text-muted-foreground uppercase">
        {label}
      </p>
      <p className="mt-1 flex items-baseline gap-1 font-mono text-2xl leading-none font-semibold tabular-nums">
        {value ?? "—"}
        {value !== null ? (
          <span className="text-xs font-normal text-muted-foreground">/100</span>
        ) : null}
      </p>
      {value !== null ? (
        <Progress
          value={value}
          tone={tone}
          thickness="sm"
          label={label}
          className="mt-2"
        />
      ) : null}
    </div>
  );
}

/* ── Evidence receipt ────────────────────────────────────────────────────── */

const CELL_TONE: Record<
  DerivedProbeCell["status"],
  { label: string; className: string }
> = {
  hit: {
    label: "hit",
    className: "border-transparent bg-observed-soft text-observed-foreground",
  },
  miss: {
    label: "empty",
    className: "border-border bg-surface-inset text-muted-foreground",
  },
  error: {
    label: "failed",
    className: "border-transparent bg-weak-soft text-weak-foreground",
  },
  unsupported: {
    label: "not available",
    className: "border-dashed border-border-strong bg-transparent text-subtle-foreground",
  },
};

function EvidenceReceipt({ post }: { post: RecoveryPost }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-sm font-semibold tracking-tight">Evidence receipt</h3>
        <p className="font-mono text-sm font-semibold text-foreground tabular-nums">
          {post.receipt}
        </p>
      </div>

      <p className="mt-1.5 text-sm text-muted-foreground">
        {VERDICT_PRESENTATION[post.verdict].statement}
      </p>

      <ul className="mt-4 flex flex-wrap gap-2">
        {post.cells.map((cell) => {
          const tone = CELL_TONE[cell.status];
          const label = getProbe(cell.probeId).displayName;
          const body = (
            <>
              <span className="font-medium">{label}</span>
              <span className="opacity-70">
                {cell.status === "hit" ? `${cell.hitCount} hit` : tone.label}
              </span>
              {cell.queryUrl ? (
                <ExternalLink aria-hidden="true" className="size-3 opacity-60" />
              ) : null}
            </>
          );

          return (
            <li key={cell.probeId}>
              {cell.queryUrl ? (
                <a
                  href={cell.queryUrl}
                  target="_blank"
                  rel="noreferrer"
                  title={cell.note ?? `Open the exact query we ran: ${cell.queryUrl}`}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-opacity hover:opacity-80",
                    tone.className,
                  )}
                >
                  {body}
                </a>
              ) : (
                <span
                  title={cell.note ?? undefined}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs",
                    tone.className,
                  )}
                >
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
        <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        Every chip links to the exact query we ran, so you can check it yourself. An
        empty probe means that source returned nothing — it is not proof that no link
        exists anywhere, and Offpage will never claim it is.
      </p>
    </div>
  );
}

/* ── Pitch angles ────────────────────────────────────────────────────────── */

function PitchAngles({
  post,
  activeAngleId,
  onSelect,
}: {
  post: RecoveryPost;
  activeAngleId: string | undefined;
  onSelect: (angleId: string) => void;
}) {
  if (post.pitchAngles.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-surface p-5">
        <h3 className="text-sm font-semibold tracking-tight">Pitch angles</h3>
        <p className="mt-1.5 text-sm text-muted-foreground">
          No angle was generated for this post. Angles are built from facts inside
          the post, and this one did not yield a claim strong enough to lead with.
        </p>
      </div>
    );
  }

  return (
    <fieldset className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <legend className="px-1 text-sm font-semibold tracking-tight">
        Pitch angle
      </legend>
      <p className="text-sm text-muted-foreground">
        Pick the story you want to lead with. Every angle lists the facts it stands
        on — nothing in a draft may go beyond them.
      </p>

      <div className="mt-4 grid gap-2.5 md:grid-cols-3">
        {post.pitchAngles.map((angle) => {
          const active = angle.id === activeAngleId;
          return (
            <label
              key={angle.id}
              className={cn(
                "flex cursor-pointer flex-col gap-1.5 rounded-lg border p-3 transition-colors",
                active
                  ? "border-primary bg-primary-soft/35"
                  : "border-border bg-surface-inset hover:border-border-strong",
              )}
            >
              <span className="flex items-start gap-2">
                <input
                  type="radio"
                  name={`angle-${post.postUrl}`}
                  value={angle.id}
                  checked={active}
                  onChange={() => onSelect(angle.id)}
                  className="mt-0.5 size-3.5 shrink-0 accent-primary"
                />
                <span className="text-sm leading-snug font-medium">
                  {angle.label}
                </span>
              </span>
              <span className="text-xs text-muted-foreground">{angle.summary}</span>
              {angle.groundedIn.length > 0 ? (
                <span className="mt-0.5 flex flex-wrap gap-1">
                  {angle.groundedIn.map((fact) => (
                    <span
                      key={fact}
                      className="rounded border border-border px-1.5 py-0.5 text-[11px] text-subtle-foreground"
                    >
                      {fact}
                    </span>
                  ))}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/* ── Opportunity card ────────────────────────────────────────────────────── */

const KIND_ICON = {
  podcast: Mic,
  newsletter: Newspaper,
  quote_request: Quote,
  resource_page: BadgeCheck,
  roundup: Radio,
} as const;

function OpportunityCardView({
  card,
  planned,
  onToggle,
  onPreview,
  siteDomain,
}: {
  card: RecoveryOpportunityCard;
  planned: boolean;
  onToggle: () => void;
  onPreview: () => void;
  siteDomain: string;
}) {
  const { opportunity } = card;
  const Icon = KIND_ICON[opportunity.kind];

  return (
    <article
      className={cn(
        "rounded-xl border bg-surface p-4 shadow-card transition-colors",
        planned ? "border-primary" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              <Icon aria-hidden="true" className="size-3" />
              {OPPORTUNITY_KIND_LABELS[opportunity.kind]}
            </Badge>
            {opportunity.isSynthetic ? (
              <Badge variant="warning" title={opportunity.syntheticNote ?? undefined}>
                Illustrative record — not a live opportunity
              </Badge>
            ) : null}
            {opportunity.difficultyTier ? (
              <Badge variant="outline">{opportunity.difficultyTier}</Badge>
            ) : null}
          </div>

          <h4 className="mt-2 text-base font-semibold tracking-tight">
            {opportunity.homepageUrl ? (
              <a
                href={opportunity.homepageUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:underline"
              >
                {opportunity.name}
                <ExternalLink
                  aria-hidden="true"
                  className="ml-1 inline size-3 align-baseline opacity-60"
                />
              </a>
            ) : (
              opportunity.name
            )}
          </h4>
          {opportunity.publisher ? (
            <p className="text-xs text-muted-foreground">{opportunity.publisher}</p>
          ) : null}
        </div>

        <div className="text-right">
          <p
            className={cn(
              "font-mono text-2xl leading-none font-semibold tabular-nums",
              card.meetsGuardrail ? "text-foreground" : "text-weak-foreground",
            )}
          >
            {card.score}%
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">fit</p>
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
        <Facet
          icon={Users}
          label="Audience"
          value={
            opportunity.audienceEstimate === null
              ? "Not published"
              : formatCompact(opportunity.audienceEstimate)
          }
        />
        <Facet
          icon={Gauge}
          label="Authority"
          value={
            opportunity.authorityScore === null
              ? "—"
              : `${opportunity.authorityScore}/100`
          }
        />
        <Facet
          icon={Sparkles}
          label="Takes guests"
          value={
            opportunity.guestLikelihood === null
              ? "Unknown"
              : `${opportunity.guestLikelihood}%`
          }
        />
        <Facet
          icon={Calendar}
          label="Last published"
          value={formatDate(opportunity.lastPublishedAt)}
        />
      </dl>

      {opportunity.recentTitles.length > 0 ? (
        <div className="mt-3">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Recent, and relevant
          </p>
          <ul className="mt-1 space-y-1">
            {opportunity.recentTitles.slice(0, 2).map((title) => (
              <li
                key={title}
                className="line-clamp-1 text-sm text-foreground before:mr-1.5 before:text-subtle-foreground before:content-['—']"
              >
                {title}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-3 rounded-lg bg-surface-inset px-3 py-2.5">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Why this matches {siteDomain}
        </p>
        <p className="mt-1 text-sm">{card.rationale}</p>
        {card.matchedTerms.length > 0 ? (
          <p className="mt-1.5 flex flex-wrap gap-1">
            {card.matchedTerms.slice(0, 8).map((term) => (
              <span
                key={term}
                className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
              >
                {term}
              </span>
            ))}
          </p>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <ContactProvenance card={card} />

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onPreview}>
            Preview pitch
          </Button>
          <Button
            variant={planned ? "secondary" : "default"}
            size="sm"
            onClick={onToggle}
            aria-pressed={planned}
            disabled={!card.meetsGuardrail}
            title={
              card.meetsGuardrail
                ? undefined
                : `Below the ${MIN_MATCH_SCORE}/100 guardrail — this cannot be pitched`
            }
          >
            {planned ? (
              <>
                <Check className="size-4" />
                In plan
              </>
            ) : (
              <>
                <Plus className="size-4" />
                Add to plan
              </>
            )}
          </Button>
        </div>
      </div>

      {!card.meetsGuardrail ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-weak-foreground">
          <ShieldAlert aria-hidden="true" className="size-3.5 shrink-0" />
          Scores {card.score}/100, below the {MIN_MATCH_SCORE} minimum. Shown for
          context; the guardrail engine will not let it be pitched.
        </p>
      ) : null}
    </article>
  );
}

function Facet({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
}) {
  return (
    <div>
      <dt className="flex items-center gap-1 text-muted-foreground">
        <Icon aria-hidden="true" className="size-3" />
        {label}
      </dt>
      <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function ContactProvenance({ card }: { card: RecoveryOpportunityCard }) {
  const { contactEmail, contactSourceUrl, contactSourceKind } = card.opportunity;

  if (!contactEmail && !contactSourceUrl) {
    return (
      <p className="text-xs text-muted-foreground">
        No public editorial contact captured. Offpage does not guess or enrich
        addresses.
      </p>
    );
  }

  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
      <ShieldCheck aria-hidden="true" className="size-3.5 shrink-0 text-observed" />
      <span className="font-mono text-foreground">{contactEmail ?? "—"}</span>
      <span className="text-muted-foreground">
        {contactSourceKind ? CONTACT_SOURCE_LABELS[contactSourceKind] : "Public source"}
      </span>
      {contactSourceUrl ? (
        <a
          href={contactSourceUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
        >
          {hostOf(contactSourceUrl)}
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      ) : null}
    </p>
  );
}

/* ── Sticky footer ───────────────────────────────────────────────────────── */

function PlanFooter({
  count,
  onApprove,
  onClear,
}: {
  count: number;
  onApprove: () => void;
  onClear: () => void;
}) {
  return (
    <div className="pointer-events-none sticky bottom-0 z-20 -mx-4 mt-6 sm:-mx-6">
      <div className="pointer-events-auto border-t border-border bg-surface/95 px-4 py-3 shadow-raised backdrop-blur sm:px-6">
        <div className="mx-auto flex w-full max-w-[110rem] flex-wrap items-center gap-x-4 gap-y-2">
          <p className="text-sm">
            <span className="font-mono font-semibold tabular-nums">{count}</span>{" "}
            {count === 1 ? "opportunity" : "opportunities"} selected
          </p>
          {count > 0 ? (
            <button
              type="button"
              onClick={onClear}
              className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              Clear
            </button>
          ) : null}
          <p className="hidden text-xs text-muted-foreground sm:block">
            Approving drafts pitches for human review. Nothing is ever sent
            automatically.
          </p>
          <Button
            className="ml-auto"
            disabled={count === 0}
            onClick={onApprove}
          >
            Approve placement plan
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ── Dialogs ─────────────────────────────────────────────────────────────── */

/**
 * Shows the facts a draft is allowed to use, not invented prose. Copy generation
 * belongs to the Pitch Studio; what belongs here is proof that the pitch would be
 * grounded in something real.
 */
function PitchPreviewDialog({
  open,
  onOpenChange,
  card,
  post,
  angleLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: RecoveryOpportunityCard | null;
  post: RecoveryPost | null;
  angleLabel: string | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg">
      <DialogHeader>
        <DialogTitle>
          {card ? `Pitch grounding — ${card.opportunity.name}` : "Pitch grounding"}
        </DialogTitle>
        <DialogDescription>
          These are the only facts a draft to this outlet may assert. Anything a
          generator adds beyond this list is an unsourced claim and stays locked.
        </DialogDescription>
      </DialogHeader>
      <DialogClose />
      {card && post ? (
        <DialogBody className="space-y-4 text-sm">
          <Fact label="Post being promoted" value={post.title} />
          <Fact
            label="Insight to lead with"
            value={post.pitchableInsight ?? "None extracted — requires a human angle."}
          />
          <Fact label="Chosen angle" value={angleLabel ?? "None selected"} />
          <Fact label="Evidence receipt" value={post.receipt} mono />
          <Fact
            label="Outlet's own recent coverage"
            value={
              card.opportunity.recentTitles.slice(0, 2).join(" · ") ||
              "No recent titles captured"
            }
          />
          <Fact label="Why the matcher paired them" value={card.rationale} />
          <Fact
            label="Contact and provenance"
            value={
              card.opportunity.contactEmail
                ? `${card.opportunity.contactEmail} — ${
                    card.opportunity.contactSourceKind
                      ? CONTACT_SOURCE_LABELS[card.opportunity.contactSourceKind]
                      : "public source"
                  }${
                    card.opportunity.contactSourceUrl
                      ? ` (${shortenUrl(card.opportunity.contactSourceUrl, 60)})`
                      : ""
                  }`
                : "No public editorial contact captured"
            }
            mono
          />
          {card.opportunity.isSynthetic ? (
            <p className="rounded-md border border-border bg-weak-soft/40 p-3 text-xs text-weak-foreground">
              This record is illustrative. It models the shape of a real quote
              request but the journalist, query and deadline are invented, and it
              must never be treated as a live opportunity.
            </p>
          ) : null}
        </DialogBody>
      ) : null}
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          Close
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function ApprovePlanDialog({
  open,
  onOpenChange,
  cards,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cards: readonly RecoveryOpportunityCard[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg">
      <DialogHeader>
        <DialogTitle>Approve placement plan</DialogTitle>
        <DialogDescription>
          {cards.length} {cards.length === 1 ? "outlet" : "outlets"} queued for
          drafting. Approval creates drafts for human review — it does not send
          anything, and Offpage has no send capability.
        </DialogDescription>
      </DialogHeader>
      <DialogClose />
      <DialogBody>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {cards.map((card) => (
            <li
              key={card.matchId}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm"
            >
              <span className="font-medium">{card.opportunity.name}</span>
              <Badge variant="outline">
                {OPPORTUNITY_KIND_LABELS[card.opportunity.kind]}
              </Badge>
              <span className="ml-auto font-mono text-sm tabular-nums">
                {card.score}%
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted-foreground">
          Guardrails still apply at draft time: one pitch per outlet every 30 days,
          one per contact every 90 days, ten new pitches per sender per business day,
          and a hard stop on any reply, bounce or unsubscribe.
        </p>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          Close
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function Fact({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div>
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </p>
      <p className={cn("mt-0.5", mono && "font-mono text-xs")}>{value}</p>
    </div>
  );
}
