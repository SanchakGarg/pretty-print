import { describe, expect, it } from "vitest";

import { nozzleDiametersOf, nozzlesOf, readingsOf, keepBothNozzles } from "@server/bambu/readings";
import { bestNozzle, filamentCapacity, multiFilament, nozzleChoices, sendProblem, sendTarget, sizeProblem } from "@shared/nozzles";
import { clashWords, kindClash } from "@shared/plate-filaments";
import { sameFamily } from "@shared/tray-match";
import type { AmsTray, PrinterState } from "@shared/printer-state";
import { extruderPlan } from "../../slicer/src/extruder.js";

const pack = (now: number, target: number) => target * 65536 + now;
const h2c = {
  device: {
    extruder: { state: 0x02, info: [{ id: 0, temp: pack(30, 0) }, { id: 1, temp: pack(31, 0) }] },
    nozzle: { info: [{ id: 0, diameter: 0.4, type: "HS01" }, { id: 1, diameter: "0.6", type: "HS01" }] },
  },
};

describe("nozzle sizes from the report", () => {
  it("reads the H2 list, one size per nozzle", () => {
    expect(nozzleDiametersOf(h2c)).toEqual(new Map([[0, 0.4], [1, 0.6]]));
    expect(nozzlesOf(h2c).map((n) => [n.id, n.diameter])).toEqual([[0, 0.4], [1, 0.6]]);
  });
  it("makes one nozzle for a single-nozzle printer from nozzle_diameter", () => {
    const one = { nozzle_diameter: "0.4", nozzle_temper: 25, nozzle_target_temper: 0 };
    expect(nozzlesOf(one)).toEqual([{ id: 0, temp: 25, target: 0, diameter: 0.4 }]);
    expect(readingsOf(one).nozzleTemp).toBe(25);
  });
  it("is null when the printer does not say, and ignores nonsense", () => {
    expect(nozzlesOf({ nozzle_temper: 25 })).toEqual([]);
    expect(nozzleDiametersOf({ nozzle_diameter: "abc" }).size).toBe(0);
    expect(nozzlesOf({ device: { extruder: { info: [{ id: 0, temp: pack(1, 0) }] } } })[0]!.diameter).toBeNull();
  });
  it("keeps both sizes when a partial report names one nozzle", () => {
    const merged = { device: { nozzle: { info: [{ id: 0, diameter: 0.4 }, { id: 1, diameter: 0.6 }] } } };
    const patch = { device: { nozzle: { info: [{ id: 1, wear: 2 }] } } };
    keepBothNozzles(merged, patch);
    expect((patch.device.nozzle.info as unknown[]).length).toBe(2);
  });
});

const tray = (index: number, extruder: number, type: string | null, colour: string | null, unit = Math.floor(index / 4)): AmsTray => ({ index, unit, slot: index % 4, extruder, type, colour, infoIdx: null, remain: 80, name: null });
const live = (over: Partial<PrinterState>): PrinterState => ({ connection: "online", error: null, lastReportAt: 1, gcodeState: "IDLE", percent: null, remainingMinutes: null, layer: null, totalLayers: null, subtask: null, printError: null, nozzleTemp: null, bedTemp: null, trays: [], trayNow: null, commandsAllowed: true, ...over });
const look2 = { base: "bambu-h2", extruders: 2, ams: true, spools: 0 } as const;
const h2 = { look: look2, link: "bambu", name: "H2C", nozzle: "0.4" } as const;
const u1 = { look: { base: "snapmaker", extruders: 1, ams: false, spools: 4 }, link: "moonraker", name: "U1", nozzle: "0.4" } as const;
const head = (index: number, type: string | null, colour: string | null, nozzle = 0.4, active = false) => ({ index, temp: 20, target: 0, active, filament: type ? { type, colour, name: null } : null, loaded: Boolean(type), nozzle });

describe("nozzleChoices", () => {
  const state = live({
    nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.4 }, { id: 1, temp: 1, target: 0, diameter: 0.6 }],
    activeNozzle: 0,
    trays: [tray(0, 0, "PLA", "#FF0000"), tray(4, 1, "PETG", "#00FF00"), tray(255, 0, null, null, -1), tray(254, 1, "PLA", "#0000FF", -1)],
  });
  it("groups an H2's trays under the nozzle they feed, right first", () => {
    const c = nozzleChoices(h2, state);
    expect(c.map((n) => [n.label, n.diameter, n.sources.length])).toEqual([["Right nozzle", 0.4, 2], ["Left nozzle", 0.6, 2]]);
    expect(c[0]!.active).toBe(true);
    expect(c[1]!.sources.map((s) => s.place)).toEqual(["AMS 2 · slot 1", "Left external spool"]);
  });
  it("gives a single-nozzle printer one nozzle with every tray", () => {
    const c = nozzleChoices({ ...h2, look: { ...look2, extruders: 1 } }, live({ trays: [tray(0, 0, "PLA", "#fff"), tray(1, 0, "PLA", "#000")], nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.4 }] }));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ label: "Nozzle", diameter: 0.4 });
    expect(c[0]!.sources).toHaveLength(2);
  });
  it("lists a U1's toolheads as T1 to T4, even offline", () => {
    expect(nozzleChoices(u1, null).map((n) => n.label)).toEqual(["T1", "T2", "T3", "T4"]);
    const c = nozzleChoices(u1, live({ toolheads: [head(0, "PLA", "#F00"), head(1, null, null), head(2, "PLA", "#0F0", 0.6, true), head(3, "ABS", "#00F")] }));
    expect(c[2]).toMatchObject({ label: "T3", diameter: 0.6, active: true });
    expect(c[1]!.sources[0]!.loaded).toBe(false);
    expect(c[0]!.sources[0]).toMatchObject({ type: "PLA", tray: null });
  });
  it("picks the nozzle whose filament fits best, skipping wrong sizes", () => {
    const c = nozzleChoices(h2, state);
    expect(bestNozzle(c, "PETG", "#00FF00", "0.4")).toBe(0 /* left is 0.6: skipped; nothing fits on the right, so the active one */);
    expect(bestNozzle(c, "PLA", "#FF0000", "0.6")).toBe(1);
    expect(sizeProblem(c[1]!, "0.4")).toBe("0.6 mm nozzle; this plate is for 0.4 mm.");
    expect(sizeProblem(c[0]!, "0.4")).toBeNull();
  });
});

describe("sendProblem", () => {
  const trays = [tray(0, 0, "PLA", "#F00"), tray(4, 1, "PLA", "#0F0")];
  const base = live({ trays, nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.4 }, { id: 1, temp: 1, target: 0, diameter: 0.4 }] });
  it("refuses a spool that feeds the other nozzle", () => {
    expect(sendProblem(h2, { extruder: 0 }, 4, base)).toBe("That spool feeds the left nozzle, but this plate was sliced for the right nozzle.");
    expect(sendProblem(h2, { extruder: 1 }, 4, base)).toBeNull();
    expect(sendProblem(h2, { extruder: null }, 4, base)).toBeNull();
  });
  it("refuses when the nozzle's size differs from what the plate was sliced for", () => {
    const wrong = live({ ...base, nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.6 }, { id: 1, temp: 1, target: 0, diameter: 0.4 }] });
    expect(sendProblem(h2, { extruder: 0 }, 0, wrong)).toBe("The right nozzle is 0.6 mm; this plate was sliced for 0.4 mm.");
    expect(sendProblem(h2, { extruder: 1 }, 4, wrong)).toBeNull();
  });
  it("never blocks on an unknown size", () => {
    expect(sendProblem(h2, { extruder: 0 }, 0, live({ trays }))).toBeNull();
  });
  it("refuses an empty toolhead on the U1", () => {
    const s = live({ toolheads: [head(0, "PLA", "#F00"), head(1, null, null)] });
    expect(sendProblem(u1, { extruder: 1 }, null, s)).toBe("T2 has no filament loaded.");
    expect(sendProblem(u1, { extruder: 0 }, null, s)).toBeNull();
    expect(sendProblem(u1, { extruder: 0 }, null, live({ toolheads: [head(0, "PLA", "#F00", 0.6)] }))).toBe("The U1 has a 0.6 mm nozzle on; this plate was sliced for 0.4 mm.");
  });
});

describe("the slicer's extruder plan", () => {
  const orca = { nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"] };
  const bambu2 = { nozzle_diameter: ["0.4", "0.4"] };
  it("pads Orca filaments so slot N+1 exists and every object takes it", () => {
    expect(extruderPlan({ extruder: 2, filaments: ["PLA"], machineConfig: orca, engine: "orca" })).toMatchObject({ filaments: ["PLA", "PLA", "PLA"], slot: 3 });
    expect(extruderPlan({ extruder: 0, filaments: ["PLA"], machineConfig: orca, engine: "orca" })).toMatchObject({ filaments: ["PLA"], slot: 1 });
  });
  it("sets Bambu Studio's manual map: 1 is the left (MQTT 1), 2 the right (MQTT 0)", () => {
    expect(extruderPlan({ extruder: 0, filaments: ["PLA"], machineConfig: bambu2, engine: "bambu" }).plate).toEqual({ filament_map_mode: "Manual", filament_maps: "2" });
    expect(extruderPlan({ extruder: 1, filaments: ["PLA"], machineConfig: bambu2, engine: "bambu" }).plate).toEqual({ filament_map_mode: "Manual", filament_maps: "1" });
  });
  it("ignores it on one-nozzle machines and when none is chosen", () => {
    expect(extruderPlan({ extruder: 1, filaments: ["PLA"], machineConfig: { nozzle_diameter: ["0.4"] }, engine: "bambu" })).toMatchObject({ slot: 1, plate: null });
    expect(extruderPlan({ extruder: null, filaments: ["PLA"], machineConfig: orca, engine: "orca" })).toMatchObject({ slot: 1, filaments: ["PLA"] });
    expect(() => extruderPlan({ extruder: 5, filaments: ["PLA"], machineConfig: orca, engine: "orca" })).toThrow();
  });
});

describe("material family on send", () => {
  const trays = [tray(0, 0, "PETG", "#F00"), tray(4, 1, "PLA-CF", "#0F0"), tray(5, 1, null, null)];
  const base = live({ trays, nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.4 }, { id: 1, temp: 1, target: 0, diameter: 0.4 }] });
  it("refuses a spool of another family, accepts the same family, ignores unknown", () => {
    expect(sendProblem(h2, { extruder: 0, material: "PLA" }, 0, base)).toBe("That spool holds PETG. This plate is PLA.");
    expect(sendProblem(h2, { extruder: 1, material: "PLA" }, 4, base)).toBeNull();
    expect(sendProblem(h2, { extruder: 1, material: "PLA" }, 5, base)).toBeNull();
    expect(sendProblem(h2, { extruder: 0 }, 0, base)).toBeNull();
  });
  it("checks the chosen toolhead on the U1", () => {
    const s = live({ toolheads: [head(0, "PLA", "#F00"), head(1, "PETG", "#0F0")] });
    expect(sendProblem(u1, { extruder: 1, material: "PLA" }, null, s)).toBe("T2 holds PETG. This plate is PLA.");
    expect(sendProblem(u1, { extruder: 0, material: "PLA" }, null, s)).toBeNull();
  });
  it("sameFamily", () => {
    expect(sameFamily("pla-s", "PLA")).toBe(true);
    expect(sameFamily("PETG", "PLA")).toBe(false);
    expect(sameFamily(null, "PLA")).toBe(false);
  });
});

describe("sendTarget", () => {
  const trays = [tray(0, 0, "PLA", "#F00"), tray(4, 1, "PLA", "#0F0")];
  const base = live({ trays });
  const o = (amsTray: number | null, extruder?: number | null) => ({ amsTray, bedLevelling: true, flowCali: true, timelapse: false, extruder });
  it("does nothing without a choice", () => {
    expect(sendTarget(h2, { extruder: 0 }, o(4), base)).toEqual({ extruder: 0, reslice: false });
  });
  it("re-slices when the chosen nozzle differs, following the tray on a Bambu", () => {
    expect(sendTarget(h2, { extruder: 0 }, o(4, 0), base)).toEqual({ extruder: 1, reslice: true });
    expect(sendTarget(h2, { extruder: 1 }, o(4, 1), base)).toEqual({ extruder: 1, reslice: false });
    expect(sendTarget(h2, { extruder: 0 }, o(null, 1), base)).toEqual({ extruder: 1, reslice: true });
  });
  it("uses the chosen toolhead on the U1", () => {
    const s = live({ toolheads: [head(0, "PLA", "#F00"), head(2, "PLA", "#F00")] });
    expect(sendTarget(u1, { extruder: 0 }, o(null, 2), s)).toEqual({ extruder: 2, reslice: true });
  });
});

describe("what a printer can hold at once", () => {
  const p2s = { look: { base: "bambu-p2", extruders: 1, ams: true, spools: 0 }, link: "bambu" } as const;
  const noAms = { look: { base: "bambu-p2", extruders: 1, ams: false, spools: 0 }, link: "bambu" } as const;
  const core = { look: { base: "prusa", extruders: 1, ams: false, spools: 1 }, link: "prusalink" } as const;
  // The pretend H2C: four AMS slots (one empty) and the left spool, as it reports.
  const h2cState = live({ trays: [tray(0, 0, "PLA", "#F00"), tray(1, 0, null, null), tray(2, 0, "PLA", "#0F0"), tray(3, 0, "PETG", "#00F"), tray(254, 1, "PLA", "#FF0", -1), tray(255, 0, null, null, -1)] });
  const p2sState = live({ trays: [0, 1, 2, 3].map((i) => tray(i, 0, i === 0 ? "PLA" : null, i === 0 ? "#F00" : null)) });

  it("multiFilament: several nozzles, or a Bambu with an AMS (live, else as known)", () => {
    expect(multiFilament(h2, null)).toBe(true);
    expect(multiFilament(u1, null)).toBe(true);
    expect(multiFilament(p2s, null)).toBe(true);
    expect(multiFilament(p2s, p2sState)).toBe(true);
    expect(multiFilament(noAms, null)).toBe(false);
    expect(multiFilament(noAms, live({ trays: [tray(254, 0, "PLA", "#F00", -1)] }))).toBe(false);
    expect(multiFilament(p2s, live({ trays: [tray(254, 0, "PLA", "#F00", -1)] }))).toBe(false);
    expect(multiFilament(core, null)).toBe(false);
  });

  it("filamentCapacity: AMS slots with the empty ones, outside spools that hold something, toolheads", () => {
    expect(filamentCapacity(h2, h2cState)).toBe(5);
    expect(filamentCapacity(p2s, p2sState)).toBe(4);
    expect(filamentCapacity(u1, live({ toolheads: [head(0, "PLA", "#F00"), head(1, null, null)] }))).toBe(2);
    expect(filamentCapacity(u1, null)).toBe(4);
    expect(filamentCapacity(p2s, null)).toBe(4);
    expect(filamentCapacity(noAms, null)).toBe(1);
    expect(filamentCapacity(core, null)).toBe(1);
    // An AMS HT is one tray.
    expect(filamentCapacity(p2s, live({ trays: [tray(128, 0, "PLA", "#F00", 128)] }))).toBe(1);
  });

  it("kindClash: one kind per nozzle, every filament on nozzle 0 with one nozzle, empty boxes ignored", () => {
    const pla = { material: "PLA" };
    const petg = { material: "PETG-CF" };
    expect(kindClash([pla, petg], [0, 1], false)).toBeNull();
    expect(kindClash([pla, petg], [1, 1], false)).toEqual({ extruder: 1, materials: ["PLA", "PETG"] });
    expect(kindClash([pla, petg], [null, null], true)).toEqual({ extruder: 0, materials: ["PLA", "PETG"] });
    expect(kindClash([pla, { material: "" }], [0, 0], false)).toBeNull();
    expect(clashWords({ materials: ["PLA", "PETG"] }, "the left nozzle")).toBe("PETG can't share the left nozzle with PLA: one kind per nozzle.");
  });
});
