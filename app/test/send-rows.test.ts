import { describe, expect, it } from "vitest";

import { bestRow, defaultSource, filamentLines, groupHeader, hotendOptions, hotendsOf, linkedSlots, movesSide, rowWarning, rowWords, sendGroups, sendInputFor, sendOptionsFor, slicedNozzle, sourceBlock, sourcesFor, startHotend } from "@client/pages/plate/send-rows";
import type { PlateFilament } from "@shared/api";
import { nozzleChoices } from "@shared/nozzles";
import { nozzleMismatch, readingsOf } from "@client/pages/printers/nozzle-words";
import type { AmsTray, PrinterState } from "@shared/printer-state";

const tray = (index: number, extruder: number, type: string | null, colour: string | null, unit = Math.floor(index / 4)): AmsTray => ({ index, unit, slot: index % 4, extruder, type, colour, infoIdx: null, remain: 80, name: type ? "Basic" : null });
const live = (over: Partial<PrinterState>): PrinterState => ({ connection: "online", error: null, lastReportAt: 1, gcodeState: "IDLE", percent: null, remainingMinutes: null, layer: null, totalLayers: null, subtask: null, printError: null, nozzleTemp: null, bedTemp: null, trays: [], trayNow: null, commandsAllowed: true, ...over });
const h2 = { look: { base: "bambu-h2", extruders: 2, ams: true, spools: 0 }, link: "bambu", name: "H2C", nozzle: "0.4" } as const;
const p2s = { look: { base: "bambu-p2", extruders: 1, ams: true, spools: 0 }, link: "bambu", name: "P2S", nozzle: "0.4" } as const;
const u1 = { look: { base: "snapmaker", extruders: 1, ams: false, spools: 4 }, link: "moonraker", name: "U1", nozzle: "0.4" } as const;
const core = { look: { base: "prusa", extruders: 1, ams: false, spools: 1 }, link: "prusalink", name: "Core One", nozzle: "0.4" } as const;
const head = (index: number, type: string | null, colour: string | null, nozzle = 0.4, active = false) => ({ index, temp: 20 + index, target: 0, active, filament: type ? { type, colour, name: "Generic" } : null, loaded: Boolean(type), nozzle });

const h2State = live({
  nozzles: [{ id: 0, temp: 30, target: 0, diameter: 0.4 }, { id: 1, temp: 31, target: 0, diameter: 0.4 }],
  trays: [tray(0, 0, "PLA", "#FF0000"), tray(1, 0, null, null), tray(4, 1, "PLA", "#00FF00"), tray(255, 0, "PETG", "#0000FF", -1)],
});
const pla = (extruder: number | null | undefined) => ({ filament: "PLA", extruder });
const checks = { bedLevelling: true, flowCali: false, timelapse: false };

describe("the send dialog's rows", () => {
  it("groups an H2C's spools by nozzle, with the size in the header", () => {
    const g = sendGroups(h2, h2State, pla(0));
    expect(g.map((x) => x.header)).toEqual(["Right nozzle · 0.4 mm", "Left nozzle · 0.4 mm"]);
    expect(g[0]!.rows.map((r) => r.reason)).toEqual([null, "Empty.", "Holds PETG. This plate is PLA."]);
  });
  it("lets a spool on the other nozzle be picked: the plate is sliced again for it", () => {
    const left = sendGroups(h2, h2State, pla(0))[1]!.rows[0]!;
    expect(left).toMatchObject({ reason: null, reslice: true, note: "It will be sliced again for the left nozzle first." });
    expect(sendOptionsFor(left, checks, 0, true)).toEqual({ amsTray: 4, extruder: 1, ...checks });
    const right = sendGroups(h2, h2State, pla(0))[0]!.rows[0]!;
    expect(right.reslice).toBe(false);
    expect(sendOptionsFor(right, checks, 0, true)).toEqual({ amsTray: 0, extruder: 0, ...checks });
  });
  it("slices an H2 plate left to the slicer again for the nozzle its spool feeds", () => {
    expect(sendGroups(h2, h2State, pla(null)).flatMap((g) => g.rows).filter((r) => !r.reason).every((r) => r.reslice)).toBe(true);
  });
  it("never slices again a plate not saved yet: it is sliced with the chosen nozzle anyway", () => {
    const rows = sendGroups(h2, h2State, pla(undefined)).flatMap((g) => g.rows);
    expect(rows.some((r) => r.reslice)).toBe(false);
    expect(sendOptionsFor(rows[3]!, checks, undefined, true).extruder).toBe(1);
  });
  it("takes any PLA for a PLA plate", () => {
    const s = live({ trays: [tray(0, 0, "PLA-CF", "#111111"), tray(1, 0, "ABS", "#111111")] });
    expect(sendGroups(p2s, s, { filament: "PLA", extruder: null })[0]!.rows.map((r) => r.reason)).toEqual([null, "Holds ABS. This plate is PLA."]);
  });
  it("greys a nozzle of another size", () => {
    const wrong = live({ ...h2State, nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.4 }, { id: 1, temp: 1, target: 0, diameter: 0.6 }] });
    const left = sendGroups(h2, wrong, pla(0))[1]!;
    expect(left.header).toBe("Left nozzle · 0.6 mm");
    expect(left.rows[0]).toMatchObject({ reason: "0.6 mm nozzle; this plate is for 0.4 mm.", reslice: false });
  });
  it("has no header on a one-nozzle printer, and never slices again there", () => {
    const g = sendGroups(p2s, live({ trays: [tray(0, 0, "PLA", "#fff")] }), pla(null));
    expect(g[0]!.header).toBeNull();
    expect(g[0]!.rows[0]!.reslice).toBe(false);
    expect(sendOptionsFor(g[0]!.rows[0]!, checks, null, false)).toEqual({ amsTray: 0, extruder: null, ...checks });
  });
  it("lists nothing for a printer that knows nothing of its filament", () => {
    expect(sendGroups(core, live({}), pla(null))).toEqual([]);
  });
  it("lets the U1 print with any PLA toolhead, slicing again when it is not the plate's", () => {
    const s = live({ toolheads: [head(0, "PLA", "#F00"), head(1, null, null), head(2, "PLA", "#0F0"), head(3, "ABS", "#00F")] });
    expect(slicedNozzle(u1, null, 4)).toBe(0);
    const rows = sendGroups(u1, s, pla(2)).flatMap((g) => g.rows);
    expect(rows.map((r) => r.reason)).toEqual([null, "No filament loaded.", null, "Holds ABS. This plate is PLA."]);
    expect(rows[0]).toMatchObject({ reslice: true, note: "It will be sliced again for T1 first." });
    expect(rows[2]!.reslice).toBe(false);
    expect(sendOptionsFor(rows[0]!, checks, 2, true)).toEqual({ amsTray: null, extruder: 0, ...checks });
    // A plate with no toolhead prints with T1: T1 needs no new slice, and keeps its null.
    const t1 = sendGroups(u1, s, pla(null)).flatMap((g) => g.rows)[0]!;
    expect(t1.reslice).toBe(false);
    expect(sendOptionsFor(t1, checks, null, true).extruder).toBeNull();
  });
  it("allows a toolhead the printer says nothing about, with a note", () => {
    const quiet = { ...head(1, null, null), loaded: null };
    const rows = sendGroups(u1, live({ toolheads: [head(0, "PLA", "#F00"), quiet] }), pla(1)).flatMap((g) => g.rows);
    expect(rows[1]).toMatchObject({ reason: null, unknown: true, note: "The printer doesn't say what's loaded here." });
    expect(rowWords(rows[1]!.source, true).title).toBe("Filament not reported");
  });
  it("starts on the nearest colour, a little in favour of the plate's own nozzle", () => {
    const g = sendGroups(h2, h2State, pla(1));
    expect(bestRow(g, "#00FF00")?.source.tray).toBe(4);
    expect(bestRow(g, "#FF0000")?.source.tray).toBe(0);
    const u = sendGroups(u1, live({ toolheads: [head(0, "PLA", "#FFFF00"), head(1, "PLA", "#FFF000")] }), pla(0));
    expect(bestRow(u, "#FFF000")?.nozzle).toBe(0);
    expect(bestRow(sendGroups(p2s, live({ trays: [tray(0, 0, "ABS", "#fff")] }), pla(null)), "#fff")).toBeNull();
  });
  it("words a row, and warns about a far colour", () => {
    const row = sendGroups(h2, h2State, pla(0))[0]!.rows[0]!;
    expect(rowWords(row.source)).toEqual({ title: "PLA Basic", detail: "AMS 1 · slot 1 · 80% left" });
    expect(rowWords({ ...row.source, name: "PLA Basic" }).title).toBe("PLA Basic");
    expect(rowWords({ ...row.source, loaded: false }).title).toBe("Empty slot");
    expect(rowWords({ ...row.source, tray: null, name: "Generic" }).title).toBe("PLA Generic");
    expect(groupHeader({ label: "T1", diameter: null })).toBe("T1");
    expect(rowWarning(row, "PLA", "#000000")).toBe("That tray's colour is quite different from the plate's.");
    expect(sendOptionsFor(null, checks, undefined, false)).toEqual({ amsTray: null, ...checks });
  });
});

describe("nozzle sizes on the printer page", () => {
  it("labels a toolchanger's temperatures T1 to T4, with sizes", () => {
    const s = live({ bedTemp: 50, nozzles: [0, 1, 2, 3].map((id) => ({ id, temp: 20, target: 0 })), toolheads: [head(0, "PLA", "#F00", 0.4, true), head(1, "PLA", "#F00"), head(2, null, null, 0.6), head(3, null, null)] });
    const r = readingsOf(s, "Snapmaker U1");
    expect(r.map((x) => x.label)).toEqual(["T1", "T2", "T3", "T4", "Bed"]);
    expect(r[0]).toMatchObject({ inUse: true, size: 0.4 });
    expect(r[2]!.size).toBe(0.6);
    expect(readingsOf(s, "Snapmaker U1", { nozzles: false }).map((x) => x.label)).toEqual(["Bed"]);
  });
  it("keeps Left and Right for an H2, with each size", () => {
    const r = readingsOf(live({ ...h2State, nozzles: [{ id: 0, temp: 30, target: 0, diameter: 0.4 }, { id: 1, temp: 31, target: 0, diameter: 0.6 }] }), "H2C");
    expect(r.map((x) => [x.label, x.size])).toEqual([["Left nozzle", 0.6], ["Right nozzle", 0.4]]);
  });
  it("says when the nozzle on is not the one it is set up for", () => {
    expect(nozzleMismatch(p2s, live({ nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.6 }] }))).toEqual({ diameter: 0.6, message: "The printer has a 0.6 mm nozzle on, but it is set up for 0.4 mm." });
    expect(nozzleMismatch(p2s, live({ nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.4 }] }))).toBeNull();
    expect(nozzleMismatch(p2s, live({}))).toBeNull();
    const one = live({ nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.4 }, { id: 1, temp: 1, target: 0, diameter: 0.6 }] });
    expect(nozzleMismatch(h2, one)?.message).toBe("The left nozzle is 0.6 mm, but the printer is set up for 0.4 mm.");
    const both = live({ nozzles: [{ id: 0, temp: 1, target: 0, diameter: 0.6 }, { id: 1, temp: 1, target: 0, diameter: 0.6 }] });
    expect(nozzleMismatch(h2, both)?.message).toBe("Both nozzles are 0.6 mm, but the printer is set up for 0.4 mm.");
    expect(nozzleMismatch(u1, live({ toolheads: [head(0, "PLA", "#F00"), head(1, "PLA", "#F00", 0.6)] }))?.message).toBe("T2 is 0.6 mm, but the printer is set up for 0.4 mm.");
  });
});

describe("sameFamily", () => {
  it("matches any PLA with any PLA, and nothing unknown", async () => {
    const { sameFamily } = await import("@shared/tray-match");
    expect(sameFamily("PLA-CF", "pla")).toBe(true);
    expect(sameFamily("PETG", "PLA")).toBe(false);
    expect(sameFamily(null, "PLA")).toBe(false);
  });
});

describe("the plate's filaments in the send dialog", () => {
  const fil = (over: Partial<PlateFilament>): PlateFilament => ({ material: "PLA", colourName: "Red", colourHex: "#FF0000", profile: "p", tray: null, extruder: null, ...over });

  it("prints from the trays picked on the plate, and says when one is empty or holds something else now", () => {
    const lines = filamentLines(h2, h2State, [fil({ tray: 0, extruder: 0 }), fil({ tray: 1, extruder: 0 }), fil({ tray: 255, extruder: 0, colourName: "Blue", colourHex: "#0000FF" })]);
    expect(lines.map((l) => [l.slot, l.tray, l.place, l.problem])).toEqual([
      [1, 0, "AMS 1 · slot 1", null],
      [2, 1, "AMS 1 · slot 2", "AMS 1 · slot 2 is empty now. Change it on the plate."],
      [3, 255, "External spool", "External spool holds PETG now; this is PLA. Change it on the plate."],
    ]);
  });

  it("warns, without stopping it, when the tray holds another colour now", () => {
    const [line] = filamentLines(h2, h2State, [fil({ tray: 4, extruder: 1 })]);
    expect(line).toMatchObject({ problem: null, feeds: 1, warning: "AMS 2 · slot 1 holds another colour now than the plate shows." });
  });

  it("prints a filament tied to no tray (an older plate) from the nearest loaded", () => {
    const [line] = filamentLines(h2, h2State, [fil({ colourHex: "#10F010" })]);
    expect(line).toMatchObject({ tray: 4, nearest: true, feeds: 1, problem: null });
    expect(filamentLines(h2, h2State, [fil({ material: "TPU" })])[0]!.problem).toBe("No TPU is loaded. Load some, then try again.");
    // Offline, nothing can be said.
    expect(filamentLines(h2, null, [fil({ tray: 1 })])[0]).toMatchObject({ tray: 1, problem: null });
  });

  it("checks a toolchanger's toolheads", () => {
    const state = live({ toolheads: [head(0, "PLA", "#FF0000"), head(1, null, null), head(2, "PETG", "#00FF00")] });
    expect(filamentLines(u1, state, [fil({ extruder: 0 }), fil({ extruder: 1 }), fil({ extruder: 2 })]).map((l) => [l.place, l.problem])).toEqual([
      ["T1", null],
      ["T2", "T2 has no filament loaded now. Change it on the plate."],
      ["T3", "T3 holds PETG now; this is PLA. Change it on the plate."],
    ]);
  });

  it("sends a one-filament plate as before: its tray and its own nozzle", () => {
    const lines = filamentLines(p2s, live({ trays: [tray(2, 0, "PLA", "#FF0000")] }), [fil({ tray: 2 })]);
    const filaments = [{ tray: 2, extruder: 0, hotend: null }];
    expect(sendInputFor(lines, checks, null)).toEqual({ amsTray: 2, ...checks, extruder: null, filaments });
    expect(sendInputFor(lines, checks, undefined)).toEqual({ amsTray: 2, ...checks, filaments });
  });

  it("sends every filament's tray on a plate of several", () => {
    const lines = filamentLines(h2, h2State, [fil({ tray: 0, extruder: 0 }), fil({ tray: 4, extruder: 1, hotend: 7 })]);
    expect(sendInputFor(lines, checks, 0)).toEqual({
      amsTray: 0,
      ...checks,
      extruder: 0,
      filaments: [
        { tray: 0, extruder: 0, hotend: null },
        { tray: 4, extruder: 1, hotend: 7 },
      ],
    });
  });
});

describe("the H2C's hotends", () => {
  const state = live({
    ...h2State,
    hotends: [
      { id: 16, diameter: 0.6, type: "HH01", mounted: null },
      { id: 1, diameter: 0.4, type: "HS", mounted: 1 },
      { id: 0, diameter: 0.4, type: "HS", mounted: 0 },
      { id: 17, diameter: 0.4, type: "HS", mounted: null },
    ],
  });
  const choices = nozzleChoices(h2, state);

  it("lists right, left, then the rack, with sizes and kinds", () => {
    expect(hotendsOf(state).map((h) => h.id)).toEqual([0, 1, 16, 17]);
    expect(hotendOptions(state, { size: "0.4" }, null, choices).map((o) => [o.label, o.side, o.blocked])).toEqual([
      ["Right · 0.4 mm HS", 0, null],
      ["Left · 0.4 mm HS", 1, null],
      ["Rack 1 · 0.6 mm HH01", 0, "0.6 mm nozzle; this plate is for 0.4 mm."],
      ["Rack 2 · 0.4 mm HS", 0, null],
    ]);
  });

  it("greys the other side from the spool, and nozzles out of reach", () => {
    const right = hotendOptions(state, { size: "0.4" }, 0, choices);
    expect(right.filter((o) => !o.blocked).map((o) => o.id)).toEqual([0, 17]);
    expect(right[1]!.blocked).toBe("Its spool feeds the right nozzle.");
    const left = hotendOptions(state, { size: "0.4" }, 1, choices);
    expect(left.filter((o) => !o.blocked).map((o) => o.id)).toEqual([1]);
    expect(left[3]!.blocked).toBe("Its spool feeds the left nozzle.");
    const leftOnly = hotendOptions(state, { size: "0.4", reach: [1] }, null, choices);
    expect(leftOnly[0]!.blocked).toMatch(/only the left nozzle reaches/);
  });

  it("starts on the hotend picked before, else the one on its spool's side", () => {
    const options = hotendOptions(state, { size: "0.4" }, 0, choices);
    expect(startHotend(options, { filament: { material: "PLA", colourName: "R", colourHex: "#000000", profile: "p", tray: 4, extruder: 0 }, feeds: 0 })).toBe(0);
    expect(startHotend(options, { filament: { material: "PLA", colourName: "R", colourHex: "#000000", profile: "p", tray: 4, extruder: 0, hotend: 17 }, feeds: 0 })).toBe(17);
  });

  it("knows the two nozzles without a hotend report, and says when a filament changes side", () => {
    expect(hotendsOf(h2State).map((h) => [h.id, h.mounted])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    const line = { filament: { material: "PLA", colourName: "R", colourHex: "#000000", profile: "p", tray: 0, extruder: 0 } };
    expect(movesSide(line, { side: 1 })).toBe(true);
    expect(movesSide(line, { side: 0 })).toBe(false);
    expect(movesSide({ filament: { ...line.filament, extruder: null } }, { side: 1 })).toBe(false);
  });

  it("sends each filament's side and hotend, slot 1's side as the plate's nozzle", () => {
    const lines = filamentLines(h2, state, [{ material: "PLA", colourName: "R", colourHex: "#FF0000", profile: "p", tray: 4, extruder: 1 }]);
    expect(sendInputFor(lines, checks, 0, [{ side: 1, hotend: 17 }])).toEqual({ amsTray: 4, ...checks, extruder: 1, filaments: [{ tray: 4, extruder: 1, hotend: 17 }] });
  });
});

describe("mapping boxes to what is loaded", () => {
  const fil = (over: Partial<PlateFilament>): PlateFilament => ({ material: "PLA", colourName: "Red", colourHex: "#FF0000", profile: "p", tray: null, extruder: null, ...over });
  const u1State = live({ toolheads: [head(0, "PLA", "#FF0000"), head(1, "PETG", "#00FF00"), head(2, "PLA", "#0000FF"), head(3, null, null)] });
  const p2sState = live({ trays: [tray(0, 0, "PLA", "#FF0000"), tray(1, 0, "PETG", "#00FF00"), tray(2, 0, null, null), tray(3, 0, "PLA", "#0000FF")] });
  const line = (slot: number, over: Partial<PlateFilament>) => ({ slot, filament: fil(over) });

  it("lists the loaded sources only, with the toolhead or tray and the nozzle it feeds", () => {
    expect(sourcesFor(u1, u1State).map((s) => [s.key, s.tray, s.toolhead, s.feeds, s.type])).toEqual([
      ["head-0", null, 0, 0, "PLA"],
      ["head-1", null, 1, 1, "PETG"],
      ["head-2", null, 2, 2, "PLA"],
    ]);
    expect(sourcesFor(p2s, p2sState).map((s) => [s.key, s.tray, s.toolhead, s.feeds, s.place])).toEqual([
      ["tray-0", 0, null, null, "AMS 1 · slot 1"],
      ["tray-1", 1, null, null, "AMS 1 · slot 2"],
      ["tray-3", 3, null, null, "AMS 1 · slot 4"],
    ]);
    expect(sourcesFor(h2, h2State).map((s) => [s.key, s.feeds])).toEqual([["tray-0", 0], ["tray-255", 0], ["tray-4", 1]]);
  });

  it("starts a box on its own tray, or the toolhead it feeds", () => {
    const sources = sourcesFor(u1, u1State);
    expect(defaultSource({ tray: null, feeds: 2 }, sources)?.key).toBe("head-2");
    expect(defaultSource({ tray: null, feeds: null }, sources)).toBeUndefined();
    expect(defaultSource({ tray: 3, feeds: 0 }, sourcesFor(p2s, p2sState))?.key).toBe("tray-3");
  });

  it("blocks another kind than the box, and two kinds on one nozzle among the picks", () => {
    const sources = sourcesFor(u1, u1State);
    const lines = [line(1, { material: "PLA" }), line(2, { material: "PETG" })];
    expect(sourceBlock(lines[0]!, sources[1]!, {}, lines, false)).toBe("Holds PETG; this colour is PLA.");
    expect(sourceBlock(lines[0]!, sources[0]!, {}, lines, false)).toBeNull();
    // On a P2S every tray is the one nozzle: PETG next to a chosen PLA box cannot be.
    const trays = sourcesFor(p2s, live({ trays: [tray(0, 0, "PLA", "#F00"), tray(1, 0, "PETG", "#0F0")] }));
    expect(sourceBlock(lines[1]!, trays[1]!, { 1: trays[0] }, lines, true)).toBe("PETG can't share the nozzle with PLA: one kind per nozzle.");
    expect(sourceBlock(lines[1]!, trays[1]!, {}, lines, true)).toBeNull();
    // On an H2C, PETG on the left next to PLA on the right is fine; on the same side it is not.
    const h2Sources = sourcesFor(h2, live({ trays: [tray(0, 0, "PLA", "#F00"), tray(4, 1, "PETG", "#0F0"), tray(1, 0, "PETG", "#00F")] }));
    expect(sourceBlock(lines[1]!, h2Sources.find((s) => s.tray === 4)!, { 1: h2Sources[0] }, lines, false)).toBeNull();
    expect(sourceBlock(lines[1]!, h2Sources.find((s) => s.tray === 1)!, { 1: h2Sources[0] }, lines, false)).toBe("PETG can't share the right nozzle with PLA: one kind per nozzle.");
  });

  it("groups boxes that share one source", () => {
    const sources = sourcesFor(p2s, p2sState);
    expect(linkedSlots({ 1: sources[0], 2: sources[2], 3: sources[0], 4: undefined, 5: sources[2] })).toEqual([[1, 3], [2, 5]]);
    expect(linkedSlots({ 1: sources[0], 2: sources[1] })).toEqual([]);
  });

  it("always sends one entry per filament: a U1's toolhead, a P2S's tray, an H2C's side and hotend", () => {
    const uLines = filamentLines(u1, u1State, [fil({ extruder: 0 }), fil({ material: "PETG", extruder: 1 })]);
    const uSources = sourcesFor(u1, u1State);
    expect(sendInputFor(uLines, checks, undefined, undefined, { 2: uSources[2] }).filaments).toEqual([
      { tray: null, extruder: 0, hotend: null },
      { tray: null, extruder: 2, hotend: null },
    ]);
    const pLines = filamentLines(p2s, p2sState, [fil({ tray: 0 }), fil({ tray: 3 })]);
    const pSources = sourcesFor(p2s, p2sState);
    const sent = sendInputFor(pLines, checks, undefined, undefined, { 2: pSources[0] });
    expect(sent.amsTray).toBe(0);
    expect(sent.filaments).toEqual([
      { tray: 0, extruder: 0, hotend: null },
      { tray: 0, extruder: 0, hotend: null },
    ]);
    const hLines = filamentLines(h2, h2State, [fil({ tray: 0, extruder: 0 }), fil({ tray: 4, extruder: 1 })]);
    expect(sendInputFor(hLines, checks, 0, [{ side: 0, hotend: 3 }, { side: 1, hotend: 9 }]).filaments).toEqual([
      { tray: 0, extruder: 0, hotend: 3 },
      { tray: 4, extruder: 1, hotend: 9 },
    ]);
  });
});
