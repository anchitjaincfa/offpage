/**
 * Pure presentation formatters.
 *
 * Deliberately dependency-free and deterministic: every date is rendered in UTC so
 * a value formatted during the server render is byte-identical to the one React
 * produces on the client. A locale-dependent `toLocaleDateString()` here would
 * produce hydration mismatches on the very screens that are meant to look precise.
 *
 * Safe to import from client components — nothing in this module touches the
 * filesystem, the database or `@/server/*`.
 */

const DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
});

const MONTH = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
});

const NUMBER = new Intl.NumberFormat("en-US");

const COMPACT = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

/** `Mar 12, 2026`, or an em dash when the source gave us no trustworthy date. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return "—";
  return DATE.format(value);
}

/** `Mar 2026`. Used for cadence buckets. */
export function formatMonth(iso: string | null | undefined): string {
  if (!iso) return "—";
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return "—";
  return MONTH.format(value);
}

export function formatNumber(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? NUMBER.format(value)
    : "—";
}

export function formatCompact(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? COMPACT.format(value)
    : "—";
}

/** Whole-dollar figure from a cent amount. Returns null so callers can branch. */
export function formatUsdFromCents(cents: number | null | undefined): string | null {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return null;
  return USD.format(cents / 100);
}

export function formatPercent(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${Math.round(value)}%`
    : "—";
}

/** `12 days ago` / `in 3 days`, relative to a caller-supplied "now". */
export function formatAge(iso: string | null | undefined, now: Date): string {
  if (!iso) return "—";
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return "—";
  const days = Math.round((now.getTime() - value.getTime()) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days > 0) {
    if (days < 30) return `${days} days ago`;
    if (days < 365) return `${Math.round(days / 30)} months ago`;
    return `${Math.round(days / 365)} years ago`;
  }
  const ahead = Math.abs(days);
  return ahead < 30 ? `in ${ahead} days` : `in ${Math.round(ahead / 30)} months`;
}

/** Strips the scheme and any trailing slash so a URL can sit inside dense text. */
export function shortenUrl(url: string, maxLength = 44): string {
  const bare = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return bare.length <= maxLength ? bare : `${bare.slice(0, maxLength - 1)}…`;
}

/** `example.com` from any absolute URL; the input itself when it will not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}
