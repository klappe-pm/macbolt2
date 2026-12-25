/** Small display helpers. Plain words, no jargon. */

/** "2026-12-24" with no time: a whole local day, not UTC midnight (which is the evening before, in the Americas). */
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const localDay = (iso: string) => new Date(`${iso}T00:00:00`);

export function ago(iso: string | number | null | undefined): string {
  if (iso == null || iso === "") return "";
  if (typeof iso === "string" && BARE_DATE.test(iso)) {
    // A day has no hour: count whole days from today, either way.
    const d = localDay(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
    if (days === 0) return "today";
    if (days === -1) return "yesterday";
    if (days === 1) return "tomorrow";
    if (days < 0 && days > -14) return `${-days}d ago`;
    if (days > 0 && days < 14) return `in ${days}d`;
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (Number.isNaN(t)) return String(iso);
  const diff = (Date.now() - t) / 1000;
  // A few seconds ahead is clock skew; further ahead is a time to come (a due date, a renewal), said as such.
  const s = Math.abs(diff);
  if (s < 60) return "just now";
  const future = diff < 0;
  const say = (n: number, unit: string) => (future ? `in ${n}${unit}` : `${n}${unit} ago`);
  if (s < 3600) return say(Math.floor(s / 60), "m");
  if (s < 86400) return say(Math.floor(s / 3600), "h");
  if (s < 86400 * 14) return say(Math.floor(s / 86400), "d");
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function dateTime(iso: string | number | null | undefined): string {
  if (iso == null || iso === "") return "";
  if (typeof iso === "string" && BARE_DATE.test(iso)) {
    // Drawn as day() draws it, so a column mixing days and times reads alike.
    const d = localDay(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function day(iso: string): string {
  // A bare date is a local day. `new Date("2026-12-24")` would read it as UTC midnight: the day before, in the Americas.
  const d = BARE_DATE.test(iso) ? localDay(iso) : new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function duration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  // Whole seconds first, so 59.6 s reads "1m" rather than "60s".
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export function money(usd: number | null | undefined): string {
  if (usd == null) return "";
  return usd.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: usd < 10 ? 2 : 0 });
}

export function count(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "";
  // Each unit starts where the one below would round up to 1000 of itself: 999,500 is "1.0M", not "1000k".
  if (n >= 999_950_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  return n.toLocaleString();
}

export function bytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const places = (v: number, i: number) => (v < 10 && i > 0 ? 1 : 0);
  let i = 0;
  let v = n;
  // Move up a unit when the number as drawn would reach 1024: 1023.9 B is "1.0 KB", not "1024 B".
  while (i < units.length - 1 && Number(v.toFixed(places(v, i))) >= 1024) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(places(v, i))} ${units[i]}`;
}

/** Encodes any id (often a full path) so it is safe as one URL segment. */
export const enc = (id: string) => encodeURIComponent(id);
/**
 * Reads an id from `useParams`. The router has already decoded it once, so it is used as it is: decoding
 * again would turn an id holding "%41" into "A" and "My%20Notes" into "My Notes", and open the wrong record.
 */
export const dec = (id: string | undefined) => id ?? "";
