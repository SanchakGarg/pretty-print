import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS, settingsFromPreset, toBambuOverrides, type PrintSettings } from "@shared/print-settings";

describe("settingsFromPreset", () => {
  it("is the reverse of toBambuOverrides", () => {
    const all: PrintSettings[] = [
      { wallLoops: 4, topShells: 6, bottomShells: 5, infillDensity: 40, infillPattern: "gyroid", support: "tree", supportAngle: 45, supportBuildPlateOnly: true, brim: "outer_only", brimWidth: 8, raftLayers: 2 },
      { ...DEFAULT_SETTINGS, support: "auto" },
      { ...DEFAULT_SETTINGS, support: "painted" },
      { ...DEFAULT_SETTINGS, support: "painted-tree" },
      DEFAULT_SETTINGS,
    ];
    for (const s of all) expect(settingsFromPreset(toBambuOverrides(s))).toEqual(s);
  });

  it("falls back to the defaults for what is missing or unreadable", () => {
    expect(settingsFromPreset({})).toEqual(DEFAULT_SETTINGS);
    expect(settingsFromPreset({ wall_loops: "lots", sparse_infill_density: "", brim_type: "weird" })).toEqual(DEFAULT_SETTINGS);
  });

  it("reads one-item lists, other slicers' names and manual tree supports", () => {
    const s = settingsFromPreset({ wall_loops: ["3"], sparse_infill_pattern: "rectilinear", enable_support: "1", support_type: "tree(manual)", brim_type: "outer_and_inner", sparse_infill_density: "20%" });
    expect(s).toMatchObject({ wallLoops: 3, infillPattern: "zig-zag", support: "painted-tree", brim: "outer_only", infillDensity: 20 });
    expect(settingsFromPreset({ enable_support: "1", support_type: "normal(manual)" }).support).toBe("painted");
    expect(settingsFromPreset({ enable_support: "1", support_type: "tree(hybrid)" }).support).toBe("tree");
    expect(toBambuOverrides({ ...DEFAULT_SETTINGS, support: "painted-tree" })).toMatchObject({ enable_support: "1", support_type: "tree(manual)" });
  });
});

describe("supports and finish settings", () => {
  const full: PrintSettings = { ...DEFAULT_SETTINGS, supportStyle: "tree_hybrid", supportTopGap: 0.15, supportInterfaceLayers: 3, supportObjectGap: 0.4, layerHeight: 0.12, ironing: "all" };

  it("maps onto the slicer's keys and values", () => {
    const o = toBambuOverrides(full);
    expect(o).toMatchObject({ support_style: "tree_hybrid", support_top_z_distance: "0.15", support_interface_top_layers: "3", support_object_xy_distance: "0.4", layer_height: "0.12", ironing_type: "solid" });
    expect(o.initial_layer_print_height).toBeUndefined();
  });

  it("leaves what is missing to the preset", () => {
    const o = toBambuOverrides(DEFAULT_SETTINGS);
    for (const key of ["support_style", "support_top_z_distance", "support_interface_top_layers", "support_object_xy_distance", "layer_height", "ironing_type"]) expect(o[key]).toBeUndefined();
  });

  it("names every ironing mode as the slicer does", () => {
    const names = (["off", "top", "topmost", "all"] as const).map((ironing) => toBambuOverrides({ ...DEFAULT_SETTINGS, ironing }).ironing_type);
    expect(names).toEqual(["no ironing", "top", "topmost", "solid"]);
  });

  it("reads them back from a preset", () => {
    const s = settingsFromPreset({ support_style: ["snug"], support_top_z_distance: "0.2", support_interface_top_layers: "2", support_object_xy_distance: "0.35", layer_height: "0.2", ironing_type: "topmost" });
    expect(s).toMatchObject({ supportStyle: "snug", supportTopGap: 0.2, supportInterfaceLayers: 2, supportObjectGap: 0.35, layerHeight: 0.2, ironing: "topmost" });
    expect(settingsFromPreset({ ironing_type: "no ironing" }).ironing).toBe("off");
    expect(settingsFromPreset({ support_style: "bogus" }).supportStyle).toBeUndefined();
  });
});
