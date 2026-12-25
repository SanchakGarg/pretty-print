/**
 * The numbers above the History table: pure maths shared by the stats route
 * (routes/history.ts) and its tests. Days and hours are the makerspace's own,
 * in MAKERSPACE_ZONE, so a print started at 1 am counts on the day people saw it.
 */
import { COLOUR_FAMILIES, familyOf, type ColourFamily } from "./colour-family";
import { RUN_STATUSES, type RunFilament, type RunStatus } from "./history";

/** The makerspace's time zone: days, weeks and hours of the stats are counted here. */
export const MAKERSPACE_ZONE = "Asia/Kolkata";

/** Past this many days in the range, the timeline counts by week. */
export const WEEKLY_AFTER_DAYS = 60;

export type StatusCounts = Record<RunStatus, number>;
export type BucketSize = "day" | "week";

export const noCounts = (): StatusCounts => Object.fromEntries(RUN_STATUSES.map((s) => [s, 0])) as StatusCounts;

/** Printed ÷ every run that ended (printed, failed, cancelled), 0–1; null when none ended. */
export function successRate(c: Pick<StatusCounts, "printed" | "failed" | "cancelled">): number | null {
  const ended = c.printed + c.failed + c.cancelled;
  return ended > 0 ? c.printed / ended : null;
}

/** "YYYY-MM-DD" of an instant, in the given zone. */
export function dayIn(at: Date, zone = MAKERSPACE_ZONE): string {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

const toUtc = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

export const addDays = (day: string, n: number) => fromUtc(toUtc(day) + n * DAY_MS);

/** Days from `from` to `to`, both counted: the same day is 1. */
export const daysBetween = (from: string, to: string) => Math.round((toUtc(to) - toUtc(from)) / DAY_MS) + 1;

/** The Monday of a day's week (as Postgres date_trunc('week') counts it). */
export function weekStart(day: string): string {
  const dow = (new Date(toUtc(day)).getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return addDays(day, -dow);
}

export const bucketSizeFor = (from: string, to: string): BucketSize => (daysBetween(from, to) > WEEKLY_AFTER_DAYS ? "week" : "day");

export type Bucket = { start: string; counts: StatusCounts };

/**
 * Every bucket from `from` to `to`, in order, with the counted rows dropped
 * in and empty ones at zero, so a quiet day still takes its place on the axis.
 * Rows carry the bucket's start day, as the SQL groups them.
 */
export function fillBuckets(rows: Array<{ start: string; status: RunStatus; n: number }>, from: string, to: string, size: BucketSize): Bucket[] {
  if (from > to) [from, to] = [to, from];
  const first = size === "week" ? weekStart(from) : from;
  const step = size === "week" ? 7 : 1;
  const out: Bucket[] = [];
  const at = new Map<string, Bucket>();
  for (let d = first; d <= to; d = addDays(d, step)) {
    const b = { start: d, counts: noCounts() };
    out.push(b);
    at.set(d, b);
  }
  for (const r of rows) {
    const b = at.get(r.start);
    if (b) b.counts[r.status] += r.n;
  }
  return out;
}

type RunGrams = { filaments: RunFilament[]; gramsUsed: number | null; gramsEstimated: number | null };

/**
 * A run's grams, split over its filaments: by each filament's own grams when
 * every one has them, evenly otherwise. Total is grams used when known, else
 * the estimate. Null when no grams are known.
 */
export function gramsByFilament(run: RunGrams): { total: number; shares: Array<{ filament: RunFilament; grams: number }> } | null {
  const own = run.filaments.map((f) => f.grams);
  const ownSum = own.every((g) => g != null && g >= 0) ? own.reduce<number>((a, g) => a + g!, 0) : 0;
  const total = run.gramsUsed ?? run.gramsEstimated ?? (ownSum > 0 ? ownSum : null);
  if (total == null || total <= 0) return null;
  return {
    total,
    shares: run.filaments.map((filament, i) => ({
      filament,
      grams: ownSum > 0 ? (total * own[i]!) / ownSum : total / run.filaments.length,
    })),
  };
}

/** A run's grams by filament type. A filament with no type counts as "Unknown". */
export function gramsByType(run: RunGrams): Array<{ type: string; grams: number }> {
  const split = gramsByFilament(run);
  if (!split) return [];
  if (!split.shares.length) return [{ type: "Unknown", grams: split.total }];
  return split.shares.map(({ filament, grams }) => ({
    type: filament.type?.trim() || "Unknown",
    grams,
  }));
}

const HEX6 = /^#[0-9a-f]{6}$/i;
export type ColourGrams = { family: ColourFamily | null; hex: string | null; grams: number };

/**
 * A run's grams by colour family, one entry per family. `hex` is the
 * heaviest exact colour in that family, for showing a swatch. Filaments
 * with no colour, or one that fits no family, count as `family: null`.
 */
export function gramsByColour(run: RunGrams): ColourGrams[] {
  const split = gramsByFilament(run);
  if (!split) return [];
  if (!split.shares.length) return [{ family: null, hex: null, grams: split.total }];
  const by = new Map<string, { family: ColourFamily | null; grams: number; hex: string | null; hexGrams: number }>();
  for (const { filament, grams } of split.shares) {
    const raw = typeof filament.colourHex === "string" ? filament.colourHex.trim() : null;
    const hex = raw && HEX6.test(raw) ? raw.toLowerCase() : null;
    const family = familyOf(hex);
    const key = family ?? "unknown";
    const cur = by.get(key) ?? { family, grams: 0, hex: null, hexGrams: -1 };
    cur.grams += grams;
    if (hex && grams > cur.hexGrams) {
      cur.hex = hex;
      cur.hexGrams = grams;
    }
    by.set(key, cur);
  }
  return [...by.values()].map(({ family, hex, grams }) => ({ family, hex, grams }));
}

/** The label of a colour family, or "Unknown" for no family. */
export function colourFamilyName(family: ColourFamily | null): string {
  return family ? (COLOUR_FAMILIES.find((f) => f.id === family)?.label ?? family) : "Unknown";
}
