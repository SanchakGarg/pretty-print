/** The prime tower's shadow, the seam and several-colour settings, and the slots features print in. */
import { describe, expect, it } from "vitest";

import { packFilaments } from "@client/pages/plate-builder/filaments";
import { keepTowerOnBed, layerHeightOf, towerBox, towerHits } from "@client/pages/plate-builder/prime-tower";
import type { PlateFilament } from "@shared/api";
import type { PrinterBed } from "@shared/geometry/printers";
import { DEFAULT_SETTINGS, settingsFromPreset, toBambuOverrides } from "@shared/print-settings";

const bed: PrinterBed = { name: "H2C", width: 330, depth: 320, height: 325, excludeAreas: [], keepClearAreas: [[145, 310, 251, 326]] };

describe("the prime tower", () => {
  it("only stands on a plate of several colours with the tower on", () => {
    expect(towerBox(DEFAULT_SETTINGS, bed, 1, "0.20mm Standard @BBL H2C")).toBeNull();
    expect(towerBox({ ...DEFAULT_SETTINGS, primeTower: false }, bed, 2, "0.20mm Standard @BBL H2C")).toBeNull();
    const box = towerBox(DEFAULT_SETTINGS, bed, 3, "0.20mm Standard @BBL H2C")!;
    expect(box.width).toBe(35);
    // 45 mm³ for each of 2 changes over 0.2 mm × 35 mm.
    expect(box.depth).toBe(13);
    expect(box.placed).toBe(false);
    expect(box.x + box.width + box.brim).toBeLessThanOrEqual(bed.width);
  });

  it("stays where it was dragged, kept on the bed", () => {
    const box = towerBox({ ...DEFAULT_SETTINGS, primeTowerX: 20, primeTowerY: 30 }, bed, 2, "0.16mm Optimal")!;
    expect([box.x, box.y, box.placed]).toEqual([20, 30, true]);
    expect(keepTowerOnBed({ x: 400, y: -9 }, bed, { width: 35, depth: 10, brim: 3 })).toEqual({ x: 292, y: 3 });
    expect(layerHeightOf("0.08mm Extra Fine")).toBe(0.08);
  });

  it("says when it stands on an object", () => {
    const box = { x: 100, y: 100, width: 35, depth: 15, brim: 3, placed: true };
    expect(towerHits(box, [{ min: [130, 110, 0], max: [160, 140, 10] }])).toBe(true);
    expect(towerHits(box, [{ min: [140, 110, 0], max: [160, 140, 10] }])).toBe(false);
  });
});

describe("seam and several-colour settings", () => {
  it("are written only once set", () => {
    const plain = toBambuOverrides(DEFAULT_SETTINGS);
    expect(plain).not.toHaveProperty("seam_slope_type");
    expect(plain).not.toHaveProperty("wipe_tower_x");
    const set = toBambuOverrides({
      ...DEFAULT_SETTINGS,
      scarf: "external",
      scarfConditional: true,
      primeTowerX: 12.345,
      primeTowerY: 200,
      interlocking: true,
      interlockingWidth: 0.8,
      featureFilaments: { support: 2, walls: 0 },
    });
    expect(set).toMatchObject({ seam_slope_type: "external", seam_slope_conditional: "1", wipe_tower_x: "12.35", wipe_tower_y: "200", interlocking_beam: "1", interlocking_beam_width: "0.8", support_filament: "2", wall_filament: "0" });
  });

  it("read back from a process preset", () => {
    const s = settingsFromPreset({ seam_slope_type: "all", enable_prime_tower: "1", prime_tower_width: "60", interlocking_beam: "0" });
    expect([s.scarf, s.primeTower, s.primeTowerWidth, s.interlocking]).toEqual(["all", true, 60, false]);
  });
});

describe("packing keeps the slots features print in", () => {
  const f = (colourName: string): PlateFilament => ({ material: "PLA", colourName, colourHex: "#000000", profile: "p", spoolColourId: null, tray: null, extruder: null });
  it("keeps a slot only supports use, and says where each slot went", () => {
    const paints = { a: { enforce: [], block: [], colour: { base: 3, slots: {} } } };
    const packed = packFilaments([f("Red"), f("Blue"), f("Green")], paints, true, [2]);
    expect(packed.filaments.map((x) => x.colourName)).toEqual(["Blue", "Green"]);
    expect([...packed.slotMap]).toEqual([[2, 1], [3, 2]]);
  });
});
