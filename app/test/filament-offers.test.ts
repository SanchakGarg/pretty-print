/** What a new print can be made in follows the printers' filament profiles. */
import { afterEach, describe, expect, it } from "vitest";

import { filamentsFrom } from "@shared/filament-offers";
import { FILAMENTS, STOCK_FILAMENTS, choosableColour, choosableFilament, colourOf, filamentById, isFilamentId, setFilaments } from "@shared/filaments";

const offer = (filamentType: string | null, ...colours: Array<string | [string, string]>) => ({
  filamentType,
  colours: colours.map((c) => (Array.isArray(c) ? { colourId: c[0], name: c[1], stops: null } : { colourId: c, name: null, stops: null })),
});

afterEach(() => setFilaments([]));

describe("filaments from profiles", () => {
  it("offers each material once, stock ones first, with every colour its profiles have", () => {
    const list = filamentsFrom([offer("asa", "red"), offer("PLA", "white", "black"), offer("PLA", "black", ["#1A2B3C", "Sky"]), offer("ABS", "grey")]);
    expect(list.map((f) => f.id)).toEqual(["PLA", "ABS", "ASA"]);
    expect(list[0]!.colours.map((c) => [c.id, c.name, c.hex])).toEqual([
      ["black", "Black", "#2b2b2b"],
      ["white", "White", "#f7f5ee"],
      ["#1A2B3C", "Sky", "#1A2B3C"],
    ]);
    expect(list[2]).toMatchObject({ label: "ASA", hint: "", weighWith: STOCK_FILAMENTS[0]!.weighWith });
  });
  it("keeps a custom colour's own name and gradient, so another printer can add the same one", () => {
    const [pla] = filamentsFrom([{ filamentType: "PLA", colours: [{ colourId: "#FF0000", name: null, stops: ["#FF0000", "#0000FF"] }, { colourId: "#1A2B3C", name: "Sky", stops: null }] }]);
    expect(pla!.colours.map((c) => [c.id, c.given, c.stops])).toEqual([
      ["#FF0000", null, ["#FF0000", "#0000FF"]],
      ["#1A2B3C", "Sky", null],
    ]);
  });
  it("leaves out profiles with no colour or no type", () => {
    expect(filamentsFrom([offer("PETG"), offer(null, "red")])).toEqual([]);
  });
});

describe("the live list", () => {
  it("is stock until profiles fill it, and stock again when they offer nothing", () => {
    expect(FILAMENTS.map((f) => f.id)).toEqual(STOCK_FILAMENTS.map((f) => f.id));
    setFilaments(filamentsFrom([offer("PETG", "green")]));
    expect(FILAMENTS.map((f) => f.id)).toEqual(["PETG"]);
    setFilaments([]);
    expect(FILAMENTS.map((f) => f.id)).toEqual(STOCK_FILAMENTS.map((f) => f.id));
  });
  it("lets new prints pick only what is on offer, while old prints still read", () => {
    setFilaments(filamentsFrom([offer("PETG", "green")]));
    expect(choosableFilament("PETG")?.id).toBe("PETG");
    expect(choosableFilament("TPU")).toBeNull();
    expect(choosableColour("PETG", "Green")?.id).toBe("green");
    expect(choosableColour("PETG", "Red")).toBeNull();
    expect(filamentById("TPU")?.id).toBe("TPU");
    expect(isFilamentId("TPU")).toBe(true);
    expect(colourOf("PETG", "Red")?.hex).toBe("#e5383b");
  });
});
