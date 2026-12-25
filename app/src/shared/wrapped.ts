/**
 * The year in review (admins): one year's print runs, rolled up per printer
 * and across the whole makerspace. Pure data and maths, shared by the
 * wrapped route and its tests, so the story on the page is built from the
 * same rules as the History stats: days, months and hours are the
 * makerspace's own (MAKERSPACE_ZONE), hours come from the printer's own
 * print time when it gave one, grams from what was used (or the slicer's
 * estimate for a finished print without a count).
 */
import type { ColourFamily } from "./colour-family";
import { formatDuration, formatGrams } from "./format";
import type { PrinterBed } from "./geometry/printers";
import type { RunFilament, RunStatus } from "./history";
import { MAKERSPACE_ZONE, colourFamilyName, gramsByColour, gramsByType, successRate } from "./history-stats";
import type { Accent, PrinterLook } from "./printer-look";

/* ---------- what the page is told ---------- */

export type WrappedFilament = { type: string; grams: number; estimated: boolean };
export type WrappedColour = { family: ColourFamily | null; name: string; hex: string | null; grams: number };
export type WrappedPrint = { name: string; startedAt: string; seconds: number; grams: number | null; status: RunStatus };
export type WrappedTopPrint = { name: string; count: number };
export type WrappedDay = { date: string; count: number };
export type WrappedPersonality = { id: string; title: string; blurb: string };

/** One printer's year, or (in `WrappedTotals`) the whole makerspace's. */
export type WrappedStats = {
  /** Print runs started in the year. */
  prints: number;
  printed: number;
  failed: number;
  cancelled: number;
  /** Still printing or paused. */
  running: number;
  /** Printed ÷ every run that ended, 0–1; null when none ended. */
  successRate: number | null;
  /** Hours of every run that ended: the printer's own count when it gave one, else start to end. */
  hours: number;
  /** Grams spent on runs that ended: used grams, or the estimate for a printed run without one. */
  grams: number;
  /** How much of `grams` is the slicer's estimate. */
  gramsEstimated: number;
  /** Prints started in each month, January first. */
  months: number[];
  /** 0–11, the month with the most starts; null in a year with no prints. */
  busiestMonth: number | null;
  /** 0 = Monday … 6 = Sunday. */
  busiestWeekday: number | null;
  /** 0–23, makerspace time. */
  busiestHour: number | null;
  busiestDay: WrappedDay | null;
  /** Share of starts between 20:00 and 05:59; null in a year with no prints. */
  nightShare: number | null;
  /** Share of starts on Saturday or Sunday. */
  weekendShare: number | null;
  /** Most grams first, at most five. */
  topMaterials: WrappedFilament[];
  /** Most grams first, at most five. */
  topColours: WrappedColour[];
  /** The longest print that ended; null when none did. */
  longest: WrappedPrint | null;
  /** The most-printed name among printed runs; null when none printed. */
  topPrint: WrappedTopPrint | null;
};

export type WrappedPrinter = WrappedStats & {
  /** 1 is the printer with the most prints. */
  rank: number;
  code: string;
  name: string;
  model: string;
  brand: string;
  accent: Accent;
  look: PrinterLook;
  bed: PrinterBed | null;
  personality: WrappedPersonality;
};

export type WrappedAwardId = "champion" | "workhorse" | "perfectionist" | "colourist" | "night-owl" | "marathoner";

export type WrappedAward = {
  id: WrappedAwardId;
  title: string;
  blurb: string;
  value: string;
  printer: { code: string; name: string };
};

export type WrappedTotals = WrappedStats & {
  activePrinters: number;
  topPrinter: { code: string; name: string; prints: number } | null;
};

/** GET /api/wrapped?year=2026 (year defaults to the current one in the makerspace's zone). */
export type WrappedYear = {
  year: number;
  zone: string;
  /** Years with any history, newest first; always includes `year`. */
  availableYears: number[];
  totals: WrappedTotals;
  /** Printers with at least one print this year, most prints first. */
  printers: WrappedPrinter[];
  awards: WrappedAward[];
  personality: WrappedPersonality;
};

/** A printer the wrap can name and draw. */
export type WrappedPrinterInfo = {
  id: string;
  code: string;
  name: string;
  model: string;
  brand: string;
  accent: Accent;
  look: PrinterLook;
  bed: PrinterBed | null;
};

/** One run started in the year, as the roll-up needs it. */
export type WrappedRun = {
  printerId: string;
  name: string;
  startedAt: Date;
  endedAt: Date | null;
  status: RunStatus;
  filaments: RunFilament[];
  gramsUsed: number | null;
  gramsEstimated: number | null;
  /** The printer's own print time in seconds, when it reported one. */
  printSeconds: number | null;
};

/* ---------- small words and numbers ---------- */

export const formatCount = (n: number): string => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const printsText = (n: number): string => `${formatCount(n)} print${n === 1 ? "" : "s"}`;
/** Hours: one decimal under ten, whole from ten up (the same as the History stats). */
export const wrappedHours = (hours: number): string => `${hours < 10 ? Math.round(hours * 10) / 10 : Math.round(hours)} h`;
const pct = (share: number) => `${Math.round(share * 100)}%`;
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const endedOf = (s: Pick<WrappedStats, "printed" | "failed" | "cancelled">) => s.printed + s.failed + s.cancelled;

/** A print's name as people read it: no file extension, never empty. */
export function cleanPrintName(name: string): string {
  const tidy = (name ?? "").trim().replace(/\.(gcode|gco|bgcode|3mf)$/i, "").trim();
  return tidy || "Untitled print";
}

/* ---------- the makerspace's clock ---------- */

export type LocalWhen = { year: number; month: number; day: number; hour: number; date: string; weekday: number; weekend: boolean; night: boolean };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
    formatters.set(zone, f);
  }
  return f;
}

/** Where an instant falls on the makerspace's calendar: its month, weekday (Monday 0), hour and day. */
export function localWhen(at: Date, zone = MAKERSPACE_ZONE): LocalWhen {
  const parts = formatterFor(zone).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const year = get("year");
  const month = get("month") - 1;
  const day = get("day");
  const hour = get("hour") % 24;
  const weekday = (new Date(Date.UTC(year, month, day)).getUTCDay() + 6) % 7;
  const date = `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, hour, date, weekday, weekend: weekday >= 5, night: hour >= 20 || hour < 6 };
}

/* ---------- one run's numbers ---------- */

/** A run's own print time in seconds: what the printer reported, else start to end; never below zero. Null until it ends. */
export function runSeconds(run: Pick<WrappedRun, "startedAt" | "endedAt" | "printSeconds">): number | null {
  if (!run.endedAt) return null;
  const reported = typeof run.printSeconds === "number" && Number.isFinite(run.printSeconds) ? run.printSeconds : null;
  const seconds = reported ?? (run.endedAt.getTime() - run.startedAt.getTime()) / 1000;
  return Math.max(0, Number.isFinite(seconds) ? seconds : 0);
}

/** Grams a run spent: what it used, or the slicer's estimate for a finished print; nothing until it ends. */
export function runGrams(run: Pick<WrappedRun, "status" | "endedAt" | "gramsUsed" | "gramsEstimated">): number {
  if (!run.endedAt) return 0;
  if (typeof run.gramsUsed === "number" && Number.isFinite(run.gramsUsed)) return Math.max(0, run.gramsUsed);
  if (run.status === "printed" && typeof run.gramsEstimated === "number" && Number.isFinite(run.gramsEstimated)) return Math.max(0, run.gramsEstimated);
  return 0;
}

/* ---------- the roll-up ---------- */

type Tally = {
  prints: number;
  printed: number;
  failed: number;
  cancelled: number;
  running: number;
  seconds: number;
  grams: number;
  gramsEstimated: number;
  months: number[];
  weekdays: number[];
  clock: number[];
  days: Map<string, number>;
  night: number;
  weekend: number;
  materials: Map<string, { type: string; grams: number; estimated: boolean }>;
  colours: Map<string, { family: ColourFamily | null; grams: number; hexes: Map<string, number> }>;
  longest: WrappedPrint | null;
  names: Map<string, { name: string; count: number }>;
};

const newTally = (): Tally => ({
  prints: 0,
  printed: 0,
  failed: 0,
  cancelled: 0,
  running: 0,
  seconds: 0,
  grams: 0,
  gramsEstimated: 0,
  months: Array<number>(12).fill(0),
  weekdays: Array<number>(7).fill(0),
  clock: Array<number>(24).fill(0),
  days: new Map(),
  night: 0,
  weekend: 0,
  materials: new Map(),
  colours: new Map(),
  longest: null,
  names: new Map(),
});

/** Whether a run's filament use is counted in the material and colour breakdowns (as in the History stats). */
const usesFilament = (run: WrappedRun, grams: number) =>
  grams > 0 && (run.status === "printed" || ((run.status === "failed" || run.status === "cancelled") && run.gramsUsed != null));

function addRun(t: Tally, run: WrappedRun, when: LocalWhen) {
  t.prints += 1;
  if (run.status === "printed") t.printed += 1;
  else if (run.status === "failed") t.failed += 1;
  else if (run.status === "cancelled") t.cancelled += 1;
  else t.running += 1;

  t.months[when.month] = (t.months[when.month] ?? 0) + 1;
  t.weekdays[when.weekday] = (t.weekdays[when.weekday] ?? 0) + 1;
  t.clock[when.hour] = (t.clock[when.hour] ?? 0) + 1;
  t.days.set(when.date, (t.days.get(when.date) ?? 0) + 1);
  if (when.night) t.night += 1;
  if (when.weekend) t.weekend += 1;

  if (run.endedAt) {
    const seconds = runSeconds(run) ?? 0;
    t.seconds += seconds;
    const grams = runGrams(run);
    t.grams += grams;
    if (run.status === "printed" && run.gramsUsed == null) t.gramsEstimated += grams;
    if (!t.longest || seconds > t.longest.seconds) {
      t.longest = {
        name: cleanPrintName(run.name),
        startedAt: run.startedAt.toISOString(),
        seconds,
        grams: grams > 0 ? round1(grams) : null,
        status: run.status,
      };
    }

    // Split what the run actually spent over its filaments, so the breakdowns add up to the grams above.
    if (usesFilament(run, grams)) {
      const spent = { filaments: run.filaments, gramsUsed: grams, gramsEstimated: run.gramsEstimated };
      const estimated = run.gramsUsed == null;
      for (const part of gramsByType(spent)) {
        const key = part.type.trim().toUpperCase() || "UNKNOWN";
        const cur = t.materials.get(key) ?? { type: part.type.trim() || "Unknown", grams: 0, estimated: false };
        cur.grams += part.grams;
        if (estimated) cur.estimated = true;
        t.materials.set(key, cur);
      }
      for (const part of gramsByColour(spent)) {
        const key = part.family ?? "unknown";
        const cur = t.colours.get(key) ?? { family: part.family, grams: 0, hexes: new Map<string, number>() };
        cur.grams += part.grams;
        if (part.hex) cur.hexes.set(part.hex, (cur.hexes.get(part.hex) ?? 0) + part.grams);
        t.colours.set(key, cur);
      }
    }
  }

  if (run.status === "printed") {
    const name = cleanPrintName(run.name);
    const key = name.toLowerCase();
    const cur = t.names.get(key) ?? { name, count: 0 };
    cur.count += 1;
    t.names.set(key, cur);
  }
}

/** The slot with the largest count; the earliest one on a tie. */
function busiest(counts: readonly number[]): number {
  let at = 0;
  for (let i = 1; i < counts.length; i += 1) if ((counts[i] ?? 0) > (counts[at] ?? 0)) at = i;
  return at;
}

function finish(t: Tally): WrappedStats {
  const prints = t.prints;
  let busiestDay: WrappedDay | null = null;
  for (const [date, count] of t.days) {
    if (!busiestDay || count > busiestDay.count || (count === busiestDay.count && date < busiestDay.date)) busiestDay = { date, count };
  }
  const topPrint = [...t.names.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))[0] ?? null;
  const colours = [...t.colours.values()]
    .map((c) => {
      let hex: string | null = null;
      let most = -1;
      for (const [h, g] of c.hexes) {
        if (g > most) {
          hex = h;
          most = g;
        }
      }
      return { family: c.family, name: colourFamilyName(c.family), hex, grams: c.grams };
    })
    .sort((a, b) => b.grams - a.grams || a.name.localeCompare(b.name));
  const materials = [...t.materials.values()].sort((a, b) => b.grams - a.grams || a.type.localeCompare(b.type));
  return {
    prints,
    printed: t.printed,
    failed: t.failed,
    cancelled: t.cancelled,
    running: t.running,
    successRate: successRate({ printed: t.printed, failed: t.failed, cancelled: t.cancelled }),
    hours: round2(t.seconds / 3600),
    grams: round1(t.grams),
    gramsEstimated: round1(t.gramsEstimated),
    months: [...t.months],
    busiestMonth: prints > 0 ? busiest(t.months) : null,
    busiestWeekday: prints > 0 ? busiest(t.weekdays) : null,
    busiestHour: prints > 0 ? busiest(t.clock) : null,
    busiestDay,
    nightShare: prints > 0 ? t.night / prints : null,
    weekendShare: prints > 0 ? t.weekend / prints : null,
    topMaterials: materials.slice(0, 5).map((m) => ({ ...m, grams: round1(m.grams) })),
    topColours: colours.slice(0, 5).map((c) => ({ ...c, grams: round1(c.grams) })),
    longest: t.longest && { ...t.longest, seconds: Math.round(t.longest.seconds) },
    topPrint: topPrint && { ...topPrint },
  };
}

const knownColours = (t: Tally) => [...t.colours.keys()].filter((key) => key !== "unknown").length;

/* ---------- personalities ---------- */

/** What kind of printer this is, from how its year went. */
function printerPersonality(t: Tally, s: WrappedStats, rank: number, activePrinters: number): WrappedPersonality {
  const ended = endedOf(s);
  const avg = ended > 0 ? t.seconds / ended : null;
  const colours = knownColours(t);
  const materials = [...t.materials.values()].sort((a, b) => b.grams - a.grams || a.type.localeCompare(b.type));
  const materialTotal = materials.reduce((sum, m) => sum + m.grams, 0);
  const topMaterial = materials[0];
  if (s.prints < 3) {
    return { id: "rookie", title: "The Rookie", blurb: `Only ${printsText(s.prints)} so far this year — just warming up.` };
  }
  if (ended >= 3 && s.successRate != null && s.successRate >= 0.95) {
    return { id: "perfectionist", title: "The Perfectionist", blurb: `${s.printed} of ${ended} prints that ended came out clean.` };
  }
  if (s.prints >= 4 && s.nightShare != null && s.nightShare >= 0.4) {
    return { id: "night-owl", title: "The Night Owl", blurb: `${pct(s.nightShare)} of its prints started between 8 pm and 6 am.` };
  }
  if (s.prints >= 4 && s.weekendShare != null && s.weekendShare >= 0.4) {
    return { id: "weekend-warrior", title: "The Weekend Warrior", blurb: `${pct(s.weekendShare)} of its prints started on a Saturday or Sunday.` };
  }
  if (ended >= 2 && avg != null && avg >= 3 * 3600) {
    return { id: "marathoner", title: "The Marathoner", blurb: `Its average print ran ${formatDuration(Math.round(avg))} — it likes the long ones.` };
  }
  if (colours >= 4) {
    return { id: "colourist", title: "The Colourist", blurb: `${colours} different colours went through this printer this year.` };
  }
  if (materials.length >= 3) {
    return { id: "material-scientist", title: "The Material Scientist", blurb: `It tried ${materials.length} kinds of filament this year.` };
  }
  if (s.prints >= 5 && topMaterial && materialTotal > 0 && topMaterial.grams / materialTotal >= 0.8 && colours <= 2) {
    return { id: "creature-of-habit", title: "The Creature of Habit", blurb: `${pct(topMaterial.grams / materialTotal)} of its filament was ${topMaterial.type}. Why argue with what works?` };
  }
  if (ended >= 3 && avg != null && avg <= 45 * 60) {
    return { id: "sprinter", title: "The Sprinter", blurb: `Quick on its feet: its average print was done in ${formatDuration(Math.round(avg))}.` };
  }
  if (rank === 1 && activePrinters > 1) {
    return { id: "headliner", title: "The Headliner", blurb: `${printsText(s.prints)} — more than any other printer this year.` };
  }
  return { id: "all-rounder", title: "The All-Rounder", blurb: "Steady, dependable, and always ready for the next plate." };
}

/** The makerspace's own type for the year, Spotify-Wrapped style. */
function yearPersonality(t: Tally, s: WrappedStats): WrappedPersonality {
  const prints = s.prints;
  const ended = endedOf(s);
  const colours = knownColours(t);
  const materials = [...t.materials.values()].sort((a, b) => b.grams - a.grams || a.type.localeCompare(b.type));
  const materialTotal = materials.reduce((sum, m) => sum + m.grams, 0);
  const topMaterial = materials[0];
  if (prints >= 10 && s.nightShare != null && s.nightShare >= 0.4) {
    return { id: "night-shift", title: "Night-Shift Makers", blurb: `${pct(s.nightShare)} of this year's prints started between 8 pm and 6 am. The workshop never really slept.` };
  }
  if (prints >= 10 && s.weekendShare != null && s.weekendShare >= 0.4) {
    return { id: "weekend-workshop", title: "Weekend Workshop", blurb: `${pct(s.weekendShare)} of all prints started on a Saturday or Sunday. Weekends were for making.` };
  }
  if (ended >= 10 && s.successRate != null && s.successRate >= 0.9) {
    return { id: "well-oiled", title: "A Well-Oiled Machine", blurb: `${pct(s.successRate)} of finished prints came out clean this year. Whatever you are doing, keep doing it.` };
  }
  if (colours >= 8) {
    return { id: "colour-happy", title: "Colour-Happy Tinkerers", blurb: `${colours} different colours made it onto the beds this year.` };
  }
  if (topMaterial && materialTotal > 0 && topMaterial.grams / materialTotal >= 0.75) {
    return { id: "loyalists", title: `${topMaterial.type} Loyalists`, blurb: `${pct(topMaterial.grams / materialTotal)} of all filament used was ${topMaterial.type}. If it works, print with it.` };
  }
  if (prints > 0) {
    return { id: "steady", title: "Steady Makers", blurb: "One print after another, all year long. Slow and steady fills the spools." };
  }
  return { id: "blank-page", title: "A Blank Page", blurb: "Nothing has been printed this year yet. The first layer is the hardest." };
}

/* ---------- awards ---------- */

type Scored = { info: WrappedPrinterInfo; tally: Tally; stats: WrappedStats };

const named = (x: Scored): { code: string; name: string } => ({ code: x.info.code, name: x.info.name });

function awardsOf(scored: Scored[]): WrappedAward[] {
  const out: WrappedAward[] = [];
  const champion = scored[0];
  if (!champion) return out;
  out.push({
    id: "champion",
    title: "Printer of the Year",
    value: printsText(champion.stats.prints),
    blurb: `Most prints of any printer this year${champion.stats.hours > 0 ? `, with ${wrappedHours(champion.stats.hours)} on the clock` : ""}.`,
    printer: named(champion),
  });

  const workhorse = [...scored].sort((a, b) => b.tally.seconds - a.tally.seconds || a.info.name.localeCompare(b.info.name))[0];
  if (workhorse && workhorse.tally.seconds > 0) {
    out.push({
      id: "workhorse",
      title: "The Workhorse",
      value: formatDuration(Math.round(workhorse.tally.seconds)),
      blurb: "Spent more time printing than any other machine this year.",
      printer: named(workhorse),
    });
  }

  const perfectionist = scored
    .filter((x) => endedOf(x.stats) >= 3 && x.stats.successRate != null && x.stats.successRate >= 0.8)
    .sort((a, b) => b.stats.successRate! - a.stats.successRate! || b.stats.printed - a.stats.printed || a.info.name.localeCompare(b.info.name))[0];
  if (perfectionist) {
    out.push({
      id: "perfectionist",
      title: "The Perfectionist",
      value: `${Math.round(perfectionist.stats.successRate! * 100)}%`,
      blurb: `${perfectionist.stats.printed} of ${endedOf(perfectionist.stats)} prints that ended came out clean.`,
      printer: named(perfectionist),
    });
  }

  const colourist = scored
    .map((x) => ({ x, n: knownColours(x.tally) }))
    .filter((entry) => entry.n >= 2)
    .sort((a, b) => b.n - a.n || b.x.stats.prints - a.x.stats.prints || a.x.info.name.localeCompare(b.x.info.name))[0];
  if (colourist) {
    out.push({
      id: "colourist",
      title: "The Colourist",
      value: `${colourist.n} colour${colourist.n === 1 ? "" : "s"}`,
      blurb: "The widest palette of the year.",
      printer: named(colourist.x),
    });
  }

  const owl = [...scored].filter((x) => x.tally.night >= 2).sort((a, b) => b.tally.night - a.tally.night || a.info.name.localeCompare(b.info.name))[0];
  if (owl) {
    const n = owl.tally.night;
    out.push({
      id: "night-owl",
      title: "The Night Owl",
      value: `${formatCount(n)} after-dark print${n === 1 ? "" : "s"}`,
      blurb: `Started ${printsText(n)} between 8 pm and 6 am.`,
      printer: named(owl),
    });
  }

  const marathoner = scored
    .filter((x) => x.stats.longest && x.stats.longest.seconds > 0)
    .sort((a, b) => b.stats.longest!.seconds - a.stats.longest!.seconds || a.info.name.localeCompare(b.info.name))[0];
  if (marathoner?.stats.longest) {
    out.push({
      id: "marathoner",
      title: "The Marathoner",
      value: formatDuration(marathoner.stats.longest.seconds),
      blurb: `Its longest print, “${marathoner.stats.longest.name}”, took the top spot.`,
      printer: named(marathoner),
    });
  }
  return out;
}

/* ---------- the whole year ---------- */

export type WrappedInput = {
  year: number;
  zone?: string;
  printers: WrappedPrinterInfo[];
  /** Every run started in the year (in the makerspace's zone), in any order. */
  runs: WrappedRun[];
  /** Other years with history, for the switcher. */
  availableYears?: number[];
};

/** Roll the runs of one year up into the wrapped the page tells. */
export function buildWrapped(input: WrappedInput): WrappedYear {
  const zone = input.zone ?? MAKERSPACE_ZONE;
  const working = new Map<string, { info: WrappedPrinterInfo; tally: Tally }>();
  for (const info of input.printers) working.set(info.id, { info, tally: newTally() });

  const all = newTally();
  const runs = [...input.runs].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  for (const run of runs) {
    const target = working.get(run.printerId);
    if (!target) continue;
    const when = localWhen(run.startedAt, zone);
    // Only the makerspace's own year: New Year's Eve in UTC can already be New Year's Day here, and the other way round.
    if (when.year !== input.year) continue;
    addRun(target.tally, run, when);
    addRun(all, run, when);
  }

  const active = [...working.values()].filter((w) => w.tally.prints > 0);
  active.sort((a, b) => b.tally.prints - a.tally.prints || b.tally.seconds - a.tally.seconds || a.info.name.localeCompare(b.info.name) || a.info.code.localeCompare(b.info.code));

  const scored: Scored[] = active.map((w, i) => {
    const stats = finish(w.tally);
    return { info: w.info, tally: w.tally, stats };
  });
  const printers: WrappedPrinter[] = scored.map((x, i) => ({
    rank: i + 1,
    code: x.info.code,
    name: x.info.name,
    model: x.info.model,
    brand: x.info.brand,
    accent: x.info.accent,
    look: x.info.look,
    bed: x.info.bed,
    ...x.stats,
    personality: printerPersonality(x.tally, x.stats, i + 1, scored.length),
  }));

  const totalsStats = finish(all);
  const top = printers[0];
  const totals: WrappedTotals = {
    ...totalsStats,
    activePrinters: printers.length,
    topPrinter: top ? { code: top.code, name: top.name, prints: top.prints } : null,
  };

  const availableYears = [...new Set([...(input.availableYears ?? []), input.year])].sort((a, b) => b - a);
  return {
    year: input.year,
    zone,
    availableYears,
    totals,
    printers,
    awards: awardsOf(scored),
    personality: yearPersonality(all, totalsStats),
  };
}

/** A few lines to copy and share: the year at a glance. */
export function wrappedShareText(w: WrappedYear): string {
  const t = w.totals;
  const lines = [`Pretty Print Wrapped ${w.year}`];
  const bits = [printsText(t.prints), `${wrappedHours(t.hours)} printing`];
  if (t.grams > 0) bits.push(`${t.gramsEstimated > 0 ? "≈" : ""}${formatGrams(t.grams)} of filament`);
  if (t.successRate != null) bits.push(`${Math.round(t.successRate * 100)}% success rate`);
  lines.push(bits.join(" · "));
  if (t.topPrinter) lines.push(`Printer of the Year: ${t.topPrinter.name} (${printsText(t.topPrinter.prints)})`);
  const favourites: string[] = [];
  if (t.topMaterials[0]) favourites.push(`Top material: ${t.topMaterials[0].type}`);
  if (t.topColours[0] && t.topColours[0].family) favourites.push(`Top colour: ${t.topColours[0].name}`);
  if (favourites.length) lines.push(favourites.join(" · "));
  lines.push(`Our type: ${w.personality.title} — ${w.personality.blurb}`);
  return lines.join("\n");
}
