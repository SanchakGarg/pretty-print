import { describe, expect, it } from "vitest";

import { nozzleSizesOf, settleNozzle, type Choices, type Printer } from "@client/pages/plate-builder/choices";
import { sendGroups, zoneWords } from "@client/pages/plate/send-rows";
import { reachOfSlice } from "@server/reach";
import type { PrinterView } from "@shared/api";
import type { ExtruderArea, PrinterBed } from "@shared/geometry/printers";
import { holds, onlyZones, plateReach, pointInPolygon, reachBlocks, subtract } from "@shared/geometry/reach";
import { reportedSizes } from "@shared/nozzle-sizes";
import { loadedSizes, nozzleBlock, nozzleChoices, sendProblem } from "@shared/nozzles";
import { DEFAULT_SETTINGS } from "@shared/print-settings";
import type { AmsTray, PrinterState } from "@shared/printer-state";

import { nozzleSizesOverride } from "../../slicer/src/extruder.js";
// @ts-expect-error plain JS in the slicer service
import { extruderAreasOf } from "../../slicer/src/presets.js";

/*
 * The H2C's machine preset, as Bambu Studio ships it (BBL/machine/Bambu Lab H2C 0.4 nozzle.json and
 * fdm_bbl_3dp_002_common.json): the preset's extruder 0 is the left nozzle (physical 1), extruder 1 the right.
 */
const H2C_PRESET = {
  printable_area: ["0x0", "330x0", "330x320", "0x320"],
  extruder_printable_area: ["0x0,325x0,325x320,0x320", "25x0,330x0,330x320,25x320"],
  extruder_printable_height: ["320", "325"],
  physical_extruder_map: ["1", "0"],
  nozzle_diameter: ["0.4", "0.4"],
};

const named = (areas: ExtruderArea[]) => areas.map((a) => ({ ...a, label: a.index === 0 ? "Right nozzle" : "Left nozzle" }));
const AREAS = named((extruderAreasOf as (c: object, o?: number[]) => ExtruderArea[] | null)(H2C_PRESET)!);
const BED: PrinterBed = { name: "Bambu Lab H2C", width: 330, depth: 320, height: 325, origin: [0, 0], excludeAreas: [], keepClearAreas: [], extruderAreas: AREAS };
const box = (x0: number, y0: number, x1: number, y1: number, z = 20) => ({ min: [x0, y0, 0], max: [x1, y1, z] });

describe("the nozzles' reach, from the machine preset", () => {
  it("turns the preset's order into the printer's own (0 right, 1 left)", () => {
    expect(extruderAreasOf(H2C_PRESET)).toEqual([
      { index: 0, polygon: [[25, 0], [330, 0], [330, 320], [25, 320]], height: 325 },
      { index: 1, polygon: [[0, 0], [325, 0], [325, 320], [0, 320]], height: 320 },
    ]);
  });
  it("moves the points so the plate starts at 0, 0", () => {
    expect(extruderAreasOf(H2C_PRESET, [5, 0])![1]!.polygon[0]).toEqual([-5, 0]);
  });
  it("says nothing for a one-nozzle printer", () => {
    expect(extruderAreasOf({ printable_area: ["0x0", "256x0", "256x256", "0x256"] })).toBeNull();
  });
});

describe("the footprint test", () => {
  const left = AREAS.find((a) => a.index === 1)!;
  it("counts a point on the edge as inside", () => {
    expect(pointInPolygon(325, 100, left.polygon)).toBe(true);
    expect(pointInPolygon(325.5, 100, left.polygon)).toBe(false);
  });
  it("needs the whole box inside, and under the height", () => {
    expect(holds(left, box(10, 10, 50, 50))).toBe(true);
    expect(holds(left, box(300, 10, 328, 50))).toBe(false);
    expect(holds(left, box(10, 10, 50, 50, 321))).toBe(false);
  });
  it("lets either nozzle print the middle of the bed", () => {
    expect(plateReach([box(100, 100, 200, 200)], BED)).toBeNull();
    expect(reachBlocks([box(100, 100, 200, 200)], BED).size).toBe(0);
  });
  it("only the left nozzle reaches the first 25 mm", () => {
    expect(plateReach([box(100, 100, 200, 200), box(3, 150, 23, 170)], BED)).toEqual([1]);
    expect(reachBlocks([box(3, 150, 23, 170)], BED).get(0)).toBe("Part of the plate is where only the left nozzle reaches.");
  });
  it("only the right nozzle reaches the last 5 mm, and prints the tallest", () => {
    expect(plateReach([box(308, 150, 328, 170)], BED)).toEqual([0]);
    expect(plateReach([box(100, 100, 150, 150, 322)], BED)).toEqual([0]);
    expect(reachBlocks([box(100, 100, 150, 150, 322)], BED).get(1)).toBe("Part of the plate is taller than the left nozzle reaches (320 mm).");
  });
  it("no one nozzle reaches parts in both strips", () => {
    expect(plateReach([box(3, 10, 20, 30), box(310, 10, 328, 30)], BED)).toEqual([]);
  });
  it("knows nothing on a printer whose preset says nothing", () => {
    expect(plateReach([box(0, 0, 10, 10)], { extruderAreas: undefined })).toBeNull();
  });
  it("reads where the slicer put each object", () => {
    const sliced = [{ x: 3, y: 150, z: 0, width: 20, depth: 20, height: 20 }, null];
    expect(reachOfSlice(sliced, AREAS)).toEqual([1]);
    expect(reachOfSlice([{ x: 100, y: 150, z: 0, width: 20, depth: 20, height: 20 }], AREAS)).toBeNull();
    expect(reachOfSlice(sliced, undefined)).toBeNull();
  });
});

describe("the strips drawn on the bed", () => {
  it("cuts one rect out of another", () => {
    expect(subtract([0, 0, 10, 10], [5, 0, 20, 10])).toEqual([[0, 0, 5, 10]]);
    expect(subtract([0, 0, 10, 10], [20, 20, 30, 30])).toEqual([[0, 0, 10, 10]]);
  });
  it("shows the H2C's left-only and right-only strips", () => {
    expect(onlyZones(BED)).toEqual([
      { index: 0, label: "Right nozzle only", rects: [[325, 0, 330, 320]] },
      { index: 1, label: "Left nozzle only", rects: [[0, 0, 25, 320]] },
    ]);
  });
});

/* ---------- nozzle and toolhead rules ---------- */

const tray = (index: number, extruder: number, type: string | null, colour: string | null): AmsTray => ({ index, unit: Math.floor(index / 4), slot: index % 4, extruder, type, colour, infoIdx: null, remain: 80, name: type ? "Basic" : null });
const live = (over: Partial<PrinterState>): PrinterState => ({ connection: "online", error: null, lastReportAt: 1, gcodeState: "IDLE", percent: null, remainingMinutes: null, layer: null, totalLayers: null, subtask: null, printError: null, nozzleTemp: null, bedTemp: null, trays: [], trayNow: null, commandsAllowed: true, ...over });
const h2 = { code: "M-H2C", look: { base: "bambu-h2", extruders: 2, ams: true, spools: 0 }, link: "bambu", name: "H2C", nozzle: "0.4" } as const;
const u1 = { code: "M-U1", look: { base: "snapmaker", extruders: 1, ams: false, spools: 4 }, link: "moonraker", name: "U1", nozzle: "0.4" } as const;
const head = (index: number, type: string | null, colour: string | null, nozzle = 0.4) => ({ index, temp: 20, target: 0, active: index === 0, filament: type ? { type, colour, name: "Generic" } : null, loaded: Boolean(type), nozzle });
// Right 0.4 mm with red PLA, left 0.6 mm with green PLA.
const mixed = live({
  nozzles: [{ id: 0, temp: 30, target: 0, diameter: 0.4 }, { id: 1, temp: 31, target: 0, diameter: 0.6 }],
  trays: [tray(0, 0, "PLA", "#FF0000"), tray(4, 1, "PLA", "#00FF00")],
});
const same = live({ ...mixed, nozzles: [{ id: 0, temp: 30, target: 0, diameter: 0.4 }, { id: 1, temp: 31, target: 0, diameter: 0.4 }] });
const u1State = live({ toolheads: [head(0, "PLA", "#000"), head(1, "PLA", "#fff"), head(2, "PLA", "#00f", 0.6), head(3, "PLA", "#f00", 0.6)] });

describe("which nozzle or toolhead a plate may use", () => {
  it("offers the sizes really loaded", () => {
    expect(loadedSizes(nozzleChoices(h2, mixed))).toEqual(["0.4", "0.6"]);
    expect(loadedSizes(nozzleChoices(u1, u1State))).toEqual(["0.4", "0.6"]);
    expect(loadedSizes(nozzleChoices(h2, null))).toEqual([]);
  });
  it("greys the H2C nozzle of another size, with the reason", () => {
    const c = nozzleChoices(h2, mixed);
    expect(nozzleBlock(c[1]!, c, { size: "0.4" })).toBe("0.6 mm nozzle; this plate is for 0.4 mm.");
    expect(nozzleBlock(c[0]!, c, { size: "0.4" })).toBeNull();
    expect(nozzleBlock(c[0]!, c, { size: "0.6" })).toBe("0.4 mm nozzle; this plate is for 0.6 mm.");
  });
  it("greys the U1 toolheads of another size", () => {
    const c = nozzleChoices(u1, u1State);
    expect(c.map((h) => nozzleBlock(h, c, { size: "0.6" }))).toEqual(["0.4 mm nozzle; this plate is for 0.6 mm.", "0.4 mm nozzle; this plate is for 0.6 mm.", null, null]);
  });
  it("greys the right nozzle when a part is in the left-only strip", () => {
    const c = nozzleChoices(h2, same);
    expect(nozzleBlock(c[0]!, c, { size: "0.4", reach: [1] })).toBe("Part of the plate is where only the left nozzle reaches.");
    expect(nozzleBlock(c[1]!, c, { size: "0.4", reach: [1] })).toBeNull();
  });
  it("greys the right nozzle's spools in the send dialog too", () => {
    const g = sendGroups(h2, same, { filament: "PLA", extruder: 1, reach: [1] });
    expect(g[0]!.blocked).toBe("Part of the plate is where only the left nozzle reaches.");
    expect(g[0]!.rows[0]!.reason).toBe("Part of the plate is where only the left nozzle reaches.");
    expect(g[1]!.rows[0]!.reason).toBeNull();
  });
  it("holds the spools to the plate's own size", () => {
    const g = sendGroups(h2, mixed, { filament: "PLA", extruder: 1, nozzle: "0.6" });
    expect(g.map((x) => x.blocked)).toEqual(["0.4 mm nozzle; this plate is for 0.6 mm.", null]);
  });
  it("says why it prints with the left nozzle", () => {
    const c = nozzleChoices(h2, same);
    expect(zoneWords([1], c)).toBe("Part of the plate is where only the left nozzle reaches, so it prints with the left nozzle.");
    expect(zoneWords([0, 1], c)).toBeNull();
    expect(zoneWords([], c)).toMatch(/No one nozzle/);
  });
});

describe("the builder's nozzle", () => {
  const view = (state: PrinterState | null) => ({ ...h2, live: state }) as unknown as PrinterView;
  const printer = {
    code: "M-H2C",
    nozzle: "0.4",
    reportsNozzle: true,
    nozzleSizes: ["0.2", "0.4", "0.6", "0.8"].map((nozzle) => ({ nozzle, badProcesses: [], badFilaments: [] })),
  } as unknown as Printer;
  const choices = (over: Partial<Choices> = {}): Choices => ({ printerCode: "M-H2C", processPreset: "Std", filamentPreset: "", extruder: 0, nozzle: null, bedType: "Textured PEI Plate", settings: DEFAULT_SETTINGS, notes: "", ...over });

  it("offers the sizes loaded on a printer that reports them", () => {
    expect(nozzleSizesOf(printer, view(mixed))).toEqual(["0.4", "0.6"]);
    expect(nozzleSizesOf(printer, view(same))).toEqual([]);
    expect(nozzleSizesOf(printer, view(null))).toEqual([]);
  });
  it("switches the right nozzle to the left when a part goes in the left-only strip", () => {
    expect(settleNozzle(choices({ extruder: 0 }), view(same), "PLA", "#FF0000", false, [1], printer).extruder).toBe(1);
    expect(settleNozzle(choices({ extruder: 0 }), view(same), "PLA", "#FF0000", false, null, printer).extruder).toBe(0);
  });
  it("takes the left nozzle's size when only it reaches", () => {
    const next = settleNozzle(choices({ extruder: 0 }), view(mixed), "PLA", "#FF0000", false, [1], printer);
    expect(next).toMatchObject({ extruder: 1, nozzle: "0.6" });
  });
  it("picks the nozzle of the size chosen", () => {
    expect(settleNozzle(choices({ extruder: 0, nozzle: "0.6" }), view(mixed), "PLA", "#FF0000", false, null, printer).extruder).toBe(1);
  });
  it("drops a size no nozzle has on any more", () => {
    expect(settleNozzle(choices({ extruder: 1, nozzle: "0.6" }), view(same), "PLA", "#FF0000", false, null, printer).nozzle).toBeNull();
  });
});

describe("the send checks", () => {
  it("refuses the right nozzle for a plate that needs the left-only strip", () => {
    expect(sendProblem(h2, { extruder: 0, reach: [1] }, 0, same)).toBe("Part of this plate is where only the left nozzle reaches, so it can't print with the right nozzle.");
    expect(sendProblem(h2, { extruder: 1, reach: [1] }, 4, same)).toBeNull();
    expect(sendProblem(h2, { extruder: 1, reach: [] }, 4, same)).toMatch(/No one nozzle reaches/);
  });
  it("refuses a nozzle whose size is not the plate's", () => {
    expect(sendProblem(h2, { extruder: 0, nozzle: "0.6" }, 0, mixed)).toBe("The right nozzle is 0.4 mm; this plate was sliced for 0.6 mm.");
    expect(sendProblem(h2, { extruder: 1, nozzle: "0.6" }, 4, mixed)).toBeNull();
    expect(sendProblem(h2, { extruder: 1 }, 4, mixed)).toBe("The left nozzle is 0.6 mm; this plate was sliced for 0.4 mm.");
  });
  it("refuses a U1 toolhead of another size", () => {
    expect(sendProblem(u1, { extruder: 2 }, null, u1State)).toBe("T3's nozzle is 0.6 mm; this plate was sliced for 0.4 mm.");
    expect(sendProblem(u1, { extruder: 2, nozzle: "0.6" }, null, u1State)).toBeNull();
  });
});

describe("mixed sizes for the slicer", () => {
  it("lists every nozzle's size only when they differ", () => {
    expect(reportedSizes([{ id: 1, diameter: 0.6 }, { id: 0, diameter: 0.4 }])).toEqual(["0.4", "0.6"]);
    expect(reportedSizes([{ id: 0, diameter: 0.4 }, { id: 1, diameter: 0.4 }])).toBeUndefined();
    expect(reportedSizes([{ id: 0, diameter: 0.4 }, { id: 1, diameter: null }])).toBeUndefined();
    expect(reportedSizes(undefined)).toBeUndefined();
  });
  it("puts them in the preset's order for Bambu Studio", () => {
    // Printer order: right 0.4, left 0.6. The preset lists the left first.
    expect(nozzleSizesOverride(H2C_PRESET, ["0.4", "0.6"], "bambu")).toEqual({ nozzle_diameter: ["0.6", "0.4"] });
    expect(nozzleSizesOverride(H2C_PRESET, ["0.4", "0.4"], "bambu")).toEqual({});
    expect(nozzleSizesOverride(H2C_PRESET, ["0.4", "0.6"], "orca")).toEqual({});
    expect(nozzleSizesOverride({ nozzle_diameter: ["0.4"] }, ["0.4", "0.6"], "bambu")).toEqual({});
  });
});
