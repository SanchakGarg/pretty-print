/** Colours on a plate in the builder: the spools loaded, each part's base slot, packing slots for saving, one plate per colour. */
import { describe, expect, it } from "vitest";

import type { Printer } from "@client/pages/plate-builder/choices";
import { MIXED, canPaintColour, groupForPlates, materialOfSpool, nearestSpool, spoolClash, packFilaments, paletteName, rebind, spoolFilament, spoolsOf, startFilaments, startOneFilament, withBase, withSpool } from "@client/pages/plate-builder/filaments";
import type { PlateFilament } from "@shared/api";

const printer = (over: Partial<Printer>): Printer =>
  ({
    id: "x",
    code: "M-X",
    name: "X",
    engine: "bambu",
    look: { base: "bambu-h2", extruders: 2, ams: true, spools: 0 },
    maintenance: false,
    canSend: true,
    bed: { width: 256, depth: 256, height: 256, origin: [0, 0], excludeAreas: [], keepClearAreas: [] },
    bedType: "Textured PEI Plate",
    processes: [],
    defaultProcess: "",
    processSettings: {},
    filaments: [
      { name: "Bambu PLA Basic @BBL H2C", type: "PLA", mine: false },
      { name: "Generic PLA @BBL H2C", type: "PLA", mine: false },
      { name: "Bambu PETG Basic @BBL H2C", type: "PETG", mine: false },
    ],
    trays: [],
    ...over,
  }) as Printer;

const h2c = printer({
  code: "M-H2C",
  trays: [
    { tray: 0, label: "AMS 1 · 1", type: "PLA", profileName: "Bambu PLA Basic @BBL H2C", colourId: "red", colourHex: "#E5383B", extruder: 0 },
    { tray: 1, label: "AMS 1 · 2", type: "PLA", profileName: "Bambu PLA Basic @BBL H2C", colourId: "white", colourHex: "#F7F5EE", extruder: 0 },
    { tray: 4, label: "AMS 2 · 1", type: "PLA", profileName: null, colourId: null, colourHex: "#3B7DD8", extruder: 1 },
    { tray: 5, label: "AMS 2 · 2", type: "PETG", profileName: "Bambu PETG Basic @BBL H2C", colourId: "black", colourHex: "#2B2B2B", extruder: 1 },
    { tray: 6, label: "AMS 2 · 3", type: null, profileName: null, colourId: null, colourHex: null, extruder: 1 },
    { tray: 254, label: "Spool", type: "PLA", profileName: null, colourId: null, colourHex: "#FFD02E", extruder: 1 },
  ],
});
const p2s = printer({ code: "M-P2S", look: { base: "bambu-p2", extruders: 1, ams: true, spools: 0 }, trays: [{ tray: 0, label: "AMS 1 · 1", type: "PLA", profileName: null, colourId: null, colourHex: "#E5383B", extruder: 0 }] });
const u1 = printer({
  code: "M-U1",
  engine: "orca",
  look: { base: "snapmaker", extruders: 1, ams: false, spools: 4 },
  trays: [
    { tray: 0, label: "Toolhead 1", type: "PLA", profileName: null, colourId: null, colourHex: "#2B2B2B", extruder: 0 },
    { tray: 2, label: "Toolhead 3", type: "PLA", profileName: null, colourId: null, colourHex: "#37B24D", extruder: 2 },
  ],
});

describe("the spools under the tools", () => {
  it("lists what is loaded with a short place, empty slots left out", () => {
    expect(spoolsOf(h2c).map((s) => [s.key, s.place, s.extruder])).toEqual([
      ["tray-0", "AMS 1 · 1", 0],
      ["tray-1", "AMS 1 · 2", 0],
      ["tray-4", "AMS 2 · 1", 1],
      ["tray-5", "AMS 2 · 2", 1],
      ["tray-254", "Ext", 1],
    ]);
    expect(spoolsOf(u1).map((s) => [s.key, s.place, s.tray, s.toolhead])).toEqual([
      ["head-0", "T1", null, 0],
      ["head-2", "T3", null, 2],
    ]);
  });

  it("paints colour with an AMS or several nozzles or toolheads", () => {
    expect(canPaintColour(h2c)).toBe(true);
    expect(canPaintColour(u1)).toBe(true);
    expect(canPaintColour(p2s)).toBe(true);
    expect(canPaintColour({ ...p2s, look: { ...p2s.look, ams: false } })).toBe(false);
  });

  it("keeps a one-nozzle plate to one kind of filament, in any colour", () => {
    const pla = spoolsOf(p2s).find((s) => s.type === "PLA")!;
    const petg = { ...pla, key: "tray-9", tray: 9, type: "PETG", extruder: null };
    const plate = [spoolFilament(p2s, pla, "PLA")];
    expect(spoolClash(plate, petg, String, true)).toMatch(/one kind of filament/);
    expect(spoolClash(plate, petg, String, false)).toBeNull();
    expect(spoolClash(plate, { ...pla, key: "tray-8", tray: 8, colourHex: "#ffffff" }, String, true)).toBeNull();
  });

  it("finds the nearest spool of the same material", () => {
    expect(nearestSpool(spoolsOf(h2c), "PLA", "#3070E0")?.tray).toBe(4);
    expect(nearestSpool(spoolsOf(h2c), "PETG", "#FFFFFF")?.tray).toBe(5);
    expect(nearestSpool(spoolsOf(h2c), "TPU", "#FFFFFF")).toBeNull();
    expect(paletteName("PLA", "#3070E0")).toBe("Blue");
  });
});

describe("base slots", () => {
  it("starts each part on the loaded spool nearest the colour it asked for, one slot per spool used", () => {
    const { filaments, base } = startFilaments(
      h2c,
      "PLA",
      [
        { id: "a", colourName: "Blue", colourHex: "#3b7dd8" },
        { id: "b", colourName: "Red", colourHex: "#e5383b" },
        { id: "c", colourName: "Purple", colourHex: "#4060d0" },
      ],
      "Generic PLA @BBL H2C",
    );
    expect(filaments.map((f) => [f.tray, f.extruder, f.colourName, f.profile])).toEqual([
      [4, 1, "Blue", "Generic PLA @BBL H2C"],
      [0, 0, "Red", "Bambu PLA Basic @BBL H2C"],
    ]);
    expect(base).toEqual({ a: 1, b: 2, c: 1 });
  });

  it("puts every part on slot 1, its first part's colour, when none of the material is loaded", () => {
    const { filaments, base } = startFilaments(h2c, "TPU", [{ id: "a", colourName: "Green", colourHex: "#37b24d" }, { id: "b", colourName: "Red", colourHex: "#e5383b" }], "Generic TPU");
    expect(filaments).toEqual([{ material: "TPU", colourName: "Green", colourHex: "#37b24d", profile: "Generic TPU", spoolColourId: null, tray: null, extruder: null }]);
    expect(base).toEqual({ a: 1, b: 1 });
  });

  it("ties a U1's filaments to toolheads, not trays", () => {
    const { filaments } = startFilaments(u1, "PLA", [{ id: "a", colourName: "Green", colourHex: "#37b24d" }], "p");
    expect(filaments[0]).toMatchObject({ tray: null, extruder: 2, colourName: "Green" });
  });

  it("adds a slot for a spool new to the plate, and reuses one it has", () => {
    const start = startFilaments(h2c, "PLA", [{ id: "a", colourName: "Red", colourHex: "#e5383b" }], "p").filaments;
    const [white, red] = [spoolsOf(h2c)[1]!, spoolsOf(h2c)[0]!];
    expect(withSpool(start, h2c, red, "PLA").slot).toBe(1);
    const added = withSpool(start, h2c, white, "PLA");
    expect(added.slot).toBe(2);
    expect(added.filaments.map((f) => f.colourName)).toEqual(["Red", "White"]);
  });

  it("on one nozzle, ties the plate to a spool near its colour, never a far one", () => {
    expect(startOneFilament(p2s, "PLA", "Red", "#e5383b", "Generic PLA @BBL H2C")).toMatchObject({ tray: 0, profile: "Generic PLA @BBL H2C" });
    expect(startOneFilament(p2s, "PLA", "Blue", "#3b7dd8", "p")).toMatchObject({ tray: null, colourName: "Blue" });
  });

  it("sets a part's base, and what was painted in that colour becomes plain", () => {
    expect(withBase({ enforce: [1], block: [], colour: { base: 1, slots: { "2": [3], "3": [4] } } }, 2)).toEqual({ enforce: [1], block: [], colour: { base: 2, slots: { "3": [4] } } });
    expect(withBase({ enforce: [], block: [] }, 3).colour).toEqual({ base: 3, slots: {} });
  });

  it("moves filaments to the nearest spool on another printer", () => {
    const red: PlateFilament = { material: "PLA", colourName: "Red", colourHex: "#e5383b", profile: "x", tray: 0, extruder: 0 };
    const teal: PlateFilament = { ...red, colourName: "Green", colourHex: "#37b24d", tray: 4, extruder: 1 };
    const moved = rebind([red, teal], u1);
    expect(moved.map((f) => [f.tray, f.extruder, f.colourName])).toEqual([
      [null, 0, "Red"],
      [null, 2, "Green"],
    ]);
  });
});

describe("saving the slots", () => {
  const f = (colourName: string): PlateFilament => ({ material: "PLA", colourName, colourHex: "#000000", profile: "p", tray: null, extruder: null });
  const list = [f("A"), f("B"), f("C"), f("D")];

  it("keeps only the slots used, numbered from 1 with no gaps, and renumbers every part to match", () => {
    const packed = packFilaments(
      list,
      {
        a: { enforce: [1], block: [], colour: { base: 2, slots: { "4": [5, 6], "1": [] } } },
        b: { enforce: [], block: [], colour: { base: 4, slots: { "2": [0] } } },
      },
      true,
    );
    expect(packed.filaments.map((x) => x.colourName)).toEqual(["B", "D"]);
    expect(packed.paints).toEqual({
      a: { enforce: [1], block: [], colour: { base: 1, slots: { "2": [5, 6] } } },
      b: { enforce: [], block: [], colour: { base: 2, slots: { "1": [0] } } },
    });
  });

  it("counts a part with no colour of its own as slot 1", () => {
    const packed = packFilaments(list, { a: { enforce: [], block: [] }, b: { enforce: [], block: [], colour: { base: 3, slots: {} } } }, true);
    expect(packed.filaments.map((x) => x.colourName)).toEqual(["A", "C"]);
    expect(packed.paints.a!.colour).toEqual({ base: 1, slots: {} });
    expect(packed.paints.b!.colour).toEqual({ base: 2, slots: {} });
  });

  it("on a printer without colour, saves the first filament and no colour paint", () => {
    const packed = packFilaments(list, { a: { enforce: [2], block: [3], colour: { base: 2, slots: { "3": [1] } } } }, false);
    expect(packed.filaments.map((x) => x.colourName)).toEqual(["A"]);
    expect(packed.paints).toEqual({ a: { enforce: [2], block: [3] } });
  });
});

describe("plates per filament", () => {
  const parts = [
    { id: "1", material: "PLA", colourName: "Red" },
    { id: "2", material: "PLA", colourName: "Blue" },
    { id: "3", material: "PETG", colourName: "Red" },
  ];
  it("one per material and colour, or one per material where colour is painted", () => {
    expect(groupForPlates(parts, false).map((g) => [g.key, g.parts.length])).toEqual([
      ["PLA·Red", 1],
      ["PLA·Blue", 1],
      ["PETG·Red", 1],
    ]);
    expect(groupForPlates(parts, true).map((g) => [g.key, g.parts.map((p) => p.id)])).toEqual([
      ["PLA", ["1", "2"]],
      ["PETG", ["3"]],
    ]);
  });
});

describe("several kinds of filament on one plate", () => {
  const nozzle = (i: number) => (i === 0 ? "right nozzle" : "left nozzle");

  it("puts every material on one plate when each can have a nozzle of its own", () => {
    const parts = [
      { id: "a", material: "PLA", colourName: "Red" },
      { id: "b", material: "PETG", colourName: "Black" },
    ];
    expect(groupForPlates(parts, true, 2).map((g) => [g.key, g.parts.length])).toEqual([[MIXED, 2]]);
    // Three kinds on two nozzles: one plate per material, as before.
    expect(groupForPlates([...parts, { id: "c", material: "TPU", colourName: "Red" }], true, 2)).toHaveLength(3);
    // One nozzle: one plate per material and colour.
    expect(groupForPlates(parts, false, 1)).toHaveLength(2);
  });

  it("never puts two kinds on one nozzle", () => {
    const spools = spoolsOf(h2c);
    const petg = spools.find((s) => s.tray === 5)!;
    const redOnRight = withSpool([], h2c, spools.find((s) => s.tray === 0)!, "PLA").filaments;
    expect(spoolClash(redOnRight, petg, nozzle)).toBeNull();
    const blueOnLeft = withSpool([], h2c, spools.find((s) => s.tray === 4)!, "PLA").filaments;
    expect(spoolClash(blueOnLeft, petg, nozzle)).toBe("PLA and PETG can't share the left nozzle: one nozzle prints one kind of filament.");
    expect(materialOfSpool(petg)).toBe("PETG");
  });

  it("starts a mixed plate on spools that keep each nozzle to one kind", () => {
    const { filaments, base } = startFilaments(h2c, "PLA", [
      { id: "a", material: "PLA", colourName: "Blue", colourHex: "#3070E0" },
      { id: "b", material: "PETG", colourName: "Black", colourHex: "#2B2B2B" },
    ], "");
    // Blue PLA is on the left, where the PETG is too: PETG gets its own slot, the blue part waits on a clash-free spool.
    expect(filaments.map((f) => f.material)).toContain("PETG");
    const sides = new Map<number, Set<string>>();
    for (const f of filaments) if (f.extruder != null) sides.set(f.extruder, (sides.get(f.extruder) ?? new Set()).add(f.material));
    for (const kinds of sides.values()) expect(kinds.size).toBe(1);
    expect(Object.keys(base)).toEqual(["a", "b"]);
  });
});
