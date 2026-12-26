import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { stepTo3mf } from "@server/models/step";
import { write3mf } from "@server/models/write-3mf";
import { writeStl } from "@server/models/write-stl";
import { findPieces } from "@shared/geometry/pieces";
import { parse3mf } from "@shared/geometry/threemf";
import { parseStl } from "@shared/geometry/stl";

const dir = path.join(import.meta.dirname, "models", "step");
const read = (name: string) => new Uint8Array(fs.readFileSync(path.join(dir, name)));
const open = (bytes: Uint8Array) => parse3mf(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

describe("STEP to 3MF", () => {
  it("keeps millimetres as they are", async () => {
    const model = open(await stepTo3mf(read("cube-mm.step")));
    expect(model.parts).toHaveLength(1);
    expect(model.bounds.size[0]).toBeCloseTo(1000, 3);
    expect(model.bounds.size[2]).toBeCloseTo(1000, 3);
    expect(model.triangleCount).toBe(12);
  });

  it("turns inches into millimetres", async () => {
    // The file says 39.3700787 inches; that is the same 1000 mm cube.
    const model = open(await stepTo3mf(read("cube-in.step")));
    expect(model.bounds.size[0]).toBeCloseTo(1000, 2);
    expect(model.bounds.size[1]).toBeCloseTo(1000, 2);
  });

  it("makes one named object per body of an assembly", async () => {
    const model = open(await stepTo3mf(read("assembly.stp")));
    expect(model.parts).toHaveLength(18);
    const names = model.parts.map((p) => p.name);
    expect(names[0]).toBe("PLATE");
    expect(names).toContain("ROD_ASM 3");
    expect(new Set(names).size).toBe(18);
    // And the pieces finder agrees: the bodies are separate.
    expect(findPieces(model).pieces).toHaveLength(18);
  });

  it("cuts a round part finely enough to look smooth, with no millions of triangles", async () => {
    const model = open(await stepTo3mf(read("rounded-cube.step")));
    expect(model.triangleCount).toBeGreaterThan(40);
    expect(model.triangleCount).toBeLessThan(2000);
  });

  it("says why when the file is not STEP", async () => {
    await expect(stepTo3mf(new TextEncoder().encode("ISO-10303-21;\ngarbage"))).rejects.toThrow(/STEP/);
    await expect(stepTo3mf(new Uint8Array())).rejects.toThrow();
  });

  it("says why when there are no solids", async () => {
    const empty = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
    await expect(stepTo3mf(new TextEncoder().encode(empty))).rejects.toThrow(/no solid|STEP/);
  });
});

describe("the writers", () => {
  it("round-trips a 3MF with names and an escaped one", () => {
    const bytes = write3mf([
      { name: "A & <B>", vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], triangles: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] },
      { name: "Second", vertices: [5, 0, 0, 6, 0, 0, 5, 1, 0, 5, 0, 1], triangles: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] },
    ]);
    const model = open(bytes);
    expect(model.parts.map((p) => p.name)).toEqual(["A & <B>", "Second"]);
    expect(model.triangleCount).toBe(8);
  });

  it("writes a binary STL in the coordinates it is given", () => {
    const stl = writeStl(new Float32Array([100, 200, 300, 110, 200, 300, 100, 210, 300]));
    expect(stl.length).toBe(84 + 50);
    const model = parseStl(stl.buffer.slice(stl.byteOffset, stl.byteOffset + stl.byteLength) as ArrayBuffer);
    expect(model.bounds.min).toEqual([100, 200, 300]);
    expect(model.bounds.max).toEqual([110, 210, 300]);
  });
});

describe("STEP uploads", () => {
  it("accepts .step and .stp names, and looks at the bytes after a byte order mark and blank lines", async () => {
    const os = await import("node:os");
    const { formatFromName, sniffFormat, STEP_PATH_RE } = await import("@server/storage");
    expect(formatFromName("Gear.STEP")).toBe("step");
    expect(formatFromName("gear.stp")).toBe("step");
    expect(formatFromName("gear.stl")).toBe("stl");
    expect(formatFromName("gear.iges")).toBeNull();
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "step-")), "a.step");
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("\r\n  ISO-10303-21;\nHEADER;")]));
    expect(sniffFormat(file, "step")).toBe(true);
    fs.writeFileSync(file, "solid not a step file");
    expect(sniffFormat(file, "step")).toBe(false);
    expect(STEP_PATH_RE.test("models/0b8e4d0e-5c6a-4a53-9f58-2d5f1c2f9a11.step")).toBe(true);
    expect(STEP_PATH_RE.test("models/0b8e4d0e-5c6a-4a53-9f58-2d5f1c2f9a11.3mf")).toBe(false);
  });
});
