/** The year in review: its clock, its sums, its personalities, its awards and its poster. */
import { describe, expect, it } from "vitest";

import { colourFamilyName, gramsByColour } from "@shared/history-stats";
import { lookOf, type Accent } from "@shared/printer-look";
import {
  buildWrapped,
  cleanPrintName,
  formatCount,
  localWhen,
  printsText,
  runGrams,
  runSeconds,
  wrappedHours,
  wrappedShareText,
  type WrappedPrinterInfo,
  type WrappedRun,
} from "@shared/wrapped";

const printer = (id: string, code: string, name: string, accent: Accent = "orange"): WrappedPrinterInfo => ({
  id,
  code,
  name,
  model: "Bambu Lab P2S",
  brand: "Bambu Lab",
  accent,
  look: lookOf("Bambu Lab", "Bambu Lab P2S"),
  bed: null,
});

const filament = (type: string | null, colourHex: string | null, grams: number | null = null) => ({ type, colourHex, grams });
type RunOpts = Partial<Omit<WrappedRun, "printerId" | "startedAt">>;

const run = (printerId: string, startedAt: string, opts: RunOpts = {}): WrappedRun => ({
  printerId,
  name: "Benchy",
  startedAt: new Date(startedAt),
  endedAt: null,
  status: "printed",
  filaments: [filament("PLA", "#e0301e")],
  gramsUsed: null,
  gramsEstimated: null,
  printSeconds: null,
  ...opts,
});

describe("the makerspace's clock", () => {
  it("puts an instant on the makerspace's calendar, not UTC's", () => {
    // Midnight on 1 January in India is 18:30 UTC on 31 December.
    expect(localWhen(new Date("2026-01-01T00:00:00+05:30"))).toMatchObject({
      year: 2026,
      month: 0,
      day: 1,
      hour: 0,
      date: "2026-01-01",
      weekday: 3, // a Thursday, with Monday as 0
      weekend: false,
      night: true, // midnight is after dark
    });
    expect(localWhen(new Date("2025-12-31T23:59:00+05:30"))).toMatchObject({
      year: 2025,
      month: 11,
      day: 31,
      hour: 23,
      date: "2025-12-31",
      weekday: 2,
      night: true,
    });
    expect(localWhen(new Date("2026-01-03T18:45:00+05:30"))).toMatchObject({ weekday: 5, weekend: true, night: false }); // Saturday evening
    expect(localWhen(new Date("2026-01-05T05:59:00+05:30"))).toMatchObject({ weekday: 0, weekend: false, night: true }); // Monday before 6
    expect(localWhen(new Date("2026-01-05T06:00:00+05:30"))).toMatchObject({ hour: 6, night: false });
  });
});

describe("one run's numbers", () => {
  it("takes the printer's own time first, else start to end, and nothing until it ends", () => {
    const startedAt = new Date("2026-03-01T10:00:00Z");
    const endedAt = new Date("2026-03-01T11:00:00Z");
    expect(runSeconds({ startedAt, endedAt, printSeconds: 1200 })).toBe(1200);
    expect(runSeconds({ startedAt, endedAt, printSeconds: null })).toBe(3600);
    // An end before the start, or a bad reported number, never goes negative.
    expect(runSeconds({ startedAt, endedAt: new Date("2026-03-01T09:00:00Z"), printSeconds: null })).toBe(0);
    expect(runSeconds({ startedAt, endedAt, printSeconds: Number.NaN })).toBe(3600);
    expect(runSeconds({ startedAt, endedAt: null, printSeconds: 100 })).toBeNull();
  });

  it("spends used grams, else the estimate for a finished print, and nothing while it runs", () => {
    expect(runGrams({ status: "printed", endedAt: new Date(), gramsUsed: 40, gramsEstimated: 45 })).toBe(40);
    expect(runGrams({ status: "printed", endedAt: new Date(), gramsUsed: null, gramsEstimated: 45 })).toBe(45);
    expect(runGrams({ status: "failed", endedAt: new Date(), gramsUsed: 12, gramsEstimated: 45 })).toBe(12);
    expect(runGrams({ status: "failed", endedAt: new Date(), gramsUsed: null, gramsEstimated: 45 })).toBe(0);
    expect(runGrams({ status: "cancelled", endedAt: new Date(), gramsUsed: null, gramsEstimated: 45 })).toBe(0);
    expect(runGrams({ status: "printed", endedAt: null, gramsUsed: 40, gramsEstimated: 45 })).toBe(0);
  });

  it("tidies print names and counts words", () => {
    expect(cleanPrintName("  Benchy.gcode ")).toBe("Benchy");
    expect(cleanPrintName("gear.3MF")).toBe("gear");
    expect(cleanPrintName("   ")).toBe("Untitled print");
    expect(formatCount(1234567)).toBe("1,234,567");
    expect(printsText(1)).toBe("1 print");
    expect(printsText(12)).toBe("12 prints");
    expect(wrappedHours(3.75)).toBe("3.8 h");
    expect(wrappedHours(14.08)).toBe("14 h");
  });
});

describe("grams by colour", () => {
  const f = (colourHex: string | null, grams: number | null = null) => ({ type: "PLA", colourHex, grams });

  it("groups colours into families and keeps the heaviest exact shade of each", () => {
    expect(
      gramsByColour({
        filaments: [f("#E0301E", 20), f("#b22222", 30), f("#2f6fdb", 10), f(null, 40)],
        gramsUsed: 100,
        gramsEstimated: null,
      }),
    ).toEqual([
      { family: "red", hex: "#b22222", grams: 50 },
      { family: "blue", hex: "#2f6fdb", grams: 10 },
      { family: null, hex: null, grams: 40 },
    ]);
    expect(gramsByColour({ filaments: [f("not-a-colour")], gramsUsed: 5, gramsEstimated: null })).toEqual([{ family: null, hex: null, grams: 5 }]);
    expect(gramsByColour({ filaments: [], gramsUsed: 7, gramsEstimated: null })).toEqual([{ family: null, hex: null, grams: 7 }]);
    expect(gramsByColour({ filaments: [f("#e0301e")], gramsUsed: null, gramsEstimated: null })).toEqual([]);
    expect(colourFamilyName("blue")).toBe("Blue");
    expect(colourFamilyName(null)).toBe("Unknown");
  });
});

/* ---------- a full year: two busy printers and one that never printed ---------- */

const A = "p-h2c";
const B = "p-p2s";
const C = "p-vor";

function yearRuns(): WrappedRun[] {
  return [
    // H2C
    run(A, "2026-01-10T10:00:00+05:30", {
      name: "Benchy.gcode",
      endedAt: new Date("2026-01-10T12:00:00+05:30"),
      printSeconds: 6000, // the printer says 1 h 40 min, though the wall clock saw two hours
      filaments: [filament("PLA", "#e0301e", 40), filament("PETG", "#1d1d1f", 60)],
      gramsUsed: 100,
      gramsEstimated: 120,
    }),
    run(A, "2026-01-20T22:00:00+05:30", {
      endedAt: new Date("2026-01-20T22:30:00+05:30"),
      filaments: [filament("PLA", "#2f6fdb")],
      gramsEstimated: 25, // finished print with no count: the estimate stands in
    }),
    run(A, "2026-03-05T14:00:00+05:30", {
      name: "Benchy.3mf",
      status: "failed",
      endedAt: new Date("2026-03-05T14:20:00+05:30"),
      filaments: [filament("pla", "#3aa655")],
      gramsUsed: 12, // failed, but it did use this much
      gramsEstimated: 30,
    }),
    run(A, "2026-03-05T23:30:00+05:30", {
      name: "Gear",
      status: "cancelled",
      endedAt: new Date("2026-03-05T23:45:00+05:30"),
      filaments: [filament("PLA", "#e0301e")],
      gramsEstimated: 50, // no used count: nothing is counted for a cancelled print
    }),
    run(A, "2026-03-06T09:00:00+05:30", {
      name: "Vase",
      endedAt: new Date("2026-03-06T10:00:00+05:30"),
      filaments: [filament("PLA", "#f5d327")],
      gramsUsed: 30,
      gramsEstimated: 35,
    }),
    run(A, "2026-03-07T11:00:00+05:30", { status: "printing" }),

    // P2S
    run(B, "2026-02-14T12:00:00+05:30", {
      name: "Bracket",
      endedAt: new Date("2026-02-14T15:00:00+05:30"),
      printSeconds: 10800,
      filaments: [filament("PETG", "#f5f5f2")],
      gramsUsed: 50,
      gramsEstimated: 55,
    }),
    run(B, "2026-02-15T12:00:00+05:30", {
      name: "Bracket",
      endedAt: new Date("2026-02-15T15:00:00+05:30"),
      printSeconds: 10800,
      filaments: [filament("PETG", "#f5f5f2")],
      gramsUsed: 50,
      gramsEstimated: 55,
    }),
    run(B, "2026-02-16T12:00:00+05:30", {
      name: "Bracket",
      endedAt: new Date("2026-02-16T15:00:00+05:30"),
      printSeconds: 14400, // four hours by the printer's own clock
      filaments: [filament("PETG", "#f5f5f2")],
      gramsUsed: 50,
      gramsEstimated: 55,
    }),
    run(B, "2026-02-17T12:00:00+05:30", {
      name: "Tiny",
      endedAt: new Date("2026-02-17T12:20:00+05:30"),
      filaments: [filament("PETG", "#f5f5f2")],
      gramsUsed: 5,
      gramsEstimated: 6,
    }),
  ];
}

function fullYear() {
  return buildWrapped({
    year: 2026,
    printers: [printer(A, "M-H2C", "H2C"), printer(B, "M-P2S", "P2S"), printer(C, "M-VOR", "Voron")],
    runs: yearRuns(),
    availableYears: [2024, 2025, 2025],
  });
}

describe("a printer's year", () => {
  it("counts its prints, time, filament, favourites and kind of year", () => {
    const w = fullYear();
    expect(w.printers.map((p) => p.name)).toEqual(["H2C", "P2S"]); // the Voron printed nothing, so it is not in the race
    expect(w.printers[0]).toMatchObject({
      rank: 1,
      code: "M-H2C",
      name: "H2C",
      prints: 6,
      printed: 3,
      failed: 1,
      cancelled: 1,
      running: 1,
      successRate: 0.6,
      hours: 3.75,
      grams: 167,
      gramsEstimated: 25,
      months: [2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      busiestMonth: 2, // March
      busiestWeekday: 3, // Thursday and Saturday tie; the earlier day of the week wins
      busiestHour: 9,
      busiestDay: { date: "2026-03-05", count: 2 },
      nightShare: 2 / 6,
      weekendShare: 2 / 6,
      topMaterials: [
        { type: "PLA", grams: 107, estimated: true },
        { type: "PETG", grams: 60, estimated: false },
      ],
      topColours: [
        { family: "black", name: "Black", hex: "#1d1d1f", grams: 60 },
        { family: "red", name: "Red", hex: "#e0301e", grams: 40 },
        { family: "yellow", name: "Yellow", hex: "#f5d327", grams: 30 },
        { family: "blue", name: "Blue", hex: "#2f6fdb", grams: 25 },
        { family: "green", name: "Green", hex: "#3aa655", grams: 12 },
      ],
      longest: { name: "Benchy", startedAt: "2026-01-10T04:30:00.000Z", seconds: 6000, grams: 100, status: "printed" },
      topPrint: { name: "Benchy", count: 2 }, // failed and cancelled Benchies do not count
      personality: { id: "colourist", title: "The Colourist", blurb: "5 different colours went through this printer this year." },
    });

    expect(w.printers[1]).toMatchObject({
      rank: 2,
      name: "P2S",
      prints: 4,
      printed: 4,
      failed: 0,
      cancelled: 0,
      running: 0,
      successRate: 1,
      hours: 10.33,
      grams: 155,
      gramsEstimated: 0,
      busiestMonth: 1,
      busiestWeekday: 0, // four different weekdays tie; Monday wins
      busiestHour: 12,
      busiestDay: { date: "2026-02-14", count: 1 },
      nightShare: 0,
      weekendShare: 0.5,
      topMaterials: [{ type: "PETG", grams: 155, estimated: false }],
      topColours: [{ family: "white", name: "White", hex: "#f5f5f2", grams: 155 }],
      longest: { name: "Bracket", startedAt: "2026-02-16T06:30:00.000Z", seconds: 14400, grams: 50, status: "printed" },
      topPrint: { name: "Bracket", count: 3 },
      personality: { id: "perfectionist", title: "The Perfectionist", blurb: "4 of 4 prints that ended came out clean." },
    });
  });

  it("adds up to the makerspace's year and picks the loudest month, day and hour overall", () => {
    const w = fullYear();
    expect(w).toMatchObject({ year: 2026, zone: "Asia/Kolkata", availableYears: [2026, 2025, 2024] });
    expect(w.totals).toMatchObject({
      prints: 10,
      printed: 7,
      failed: 1,
      cancelled: 1,
      running: 1,
      hours: 14.08,
      grams: 322,
      gramsEstimated: 25,
      months: [2, 4, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      busiestMonth: 1, // February and March tie on four; the earlier month of the year wins
      busiestWeekday: 5, // Saturday
      busiestHour: 12,
      busiestDay: { date: "2026-03-05", count: 2 },
      nightShare: 0.2,
      weekendShare: 0.4,
      topMaterials: [
        { type: "PETG", grams: 215, estimated: false },
        { type: "PLA", grams: 107, estimated: true },
      ],
      topColours: [
        { family: "white", name: "White", hex: "#f5f5f2", grams: 155 },
        { family: "black", name: "Black", hex: "#1d1d1f", grams: 60 },
        { family: "red", name: "Red", hex: "#e0301e", grams: 40 },
        { family: "yellow", name: "Yellow", hex: "#f5d327", grams: 30 },
        { family: "blue", name: "Blue", hex: "#2f6fdb", grams: 25 },
      ],
      longest: { name: "Bracket", startedAt: "2026-02-16T06:30:00.000Z", seconds: 14400, grams: 50, status: "printed" },
      topPrint: { name: "Bracket", count: 3 },
      activePrinters: 2,
      topPrinter: { code: "M-H2C", name: "H2C", prints: 6 },
    });
    expect(w.totals.successRate).toBeCloseTo(7 / 9, 10);
    // The material and colour grams add up to the year's grams.
    expect(w.totals.topMaterials.reduce((sum, m) => sum + m.grams, 0)).toBe(w.totals.grams);
    expect(w.totals.topColours.reduce((sum, c) => sum + c.grams, 0)).toBe(310); // the sixth colour, green, is below the top five
    expect(w.personality).toMatchObject({ id: "weekend-workshop", title: "Weekend Workshop" });
  });

  it("hands out the awards to the printers that earned them, in order", () => {
    const w = fullYear();
    expect(w.awards).toEqual([
      {
        id: "champion",
        title: "Printer of the Year",
        value: "6 prints",
        blurb: "Most prints of any printer this year, with 3.8 h on the clock.",
        printer: { code: "M-H2C", name: "H2C" },
      },
      {
        id: "workhorse",
        title: "The Workhorse",
        value: "10 h 20 min",
        blurb: "Spent more time printing than any other machine this year.",
        printer: { code: "M-P2S", name: "P2S" },
      },
      {
        id: "perfectionist",
        title: "The Perfectionist",
        value: "100%",
        blurb: "4 of 4 prints that ended came out clean.",
        printer: { code: "M-P2S", name: "P2S" },
      },
      {
        id: "colourist",
        title: "The Colourist",
        value: "5 colours",
        blurb: "The widest palette of the year.",
        printer: { code: "M-H2C", name: "H2C" },
      },
      {
        id: "night-owl",
        title: "The Night Owl",
        value: "2 after-dark prints",
        blurb: "Started 2 prints between 8 pm and 6 am.",
        printer: { code: "M-H2C", name: "H2C" },
      },
      {
        id: "marathoner",
        title: "The Marathoner",
        value: "4 h",
        blurb: "Its longest print, “Bracket”, took the top spot.",
        printer: { code: "M-P2S", name: "P2S" },
      },
    ]);
  });

  it("writes a summary to copy and share", () => {
    const text = wrappedShareText(fullYear());
    expect(text.split("\n")).toEqual([
      "Pretty Print Wrapped 2026",
      "10 prints · 14 h printing · ≈322 g of filament · 78% success rate",
      "Printer of the Year: H2C (6 prints)",
      "Top material: PETG · Top colour: White",
      "Our type: Weekend Workshop — 40% of all prints started on a Saturday or Sunday. Weekends were for making.",
    ]);
    // A year with nothing ended yet leaves filament and success rate out of the summary.
    const quiet = buildWrapped({ year: 2026, printers: [printer(A, "M-H2C", "H2C")], runs: [run(A, "2026-04-06T10:00:00+05:30", { status: "printing" })] });
    expect(wrappedShareText(quiet).split("\n")).toEqual([
      "Pretty Print Wrapped 2026",
      "1 print · 0 h printing",
      "Printer of the Year: H2C (1 print)",
      "Our type: Steady Makers — One print after another, all year long. Slow and steady fills the spools.",
    ]);
    expect(quiet.totals.topMaterials).toEqual([]);
    expect(quiet.totals.longest).toBeNull();
  });
});

describe("an empty year", () => {
  it("is honest about having nothing yet", () => {
    const w = buildWrapped({ year: 2026, printers: [printer(A, "M-H2C", "H2C")], runs: [] });
    expect(w.printers).toEqual([]);
    expect(w.awards).toEqual([]);
    expect(w.availableYears).toEqual([2026]);
    expect(w.personality).toMatchObject({ id: "blank-page", title: "A Blank Page" });
    expect(w.totals).toMatchObject({
      prints: 0,
      printed: 0,
      failed: 0,
      cancelled: 0,
      running: 0,
      successRate: null,
      hours: 0,
      grams: 0,
      gramsEstimated: 0,
      months: Array(12).fill(0),
      busiestMonth: null,
      busiestWeekday: null,
      busiestHour: null,
      busiestDay: null,
      nightShare: null,
      weekendShare: null,
      topMaterials: [],
      topColours: [],
      longest: null,
      topPrint: null,
      activePrinters: 0,
      topPrinter: null,
    });
  });
});

describe("New Year's boundaries", () => {
  const P = printer(A, "M-H2C", "H2C");
  const at = (iso: string, name: string) =>
    run(A, iso, { name, endedAt: new Date(new Date(iso).getTime() + 600_000), gramsUsed: 10, filaments: [filament("PLA", "#e0301e")] });

  it("keeps each run in the makerspace's own year", () => {
    const runs = [
      at("2025-12-31T23:59:00+05:30", "Last year"),
      at("2026-01-01T00:00:00+05:30", "New year"),
      at("2026-12-31T23:59:00+05:30", "Last day"),
      at("2027-01-01T00:00:00+05:30", "Next year"),
    ];
    const y2026 = buildWrapped({ year: 2026, printers: [P], runs });
    expect(y2026.printers[0]?.topPrint).toEqual({ name: "Last day", count: 1 }); // tie on one print; L sorts before N
    expect(y2026.totals.prints).toBe(2);
    expect(y2026.printers[0]?.months[0]).toBe(1);
    expect(y2026.printers[0]?.months[11]).toBe(1);

    const y2025 = buildWrapped({ year: 2025, printers: [P], runs });
    expect(y2025.totals.prints).toBe(1);
    expect(y2025.printers[0]?.topPrint).toEqual({ name: "Last year", count: 1 });

    const y2027 = buildWrapped({ year: 2027, printers: [P], runs });
    expect(y2027.totals.prints).toBe(1);
    expect(y2027.printers[0]?.months[0]).toBe(1);
  });

  it("runs with an unknown printer are left out", () => {
    const w = buildWrapped({ year: 2026, printers: [P], runs: [at("2026-06-01T10:00:00+05:30", "Orphan")].map((r) => ({ ...r, printerId: "someone-else" })) });
    expect(w.totals.prints).toBe(0);
    expect(w.printers).toEqual([]);
  });
});

/* ---------- personalities: one printer at a time ---------- */

const P1 = printer("p1", "M-ONE", "One");

/** A weekday at 10:00 in the makerspace, `days` into May 2026. */
const may = (day: number, time = "10:00:00") => `2026-05-${String(day).padStart(2, "0")}T${time}+05:30`;

function one(runs: WrappedRun[], info = P1) {
  return buildWrapped({ year: 2026, printers: [info], runs });
}

/** A finished print of `hours` long with `grams` of one filament. */
function printed(id: string, day: number, hours: number, opts: RunOpts = {}): WrappedRun {
  const startedAt = new Date(may(day));
  return run(id, startedAt.toISOString(), {
    endedAt: new Date(startedAt.getTime() + hours * 3_600_000),
    printSeconds: hours * 3600,
    gramsUsed: 10,
    filaments: [filament("PLA", "#e0301e")],
    ...opts,
  });
}

function failed(id: string, day: number, hours: number, opts: RunOpts = {}): WrappedRun {
  return printed(id, day, hours, { status: "failed", ...opts });
}

describe("a printer's personality", () => {
  it("calls a printer with fewer than three prints a rookie", () => {
    const w = one([printed("p1", 4, 1), failed("p1", 5, 1)]);
    expect(w.printers[0]?.personality).toEqual({ id: "rookie", title: "The Rookie", blurb: "Only 2 prints so far this year — just warming up." });
    expect(w.personality).toMatchObject({ id: "loyalists", title: "PLA Loyalists" });
  });

  it("spots the perfectionist when nearly everything that ended came out clean", () => {
    const w = one([printed("p1", 4, 2), printed("p1", 5, 2), printed("p1", 6, 2), printed("p1", 7, 2), printed("p1", 8, 2), printed("p1", 11, 2)]);
    expect(w.printers[0]?.personality).toMatchObject({ id: "perfectionist", title: "The Perfectionist", blurb: "6 of 6 prints that ended came out clean." });
  });

  it("spots the night owl and the weekend warrior from when prints start", () => {
    // Ten weekday prints that all start at 10 pm: 1 printed, 1 failed makes the printer a night owl too.
    const weekdayNights = [5, 6, 7, 8, 11, 12, 13, 14, 15, 18];
    const nightRuns = weekdayNights.map((day, i) => {
      const opts = { startedAt: new Date(may(day, "22:00:00")), endedAt: new Date(may(day, "23:00:00")) };
      return i < 7 ? printed("p1", day, 1, opts) : failed("p1", day, 1, opts);
    });
    const night = one(nightRuns);
    expect(night.printers[0]?.personality).toEqual({ id: "night-owl", title: "The Night Owl", blurb: "100% of its prints started between 8 pm and 6 am." });
    expect(night.personality).toEqual({
      id: "night-shift",
      title: "Night-Shift Makers",
      blurb: "100% of this year's prints started between 8 pm and 6 am. The workshop never really slept.",
    });

    // Saturdays and Sundays in May 2026, at 10 am: 10 weekend prints, 7 printed and 3 failed.
    const weekendDays = [2, 3, 9, 10, 16, 17, 23, 24, 30, 31];
    const weekend = one(weekendDays.map((day, i) => (i < 7 ? printed("p1", day, 1) : failed("p1", day, 1))));
    expect(weekend.printers[0]?.personality).toEqual({ id: "weekend-warrior", title: "The Weekend Warrior", blurb: "100% of its prints started on a Saturday or Sunday." });
    expect(weekend.personality).toMatchObject({ id: "weekend-workshop", title: "Weekend Workshop" });
  });

  it("knows a marathoner, a sprinter, a material scientist and a creature of habit", () => {
    const marathon = one([printed("p1", 6, 4), printed("p1", 7, 4), failed("p1", 13, 4)]);
    expect(marathon.printers[0]?.personality).toEqual({ id: "marathoner", title: "The Marathoner", blurb: "Its average print ran 4 h — it likes the long ones." });

    const sprint = one([printed("p1", 6, 0.5), printed("p1", 7, 0.5), failed("p1", 13, 0.5)]);
    expect(sprint.printers[0]?.personality).toEqual({ id: "sprinter", title: "The Sprinter", blurb: "Quick on its feet: its average print was done in 30 min." });

    const scientist = one([
      printed("p1", 6, 2),
      printed("p1", 7, 2, { filaments: [filament("PETG", "#e0301e")] }),
      failed("p1", 13, 2, { filaments: [filament("ABS", "#e0301e")] }),
      printed("p1", 14, 2),
    ]);
    expect(scientist.printers[0]?.personality).toEqual({
      id: "material-scientist",
      title: "The Material Scientist",
      blurb: "It tried 3 kinds of filament this year.",
    });
    expect(scientist.personality).toMatchObject({ id: "steady", title: "Steady Makers" });

    const habit = one([printed("p1", 6, 2), printed("p1", 7, 2), printed("p1", 13, 2), failed("p1", 14, 2), printed("p1", 20, 2)]);
    expect(habit.printers[0]?.personality).toEqual({
      id: "creature-of-habit",
      title: "The Creature of Habit",
      blurb: "100% of its filament was PLA. Why argue with what works?",
    });
  });

  it("gives the headliner to the busiest of several printers, and the all-rounder to the rest", () => {
    const P2 = printer("p2", "M-TWO", "Two");
    const petg = [filament("PETG", "#e0301e")];
    const runs: WrappedRun[] = [
      // One: five prints, half PLA and half PETG, all fine but one.
      printed("p1", 4, 2),
      printed("p1", 5, 2, { filaments: petg }),
      printed("p1", 6, 2),
      printed("p1", 7, 2, { filaments: petg }),
      failed("p1", 11, 2),
      // Two: four prints of the same kind.
      printed("p2", 4, 2),
      printed("p2", 5, 2, { filaments: petg }),
      printed("p2", 6, 2),
      failed("p2", 7, 2, { filaments: petg }),
    ];
    // Without another printer to beat, the leader is just an all-rounder.
    const alone = buildWrapped({ year: 2026, printers: [P1], runs: runs.filter((r) => r.printerId === "p1") });
    expect(alone.printers[0]?.personality.id).toBe("all-rounder");

    const both = buildWrapped({ year: 2026, printers: [P1, P2], runs });
    const [first, second] = both.printers;
    expect(first?.name).toBe("One");
    expect(first?.personality).toEqual({ id: "headliner", title: "The Headliner", blurb: "5 prints — more than any other printer this year." });
    expect(second?.name).toBe("Two");
    expect(second?.personality).toEqual({ id: "all-rounder", title: "The All-Rounder", blurb: "Steady, dependable, and always ready for the next plate." });
    expect(both.personality).toMatchObject({ id: "steady", title: "Steady Makers" });
  });
});

describe("the makerspace's personality", () => {
  it("is a well-oiled machine after ten clean weekday prints", () => {
    const days = [4, 5, 6, 7, 8, 11, 12, 13, 14, 15]; // two Monday-to-Friday weeks
    const w = one(days.map((day) => printed("p1", day, 1)));
    expect(w.totals.prints).toBe(10);
    expect(w.personality).toEqual({
      id: "well-oiled",
      title: "A Well-Oiled Machine",
      blurb: "100% of finished prints came out clean this year. Whatever you are doing, keep doing it.",
    });
  });

  it("is colour-happy with a wide palette and is honest about a steady year", () => {
    const colours = ["#1d1d1f", "#8e8e93", "#f5f5f2", "#e0301e", "#f08a24", "#f5d327", "#3aa655", "#2f6fdb"];
    const days = [4, 5, 6, 7, 8, 11, 12, 13, 14];
    const runs = days.map((day, i) =>
      i === 8 ? failed("p1", day, 1, { filaments: [filament("PLA", "#8a4fd1")] }) : printed("p1", day, 1, { filaments: [filament("PLA", colours[i]!)] }),
    );
    const w = one(runs);
    expect(w.totals.successRate).toBeCloseTo(8 / 9, 10);
    expect(w.personality).toEqual({
      id: "colour-happy",
      title: "Colour-Happy Tinkerers",
      blurb: "9 different colours made it onto the beds this year.",
    });

    const steady = one([printed("p1", 6, 2), printed("p1", 7, 2), failed("p1", 13, 2, { filaments: [filament("PETG", "#e0301e")] })]);
    expect(steady.personality).toEqual({
      id: "steady",
      title: "Steady Makers",
      blurb: "One print after another, all year long. Slow and steady fills the spools.",
    });
  });
});
