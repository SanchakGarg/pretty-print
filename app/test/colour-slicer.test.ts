import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { extruderPlan, remapPaint } from "../../slicer/src/extruder.js";
import { writePlate3mf } from "../../slicer/src/mesh.js";
import { colourByTriangle, encodeColourState } from "../../slicer/src/paint.js";

describe("paint_color encoding", () => {
  it("writes the slots the way Bambu Studio does", () => {
    expect(["1", "2", "3", "4", "5", "6", "10", "17"].map((s) => encodeColourState(Number(s)))).toEqual(["4", "8", "0C", "1C", "2C", "3C", "7C", "EC"]);
  });
  it("refuses a slot it cannot write", () => {
    expect(() => encodeColourState(0)).toThrow();
    expect(() => encodeColourState(18)).toThrow();
  });
  it("reads a triangle's slot from the painted lists", () => {
    const map = colourByTriangle({ base: 1, slots: { "2": [0, 1], "3": [1] } });
    expect(map.get(0)).toBe(2);
    expect(map.get(1)).toBe(3);
    expect(colourByTriangle(undefined).size).toBe(0);
  });
});

const tetra = { vertices: Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), triangles: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]) };

describe("the plate file", () => {
  it("puts paint_color on painted triangles, next to support paint, and the base slot as extruder", () => {
    const files = unzipSync(writePlate3mf([{ mesh: tetra, name: "a", filament: 2, paint: { enforce: [1], block: [], colour: { base: 2, slots: { "3": [1, 2] } } } }]));
    const model = strFromU8(files["3D/3dmodel.model"]!);
    const triangles = [...model.matchAll(/<triangle\b[^>]*>/g)].map((m) => m[0]);
    expect(triangles[0]).not.toContain("paint_color");
    expect(triangles[1]).toContain('paint_supports="4"');
    expect(triangles[1]).toContain('paint_color="0C"');
    expect(triangles[2]).toContain('paint_color="0C"');
    expect(strFromU8(files["Metadata/model_settings.config"]!)).toContain('key="extruder" value="2"');
  });
});

describe("remapPaint", () => {
  it("keeps slots as they are by default and joins slots that land together", () => {
    const paint = { enforce: [], block: [], colour: { base: 1, slots: { "2": [4], "3": [5] } } };
    expect(remapPaint(paint, (n) => n, 3).paint?.colour).toEqual({ base: 1, slots: { 2: [4], 3: [5] } });
    const joined = remapPaint(paint, () => 2, 3);
    expect(joined.filament).toBe(2);
    expect(joined.paint?.colour).toEqual({ base: 2, slots: {} });
  });
  it("uses slot 1 for a part with no colour", () => {
    expect(remapPaint({ enforce: [1], block: [] }, (n) => n, 2).filament).toBe(1);
  });
});

describe("extruderPlan with a filament map", () => {
  const h2 = { nozzle_diameter: ["0.4", "0.4"] };
  const one = { nozzle_diameter: ["0.4"] };
  it("tells Bambu Studio each filament's extruder, 1-based, right nozzle first", () => {
    const plan = extruderPlan({ filamentMap: [0, 1, 0], filaments: ["A", "B", "C"], machineConfig: h2, engine: "bambu" });
    expect(plan.plate).toEqual({ filament_map_mode: "Manual", filament_maps: "2 1 2" });
    expect(plan.filaments).toEqual(["A", "B", "C"]);
    expect(plan.slotOf(2)).toBe(2);
  });
  it("loads Orca's filaments by toolhead and moves the slots with them", () => {
    const u1 = { nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"] };
    const plan = extruderPlan({ filamentMap: [2, 0], filaments: ["A", "B"], machineConfig: u1, engine: "orca" });
    expect(plan.filaments).toEqual(["B", "A", "A"]);
    expect(plan.order).toEqual([1, 0, 0]);
    expect(plan.slotOf(1)).toBe(3);
    expect(plan.slotOf(2)).toBe(1);
    expect(plan.plate).toBeNull();
  });
  it("ignores a map for one filament, or one nozzle, and keeps the single extruder behaviour", () => {
    expect(extruderPlan({ filamentMap: [1], extruder: 1, filaments: ["A"], machineConfig: h2, engine: "bambu" }).plate).toEqual({ filament_map_mode: "Manual", filament_maps: "1" });
    expect(extruderPlan({ filamentMap: [0, 0], filaments: ["A", "B"], machineConfig: one, engine: "bambu" }).plate).toBeNull();
    const orca = extruderPlan({ extruder: 1, filaments: ["A"], machineConfig: h2, engine: "orca" });
    expect(orca.filaments).toEqual(["A", "A"]);
    expect(orca.slotOf(1)).toBe(2);
  });
});
