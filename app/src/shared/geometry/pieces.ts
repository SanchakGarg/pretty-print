import type { LoadedModel, ModelPart } from "./types";

/*
 * A model's pieces: the separate bodies a file holds. Worked out per mesh
 * instance (one `ModelPart`: an STL is one, a 3MF has one per object or
 * component), by welding vertices that sit at exactly the same float32
 * position and taking connected components of the triangles. Two bodies that
 * only touch at a corner are one piece; two that merely sit close are two.
 *
 * A shell turned inside out (negative signed volume) whose box lies inside
 * another shell's box is a void, and stays with that shell. A speck of fewer
 * than 4 triangles joins the biggest piece of its instance.
 */

/** Most pieces listed, and the most a file may be split into. */
export const MAX_PIECES = 50;
/** Fewer triangles than this is a speck, not a body. */
const SPECK = 4;

export type FoundPiece = {
  name: string;
  /** Triangle numbers of the merged geometry, ascending. */
  triangleIndices: number[];
  /** Bounding box size in the file's own units (millimetres), as the file places it. */
  size: { x: number; y: number; z: number };
};
/** `more`: pieces past the first MAX_PIECES, which are not listed. */
export type FoundPieces = { pieces: FoundPiece[]; more: number };

/** Names made unique: a repeat gets " 2", " 3"… Never turns two different names into one. */
export function uniqueNames(names: readonly string[]): string[] {
  const taken = new Set(names);
  const used = new Set<string>();
  return names.map((name) => {
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
    let n = 2;
    while (used.has(`${name} ${n}`) || taken.has(`${name} ${n}`)) n += 1;
    used.add(`${name} ${n}`);
    return `${name} ${n}`;
  });
}

type Box = { min: [number, number, number]; max: [number, number, number] };
type Shell = { first: number; triangles: number; volume: number; box: Box; into: number };

const insideOf = (inner: Box, outer: Box, eps: number) => [0, 1, 2].every((a) => inner.min[a]! >= outer.min[a]! - eps && inner.max[a]! <= outer.max[a]! + eps);
const boxVolume = (b: Box) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);

/** The groups of triangles (as indices into the part's range) that are one piece each, first triangle first. */
function groupsIn(positions: Float32Array, part: ModelPart): Array<{ triangles: number[] }> {
  const { triangleStart: start, triangleCount: count } = part;
  const slots = count * 3;
  if (count === 0) return [];
  const bits = new Uint32Array(positions.buffer, positions.byteOffset + start * 9 * 4, slots * 3);
  const key = (word: number) => (word === 0x80000000 ? 0 : word);

  // Weld: every corner points at the first corner at exactly its position.
  let size = 1;
  while (size < slots * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const parent = new Int32Array(slots);
  for (let i = 0; i < slots; i += 1) parent[i] = i;
  const find = (x: number) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (let i = 0; i < slots; i += 1) {
    const x = key(bits[i * 3]!);
    const y = key(bits[i * 3 + 1]!);
    const z = key(bits[i * 3 + 2]!);
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
    for (h &= size - 1; ; h = (h + 1) & (size - 1)) {
      const at = table[h]!;
      if (at < 0) {
        table[h] = i;
        break;
      }
      if (key(bits[at * 3]!) === x && key(bits[at * 3 + 1]!) === y && key(bits[at * 3 + 2]!) === z) {
        union(i, at);
        break;
      }
    }
  }
  for (let t = 0; t < count; t += 1) {
    union(t * 3, t * 3 + 1);
    union(t * 3, t * 3 + 2);
  }

  // One shell per component: its triangles, box and signed volume (about the part's first corner, for precision).
  const base = start * 9;
  const ox = positions[base]!;
  const oy = positions[base + 1]!;
  const oz = positions[base + 2]!;
  const shellOf = new Map<number, number>();
  const shells: Shell[] = [];
  const owner = new Int32Array(count);
  for (let t = 0; t < count; t += 1) {
    const root = find(t * 3);
    let s = shellOf.get(root);
    if (s === undefined) {
      s = shells.length;
      shellOf.set(root, s);
      shells.push({ first: t, triangles: 0, volume: 0, box: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }, into: -1 });
    }
    owner[t] = s;
    const shell = shells[s]!;
    shell.triangles += 1;
    const p = base + t * 9;
    const ax = positions[p]! - ox;
    const ay = positions[p + 1]! - oy;
    const az = positions[p + 2]! - oz;
    const bx = positions[p + 3]! - ox;
    const by = positions[p + 4]! - oy;
    const bz = positions[p + 5]! - oz;
    const cx = positions[p + 6]! - ox;
    const cy = positions[p + 7]! - oy;
    const cz = positions[p + 8]! - oz;
    shell.volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    for (let v = 0; v < 9; v += 3) {
      for (let a = 0; a < 3; a += 1) {
        const value = positions[p + v + a]!;
        if (value < shell.box.min[a]!) shell.box.min[a] = value;
        if (value > shell.box.max[a]!) shell.box.max[a] = value;
      }
    }
  }
  if (shells.length === 1) return [{ triangles: Array.from({ length: count }, (_, t) => t) }];

  // A void goes with the smallest shell it sits inside.
  const eps = 1e-4;
  shells.forEach((shell, i) => {
    if (shell.volume >= 0) return;
    let best = -1;
    shells.forEach((other, j) => {
      if (j === i || other.volume < 0 || !insideOf(shell.box, other.box, eps)) return;
      if (best < 0 || boxVolume(other.box) < boxVolume(shells[best]!.box)) best = j;
    });
    shell.into = best;
  });
  // A speck goes with the biggest shell.
  let biggest = 0;
  shells.forEach((shell, i) => {
    if (shell.triangles > shells[biggest]!.triangles) biggest = i;
  });
  shells.forEach((shell, i) => {
    if (i !== biggest && shell.into < 0 && shell.triangles < SPECK) shell.into = biggest;
  });
  const groupOf = (i: number): number => {
    let at = i;
    for (let hops = 0; shells[at]!.into >= 0 && hops < shells.length; hops += 1) at = shells[at]!.into;
    return at;
  };

  const groups = new Map<number, number[]>();
  for (let t = 0; t < count; t += 1) {
    const g = groupOf(owner[t]!);
    let list = groups.get(g);
    if (!list) groups.set(g, (list = []));
    list.push(t);
  }
  return [...groups.values()].sort((a, b) => a[0]! - b[0]!).map((triangles) => ({ triangles }));
}

/** The pieces of a loaded model, in file order. At most MAX_PIECES are listed; `more` counts the rest. */
export function findPieces(model: Pick<LoadedModel, "geometry" | "parts">): FoundPieces {
  const positions = model.geometry.getAttribute("position").array as Float32Array;
  const all: FoundPiece[] = [];
  let unnamed = 0;
  for (const part of model.parts) {
    const groups = groupsIn(positions, part);
    const base = part.name?.trim();
    groups.forEach((group, k) => {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (const t of group.triangles) {
        const p = (part.triangleStart + t) * 9;
        for (let v = 0; v < 9; v += 1) {
          const a = v % 3;
          const value = positions[p + v]!;
          if (value < min[a]!) min[a] = value;
          if (value > max[a]!) max[a] = value;
        }
      }
      all.push({
        name: !base ? `Piece ${(unnamed += 1)}` : groups.length > 1 ? `${base} ${k + 1}` : base,
        triangleIndices: group.triangles.map((t) => part.triangleStart + t),
        size: { x: max[0]! - min[0]!, y: max[1]! - min[1]!, z: max[2]! - min[2]! },
      });
    });
  }
  const names = uniqueNames(all.map((p) => p.name));
  all.forEach((piece, i) => (piece.name = names[i]!));
  return { pieces: all.slice(0, MAX_PIECES), more: Math.max(0, all.length - MAX_PIECES) };
}
