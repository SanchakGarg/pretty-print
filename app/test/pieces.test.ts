import { BufferAttribute, BufferGeometry } from "three";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";

import { MAX_PIECES, findPieces, uniqueNames } from "@shared/geometry/pieces";
import { parse3mf } from "@shared/geometry/threemf";
import type { ModelPart } from "@shared/geometry/types";

/** A box as 12 outward-facing triangles (or inside out), flat numbers: x y z per corner. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, inward = false): number[] {
  const v = (x: number, y: number, z: number) => [x, y, z];
  const c = [v(x0, y0, z0), v(x1, y0, z0), v(x1, y1, z0), v(x0, y1, z0), v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1)];
  const quads = [
    [0, 3, 2, 1], // bottom
    [4, 5, 6, 7], // top
    [0, 1, 5, 4], // front
    [2, 3, 7, 6], // back
    [1, 2, 6, 5], // right
    [3, 0, 4, 7], // left
  ];
  const out: number[] = [];
  for (const [a, b, d, e] of quads) {
    const tris = inward ? [[a, e, d], [a, d, b]] : [[a, b, d], [a, d, e]];
    for (const tri of tris) for (const i of tri) out.push(...c[i!]!);
  }
  return out;
}

/** A model made of the given triangle lists, each its own named instance. */
function model(...instances: Array<{ name?: string; triangles: number[] }>) {
  const flat = instances.flatMap((i) => i.triangles);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(flat), 3));
  let start = 0;
  const parts: ModelPart[] = instances.map((i, buildItem) => {
    const part = { objectId: String(buildItem + 1), path: "", name: i.name, buildItem, triangleStart: start, triangleCount: i.triangles.length / 9 };
    start += part.triangleCount;
    return part;
  });
  return { geometry, parts };
}

describe("a model's pieces", () => {
  it("is one piece for one closed shell", () => {
    const found = findPieces(model({ triangles: box(0, 0, 0, 10, 20, 30) }));
    expect(found.more).toBe(0);
    expect(found.pieces).toHaveLength(1);
    expect(found.pieces[0]!.name).toBe("Piece 1");
    expect(found.pieces[0]!.triangleIndices).toHaveLength(12);
    expect(found.pieces[0]!.size).toEqual({ x: 10, y: 20, z: 30 });
  });

  it("finds two shells in one instance, in order of first triangle", () => {
    const found = findPieces(model({ triangles: [...box(0, 0, 0, 10, 10, 10), ...box(50, 0, 0, 60, 5, 5)] }));
    expect(found.pieces.map((p) => p.name)).toEqual(["Piece 1", "Piece 2"]);
    expect(found.pieces[0]!.triangleIndices).toEqual([...Array(12).keys()]);
    expect(found.pieces[1]!.triangleIndices[0]).toBe(12);
    expect(found.pieces[1]!.size).toEqual({ x: 10, y: 5, z: 5 });
  });

  it("keeps shells that only sit close apart, and joins ones that share corners", () => {
    const apart = findPieces(model({ triangles: [...box(0, 0, 0, 10, 10, 10), ...box(10.001, 0, 0, 20, 10, 10)] }));
    expect(apart.pieces).toHaveLength(2);
    const touching = findPieces(model({ triangles: [...box(0, 0, 0, 10, 10, 10), ...box(10, 0, 0, 20, 10, 10)] }));
    expect(touching.pieces).toHaveLength(1);
  });

  it("names pieces after their instance: one keeps its name, several get numbers", () => {
    const found = findPieces(model({ name: "Lid", triangles: box(0, 0, 0, 10, 10, 10) }, { name: "Base", triangles: [...box(20, 0, 0, 30, 10, 10), ...box(40, 0, 0, 50, 10, 10)] }, { triangles: box(60, 0, 0, 70, 10, 10) }));
    expect(found.pieces.map((p) => p.name)).toEqual(["Lid", "Base 1", "Base 2", "Piece 1"]);
  });

  it("makes repeated names unique", () => {
    expect(uniqueNames(["Bolt", "Bolt", "Nut", "Bolt"])).toEqual(["Bolt", "Bolt 2", "Nut", "Bolt 3"]);
    expect(uniqueNames(["Bolt", "Bolt", "Bolt 2"])).toEqual(["Bolt", "Bolt 3", "Bolt 2"]);
    const found = findPieces(model({ name: "Bolt", triangles: box(0, 0, 0, 1, 1, 1) }, { name: "Bolt", triangles: box(5, 0, 0, 6, 1, 1) }));
    expect(found.pieces.map((p) => p.name)).toEqual(["Bolt", "Bolt 2"]);
  });

  it("keeps a void with the shell around it", () => {
    const found = findPieces(model({ triangles: [...box(0, 0, 0, 30, 30, 30), ...box(10, 10, 10, 20, 20, 20, true)] }));
    expect(found.pieces).toHaveLength(1);
    expect(found.pieces[0]!.triangleIndices).toHaveLength(24);
    // The same inner box facing out is a body of its own.
    const solid = findPieces(model({ triangles: [...box(0, 0, 0, 30, 30, 30), ...box(10, 10, 10, 20, 20, 20)] }));
    expect(solid.pieces).toHaveLength(2);
  });

  it("does not take an inside-out shell outside every box for a void", () => {
    const found = findPieces(model({ triangles: [...box(0, 0, 0, 10, 10, 10), ...box(50, 0, 0, 60, 10, 10, true)] }));
    expect(found.pieces).toHaveLength(2);
  });

  it("joins a speck of fewer than 4 triangles to the biggest piece", () => {
    const speck = [0, 0, 100, 1, 0, 100, 0, 1, 100];
    const found = findPieces(model({ triangles: [...box(0, 0, 0, 10, 10, 10), ...speck, ...box(50, 0, 0, 80, 10, 10), ...box(80, 0, 0, 90, 10, 10)] }));
    expect(found.pieces).toHaveLength(2);
    expect(found.pieces[1]!.triangleIndices).toContain(12);
    expect(found.pieces[1]!.triangleIndices).toHaveLength(25);
    expect(found.pieces[1]!.size.z).toBe(100);
  });

  it("lists at most MAX_PIECES and counts the rest", () => {
    const many = Array.from({ length: MAX_PIECES + 7 }, (_, i) => box(i * 20, 0, 0, i * 20 + 10, 10, 10)).flat();
    const found = findPieces(model({ triangles: many }));
    expect(found.pieces).toHaveLength(MAX_PIECES);
    expect(found.more).toBe(7);
  });

  it("reads a mirrored 3MF item as an ordinary piece, not a void", () => {
    const vertices = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
    const faces = [[0, 3, 2], [0, 2, 1], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6], [1, 2, 6], [1, 6, 5], [3, 0, 4], [3, 4, 7]];
    const xml = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
      <object id="1" name="Cube"><mesh><vertices>${vertices.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices>
      <triangles>${faces.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh></object></resources>
      <build><item objectid="1"/><item objectid="1" transform="-1 0 0 0 1 0 0 0 1 40 0 0"/></build></model>`;
    const bytes = zipSync({ "3D/3dmodel.model": strToU8(xml) });
    const loaded = parse3mf(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const found = findPieces(loaded);
    expect(found.pieces.map((p) => p.name)).toEqual(["Cube", "Cube 2"]);
    expect(found.pieces.map((p) => p.triangleIndices.length)).toEqual([12, 12]);
    expect(found.pieces[1]!.size).toEqual({ x: 10, y: 10, z: 10 });
  });
});
