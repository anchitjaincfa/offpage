"use client";

/**
 * The Approval Outbox working surface.
 *
 * Three things happen here and nothing else: a human reads a draft against the
 * facts it was built from, the guardrail engine explains itself, and — only
 * after a named person approves — a FILE is produced. No message is transmitted
 * from this screen or from anywhere else in the product.
 *
 * ── Where the state lives ───────────────────────────────────────────────────
 * This build ships no database, so approvals, exports and manual-send assertions
 * are held in component state for the length of the session, and the screen says
 * so rather than implying a persisted audit trail. The one thing that is NOT
 * client-side is the export decision: `/api/outbox/{eml,csv}` re-derives the
 * match, the outlet and the grounded facts from the corpus and re-runs the
 * guardrails before it will produce a single byte.
 *
 * `reviewPitch()` runs here on every keystroke. It is the same pure function the
 * server queue builder and the export route call, so the panel cannot tell the
 * reviewer one thing while the route enforces another.
 */

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CircleAlert,
  Download,
  ExternalLink,
  Gauge,
  Hand,
  Info,
  Link2,
  Lock,
  LockOpen,
  Mail,
  MailX,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Unlink,
} from "lucide-react";

import {
  GUARDRAIL_SEVERITY_LABELS,
  MARK_SENT_CHANNEL_LABELS,
  NO_SEND_NOTICE,
  OUTBOX_STATES,
  OUTBOX_STATE_PRESENTATION,
  type MarkSentChannelId,
  type OutboxState,
} from "@/contracts/outbox";
import { Badge, VerdictBadge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  markSent,
  mailtoExceedsPracticalLimit,
  toMailtoUrl,
  type ExportableContact,
  type ExportablePitch,
} from "@/lib/pitch/export";
import { PITCH_TARGET_WORDS, wordCount, type PitchFact } from "@/lib/pitch/generate";
import {
  MIN_MATCH_SCORE,
  SPAM_RISK_WARN_THRESHOLD,
  type GuardrailFinding,
  type GuardrailSeverity,
} from "@/lib/pitch/guardrails";
import {
  classifySuppliedContact,
  reviewPitch,
  type ReviewContact,
  type ReviewContext,
} from "@/lib/pitch/review";
import { cn } from "@/lib/utils";

import { CONTACT_SOURCE_LABELS, OPPORTUNITY_KIND_LABELS } from "../../_data/labels";
import { formatDate, hostOf, shortenUrl } from "../../_data/format";
import type { OutboxDraft, OutboxPitch, OutboxQueue } from "../../_data/outbox";

/* -------------------------------------------------------------------------- */
/* Local session state                                                         */
/* -------------------------------------------------------------------------- */

interface Edits {
  readonly subject: string;
  readonly body: string;
}

interface Approval {
  readonly by: string;
  readonly atIso: string;
}

interface SuppliedContact {
  readonly email: string;
  readonly sourceUrl: string;
}

/** An append-only, session-scoped log. Mirrors `pitch_events.kind`. */
interface PitchEvent {
  readonly id: string;
  readonly kind: "approved" | "exported" | "marked_sent";
  readonly atIso: string;
  readonly note: string;
  /** Always false for every row this app can write. */
  readonly appSent: false;
}

interface ExportFailure {
  readonly message: string;
  readonly findings: readonly GuardrailFinding[];
}

export interface OutboxWorkspaceProps {
  queue: OutboxQueue;
  /** The single workspace this deployment serves. Recorded on manual assertions. */
  workspaceId: string;
}

const STATE_BADGE: Record<OutboxState, BadgeVariant> = {
  draft: "secondary",
  needs_review: "warning",
  approved: "accent",
  exported: "success",
  handed_off: "success",
  blocked: "danger",
};

export function OutboxWorkspace({ queue, workspaceId }: OutboxWorkspaceProps) {
  const [selectedId, setSelectedId] = useState<string>(
    queue.pitches[0]?.id ?? "",
  );
  const [stateById, setStateById] = useState<Record<string, OutboxState>>({});
  const [angleById, setAngleById] = useState<Record<string, string>>({});
  const [editsById, setEditsById] = useState<Record<string, Edits>>({});
  const [acknowledgedById, setAcknowledgedById] = useState<
    Record<string, readonly string[]>
  >({});
  const [contactById, setContactById] = useState<Record<string, SuppliedContact>>(
    {},
  );
  const [approvalById, setApprovalById] = useState<Record<string, Approval>>({});
  const [eventsById, setEventsById] = useState<Record<string, readonly PitchEvent[]>>(
    {},
  );
  const [senderName, setSenderName] = useState("");
  const [senderEmail, setSenderEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<ExportFailure | null>(null);

  const selected = useMemo(
    () =>
      queue.pitches.find((pitch) => pitch.id === selectedId) ??
      queue.pitches[0] ??
      null,
    [queue.pitches, selectedId],
  );

  const stateOf = (pitch: OutboxPitch): OutboxState =>
    stateById[pitch.id] ?? pitch.initialState;

  const groups = OUTBOX_STATES.map((state) => ({
    state,
    pitches: queue.pitches.filter((pitch) => stateOf(pitch) === state),
  })).filter((group) => group.pitches.length > 0);

  if (!selected) {
    return (
      <EmptyState
        icon={MailX}
        title="Nothing to review"
        description="No post in this audit produced a pairing the matcher would stand behind, so no draft was written. That is the honest outcome, not an empty screen."
      />
    );
  }

  const activeAngle = angleById[selected.id] ?? selected.drafts[0]?.angle ?? "";
  const draft: OutboxDraft | null =
    selected.drafts.find((entry) => entry.angle === activeAngle) ??
    selected.drafts[0] ??
    null;

  const edits = editsById[selected.id];
  const subject = edits?.subject ?? draft?.subject ?? "";
  const body = edits?.body ?? draft?.body ?? "";
  const acknowledged = acknowledgedById[selected.id] ?? [];
  const supplied = contactById[selected.id];
  const approval = approvalById[selected.id];
  const events = eventsById[selected.id] ?? [];

  /**
   * The contact actually in force. A reviewer-supplied address wins over the
   * captured one — a person who went and found the outlet's published editorial
   * page produced better evidence than an RSS owner tag.
   */
  const contact: ReviewContact | null = supplied?.email
    ? {
        id: `${selected.outlet.id}::supplied`,
        name: null,
        email: supplied.email,
        sourceKind: classifySuppliedContact(
          supplied.email,
          supplied.sourceUrl || null,
        ),
        sourceUrl: supplied.sourceUrl || null,
        lastPitchedAtIso: null,
      }
    : selected.review.contact;

  const context: ReviewContext = {
    ...selected.review,
    contact,
    approvedBy: approval?.by ?? null,
    approvedAtIso: approval?.atIso ?? null,
  };

  const reviewDraft = {
    subject,
    body,
    factsUsed: draft?.factsUsed ?? [],
    acknowledgedClaims: acknowledged,
  };

  const review = reviewPitch(context, reviewDraft, "draft_review");
  const exportReview = reviewPitch(context, reviewDraft, "export");
  const exportBlockers = exportReview.decision.findings.filter(
    (finding) => finding.severity === "block",
  );

  const senderOk = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(senderEmail.trim());
  const canExport =
    draft !== null && exportBlockers.length === 0 && senderOk && Boolean(approval);

  function recordEvent(pitchId: string, event: PitchEvent) {
    setEventsById((current) => ({
      ...current,
      [pitchId]: [...(current[pitchId] ?? []), event],
    }));
  }

  function approve(pitch: OutboxPitch, by: string) {
    const atIso = new Date().toISOString();
    setApprovalById((current) => ({ ...current, [pitch.id]: { by, atIso } }));
    setStateById((current) => ({ ...current, [pitch.id]: "approved" }));
    recordEvent(pitch.id, {
      id: `${pitch.id}-approved-${atIso}`,
      kind: "approved",
      atIso,
      note: `Approved by ${by}. Approval is what unlocks an export; it does not send anything.`,
      appSent: false,
    });
  }

  function withdrawApproval(pitch: OutboxPitch) {
    setApprovalById((current) => {
      const next = { ...current };
      delete next[pitch.id];
      return next;
    });
    setStateById((current) => ({ ...current, [pitch.id]: pitch.initialState }));
  }

  async function runExport(pitch: OutboxPitch, format: "eml" | "csv") {
    if (!draft || !approval) return;
    setBusy(`${pitch.id}:${format}`);
    setFailure(null);
    try {
      const response = await fetch(`/api/outbox/${format}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          siteSlug: pitch.siteSlug,
          pitchId: pitch.id,
          angle: draft.angle,
          subject,
          body,
          acknowledgedClaims: acknowledged,
          approvedBy: approval.by,
          approvedAt: approval.atIso,
          sender: {
            name: senderName.trim().length > 0 ? senderName.trim() : undefined,
            email: senderEmail.trim(),
          },
          contact: supplied?.email
            ? {
                email: supplied.email,
                sourceUrl: supplied.sourceUrl || undefined,
              }
            : undefined,
        }),
      });

      if (!response.ok) {
        const detail: unknown = await response.json().catch(() => null);
        setFailure(readFailure(detail, response.status));
        return;
      }

      const filename = filenameFrom(
        response.headers.get("content-disposition"),
        `offpage-pitch-${pitch.id}.${format}`,
      );
      triggerDownload(await response.blob(), filename);

      const atIso = new Date().toISOString();
      setStateById((current) => ({ ...current, [pitch.id]: "exported" }));
      recordEvent(pitch.id, {
        id: `${pitch.id}-exported-${format}-${atIso}`,
        kind: "exported",
        atIso,
        note: `Downloaded ${filename}. Offpage produced a file; it did not send a message.`,
        appSent: false,
      });
    } catch (error) {
      setFailure({
        message:
          error instanceof Error
            ? `The export request never completed: ${error.message}`
            : "The export request never completed.",
        findings: [],
      });
    } finally {
      setBusy(null);
    }
  }

  function openMailClient(pitch: OutboxPitch) {
    if (!draft || !contact?.email || !approval) return;
    const exportableContact: ExportableContact = {
      name: contact.name,
      emailNormalized: contact.email.trim().toLowerCase(),
      sourceKind: contact.sourceKind,
      sourceUrl: contact.sourceUrl,
    };
    const exportable: ExportablePitch = {
      id: pitch.id,
      kind: pitch.kind,
      angle: draft.angle,
      subject,
      body,
      state: "exported",
      outletName: pitch.outlet.name,
      postUrl: pitch.postUrl,
      sender: {
        name: senderName.trim().length > 0 ? senderName.trim() : null,
        email: senderEmail.trim(),
      },
      contact: exportableContact,
      spamRisk: review.spam.score,
      unsourcedClaims: review.claims.unsourcedClaims,
      guardrailStatus: review.decision.status,
      exportedAt: null,
      followUpDueAt: null,
    };

    const url = toMailtoUrl(exportable, exportableContact);
    if (mailtoExceedsPracticalLimit(url)) {
      setFailure({
        message:
          "This draft is too long to survive a mailto: link — several mail handlers silently drop the body past about 2,000 characters, and a truncated pitch is worse than none. Export the .eml instead.",
        findings: [],
      });
      return;
    }

    const atIso = new Date().toISOString();
    setStateById((current) => ({ ...current, [pitch.id]: "exported" }));
    recordEvent(pitch.id, {
      id: `${pitch.id}-mailto-${atIso}`,
      kind: "exported",
      atIso,
      note: "Opened a pre-filled draft in your own mail client. It is unsent until you press send there.",
      appSent: false,
    });
    window.location.href = url;
  }

  function handOff(pitch: OutboxPitch, by: string) {
    const atIso = new Date().toISOString();
    setStateById((current) => ({ ...current, [pitch.id]: "handed_off" }));
    recordEvent(pitch.id, {
      id: `${pitch.id}-handoff-${atIso}`,
      kind: "exported",
      atIso,
      note: `${by} recorded that this pitch was passed to a system outside Offpage. Offpage transmitted nothing.`,
      appSent: false,
    });
  }

  function assertSent(
    pitch: OutboxPitch,
    actor: string,
    channel: MarkSentChannelId,
  ) {
    const occurredAt = new Date();
    const assertion = markSent({
      workspaceId,
      pitchId: pitch.id,
      actorUserId: actor,
      channel,
      occurredAt,
    });
    recordEvent(pitch.id, {
      id: `${pitch.id}-marked-sent-${assertion.createdAt.toISOString()}`,
      kind: assertion.kind,
      atIso: assertion.createdAt.toISOString(),
      note: `${actor} says they sent this via ${MARK_SENT_CHANNEL_LABELS[channel]}. ${assertion.note}`,
      appSent: assertion.data.appSent,
    });
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,34fr)_minmax(0,66fr)]">
      {/* ── Left: the queue, grouped by state ───────────────────────────── */}
      <section aria-label="Pitch queue" className="min-w-0 space-y-4">
        {groups.map((group) => {
          const presentation = OUTBOX_STATE_PRESENTATION[group.state];
          return (
            <div key={group.state}>
              <div className="flex items-baseline justify-between gap-2 px-1 pb-1.5">
                <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                  <Badge variant={STATE_BADGE[group.state]} dot>
                    {presentation.label}
                  </Badge>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {group.pitches.length}
                  </span>
                </h2>
              </div>
              <p className="px-1 pb-2 text-xs text-muted-foreground">
                {presentation.description}
              </p>
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
                {group.pitches.map((pitch) => (
                  <li key={pitch.id}>
                    <QueueRow
                      pitch={pitch}
                      active={pitch.id === selected.id}
                      onSelect={() => {
                        setSelectedId(pitch.id);
                        setFailure(null);
                      }}
                    />
                  </li>
                ))}
              </ul>
            </div>
          );
        })}

        {queue.skipped.length > 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-surface p-4">
            <h3 className="text-sm font-semibold tracking-tight">
              Ranked posts that produced no pitch
            </h3>
            <ul className="mt-2 space-y-2">
              {queue.skipped.map((entry) => (
                <li key={entry.postUrl} className="text-xs">
                  <a
                    href={entry.postUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium hover:underline"
                  >
                    {entry.title}
                  </a>
                  <p className="mt-0.5 text-muted-foreground">{entry.reason}</p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {/* ── Right: the studio ────────────────────────────────────────────── */}
      <section aria-label="Selected pitch" className="min-w-0 space-y-5 pb-10">
        <PitchHeader pitch={selected} state={stateOf(selected)} />

        {selected.ungeneratableReason ? (
          <div className="rounded-xl border border-noevidence/40 bg-noevidence-soft/35 p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-noevidence-foreground">
              <Unlink aria-hidden="true" className="size-4 shrink-0" />
              No draft was written for this pairing
            </h3>
            <p className="mt-2 text-sm text-foreground">
              {selected.ungeneratableReason}
            </p>
            <p className="mt-2 text-sm text-muted-foreground">
              The pairing is still listed so the refusal is visible. A queue that
              silently dropped it would read as “we found nothing to say”, when the
              truth is that the capture did not give us enough to say it.
            </p>
          </div>
        ) : (
          <>
            {selected.drafts.length > 1 ? (
              <AngleSelector
                pitch={selected}
                activeAngle={activeAngle}
                onSelect={(angle) => {
                  setAngleById((current) => ({ ...current, [selected.id]: angle }));
                  // Edits belong to the angle they were made on; switching angle
                  // discards them rather than pasting one angle's prose under
                  // another angle's facts.
                  setEditsById((current) => {
                    const next = { ...current };
                    delete next[selected.id];
                    return next;
                  });
                }}
              />
            ) : null}

            <Editor
              subject={subject}
              body={body}
              onChange={(next) =>
                setEditsById((current) => ({ ...current, [selected.id]: next }))
              }
              onReset={
                edits
                  ? () =>
                      setEditsById((current) => {
                        const next = { ...current };
                        delete next[selected.id];
                        return next;
                      })
                  : null
              }
            />

            <GroundingPanel
              pitch={selected}
              facts={draft?.factsUsed ?? []}
              presentIds={review.factIdsPresent}
              removedIds={review.factIdsRemoved}
              claims={review.claims.claims}
              acknowledged={acknowledged}
              onToggleClaim={(sentence) =>
                setAcknowledgedById((current) => {
                  const list = current[selected.id] ?? [];
                  return {
                    ...current,
                    [selected.id]: list.includes(sentence)
                      ? list.filter((entry) => entry !== sentence)
                      : [...list, sentence],
                  };
                })
              }
            />

            <GuardrailPanel
              findings={review.decision.findings}
              status={review.decision.status}
              spam={review.spam}
            />

            <ContactPanel
              pitch={selected}
              contact={contact}
              supplied={supplied}
              onChange={(next) =>
                setContactById((current) => ({ ...current, [selected.id]: next }))
              }
            />

            <ApprovalAndExport
              key={`approve-${selected.id}`}
              pitch={selected}
              approval={approval}
              senderName={senderName}
              senderEmail={senderEmail}
              senderOk={senderOk}
              blockers={exportBlockers}
              canExport={canExport}
              busy={busy}
              failure={failure}
              onSenderName={setSenderName}
              onSenderEmail={setSenderEmail}
              onApprove={(by) => approve(selected, by)}
              onWithdraw={() => withdrawApproval(selected)}
              onExport={(format) => void runExport(selected, format)}
              onMailto={() => openMailClient(selected)}
              onHandOff={(by) => handOff(selected, by)}
              mailtoReady={Boolean(contact?.email)}
            />

            <ManualSendPanel
              key={`manual-${selected.id}`}
              disabled={!approval}
              onAssert={(actor, channel) => assertSent(selected, actor, channel)}
            />
          </>
        )}

        <EventLog events={events} />
      </section>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Queue row                                                                   */
/* -------------------------------------------------------------------------- */

function QueueRow({
  pitch,
  active,
  onSelect,
}: {
  pitch: OutboxPitch;
  active: boolean;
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
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="line-clamp-1 text-sm font-semibold tracking-tight">
            {pitch.outlet.name}
          </p>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
            {pitch.postTitle}
          </p>
        </div>
        <span className="shrink-0 text-right">
          <span className="font-mono text-sm font-semibold tabular-nums">
            {pitch.matchScore}
          </span>
          <span className="block text-[11px] text-subtle-foreground">fit</span>
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">
          {OPPORTUNITY_KIND_LABELS[pitch.outlet.kind]}
        </Badge>
        {pitch.outlet.isSynthetic ? (
          <Badge variant="warning" title={pitch.outlet.syntheticNote ?? undefined}>
            Illustrative
          </Badge>
        ) : null}
        {pitch.review.contact ? null : (
          <Badge variant="danger">No captured contact</Badge>
        )}
      </div>
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Header                                                                      */
/* -------------------------------------------------------------------------- */

function PitchHeader({
  pitch,
  state,
}: {
  pitch: OutboxPitch;
  state: OutboxState;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={STATE_BADGE[state]} dot>
          {OUTBOX_STATE_PRESENTATION[state].label}
        </Badge>
        <Badge variant="secondary">
          {OPPORTUNITY_KIND_LABELS[pitch.outlet.kind]}
        </Badge>
        <Badge variant={pitch.matchScore >= MIN_MATCH_SCORE ? "success" : "warning"}>
          {pitch.matchScore}/100 fit · floor {MIN_MATCH_SCORE}
        </Badge>
        <VerdictBadge verdict={pitch.postVerdict} />
      </div>

      <h2 className="mt-3 text-xl font-semibold tracking-tight text-balance">
        {pitch.outlet.homepageUrl ? (
          <a
            href={pitch.outlet.homepageUrl}
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            {pitch.outlet.name}
            <ExternalLink
              aria-hidden="true"
              className="ml-1 inline size-3.5 align-baseline opacity-60"
            />
          </a>
        ) : (
          pitch.outlet.name
        )}
      </h2>

      <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs tracking-wide text-muted-foreground uppercase">
            Post being promoted
          </dt>
          <dd className="mt-0.5">
            <a
              href={pitch.postUrl}
              target="_blank"
              rel="noreferrer"
              className="font-medium hover:underline"
            >
              {pitch.postTitle}
            </a>
            <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
              Published {formatDate(pitch.postPublishedAt)} · evidence receipt{" "}
              <span className="font-mono">{pitch.postReceipt}</span>
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-xs tracking-wide text-muted-foreground uppercase">
            Spokesperson
          </dt>
          <dd className="mt-0.5">
            {pitch.spokesperson ? (
              <>
                <span className="font-medium">{pitch.spokesperson.name}</span>,{" "}
                {pitch.spokesperson.title}
                <a
                  href={pitch.spokesperson.provenance}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-0.5 block text-xs text-primary hover:underline"
                >
                  Byline published at {shortenUrl(pitch.spokesperson.provenance, 52)}
                </a>
              </>
            ) : (
              <span className="text-muted-foreground">
                None. The captured feed publishes no byline for this post.
              </span>
            )}
          </dd>
        </div>
      </dl>

      <div className="mt-3 rounded-lg bg-surface-inset px-3 py-2.5">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Why the matcher paired them
        </p>
        <p className="mt-1 text-sm">{pitch.matchRationale}</p>
        {pitch.matchedTerms.length > 0 ? (
          <p className="mt-1.5 flex flex-wrap gap-1">
            {pitch.matchedTerms.slice(0, 10).map((term) => (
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

      {pitch.outlet.isSynthetic ? (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-weak/40 bg-weak-soft/40 px-3 py-2 text-xs text-weak-foreground">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {pitch.outlet.syntheticNote ??
            "This outlet record is illustrative, not a live opportunity, and must never be pitched."}
        </p>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Angles                                                                      */
/* -------------------------------------------------------------------------- */

function AngleSelector({
  pitch,
  activeAngle,
  onSelect,
}: {
  pitch: OutboxPitch;
  activeAngle: string;
  onSelect: (angle: string) => void;
}) {
  return (
    <fieldset className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <legend className="px-1 text-sm font-semibold tracking-tight">
        Angle
      </legend>
      <p className="text-sm text-muted-foreground">
        Each angle is a different email, not a rewording of one. Only angles the
        facts support were generated — {pitch.drafts.length} of four.
      </p>
      <div className="mt-4 grid gap-2.5 md:grid-cols-2">
        {pitch.drafts.map((entry) => {
          const active = entry.angle === activeAngle;
          return (
            <label
              key={entry.angle}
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
                  name={`angle-${pitch.id}`}
                  value={entry.angle}
                  checked={active}
                  onChange={() => onSelect(entry.angle)}
                  className="mt-0.5 size-3.5 shrink-0 accent-primary"
                />
                <span className="text-sm leading-snug font-medium">
                  {entry.angleLabel}
                </span>
              </span>
              <span className="text-xs text-muted-foreground">
                {entry.angleDescription}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/* -------------------------------------------------------------------------- */
/* Editor                                                                      */
/* -------------------------------------------------------------------------- */

function Editor({
  subject,
  body,
  onChange,
  onReset,
}: {
  subject: string;
  body: string;
  onChange: (next: Edits) => void;
  onReset: (() => void) | null;
}) {
  const words = wordCount(body);
  const inRange =
    words >= PITCH_TARGET_WORDS.min && words <= PITCH_TARGET_WORDS.max;

  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold tracking-tight">The draft</h3>
        <p className="text-xs text-muted-foreground">
          <span
            className={cn(
              "font-mono tabular-nums",
              inRange ? "text-observed-foreground" : "text-weak-foreground",
            )}
          >
            {words}
          </span>{" "}
          words · target {PITCH_TARGET_WORDS.min}–{PITCH_TARGET_WORDS.max}
          {onReset ? (
            <button
              type="button"
              onClick={onReset}
              className="ml-3 underline-offset-2 hover:text-foreground hover:underline"
            >
              Revert to the generated copy
            </button>
          ) : null}
        </p>
      </div>

      <div className="mt-3 space-y-3">
        <div>
          <Label htmlFor="pitch-subject">Subject</Label>
          <Input
            id="pitch-subject"
            value={subject}
            onChange={(event) =>
              onChange({ subject: event.target.value, body })
            }
            className="mt-1"
          />
        </div>
        <div>
          <Label htmlFor="pitch-body" hint="Edits re-run every guardrail below">
            Body
          </Label>
          <Textarea
            id="pitch-body"
            rows={16}
            value={body}
            onChange={(event) =>
              onChange({ subject, body: event.target.value })
            }
            className="mt-1 font-mono text-[13px] leading-relaxed"
          />
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Grounding                                                                   */
/* -------------------------------------------------------------------------- */

const FACT_SOURCE_LABELS = {
  post: "From the post",
  opportunity: "From the outlet's own catalog record",
  spokesperson: "From the byline",
} as const;

function GroundingPanel({
  pitch,
  facts,
  presentIds,
  removedIds,
  claims,
  acknowledged,
  onToggleClaim,
}: {
  pitch: OutboxPitch;
  facts: readonly PitchFact[];
  presentIds: readonly string[];
  removedIds: readonly string[];
  claims: readonly {
    readonly sentence: string;
    readonly signals: readonly string[];
    readonly tokens: readonly string[];
    readonly sourcedBy: readonly string[];
    readonly sourced: boolean;
  }[];
  acknowledged: readonly string[];
  onToggleClaim: (sentence: string) => void;
}) {
  const present = new Set(presentIds);
  const removed = new Set(removedIds);
  const locked = claims.filter((claim) => !claim.sourced);

  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <ScrollText aria-hidden="true" className="size-4 shrink-0" />
        Grounding — every fact this pitch stands on
      </h3>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Provenance is computed, not asserted: a fact appears here only because its
        exact string is in the copy. Open any source and check it.
      </p>

      <ul className="mt-4 divide-y divide-border rounded-lg border border-border">
        {facts.map((fact) => {
          const stillThere = present.has(fact.id);
          return (
            <li
              key={fact.id}
              className={cn(
                "flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2.5 text-sm",
                removed.has(fact.id) && "bg-weak-soft/25",
              )}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {fact.label}
                  </span>
                  <Badge variant="outline">
                    {FACT_SOURCE_LABELS[fact.source]}
                  </Badge>
                  {stillThere ? null : (
                    <Badge variant="warning">Edited out of the copy</Badge>
                  )}
                </span>
                <span className="break-words">{fact.value}</span>
                {isHttp(fact.provenance) ? (
                  <a
                    href={fact.provenance}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex w-fit items-center gap-1 text-xs text-primary hover:underline"
                  >
                    {shortenUrl(fact.provenance, 64)}
                    <ExternalLink aria-hidden="true" className="size-3" />
                  </a>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {fact.provenance}
                  </span>
                )}
              </span>
            </li>
          );
        })}
        {facts.length === 0 ? (
          <li className="px-3 py-2.5 text-sm text-muted-foreground">
            No grounded facts are attached to this draft.
          </li>
        ) : null}
      </ul>

      {removed.size > 0 ? (
        <p className="mt-2 flex items-start gap-2 text-xs text-weak-foreground">
          <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          {removed.size} grounded {removed.size === 1 ? "fact is" : "facts are"} no
          longer present in the edited copy. The panel stops claiming them rather
          than showing provenance for a sentence that is gone.
        </p>
      ) : null}

      {/* ── Locked claims ────────────────────────────────────────────────── */}
      <div className="mt-5">
        <h4 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          {locked.length > 0 ? (
            <Lock aria-hidden="true" className="size-4 shrink-0 text-noevidence" />
          ) : (
            <LockOpen
              aria-hidden="true"
              className="size-4 shrink-0 text-observed"
            />
          )}
          Checkable claims
        </h4>
        <p className="mt-1 text-sm text-muted-foreground">
          A sentence asserting a number, a percentage, a superlative or a research
          finding is something a journalist can check. It stays locked until a fact
          above covers it, or until you attach a source yourself.
        </p>

        {claims.length === 0 ? (
          <p className="mt-3 rounded-lg border border-border bg-surface-inset px-3 py-2.5 text-sm text-muted-foreground">
            This draft asserts nothing checkable — no figure, no ranking, no
            research claim. Nothing to lock.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {claims.map((claim) => {
              const attested = acknowledged.includes(claim.sentence);
              return (
                <li
                  key={claim.sentence}
                  className={cn(
                    "rounded-lg border px-3 py-2.5 text-sm",
                    claim.sourced
                      ? "border-border bg-surface-inset"
                      : "border-noevidence/40 bg-noevidence-soft/30",
                  )}
                >
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge variant={claim.sourced ? "success" : "danger"}>
                      {claim.sourced
                        ? attested
                          ? "Unlocked — you attached the source"
                          : "Sourced"
                        : "Locked"}
                    </Badge>
                    {claim.tokens.slice(0, 6).map((token) => (
                      <span
                        key={token}
                        className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px]"
                      >
                        {token}
                      </span>
                    ))}
                    <span className="text-xs text-muted-foreground">
                      {claim.signals.join(", ")}
                    </span>
                  </p>
                  <p className="mt-1.5">{claim.sentence}</p>
                  {claim.sourced && claim.sourcedBy.length > 0 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Covered by: {claim.sourcedBy.join(", ")}
                    </p>
                  ) : null}
                  {!claim.sourced ? (
                    <p className="mt-1 text-xs text-noevidence-foreground">
                      Nothing in the attached facts backs this. Remove it, or
                      confirm you hold a source — the confirmation is recorded as
                      yours, not as evidence Offpage found.
                    </p>
                  ) : null}
                  <Button
                    size="sm"
                    variant={attested ? "secondary" : "outline"}
                    className="mt-2"
                    onClick={() => onToggleClaim(claim.sentence)}
                  >
                    {attested
                      ? "Withdraw my source attestation"
                      : "I hold a source for this"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {pitch.postKeyClaim ? (
        <p className="mt-4 text-xs text-muted-foreground">
          The checkable claim this post offers was extracted from its own excerpt,
          not written here:{" "}
          <span className="font-mono">“{pitch.postKeyClaim}”</span>
        </p>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Guardrails                                                                  */
/* -------------------------------------------------------------------------- */

const SEVERITY_STYLE: Record<
  GuardrailSeverity,
  { badge: BadgeVariant; panel: string }
> = {
  block: {
    badge: "danger",
    panel: "border-noevidence/40 bg-noevidence-soft/30",
  },
  warn: { badge: "warning", panel: "border-weak/40 bg-weak-soft/30" },
  info: { badge: "secondary", panel: "border-border bg-surface-inset" },
};

function GuardrailPanel({
  findings,
  status,
  spam,
}: {
  findings: readonly GuardrailFinding[];
  status: "pass" | "warn" | "block";
  spam: {
    readonly score: number;
    readonly factors: readonly {
      readonly id: string;
      readonly detail: string;
      readonly points: number;
      readonly max: number;
    }[];
  };
}) {
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          {status === "block" ? (
            <ShieldAlert aria-hidden="true" className="size-4 shrink-0 text-noevidence" />
          ) : (
            <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-observed" />
          )}
          Guardrails
        </h3>
        <Badge
          variant={
            status === "block" ? "danger" : status === "warn" ? "warning" : "success"
          }
          dot
        >
          {status === "block"
            ? "Blocked"
            : status === "warn"
              ? "Warnings only"
              : "All guardrails passed"}
        </Badge>
      </div>

      {findings.length === 0 ? (
        <p className="mt-3 rounded-lg border border-border bg-surface-inset px-3 py-2.5 text-sm text-muted-foreground">
          Every check ran and none of them had anything to say. The checks
          themselves are listed in the methodology; they are enforced numbers, not
          preferences.
        </p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {findings.map((finding) => (
            <li
              key={`${finding.code}-${finding.explanation.slice(0, 24)}`}
              className={cn("rounded-lg border px-3 py-2.5", SEVERITY_STYLE[finding.severity].panel)}
            >
              <p className="flex flex-wrap items-center gap-2">
                <Badge variant={SEVERITY_STYLE[finding.severity].badge}>
                  {GUARDRAIL_SEVERITY_LABELS[finding.severity]}
                </Badge>
                <span className="font-mono text-xs font-semibold">
                  {finding.code}
                </span>
              </p>
              <p className="mt-1.5 text-sm">{finding.explanation}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Rule: {finding.rule}
              </p>
            </li>
          ))}
        </ul>
      )}

      {/* ── Spam meter ───────────────────────────────────────────────────── */}
      <div className="mt-5 rounded-lg border border-border bg-surface-inset p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h4 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Gauge aria-hidden="true" className="size-4 shrink-0" />
            Spam-signal score
          </h4>
          <p className="font-mono text-2xl leading-none font-semibold tabular-nums">
            {spam.score}
            <span className="ml-1 text-xs font-normal text-muted-foreground">
              /100
            </span>
          </p>
        </div>
        <Progress
          value={spam.score}
          tone={spam.score >= SPAM_RISK_WARN_THRESHOLD ? "WEAK" : "OBSERVED"}
          label="Spam-signal score"
          className="mt-3"
        />
        <p className="mt-2 text-xs text-muted-foreground">
          Warning threshold {SPAM_RISK_WARN_THRESHOLD}. This is the one number on
          this screen that is a judgment call rather than a shipped product
          literal, so it warns and never blocks — a heuristic does not get to veto
          a human reviewer.
        </p>

        <div className="mt-3 w-full overflow-x-auto overscroll-x-contain">
          <table className="w-full min-w-[28rem] text-left text-xs">
            <thead>
              <tr className="text-muted-foreground">
                <th scope="col" className="py-1 pr-3 font-medium">
                  Factor
                </th>
                <th scope="col" className="py-1 pr-3 font-medium">
                  What was measured
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Points
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {spam.factors.map((factor) => (
                <tr key={factor.id}>
                  <td className="py-1.5 pr-3 font-mono">{factor.id}</td>
                  <td className="py-1.5 pr-3 text-muted-foreground">
                    {factor.detail}
                  </td>
                  <td
                    className={cn(
                      "py-1.5 text-right font-mono tabular-nums",
                      factor.points > 0 && "font-semibold text-weak-foreground",
                    )}
                  >
                    {factor.points} / {factor.max}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Contact                                                                     */
/* -------------------------------------------------------------------------- */

function ContactPanel({
  pitch,
  contact,
  supplied,
  onChange,
}: {
  pitch: OutboxPitch;
  contact: ReviewContact | null;
  supplied: SuppliedContact | undefined;
  onChange: (next: SuppliedContact) => void;
}) {
  const captured = pitch.review.contact;
  const email = supplied?.email ?? "";
  const sourceUrl = supplied?.sourceUrl ?? "";

  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <Mail aria-hidden="true" className="size-4 shrink-0" />
        Editorial contact
      </h3>

      {captured ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-observed" />
          <span className="font-mono">{captured.email}</span>
          <span className="text-muted-foreground">
            {CONTACT_SOURCE_LABELS[captured.sourceKind]}
          </span>
          {captured.sourceUrl ? (
            <a
              href={captured.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              {hostOf(captured.sourceUrl)}
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>
          ) : null}
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          The capture found no published editorial address for {pitch.outlet.name},
          and Offpage does not guess, enrich or buy one. Until there is an address
          with a page that proves it, this pitch stays blocked.
        </p>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`contact-email-${pitch.id}`}>
            Address you found
          </Label>
          <Input
            id={`contact-email-${pitch.id}`}
            type="email"
            inputMode="email"
            placeholder="editor@example.com"
            value={email}
            onChange={(event) =>
              onChange({ email: event.target.value, sourceUrl })
            }
            className="mt-1"
          />
        </div>
        <div>
          <Label htmlFor={`contact-source-${pitch.id}`} required>
            Page that publishes it
          </Label>
          <Input
            id={`contact-source-${pitch.id}`}
            type="url"
            inputMode="url"
            placeholder="https://example.com/contact"
            value={sourceUrl}
            onChange={(event) =>
              onChange({ email, sourceUrl: event.target.value })
            }
            className="mt-1"
          />
        </div>
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        An address on its own is recorded as{" "}
        <span className="font-mono">user_supplied</span>, which the guardrails
        refuse — we cannot show anyone the page it came from. An address{" "}
        <em>with</em> the URL that publishes it is{" "}
        <span className="font-mono">public_page</span>, which is exactly what
        “public editorial contacts only, with visible provenance” asks for.
      </p>

      {contact ? (
        <p className="mt-2 text-xs">
          In force for this pitch:{" "}
          <span className="font-mono">{contact.email}</span> ·{" "}
          <span className="font-mono">{contact.sourceKind}</span>
        </p>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Approval and export                                                         */
/* -------------------------------------------------------------------------- */

function ApprovalAndExport({
  pitch,
  approval,
  senderName,
  senderEmail,
  senderOk,
  blockers,
  canExport,
  busy,
  failure,
  onSenderName,
  onSenderEmail,
  onApprove,
  onWithdraw,
  onExport,
  onMailto,
  onHandOff,
  mailtoReady,
}: {
  pitch: OutboxPitch;
  approval: Approval | undefined;
  senderName: string;
  senderEmail: string;
  senderOk: boolean;
  blockers: readonly GuardrailFinding[];
  canExport: boolean;
  busy: string | null;
  failure: ExportFailure | null;
  onSenderName: (value: string) => void;
  onSenderEmail: (value: string) => void;
  onApprove: (by: string) => void;
  onWithdraw: () => void;
  onExport: (format: "eml" | "csv") => void;
  onMailto: () => void;
  onHandOff: (by: string) => void;
  mailtoReady: boolean;
}) {
  const [approver, setApprover] = useState("");
  const name = approver.trim();

  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <h3 className="text-sm font-semibold tracking-tight">
        Approve, then take the file
      </h3>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Nothing leaves the outbox until a named person has approved it. The export
        endpoint re-derives this pitch from the corpus and re-runs every guardrail
        before it produces a byte, so approving here is a real gate rather than a
        label.
      </p>

      {/* Sender identity — the message is from them, not from us. */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="sender-name" hint="optional">
            Your name
          </Label>
          <Input
            id="sender-name"
            value={senderName}
            onChange={(event) => onSenderName(event.target.value)}
            placeholder="Jane Okafor"
            className="mt-1"
          />
        </div>
        <div>
          <Label htmlFor="sender-email" required>
            Your mailbox
          </Label>
          <Input
            id="sender-email"
            type="email"
            inputMode="email"
            value={senderEmail}
            onChange={(event) => onSenderEmail(event.target.value)}
            placeholder="you@yourcompany.com"
            aria-invalid={senderEmail.length > 0 && !senderOk}
            className="mt-1"
          />
        </div>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        Offpage has no mailbox of its own. The exported message is addressed{" "}
        <em>from you</em>, because you are the one who will send it.
      </p>

      {/* Approval */}
      <div className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface-inset p-3">
        {approval ? (
          <>
            <p className="text-sm">
              <Check
                aria-hidden="true"
                className="mr-1 inline size-4 align-text-bottom text-observed"
              />
              Approved by <span className="font-medium">{approval.by}</span> at{" "}
              <span className="font-mono text-xs tabular-nums">
                {utc(approval.atIso)}
              </span>
            </p>
            <Button variant="ghost" size="sm" onClick={onWithdraw} className="ml-auto">
              Withdraw approval
            </Button>
          </>
        ) : (
          <>
            <div className="min-w-0 flex-1">
              <Label htmlFor={`approver-${pitch.id}`} required>
                Approved by
              </Label>
              <Input
                id={`approver-${pitch.id}`}
                value={approver}
                onChange={(event) => setApprover(event.target.value)}
                placeholder="Your name"
                className="mt-1"
              />
            </div>
            <Button
              disabled={name.length === 0}
              onClick={() => onApprove(name)}
              title={
                name.length === 0
                  ? "An approval needs an author. Type the name of the person signing off."
                  : undefined
              }
            >
              Approve this pitch
            </Button>
          </>
        )}
      </div>

      {/* Export row */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={!canExport || busy !== null}
          onClick={() => onExport("eml")}
        >
          <Download className="size-4" />
          {busy === `${pitch.id}:eml` ? "Building…" : "Export .eml"}
        </Button>
        <Button
          variant="outline"
          disabled={!canExport || busy !== null}
          onClick={() => onExport("csv")}
        >
          <Download className="size-4" />
          {busy === `${pitch.id}:csv` ? "Building…" : "Export CSV"}
        </Button>
        <Button
          variant="outline"
          disabled={!canExport || !mailtoReady}
          onClick={onMailto}
        >
          <Mail className="size-4" />
          Open in mail client
        </Button>
        <Button
          variant="ghost"
          disabled={!approval}
          onClick={() => onHandOff(approval?.by ?? "")}
        >
          <Hand className="size-4" />
          Record a hand-off
        </Button>
      </div>

      <p className="mt-2 flex items-start gap-2 text-xs text-muted-foreground">
        <MailX aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        {NO_SEND_NOTICE}
      </p>

      {!approval ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Exports are disabled: no human approval is recorded on this pitch.
        </p>
      ) : null}
      {approval && !senderOk ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Exports are disabled: the message needs a mailbox to be from.
        </p>
      ) : null}

      {blockers.length > 0 ? (
        <div className="mt-3 rounded-lg border border-noevidence/40 bg-noevidence-soft/30 p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-noevidence-foreground">
            <ShieldAlert aria-hidden="true" className="size-4 shrink-0" />
            The export endpoint would refuse this pitch right now
          </p>
          <ul className="mt-2 space-y-2">
            {blockers.map((finding) => (
              <li key={finding.code} className="text-xs">
                <span className="font-mono font-semibold">{finding.code}</span>
                <span className="mt-0.5 block">{finding.explanation}</span>
                <span className="mt-0.5 block text-muted-foreground">
                  Rule: {finding.rule}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {failure ? (
        <div className="mt-3 rounded-lg border border-noevidence/40 bg-noevidence-soft/30 p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-noevidence-foreground">
            <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
            {failure.message}
          </p>
          {failure.findings.length > 0 ? (
            <ul className="mt-2 space-y-2">
              {failure.findings.map((finding) => (
                <li key={finding.code} className="text-xs">
                  <span className="font-mono font-semibold">{finding.code}</span>
                  <span className="mt-0.5 block">{finding.explanation}</span>
                  <span className="mt-0.5 block text-muted-foreground">
                    Rule: {finding.rule}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Manual send assertion — deliberately not part of the export row             */
/* -------------------------------------------------------------------------- */

function ManualSendPanel({
  disabled,
  onAssert,
}: {
  disabled: boolean;
  onAssert: (actor: string, channel: MarkSentChannelId) => void;
}) {
  const [actor, setActor] = useState("");
  const [channel, setChannel] = useState<MarkSentChannelId>("own_email_client");
  const name = actor.trim();

  return (
    <div className="rounded-xl border-2 border-dashed border-border-strong bg-surface-inset p-5">
      <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <Hand aria-hidden="true" className="size-4 shrink-0" />
        “I sent this myself”
      </h3>
      <p className="mt-1.5 text-sm text-muted-foreground">
        This control is separated from everything above on purpose. Every other
        button on this screen records something{" "}
        <strong className="font-semibold text-foreground">Offpage did</strong>.
        This one records something{" "}
        <strong className="font-semibold text-foreground">you did</strong>, outside
        the app, and it is stored as your assertion — kind{" "}
        <span className="font-mono">marked_sent</span>, attributed to you, with{" "}
        <span className="font-mono">appSent: false</span> written into the row
        itself so nobody reading the log in six months can mistake it for a send by
        this product.
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <Label htmlFor="manual-send-actor" required>
            Recorded by
          </Label>
          <Input
            id="manual-send-actor"
            value={actor}
            onChange={(event) => setActor(event.target.value)}
            placeholder="Your name"
            className="mt-1"
          />
        </div>
        <div className="min-w-0 flex-1">
          <Label htmlFor="manual-send-channel">Sent from</Label>
          <Select
            id="manual-send-channel"
            value={channel}
            onChange={(event) =>
              setChannel(event.target.value as MarkSentChannelId)
            }
            className="mt-1"
            options={Object.entries(MARK_SENT_CHANNEL_LABELS).map(
              ([value, label]) => ({ value, label }),
            )}
          />
        </div>
        <Button
          variant="secondary"
          disabled={disabled || name.length === 0}
          onClick={() => onAssert(name, channel)}
          title={
            disabled
              ? "Approve the pitch first — there is nothing to have sent."
              : undefined
          }
        >
          Record that I sent it
        </Button>
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        Recording this does not change the state of the pitch. There is no{" "}
        <span className="font-mono">sent</span> state to move it to.
      </p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Event log                                                                   */
/* -------------------------------------------------------------------------- */

function EventLog({ events }: { events: readonly PitchEvent[] }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <Link2 aria-hidden="true" className="size-4 shrink-0" />
        Event log
      </h3>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Append-only, and scoped to this browser session — this build ships no
        database, so nothing here survives a reload, and the screen says so rather
        than implying a persisted audit trail.
      </p>

      {events.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          Nothing has happened to this pitch yet.
        </p>
      ) : (
        <ol className="mt-3 space-y-2">
          {events.map((event) => (
            <li
              key={event.id}
              className="rounded-lg border border-border bg-surface-inset px-3 py-2.5 text-sm"
            >
              <p className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={event.kind === "marked_sent" ? "warning" : "secondary"}
                >
                  {event.kind}
                </Badge>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {utc(event.atIso)}
                </span>
                <span className="font-mono text-[11px] text-subtle-foreground">
                  appSent: {String(event.appSent)}
                </span>
              </p>
              <p className="mt-1">{event.note}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function isHttp(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** Always UTC, so a timestamp reads the same on every machine. */
function utc(iso: string): string {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return iso;
  return `${value.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

function filenameFrom(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="([^"]+)"/.exec(header);
  return match ? match[1] : fallback;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** Reads the JSON error envelope the export routes return, defensively. */
function readFailure(detail: unknown, status: number): ExportFailure {
  const fallback = `The export endpoint refused the request (HTTP ${status}).`;
  if (typeof detail !== "object" || detail === null) {
    return { message: fallback, findings: [] };
  }
  const record = detail as {
    error?: unknown;
    findings?: unknown;
  };
  const message = typeof record.error === "string" ? record.error : fallback;
  const findings = Array.isArray(record.findings)
    ? (record.findings.filter(
        (entry): entry is GuardrailFinding =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as GuardrailFinding).code === "string" &&
          typeof (entry as GuardrailFinding).explanation === "string" &&
          typeof (entry as GuardrailFinding).rule === "string",
      ) as GuardrailFinding[])
    : [];
  return { message, findings };
}
