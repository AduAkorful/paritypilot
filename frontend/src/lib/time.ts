// Server and browser render the same text: fixed locale, fixed time zone, explicit "UTC" suffix.
const dateTime = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
});
const shortDateTime = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
});
const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
const timeWithSeconds = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: "UTC",
});
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function valid(unixSeconds: number): Date | null {
  if (!Number.isFinite(unixSeconds)) return null;
  const value = new Date(unixSeconds * 1000);
  return Number.isNaN(value.getTime()) ? null : value;
}

/** "Dec 5, 2026, 14:03 UTC" */
export function formatUtcDateTime(unixSeconds: number): string {
  const value = valid(unixSeconds);
  return value ? `${dateTime.format(value)} UTC` : "Time unavailable";
}

/** "Dec 5, 14:03 UTC" — for rows where the year is implied by context. */
export function formatUtcShortDateTime(unixSeconds: number): string {
  const value = valid(unixSeconds);
  return value ? `${shortDateTime.format(value)} UTC` : "Time unavailable";
}

/** "14:03 UTC" or "14:03:22 UTC" */
export function formatUtcTime(unixSeconds: number, seconds = false): string {
  const value = valid(unixSeconds);
  return value ? `${(seconds ? timeWithSeconds : time).format(value)} UTC` : "Time unavailable";
}

/** "Dec 5, 2026" (UTC calendar date) */
export function formatUtcDate(unixSeconds: number): string {
  const value = valid(unixSeconds);
  return value ? date.format(value) : "Date unavailable";
}

/** Machine-readable value for a <time dateTime> attribute. */
export function isoFromUnix(unixSeconds: number): string | undefined {
  return valid(unixSeconds)?.toISOString();
}

export function unixFromIso(value: string): number {
  return Date.parse(value) / 1000;
}

/** "14:03" — a clock time on a chart axis that says it is UTC once, elsewhere. */
export function formatUtcClock(unixSeconds: number): string {
  const value = valid(unixSeconds);
  return value ? time.format(value) : "";
}

/** "Dec 5" (UTC calendar day) */
export function formatUtcDay(unixSeconds: number): string {
  const value = valid(unixSeconds);
  return value ? day.format(value) : "";
}
