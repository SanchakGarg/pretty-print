import { describe, expect, it } from "vitest";

import { byMaterial, fileAddsNothing, firstName } from "@client/pages/history/words";
import { readHistoryParams, writeHistoryParams } from "@client/pages/history/params";

describe("history table words", () => {
  it("takes the first name", () => {
    expect(firstName("Aarav Mehta")).toBe("Aarav");
    expect(firstName("  Mira ")).toBe("Mira");
  });

  it("hides a file that is only the name with an ending", () => {
    expect(fileAddsNothing("Gear", "gear.gcode.3mf")).toBe(true);
    expect(fileAddsNothing("Gear", null)).toBe(true);
    expect(fileAddsNothing("Gear", "gear_v2_final.gcode.3mf")).toBe(false);
  });

  it("groups filaments by material, each colour once", () => {
    const groups = byMaterial([
      { type: "PLA", colourHex: "#ff0000" },
      { type: "PETG", colourHex: "#000000" },
      { type: "PLA", colourHex: "#ff0000" },
      { type: "PLA", colourHex: "#ffffff" },
      { type: null, colourHex: null },
    ]);
    expect(groups).toEqual([
      { type: "PLA", colours: ["#ff0000", "#ffffff"] },
      { type: "PETG", colours: ["#000000"] },
    ]);
  });
});

describe("wrapped in the history address", () => {
  it("reads and writes this year and an older one", () => {
    expect(readHistoryParams(new URLSearchParams("wrapped=1")).wrapped).toBe("now");
    expect(readHistoryParams(new URLSearchParams("wrapped=2025")).wrapped).toBe(2025);
    expect(readHistoryParams(new URLSearchParams("")).wrapped).toBeNull();
    const p = readHistoryParams(new URLSearchParams("wrapped=2025&page=3"));
    expect(writeHistoryParams(p).toString()).toBe("page=3&wrapped=2025");
  });
});
