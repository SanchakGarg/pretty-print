import type { BufferGeometry } from "three";
import { triangleNeighbours } from "./coplanar";
import type { Vec3 } from "./types";

/*
 * Support painting, one whole triangle at a time. A model's paint is a byte
 * per triangle (in the file's triangle order): 0 nothing, 1 enforce, 2 block.
 * A triangle holds one state, so painting block over enforce replaces it; when
 * arrays from elsewhere list a triangle in both, block wins.
 */

export const PAINT_NONE = 0;
export const PAINT_ENFORCE = 1;
export const PAINT_BLOCK = 2;

export type SupportPaint = { enforce: number[]; block: number[] };
export type PaintBrush = "enforce" | "block" | "erase";
/** How a stroke picks triangles: a circle on the side you see, a sphere right through, or a fill out to sharp edges. */
export type PaintShape = "circle" | "sphere" | "fill";

export const EMPTY_PAINT: SupportPaint = { enforce: [], block: [] };

const VALUE: Record<PaintBrush, number> = { enforce: PAINT_ENFORCE, block: PAINT_BLOCK, erase: PAINT_NONE };
export const brushValue = (brush: PaintBrush) => VALUE[brush];

/** Index lists to a byte per triangle. Out-of-range indices are dropped; block wins. */
export function paintToMask(paint: SupportPaint | undefined, triangleCount: number): Uint8Array {
  const mask = new Uint8Array(triangleCount);
  if (!paint) return mask;
  for (const t of paint.enforce) if (t >= 0 && t < triangleCount) mask[t] = PAINT_ENFORCE;
  for (const t of paint.block) if (t >= 0 && t < triangleCount) mask[t] = PAINT_BLOCK;
  return mask;
}

/** A byte per triangle back to sorted index lists. */
export function maskToPaint(mask: Uint8Array): SupportPaint {
  const enforce: number[] = [];
  const block: number[] = [];
  for (let t = 0; t < mask.length; t += 1) {
    if (mask[t] === PAINT_ENFORCE) enforce.push(t);
    else if (mask[t] === PAINT_BLOCK) block.push(t);
  }
  return { enforce, block };
}

const centroidCache = new WeakMap<BufferGeometry, Float32Array>();

/** Triangle centroids, cached per geometry. */
export function centroids(geometry: BufferGeometry): Float32Array {
  let out = centroidCache.get(geometry);
  if (out) return out;
  const p = geometry.getAttribute("position").array;
  const count = Math.floor(p.length / 9);
  out = new Float32Array(count * 3);
  for (let t = 0; t < count; t += 1) {
    const i = t * 9;
    out[t * 3] = (p[i] + p[i + 3] + p[i + 6]) / 3;
    out[t * 3 + 1] = (p[i + 1] + p[i + 4] + p[i + 7]) / 3;
    out[t * 3 + 2] = (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
  }
  centroidCache.set(geometry, out);
  return out;
}

/**
 * Paint a sphere brush into the mask. Covers the triangle under the pointer and
 * every triangle whose centroid lies within `radius` of `centre`, skipping
 * those facing away from `eye` (so it doesn't paint through thin walls).
 * `centre` and `eye` are in raw mesh coordinates. Returns true if anything changed.
 */
export function paintSphere(
  geometry: BufferGeometry,
  mask: Uint8Array,
  value: number,
  hitTriangle: number,
  centre: Vec3,
  radius: number,
  eye: Vec3 | null,
): boolean {
  const p = geometry.getAttribute("position").array;
  const c = centroids(geometry);
  const r2 = radius * radius;
  const [hx, hy, hz] = centre;
  let changed = false;
  if (hitTriangle >= 0 && hitTriangle < mask.length && mask[hitTriangle] !== value) {
    mask[hitTriangle] = value;
    changed = true;
  }
  for (let t = 0; t < mask.length; t += 1) {
    if (mask[t] === value) continue;
    const dx = c[t * 3] - hx;
    const dy = c[t * 3 + 1] - hy;
    const dz = c[t * 3 + 2] - hz;
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    if (eye) {
      const i = t * 9;
      const ux = p[i + 3] - p[i];
      const uy = p[i + 4] - p[i + 1];
      const uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i];
      const vy = p[i + 7] - p[i + 1];
      const vz = p[i + 8] - p[i + 2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      if (nx * (eye[0] - c[t * 3]) + ny * (eye[1] - c[t * 3 + 1]) + nz * (eye[2] - c[t * 3 + 2]) <= 0) continue;
    }
    mask[t] = value;
    changed = true;
  }
  return changed;
}

const fillCache = new WeakMap<BufferGeometry, { seed: number; angle: number; triangles: Uint32Array }>();

/**
 * The surface a fill takes from `seed`: triangles joined by an edge, each
 * turned no more than `maxAngleDeg` from the neighbour it was reached from,
 * so a fill follows a gentle curve but stops at a sharp edge. The last answer
 * per geometry is kept, so hovering over one triangle costs nothing.
 */
export function fillRegion(geometry: BufferGeometry, seed: number, maxAngleDeg: number): Uint32Array {
  const last = fillCache.get(geometry);
  if (last && last.seed === seed && last.angle === maxAngleDeg) return last.triangles;
  const { normals, areas, neighbours } = triangleNeighbours(geometry);
  if (seed < 0 || seed >= areas.length) return new Uint32Array(0);
  const cos = Math.cos((maxAngleDeg * Math.PI) / 180) - 1e-9;
  const seen = new Uint8Array(areas.length);
  const members: number[] = [];
  const stack = [seed];
  seen[seed] = 1;
  while (stack.length) {
    const t = stack.pop()!;
    members.push(t);
    // A sliver with no normal still fills, but nothing spreads through it.
    if (areas[t] === 0) continue;
    for (const n of neighbours[t]!) {
      if (seen[n] || areas[n] === 0) continue;
      const dot = normals[t * 3]! * normals[n * 3]! + normals[t * 3 + 1]! * normals[n * 3 + 1]! + normals[t * 3 + 2]! * normals[n * 3 + 2]!;
      if (dot < cos) continue;
      seen[n] = 1;
      stack.push(n);
    }
  }
  const triangles = Uint32Array.from(members);
  fillCache.set(geometry, { seed, angle: maxAngleDeg, triangles });
  return triangles;
}

/** Fill from `seed` (see `fillRegion`) with `value`. Returns true if anything changed. */
export function paintFill(geometry: BufferGeometry, mask: Uint8Array, value: number, seed: number, maxAngleDeg: number): boolean {
  let changed = false;
  for (const t of fillRegion(geometry, seed, maxAngleDeg)) {
    if (t >= mask.length || mask[t] === value) continue;
    mask[t] = value;
    changed = true;
  }
  return changed;
}

/** Positions of the triangles whose mask equals `value`, for an overlay mesh. */
export function paintedPositions(geometry: BufferGeometry, mask: Uint8Array, value: number): Float32Array {
  const p = geometry.getAttribute("position").array;
  let count = 0;
  for (let t = 0; t < mask.length; t += 1) if (mask[t] === value) count += 1;
  const out = new Float32Array(count * 9);
  let o = 0;
  for (let t = 0; t < mask.length; t += 1) {
    if (mask[t] !== value) continue;
    for (let k = 0; k < 9; k += 1) out[o + k] = p[t * 9 + k];
    o += 9;
  }
  return out;
}

/*
 * Colour painting uses the same kind of mask, a byte per triangle, holding a
 * filament slot (1, 2, 3…): 0 is the part's own base slot, anything else a
 * slot painted over it. The brushes above work on it unchanged: paint with
 * the slot's number, rub out with 0.
 */

/** What a part's colour paint holds: its base slot, and the triangles painted in other slots, keyed "2", "3"… */
export type ColourMask = { base: number; slots: Record<string, number[]> };

/** The value a colour brush paints for `slot` on a part whose base is `base`: its own base is no paint at all. */
export const colourValue = (slot: number, base: number) => (slot === base ? PAINT_NONE : slot);

/** Colour paint to a byte per triangle. Slots outside 1..255, the base itself and out-of-range triangles are dropped. */
export function colourToMask(colour: ColourMask | undefined, triangleCount: number): Uint8Array {
  const mask = new Uint8Array(triangleCount);
  if (!colour) return mask;
  // Lowest slot first, so a triangle listed twice ends up in the higher one, whatever order the keys come in.
  const slots = Object.keys(colour.slots)
    .map(Number)
    .filter((s) => Number.isInteger(s) && s >= 1 && s <= 255 && s !== colour.base)
    .sort((a, b) => a - b);
  for (const slot of slots) for (const t of colour.slots[String(slot)] ?? []) if (t >= 0 && t < triangleCount) mask[t] = slot;
  return mask;
}

/** A byte per triangle back to colour paint on `base`: sorted triangles per slot, empty slots left out. */
export function maskToColour(mask: Uint8Array, base: number): ColourMask {
  const slots: Record<string, number[]> = {};
  for (let t = 0; t < mask.length; t += 1) {
    const slot = mask[t]!;
    if (slot === PAINT_NONE || slot === base) continue;
    (slots[String(slot)] ??= []).push(t);
  }
  return { base, slots };
}

/** The slots painted on a colour mask (not the base), lowest first. */
export function paintedSlots(mask: Uint8Array): number[] {
  const seen = new Set<number>();
  for (let t = 0; t < mask.length; t += 1) if (mask[t]) seen.add(mask[t]!);
  return [...seen].sort((a, b) => a - b);
}

/** Count painted triangles. */
export function paintCounts(mask: Uint8Array): { enforce: number; block: number } {
  let enforce = 0;
  let block = 0;
  for (let t = 0; t < mask.length; t += 1) {
    if (mask[t] === PAINT_ENFORCE) enforce += 1;
    else if (mask[t] === PAINT_BLOCK) block += 1;
  }
  return { enforce, block };
}
