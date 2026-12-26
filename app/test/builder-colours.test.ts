/** Colours on a plate in the builder: the spools loaded, each part's base slot, packing slots for saving, one plate per colour. */
import { describe, expect, it } from "vitest";

import type { Printer } from "@client/pages/plate-builder/choices";
import { MIXED, boxBlock, canPaintColour, colourOrder, emptyBox, groupForPlates, isEmptyBox, materialOfSpool, nearestSpool, orderPalette, placesToPick, renumberFeatures, renumberPaint, spoolClash, packFilaments, paletteName, rebind, removeBox, removeInto, reopenPalette, spoolsOf, startOneFilament, startPalette, withBase, withSpool } from "@client/pages/plate-builder/filaments";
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

  it("paints colour with several nozzles or toolheads, or an AMS", () => {
    expect(canPaintColour(h2c)).toBe(true);
    expect(canPaintColour(u1)).toBe(true);
    expect(canPaintColour(p2s)).toBe(true);
    expect(canPaintColour(printer({ look: { base: "bambu-p2", extruders: 1, ams: false, spools: 0 } }))).toBe(false);
  });

  it("finds the nearest spool of the same material", () => {
    expect(nearestSpool(spoolsOf(h2c), "PLA", "#3070E0")?.tray).toBe(4);
    expect(nearestSpool(spoolsOf(h2c), "PETG", "#FFFFFF")?.tray).toBe(5);
    expect(nearestSpool(spoolsOf(h2c), "TPU", "#FFFFFF")).toBeNull();
    expect(paletteName("PLA", "#3070E0")).toBe("Blue");
  });
});

describe("the starting boxes", () => {
  const red = { id: "b", colourName: "Red", colourHex: "#e5383b" };
  it("makes one box per place the printer holds, from what is loaded, and each part takes the nearest box of its material", () => {
    const { filaments, base } = startPalette(
      h2c,
      undefined,
      [
        { id: "a", colourName: "Blue", colourHex: "#3b7dd8" },
        red,
        { id: "c", colourName: "Purple", colourHex: "#4060d0" },
      ],
      "PLA",
      "Generic PLA @BBL H2C",
    );
    expect(filaments.map((f) => [f.tray, f.extruder, f.colourName || "-"])).toEqual([
      [0, 0, "Red"],
      [1, 0, "White"],
      [4, 1, "Blue"],
      [5, 1, "Black"],
      [null, null, "-"],
      [254, 1, "Yellow"],
    ]);
    expect(filaments[4]).toEqual(emptyBox());
    expect(filaments[2]!.profile).toBe("Generic PLA @BBL H2C");
    expect(base).toEqual({ a: 3, b: 1, c: 3 });
  });

  it("adds a loose box of its own colour for a material nothing loaded holds, and later parts share it", () => {
    const { filaments, base } = startPalette(h2c, undefined, [{ id: "a", colourName: "Green", colourHex: "#37b24d" }, red], "TPU", "Generic TPU");
    expect(filaments).toHaveLength(7);
    expect(filaments[6]).toMatchObject({ material: "TPU", colourName: "Green", profile: "Generic TPU", tray: null, extruder: null });
    expect(base).toEqual({ a: 7, b: 7 });
  });

  it("does not put a part on a box whose nozzle already prints another kind: it gets a loose box on the nozzle printing its kind", () => {
    const only = printer({ trays: [{ tray: 0, label: "AMS 1 · 1", type: "PLA", profileName: null, colourId: null, colourHex: "#E5383B", extruder: 0 }, { tray: 1, label: "AMS 1 · 2", type: "PETG", profileName: null, colourId: null, colourHex: "#2B2B2B", extruder: 0 }] });
    const { filaments, base } = startPalette(only, undefined, [{ id: "a", material: "PLA", colourName: "Red", colourHex: "#e5383b" }, { id: "b", material: "PETG", colourName: "Black", colourHex: "#2b2b2b" }], "PLA", "p");
    // Both spools feed the right nozzle: PETG cannot join PLA there, so its part gets a loose box (after the 4 places) with no nozzle.
    expect(base.a).toBe(1);
    expect(base.b).toBe(5);
    expect(filaments[4]).toMatchObject({ material: "PETG", tray: null, extruder: null });
  });

  it("gives a U1 one box per toolhead, empty where nothing is loaded, in toolhead order", () => {
    const { filaments, base } = startPalette(u1, undefined, [{ id: "a", colourName: "Green", colourHex: "#37b24d" }], "PLA", "p");
    expect(filaments).toHaveLength(4);
    expect(filaments.map((f) => [f.tray, f.extruder, isEmptyBox(f)])).toEqual([
      [null, 0, false],
      [null, null, true],
      [null, 2, false],
      [null, null, true],
    ]);
    expect(base).toEqual({ a: 3 });
  });

  it("gives a P2S its AMS slots, empty ones included, and holds only one box on a printer that holds one filament", () => {
    const four = printer({ look: p2s.look, trays: [0, 1, 2, 3].map((i) => ({ tray: i, label: `AMS 1 · ${i + 1}`, type: i === 0 ? "PLA" : null, profileName: null, colourId: null, colourHex: i === 0 ? "#E5383B" : null, extruder: 0 })) });
    expect(startPalette(four, undefined, [red], "PLA", "p").filaments.map(isEmptyBox)).toEqual([false, true, true, true]);
    const single = printer({ look: { base: "bambu-p2", extruders: 1, ams: false, spools: 0 }, trays: [] });
    const one = startPalette(single, undefined, [red, { id: "z", colourName: "Blue", colourHex: "#3b7dd8" }], "PLA", "p");
    expect(one.filaments).toHaveLength(1);
    expect(one.base).toEqual({ b: 1, z: 1 });
  });

  it("stops adding loose boxes at 10", () => {
    const parts = ["PLA", "PETG", "TPU", "ABS", "ASA", "PA", "PC", "PVA", "HIPS", "PP", "PET"].map((material, i) => ({ id: `p${i}`, material, colourName: "Red", colourHex: "#e5383b" }));
    const { filaments } = startPalette(u1, undefined, parts, "PLA", "p");
    expect(filaments.length).toBeLessThanOrEqual(10);
  });

  it("reopens a saved plate with its boxes first, then loaded places it does not print from", () => {
    const saved = [{ ...spoolsOf(h2c).length ? startPalette(h2c, undefined, [red], "PLA", "p").filaments[0]! : emptyBox() }];
    const again = reopenPalette(saved, h2c);
    expect(again[0]).toBe(saved[0]);
    expect(again.map((f) => f.tray)).toEqual([0, 1, 4, 5, null, 254]);
    expect(reopenPalette([emptyBox()], u1)).toHaveLength(4);
  });

  it("counts an older plate's box tied to no tray as the loaded spool of its kind and colour, so that spool is not shown twice", () => {
    const saved: PlateFilament[] = [{ material: "PLA", colourName: "Red", colourHex: "#e5383b", profile: "p", spoolColourId: null, tray: null, extruder: 0 }];
    const again = reopenPalette(saved, h2c);
    expect(again.map((f) => f.tray)).toEqual([null, 1, 4, 5, null, 254]);
  });
});

describe("base slots", () => {
  it("adds a slot for a spool new to the plate, and reuses one it has", () => {
    const start = [startPalette(h2c, undefined, [{ id: "a", colourName: "Red", colourHex: "#e5383b" }], "PLA", "p").filaments[0]!];
    const [white, red] = [spoolsOf(h2c)[1]!, spoolsOf(h2c)[0]!];
    expect(withSpool(start, h2c, red, "PLA").slot).toBe(1);
    const added = withSpool(start, h2c, white, "PLA");
    expect(added.slot).toBe(2);
    expect(added.filaments.map((f) => f.colourName)).toEqual(["Red", "White"]);
  });

  it("on one filament, ties the plate to a spool near its colour, never a far one", () => {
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

  it("never saves an empty box, even when a part points at one", () => {
    const packed = packFilaments([emptyBox(), f("B")], { a: { enforce: [], block: [], colour: { base: 2, slots: { "1": [3] } } } }, true);
    expect(packed.filaments.map((x) => x.colourName)).toEqual(["B"]);
    expect(packFilaments([emptyBox(), f("B")], {}, false).filaments.map((x) => x.colourName)).toEqual(["B"]);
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

  it("blocks a spool that puts two kinds on one nozzle, on a one-nozzle printer too", () => {
    const spools = spoolsOf(h2c);
    const petg = spools.find((s) => s.tray === 5)!;
    const redOnRight = withSpool([], h2c, spools.find((s) => s.tray === 0)!, "PLA").filaments;
    expect(spoolClash(redOnRight, petg, nozzle)).toBeNull();
    const blueOnLeft = withSpool([], h2c, spools.find((s) => s.tray === 4)!, "PLA").filaments;
    expect(spoolClash(blueOnLeft, petg, nozzle)).toBe("PETG can't share the left nozzle with PLA: one kind per nozzle.");
    expect(spoolClash(redOnRight, { ...petg, extruder: 0 }, nozzle, true)).toBe("PETG can't share the nozzle with PLA: one kind per nozzle.");
    expect(boxBlock([emptyBox()], [], 1, false)).toBe("Pick a filament for this box first.");
    expect(boxBlock([...blueOnLeft, { ...blueOnLeft[0]!, material: "PETG" }], [1], 2, false)).toMatch(/^PETG can't share nozzle 2 with PLA/);
    expect(boxBlock([...redOnRight, { ...redOnRight[0]!, extruder: 1 }], [1], 2, false)).toBeNull();
    expect(materialOfSpool(petg)).toBe("PETG");
  });

  it("starts a mixed plate on spools that keep each nozzle to one kind", () => {
    const { filaments, base } = startPalette(h2c, undefined, [
      { id: "a", material: "PLA", colourName: "Blue", colourHex: "#3070E0" },
      { id: "b", material: "PETG", colourName: "Black", colourHex: "#2B2B2B" },
    ], "PLA", "");
    // Blue PLA is on the left, where the PETG is too: PETG gets its own slot, the blue part waits on a clash-free spool.
    expect(filaments.map((f) => f.material)).toContain("PETG");
    const sides = new Map<number, Set<string>>();
    // Only the boxes the parts use have to keep a nozzle to one kind.
    for (const f of filaments.filter((_, i) => Object.values(base).includes(i + 1))) if (f.extruder != null) sides.set(f.extruder, (sides.get(f.extruder) ?? new Set()).add(f.material));
    for (const kinds of sides.values()) expect(kinds.size).toBe(1);
    expect(Object.keys(base)).toEqual(["a", "b"]);
  });
});

describe("boxes in the printer's order", () => {
  const box = (over: Partial<PlateFilament>): PlateFilament => ({ material: "PLA", colourName: "Red", colourHex: "#e5383b", profile: "p", spoolColourId: null, tray: null, extruder: null, ...over });

  it("puts tied boxes where they sit (AMS 1, AMS 2, AMS HT, outside left then right), then loose ones by material and colour", () => {
    const list = [
      box({ colourName: "White", colourHex: "#f7f5ee" }),
      box({ tray: 255, colourHex: "#ffd02e" }),
      box({ material: "PETG", colourName: "Blue", colourHex: "#3b7dd8" }),
      box({ tray: 4 }),
      box({ tray: 128 }),
      box({ colourName: "Blue", colourHex: "#3b7dd8" }),
      box({ tray: 254 }),
      box({ tray: 1 }),
      box({ material: "PETG", colourName: "Red" }),
    ];
    const { filaments, slotMap, moved } = orderPalette(list, h2c);
    expect(moved).toBe(true);
    expect(filaments.map((f) => f.tray ?? `${f.material} ${f.colourName}`)).toEqual([1, 4, 128, 254, 255, "PLA Blue", "PLA White", "PETG Red", "PETG Blue"]);
    expect(slotMap.get(8)).toBe(1);
    expect(slotMap.get(1)).toBe(7);
    // Already in order: nothing moves.
    expect(orderPalette(filaments, h2c).moved).toBe(false);
  });

  it("keeps empty boxes in their places, so a fresh row still reads like the AMS", () => {
    const { filaments } = orderPalette([box({ tray: 5 }), emptyBox(), box({ tray: 0 }), emptyBox()], h2c);
    expect(filaments.map((f) => (isEmptyBox(f) ? "-" : f.tray))).toEqual([0, "-", 5, "-"]);
  });

  it("orders a toolchanger's boxes by toolhead", () => {
    const { filaments } = orderPalette([box({ extruder: 2, colourName: "Green" }), box({ material: "PETG", colourName: "Black", colourHex: "#2b2b2b" }), box({ extruder: 0 })], u1);
    expect(filaments.map((f) => f.extruder ?? f.material)).toEqual([0, 2, "PETG"]);
  });

  it("sorts colours by hue, then dark to light, with black, grey and white after them", () => {
    const names = ["#f5f5f2", "#3b7dd8", "#1d1d1f", "#e5383b", "#8e8e93", "#37b24d"];
    expect([...names].sort((a, b) => {
      const [x, y] = [colourOrder(a), colourOrder(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    })).toEqual(["#e5383b", "#37b24d", "#3b7dd8", "#1d1d1f", "#8e8e93", "#f5f5f2"]);
  });

  it("renumbers a part's colours, a part with none of its own and the walls' slots with the boxes", () => {
    const to = new Map([[1, 3], [2, 1], [3, 2]]);
    expect(renumberPaint({ enforce: [], block: [], colour: { base: 2, slots: { "1": [4], "3": [5] } } }, to).colour).toEqual({ base: 1, slots: { "3": [4], "2": [5] } });
    expect(renumberPaint({ enforce: [], block: [] }, to).colour).toEqual({ base: 3, slots: {} });
    expect(renumberPaint({ enforce: [], block: [] }, new Map([[1, 1], [2, 3], [3, 2]])).colour).toBeUndefined();
    expect(renumberFeatures({ wall: 1, support: 0 }, to)).toEqual({ wall: 3, support: 0 });
  });

  it("starts a plate in the printer's order even when the printer lists its trays out of it", () => {
    const shuffled = printer({ trays: [h2c.trays[3]!, h2c.trays[0]!, h2c.trays[2]!, h2c.trays[1]!] });
    const { filaments, base } = startPalette(shuffled, undefined, [{ id: "a", colourName: "Blue", colourHex: "#3b7dd8" }], "PLA", "p");
    expect(filaments.map((f) => f.tray)).toEqual([0, 1, 4, 5]);
    expect(base).toEqual({ a: 3 });
  });

  it("lists every toolhead of a U1 for a box's popover, empty ones too, and an AMS's empty slots", () => {
    expect(placesToPick(u1).map((s) => [s.place, s.type])).toEqual([
      ["T1", "PLA"],
      ["T2", null],
      ["T3", "PLA"],
      ["T4", null],
    ]);
    expect(placesToPick(h2c).map((s) => s.place)).toEqual(["AMS 1 · 1", "AMS 1 · 2", "AMS 2 · 1", "AMS 2 · 2", "AMS 2 · 3", "Ext"]);
    expect(placesToPick(printer({ trays: [] }))).toEqual([]);
  });
});

describe("removing a box", () => {
  const box = (over: Partial<PlateFilament>): PlateFilament => ({ material: "PLA", colourName: "Red", colourHex: "#e5383b", profile: "p", spoolColourId: null, tray: null, extruder: null, ...over });
  const red = box({});
  const pink = box({ colourName: "Pink", colourHex: "#f06595" });
  const black = box({ colourName: "Black", colourHex: "#1d1d1f" });
  const petg = box({ material: "PETG", colourName: "Red", colourHex: "#e5383b" });

  it("moves the boxes after it up one, and what printed in it to the box it goes into", () => {
    const { filaments, slotMap } = removeBox([black, red, petg, pink], 2, 4);
    expect(filaments).toEqual([black, petg, pink]);
    expect([...slotMap]).toEqual([[1, 1], [2, 3], [3, 2], [4, 3]]);
    expect(renumberPaint({ enforce: [], block: [], colour: { base: 2, slots: { "1": [4], "4": [5] } } }, slotMap).colour).toEqual({ base: 3, slots: { "1": [4] } });
    expect(renumberFeatures({ walls: 2, support: 4, infill: 0 }, slotMap)).toEqual({ walls: 3, support: 3, infill: 0 });
  });

  it("removes box 1: the next is box 1, and a part with no colour of its own goes with the box it goes into", () => {
    const { filaments, slotMap } = removeBox([red, black, pink], 1, 3);
    expect(filaments).toEqual([black, pink]);
    expect([...slotMap]).toEqual([[1, 2], [2, 1], [3, 2]]);
    expect(renumberPaint({ enforce: [], block: [] }, slotMap).colour).toEqual({ base: 2, slots: {} });
  });

  it("goes into the nearest colour of its own material, else box 1", () => {
    expect(removeInto([black, red, petg, pink], [2], 2, false)).toBe(4);
    expect(removeInto([black, petg], [2], 2, false)).toBe(1);
    expect(removeInto([petg, red], [1], 1, false)).toBe(2);
    expect(removeInto([red, emptyBox()], [1], 1, false)).toBe(0);
  });

  it("skips a box of its material that would put two kinds on one nozzle", () => {
    // Pink is on the right nozzle with the PETG in use there; black is on the left.
    const list = [box({ ...red, extruder: 1 }), box({ ...petg, extruder: 0 }), box({ ...pink, extruder: 0 }), box({ ...black, extruder: 1 })];
    expect(removeInto(list, [1, 2], 1, false)).toBe(4);
  });
});
