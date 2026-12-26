/** Finding plates on the Plates page: tabs, search and menus, over the loaded list. */
import { describe, expect, it } from "vitest";

import { ACTIVE, choicesFrom, inShow, isFiltered, plateMatches, summary, type PlateFilters } from "@client/pages/plates/filter";
import type { PlateItemView, PlateView } from "@shared/api";
import type { PlateStatus } from "@shared/status";

const item = (o: Partial<PlateItemView> = {}): PlateItemView => ({
  partId: "p1",
  partCode: "J-7K3QX-1",
  jobCode: "J-7K3QX",
  jobTitle: "Gearbox",
  modelName: "gear.stl",
  owner: { id: "u1", code: "U-AAAA", name: "Ada Lovelace", avatar: "u1" },
  copies: 2,
  extras: 0,
  quantity: 2,
  colourHex: "#000000",
  pictureUrl: null,
  ...o,
});

const plate = (o: Partial<PlateView> & { status?: PlateStatus } = {}): PlateView =>
  ({
    id: o.code ?? "P-4HD2Q",
    code: "P-4HD2Q",
    name: "Untitled",
    status: "ready",
    printer: { id: "pr1", code: "M-7K3Q", name: "Big Bambu", bed: BED, connected: true, accent: "orange", look: LOOK, maintenance: false },
    filament: "PLA",
    colourName: "Black",
    colourHex: "#000000",
    items: [item()],
    ...o,
  }) as PlateView;

const none: PlateFilters = { q: "", material: null, colour: null, printer: null };

describe("plate search", () => {
  const p = plate({ name: "Friday gears", items: [item(), item({ partCode: "J-9ZZZZ-2", jobTitle: "Vase", owner: { id: "u2", code: "U-BBBB", name: "Grace Hopper", avatar: "u2" } })] });
  it("finds a plate by its name or code", () => {
    expect(plateMatches(p, { ...none, q: "friday" })).toBe(true);
    expect(plateMatches(p, { ...none, q: "p-4hd2q" })).toBe(true);
    expect(plateMatches(p, { ...none, q: "P-4HD2" })).toBe(true);
  });
  it("finds a plate by a part code, print title or owner on it", () => {
    expect(plateMatches(p, { ...none, q: "J-9ZZZZ-2" })).toBe(true);
    expect(plateMatches(p, { ...none, q: "j-7k3qx" })).toBe(true);
    expect(plateMatches(p, { ...none, q: "vase" })).toBe(true);
    expect(plateMatches(p, { ...none, q: "grace" })).toBe(true);
    expect(plateMatches(p, { ...none, q: "nothing like it" })).toBe(false);
  });
  it("reads codes as people type them", () => {
    expect(plateMatches(plate({ code: "P-40D10" }), { ...none, q: "p-4odlo" })).toBe(true);
  });
});

const BED = { name: "P", width: 256, depth: 256, height: 256, excludeAreas: [], keepClearAreas: [] };
const LOOK = { base: "bambu-p2", extruders: 1, ams: true, spools: 0 } as const;

describe("plate menus", () => {
  const plates = [
    plate({ code: "P-AAAAA", filament: "PLA", colourName: "Black", printer: { id: "1", code: "M-AAAA", name: "Zed", bed: BED, connected: true, accent: "orange", look: LOOK, maintenance: false } }),
    plate({ code: "P-BBBBB", filament: "PETG", colourName: "White", colourHex: "#ffffff", printer: { id: "2", code: "M-BBBB", name: "Alf", bed: BED, connected: false, accent: "yellow", look: LOOK, maintenance: false } }),
    plate({ code: "P-CCCCC", filament: "PLA", colourName: "White", colourHex: "#ffffff", printer: { id: "2", code: "M-BBBB", name: "Alf", bed: BED, connected: false, accent: "yellow", look: LOOK, maintenance: false } }),
  ];
  it("narrow by material, colour and printer", () => {
    const codes = (f: Partial<PlateFilters>) => plates.filter((p) => plateMatches(p, { ...none, ...f })).map((p) => p.code);
    expect(codes({ material: "PLA" })).toEqual(["P-AAAAA", "P-CCCCC"]);
    expect(codes({ colour: "white" })).toEqual(["P-BBBBB", "P-CCCCC"]);
    expect(codes({ printer: "M-BBBB", material: "PLA" })).toEqual(["P-CCCCC"]);
    expect(isFiltered(none)).toBe(false);
    expect(isFiltered({ ...none, printer: "M-BBBB" })).toBe(true);
    expect(isFiltered({ ...none, q: "  " })).toBe(false);
  });
  it("offer only what the plates have, colours in the chosen material", () => {
    const all = choicesFrom(plates, { material: null, colour: null, printer: null });
    expect(all.materials.map((m) => m.value)).toEqual(["PETG", "PLA"]);
    expect(all.colours.map((c) => c.value)).toEqual(["Black", "White"]);
    expect(all.printers).toEqual([
      { value: "M-BBBB", label: "Alf" },
      { value: "M-AAAA", label: "Zed" },
    ]);
    expect(choicesFrom(plates, { material: "PETG", colour: null, printer: null }).colours.map((c) => c.value)).toEqual(["White"]);
  });
  it("keep what is chosen in its menu, even when no plate has it", () => {
    const kept = choicesFrom(plates, { material: "TPU", colour: "Red", printer: "M-GONE" });
    expect(kept.materials.map((m) => m.value)).toContain("TPU");
    expect(kept.colours.map((c) => c.value)).toEqual(["Red"]);
    expect(kept.printers.map((p) => p.value)).toContain("M-GONE");
  });
});

describe("plate tabs", () => {
  it("count plates not sliced yet as on the go, last", () => {
    expect(ACTIVE).toEqual(["printing", "sending", "ready", "slicing", "draft"]);
    expect(inShow("active", "draft")).toBe(true);
    expect(inShow("active", "printed")).toBe(false);
    expect(inShow("all", "cancelled")).toBe(false);
  });
  it("sum up what is on the go", () => {
    const list = [plate({ status: "printing" }), plate({ status: "draft" }), plate({ status: "draft" }), plate({ status: "failed" })];
    expect(summary(list)).toBe("1 printing, 2 not sliced. 1 failed.");
    expect(summary([])).toBe("Nothing on the go right now.");
  });
});
