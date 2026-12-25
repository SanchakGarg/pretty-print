/**
 * Plates of several colours on the server: which printers may have them, what is kept of the paint, how a
 * slice asks for every filament, and the ams_mapping a send builds. No database.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { mapping } from "@server/bambu/send";
import { resolveSlice, type SliceProfile } from "@server/profile-resolve";
import type { NewPlateInput, PlateFilament } from "@shared/api";

let plates: typeof import("@server/plates");
let sending: typeof import("@server/send-plate");

beforeAll(async () => {
  // The database client reads this on import; nothing here connects.
  process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";
  plates = await import("@server/plates");
  sending = await import("@server/send-plate");
});

const printer = (brand: string, model: string, link = "bambu") => ({ id: `fake-${model}`, brand, model, link, look: null, name: model }) as never;
const H2C = () => printer("Bambu Lab", "H2C");
const P2S = () => printer("Bambu Lab", "P2S");
const A1 = () => printer("Bambu Lab", "A1 mini");

const fil = (colourName: string, over: Partial<PlateFilament> = {}): PlateFilament => ({ material: "PLA", colourName, colourHex: "#000000", profile: "Bambu PLA Basic", tray: null, extruder: null, ...over });
const own = { filament: "PLA", colourName: "Black", filamentPreset: "Bambu PLA Basic" } as const;
const part = (colour?: { base: number; slots: Record<string, number[]> }): NewPlateInput["parts"][number] => ({ partId: "p", paint: { enforce: [1], block: [], ...(colour ? { colour } : {}) }, matrices: [[]] });

describe("checkFilaments", () => {
  it("is nothing without a list", () => {
    expect(plates.checkFilaments(H2C(), own)).toBeNull();
  });
  it("keeps several colours for a printer with two nozzles, with their real hex", () => {
    const list = plates.checkFilaments(H2C(), { ...own, filaments: [fil("Black"), fil("Red")] })!;
    expect(list).toHaveLength(2);
    expect(list[1]!.colourHex).not.toBe("#000000");
  });
  it("keeps several colours of one kind on one nozzle with an AMS", () => {
    expect(plates.checkFilaments(P2S(), { ...own, filaments: [fil("Black"), fil("Red")] })).toHaveLength(2);
  });
  it("turns two kinds away on one nozzle, whichever trays they are in", () => {
    expect(() => plates.checkFilaments(P2S(), { ...own, filaments: [fil("Black", { tray: 0 }), fil("Black", { material: "PETG", tray: 1 })] })).toThrow(/one nozzle/);
  });
  it("turns several colours away on one nozzle with no AMS", () => {
    expect(() => plates.checkFilaments(A1(), { ...own, filaments: [fil("Black"), fil("Red")] })).toThrow(/several nozzles/);
  });
  it("wants the first colour to be the plate's own", () => {
    expect(() => plates.checkFilaments(H2C(), { ...own, filaments: [fil("Red"), fil("Black")] })).toThrow(/first colour/);
  });
});

describe("checkPaint", () => {
  it("keeps painted colour on a printer with two nozzles and drops slots past the colours", () => {
    const [kept] = plates.checkPaint(H2C(), [part({ base: 1, slots: { "2": [4, 5], "9": [6] } })], 2);
    expect(kept!.paint.colour).toEqual({ base: 1, slots: { 2: [4, 5] } });
    expect(kept!.paint.enforce).toEqual([1]);
  });
  it("keeps painted colour on one nozzle with an AMS", () => {
    expect(plates.checkPaint(P2S(), [part({ base: 1, slots: { "2": [4] } })], 2)[0]!.paint.colour).toEqual({ base: 1, slots: { 2: [4] } });
  });
  it("refuses painted colour on one nozzle with no AMS", () => {
    expect(() => plates.checkPaint(A1(), [part({ base: 1, slots: { "2": [4] } })], 2)).toThrow(/several nozzles/);
  });
  it("stores the plain part without a colour", () => {
    expect(plates.checkPaint(P2S(), [part({ base: 1, slots: {} })], 1)[0]!.paint).toEqual({ enforce: [1], block: [] });
  });
});

describe("filamentMapOf", () => {
  it("follows the chosen nozzle, else the nozzle that feeds the tray, else the right nozzle", () => {
    const pr = { id: "none", link: "bambu" } as never;
    expect(plates.filamentMapOf({ printer: pr }, [fil("A", { extruder: 1 }), fil("B", { tray: 3 }), fil("C")])).toEqual([1, 0, 0]);
  });
  it("is the toolhead of the same number on a toolchanger", () => {
    expect(plates.filamentMapOf({ printer: { id: "none", link: "moonraker" } as never }, [fil("A"), fil("B"), fil("C", { extruder: 0 })])).toEqual([0, 1, 0]);
  });
});

describe("chosenFilaments", () => {
  const plate = { filaments: [fil("Black", { tray: 0, extruder: 1 }), fil("Red", { tray: 1, extruder: 0 })] } as never;
  const send = { bedLevelling: true, flowCali: false, timelapse: false, amsTray: null };
  it("takes the plate's own when the send chooses nothing", () => {
    expect(sending.chosenFilaments(plate, send).map((f) => f.tray)).toEqual([0, 1]);
  });
  it("takes what the send chose, one per filament", () => {
    const picked = sending.chosenFilaments(plate, { ...send, filaments: [{ tray: 4, extruder: 0, hotend: 17 }, { tray: 1, extruder: 0 }] });
    expect(picked.map((f) => [f.tray, f.extruder, f.hotend])).toEqual([[4, 0, 17], [1, 0, null]]);
  });
  it("turns away a send for another number of colours", () => {
    expect(() => sending.chosenFilaments(plate, { ...send, filaments: [{ tray: 4, extruder: 0 }] })).toThrow(/colours on this plate/);
  });
});

describe("ams_mapping", () => {
  it("has one entry per filament, in slot order", () => {
    expect(mapping([1, 6])).toEqual({
      useAms: true,
      ams: [1, 6],
      ams2: [
        { ams_id: 0, slot_id: 1 },
        { ams_id: 1, slot_id: 2 },
      ],
    });
  });
  it("keeps the one-filament answers: an AMS tray, an HT unit, the outside spool", () => {
    expect(mapping([2]).ams2).toEqual([{ ams_id: 0, slot_id: 2 }]);
    expect(mapping([128])).toMatchObject({ useAms: true, ams: [128] });
    expect(mapping([null])).toEqual({ useAms: false, ams: [-1], ams2: [{ ams_id: 255, slot_id: 0 }] });
    expect(mapping([254]).ams2).toEqual([{ ams_id: 254, slot_id: 0 }]);
  });
  it("uses the outside spool for a filament with no tray beside ones that have one", () => {
    expect(mapping([null, 5])).toMatchObject({ useAms: true, ams: [-1, 5] });
  });
});

describe("resolveSlice with several filaments", () => {
  const profile = (name: string, base: string, key: string): SliceProfile => ({ name, base, overrides: { nozzle_temperature: [key] }, colours: [] });
  it("resolves every slot's profile and overrides, in order", () => {
    const r = resolveSlice({
      processName: "p",
      filamentName: "A",
      colourId: null,
      more: [{ filamentName: "B", colourId: null }],
      processes: [],
      filaments: [profile("A", "Base A", "200"), profile("B", "Base B", "250")],
      plateOverrides: {},
    });
    expect(r.filaments).toEqual(["Base A", "Base B"]);
    expect(r.filamentOverrides).toEqual([{ nozzle_temperature: ["200"] }, { nozzle_temperature: ["250"] }]);
  });
});
