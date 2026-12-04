// One date format for the whole OMS: DD-MM-YYYY (and DD-MM-YYYY hh:mm AM
// when the time matters). Always India time, so a server on UTC (Vercel)
// prints the same day a user in India sees.
//
// Accepts a Date, a timestamp, an ISO string, or the date strings already
// stored in the data ("2026-05-22", "05/09/2026", "05-09-2026", "5.9.2026").
// A date-only string is reordered as-is, never shifted by a time zone.

const IST = "Asia/Kolkata";

type DateLike = Date | string | number | null | undefined;

const pad = (n: number | string) => String(n).padStart(2, "0");

function istParts(d: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: IST,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return {
    day: get("day"),
    month: get("month"),
    year: get("year"),
    hour: get("hour"),
    minute: get("minute"),
    ampm: get("dayPeriod").toUpperCase(),
  };
}

// A plain calendar date written as text: returns DD-MM-YYYY, or null when the
// text is not one of those shapes (then it is parsed as a full date/time).
function fromDateOnlyText(s: string): string | null {
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return `${pad(m[3])}-${pad(m[2])}-${m[1]}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return `${pad(m[1])}-${pad(m[2])}-${m[3]}`;
  return null;
}

function toDate(v: DateLike): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

/** DD-MM-YYYY. Empty or unreadable input gives `fallback` ("—" by default). */
export function formatDate(v: DateLike, fallback = "—"): string {
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return fallback;
    const dateOnly = fromDateOnlyText(s);
    if (dateOnly) return dateOnly;
  }
  const d = toDate(v);
  if (!d) return typeof v === "string" && v.trim() ? v : fallback;
  const p = istParts(d);
  return `${p.day}-${p.month}-${p.year}`;
}

/** DD-MM-YYYY hh:mm AM. A date-only value gives just DD-MM-YYYY. */
export function formatDateTime(v: DateLike, fallback = "—"): string {
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return fallback;
    const dateOnly = fromDateOnlyText(s);
    if (dateOnly) return dateOnly;
  }
  const d = toDate(v);
  if (!d) return typeof v === "string" && v.trim() ? v : fallback;
  const p = istParts(d);
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute} ${p.ampm}`;
}

/** hh:mm AM (India time). */
export function formatTime(v: DateLike, fallback = ""): string {
  const d = toDate(v);
  if (!d) return fallback;
  const p = istParts(d);
  return `${p.hour}:${p.minute} ${p.ampm}`;
}
