import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { fitMatrix, moved, movement, readArranged } from "../../slicer/src/arrange.js";

/** A 10 × 4 × 6 box's eight corners, centred on the origin the way Bambu Studio leaves a loaded mesh. */
const corners = [-5, 5].flatMap((x) => [-2, 2].flatMap((y) => [-3, 3].map((z) => [x, y, z] as const)));

/** Column-major raw mesh → plate: a turn about Z, then a shift. */
const rz = (deg: number, x: number, y: number, z = 0) => {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x, y, z, 1];
};
const apply = (m: number[], [x, y, z]: readonly number[]) => [m[0]! * x! + m[4]! * y! + m[8]! * z! + m[12]!, m[1]! * x! + m[5]! * y! + m[9]! * z! + m[13]!, m[2]! * x! + m[6]! * y! + m[10]! * z! + m[14]!];
const worldOf = (m: number[]) => Float64Array.from(corners.flatMap((p) => apply(m, p)));

/** A tilt: raw z laid along plate y ("lay flat"). */
const tilted = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 20, 30, 3, 1];

describe("how the arranger moved an object", () => {
  it("finds a slide", () => {
    const m = movement(worldOf(rz(0, 10, 10)), worldOf(rz(0, 55, 70)));
    expect(m.angle).toBeCloseTo(0, 9);
    expect(m.shift[0]).toBeCloseTo(45, 6);
    expect(m.shift[1]).toBeCloseTo(60, 6);
    expect(m.residual).toBeLessThan(1e-9);
  });

  it("finds a turn about Z, and the matrix after it lands the object where the arranger put it", () => {
    const before = rz(20, 40, 50);
    const target = rz(110, 90, 120);
    const m = movement(worldOf(before), worldOf(target));
    expect((m.angle * 180) / Math.PI).toBeCloseTo(90, 6);
    const after = moved(before, m);
    for (const p of corners) for (let a = 0; a < 3; a++) expect(apply(after, p)[a]).toBeCloseTo(apply(target, p)[a]!, 6);
  });

  it("keeps a tilt: only the turn about Z changes", () => {
    const target = Float64Array.from(corners.flatMap((p) => {
      // Turn the tilted object 90 degrees about Z about the plate origin, then shift it.
      const [x, y, z] = apply(tilted, p) as [number, number, number];
      return [-y + 100, x + 40, z];
    }));
    const m = movement(worldOf(tilted), target);
    expect(m.residual).toBeLessThan(1e-9);
    const after = moved(tilted, m);
    // Plate z of every corner is untouched, and the matrix still maps raw z to a horizontal direction.
    for (const p of corners) expect(apply(after, p)[2]).toBeCloseTo(apply(tilted, p)[2]!, 9);
    expect(after[10]).toBeCloseTo(0, 9);
    expect(Math.abs(after[9]!) + Math.abs(after[8]!)).toBeCloseTo(1, 9);
  });

  it("refuses vertices that do not correspond", () => {
    expect(() => movement(new Float64Array(3), new Float64Array(6))).toThrow();
  });
});

/** An exported 3MF as Bambu Studio writes one: components inside, the position on the build item. */
function exported(items: Array<{ name: string; plate: number; shift: number[]; turn?: number }>) {
  const vertices = corners.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("");
  const files: Record<string, Uint8Array> = {};
  const objects: string[] = [];
  const build: string[] = [];
  const settings: string[] = [];
  const plates = new Map<number, string[]>();
  items.forEach((item, i) => {
    const mesh = i * 2 + 1;
    const id = i * 2 + 2;
    files[`3D/Objects/object_${i + 1}.model`] = strToU8(`<model><resources><object id="${mesh}" type="model"><mesh><vertices>${vertices}</vertices></mesh></object></resources></model>`);
    objects.push(`<object id="${id}" type="model"><components><component p:path="/3D/Objects/object_${i + 1}.model" objectid="${mesh}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>`);
    const t = ((item.turn ?? 0) * Math.PI) / 180;
    const [c, s] = [Math.cos(t), Math.sin(t)];
    build.push(`<item objectid="${id}" transform="${c} ${s} 0 ${-s} ${c} 0 0 0 1 ${item.shift.join(" ")}" printable="1"/>`);
    settings.push(`<object id="${id}"><metadata key="name" value="${item.name}"/><part id="${mesh}"><metadata key="name" value="${item.name}"/></part></object>`);
    plates.set(item.plate, [...(plates.get(item.plate) ?? []), `<model_instance><metadata key="object_id" value="${id}"/><metadata key="instance_id" value="0"/></model_instance>`]);
  });
  const plateXml = [...plates].map(([n, inst]) => `<plate><metadata key="plater_id" value="${n}"/>${inst.join("")}</plate>`).join("");
  files["3D/3dmodel.model"] = strToU8(`<model><resources>${objects.join("")}</resources><build>${build.join("")}</build></model>`);
  files["Metadata/model_settings.config"] = strToU8(`<config>${settings.join("")}${plateXml}</config>`);
  return zipSync(files, { level: 0 });
}

describe("reading an exported 3MF", () => {
  const read = readArranged(
    exported([
      { name: "o0", plate: 1, shift: [100, 120, 3] },
      { name: "o1", plate: 2, shift: [60, 70, 3], turn: 90 },
    ]),
  );

  it("lists build items with their names, in order", () => {
    expect(read.map((r) => r.name)).toEqual(["o0", "o1"]);
  });

  it("reports which plate each is on", () => {
    expect(read.map((r) => r.plate)).toEqual([1, 2]);
  });

  it("puts vertices back into plate space: component, then the build item's turn and shift", () => {
    const [a, b] = read;
    expect(Array.from(a!.vertices.slice(0, 3))).toEqual([95, 118, 0]);
    // Turned 90 degrees: (-5, -2, -3) becomes (2, -5, -3), then shifted by (60, 70, 3).
    expect(b!.vertices[0]).toBeCloseTo(62, 9);
    expect(b!.vertices[1]).toBeCloseTo(65, 9);
    expect(b!.vertices[2]).toBeCloseTo(0, 9);
  });

  it("reads an object's move end to end", () => {
    // Sent standing at (100, 120), flat on the bed, and it came back turned 90 degrees at (60, 70).
    const sent = rz(0, 100, 120, 3);
    const m = movement(worldOf(sent), read[1]!.vertices);
    expect((m.angle * 180) / Math.PI).toBeCloseTo(90, 6);
    const after = moved(sent, m);
    expect(after[12]).toBeCloseTo(60, 6);
    expect(after[13]).toBeCloseTo(70, 6);
    expect(after[14]).toBeCloseTo(3, 6);
  });
});

describe("reading back an Auto orient", () => {
  it("finds the matrix that tipped and moved the vertices, tilt included", () => {
    const raw = Float64Array.from([0, 0, 0, 10, 0, 0, 0, 20, 0, 0, 0, 30, 5, 5, 5]);
    // A quarter turn about X (y → z, z → −y), then a shift.
    const after = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i += 3) [after[i], after[i + 1], after[i + 2]] = [raw[i]! + 100, -raw[i + 2]! + 50, raw[i + 1]! + 7];
    const { matrix, residual } = fitMatrix(raw, after);
    expect(matrix.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 100, 50, 7, 1]);
    expect(residual).toBeLessThan(1e-6);
  });
  it("refuses vertices that do not match", () => {
    expect(() => fitMatrix(Float64Array.from([0, 0, 0]), Float64Array.from([0, 0, 0, 1, 1, 1]))).toThrow();
  });
});
