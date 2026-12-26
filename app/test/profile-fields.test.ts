/** The profile editor's values: per-extruder arrays keep their shape, and Save sends only what differs. */
import { describe, expect, it } from "vitest";

import { withSlicerDefaults } from "../src/shared/profile-fields";

import { colourGroupsOf, diffOverrides, fieldsOf, isNumberText, isSplit, nameOfKey, sameValue, tabsFor, topicOf, writeAll, writeAt } from "@shared/profile-fields";

describe("profile values", () => {
  it("write one value to every extruder, in the shape it had", () => {
    expect(writeAll(["220", "220"], "230")).toEqual(["230", "230"]);
    expect(writeAll("220", "230")).toBe("230");
    expect(writeAt(["220", "225"], 1, "230")).toEqual(["220", "230"]);
  });
  it("split only arrays whose elements differ", () => {
    expect(isSplit(["220", "220"])).toBe(false);
    expect(isSplit(["220", "225"])).toBe(true);
    expect(isSplit("220")).toBe(false);
  });
  it("compare shape as well as contents", () => {
    expect(sameValue(["220"], "220")).toBe(false);
    expect(sameValue(["220"], ["220"])).toBe(true);
  });
  it("send only keys that differ from what is inherited", () => {
    expect(diffOverrides({ a: ["1"], b: "2" }, { a: ["1"], b: "3", c: "4" })).toEqual({ b: "3", c: "4" });
  });
  it("take numbers, percentages and nil", () => {
    expect(["0.02", "15%", "nil", "-1", ".5"].every(isNumberText)).toBe(true);
    expect(isNumberText("abc")).toBe(false);
  });
  it("show curated fields the preset sets, the rest under All settings, and never bookkeeping keys", () => {
    const fields = fieldsOf("filament", ["nozzle_temperature", "inherits", "filament_start_gcode", "chamber_temperature"]);
    expect(fields.map((f) => [f.key, f.tab, f.group])).toEqual([
      ["nozzle_temperature", "Filament", "Temperature"],
      ["chamber_temperature", "All settings", "Temperature"],
      ["filament_start_gcode", "All settings", "G-code"],
    ]);
  });
  it("groups a colour's few settings, keeping only those the preset sets", () => {
    const groups = colourGroupsOf(["pressure_advance", "nozzle_temperature", "hot_plate_temp", "fan_max_speed"]);
    expect(groups.map((g) => [g.title, g.fields.map((f) => f.key)])).toEqual([
      ["Pressure advance", ["pressure_advance"]],
      ["Temperature", ["nozzle_temperature"]],
      ["Bed", ["hot_plate_temp"]],
    ]);
  });
});

describe("process settings", () => {
  it("puts quality first and speed last, before All settings", () => {
    expect(tabsFor("process")).toEqual(["Quality", "Support", "Brim & skirt", "Speed", "All settings"]);
  });
  it("names raw keys in plain words and sorts them by topic", () => {
    expect(nameOfKey("support_object_xy_distance")).toBe("Support object XY distance");
    expect(nameOfKey("elefant_foot_compensation")).toBe("Elephant foot compensation");
    expect(topicOf("prime_tower_width")).toBe("Prime tower");
    expect(topicOf("fuzzy_skin_thickness")).toBe("Fuzzy skin");
    expect(topicOf("support_ironing_speed")).toBe("Ironing");
    expect(topicOf("timelapse_type")).toBe("Other");
    const fields = fieldsOf("process", ["spiral_mode", "prime_tower_width", "bridge_flow", "layer_height"]);
    expect(fields.map((f) => [f.key, f.tab, f.group])).toEqual([
      ["layer_height", "Quality", "Layers"],
      ["bridge_flow", "All settings", "Bridges and overhangs"],
      ["prime_tower_width", "All settings", "Prime tower"],
      ["spiral_mode", "All settings", "Other"],
    ]);
  });
  it("fills brim, skirt and raft when a preset leaves them to the slicer", () => {
    expect(withSlicerDefaults("process", { layer_height: "0.2", skirt_loops: "2" })).toMatchObject({
      brim_type: "auto_brim",
      skirt_loops: "2",
      raft_layers: "0",
    });
  });
});

describe("slicer defaults the presets leave out", () => {
  it("adds pressure advance, as long as the preset's own lists", () => {
    const out = withSlicerDefaults("filament", {
      nozzle_temperature: ["220", "220"],
    });
    expect(out.enable_pressure_advance).toEqual(["0", "0"]);
    expect(out.pressure_advance).toEqual(["0.02", "0.02"]);
  });
  it("keeps what the preset says", () => {
    expect(
      withSlicerDefaults("filament", {
        pressure_advance: ["0.04"],
        enable_pressure_advance: ["1"],
      }).pressure_advance,
    ).toEqual(["0.04"]);
  });
});
