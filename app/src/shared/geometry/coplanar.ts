import type { BufferGeometry } from "three";
import type { Vec3 } from "./types";

/*
 * Flat regions for lay-flat: triangles that touch along an edge and lie in
 * one plane (normals within ~1° of the seed's, and within a small distance of
 * its plane) form one region. Built once per geometry, on first use, and
 * cached beside it.
 */

const COS_TOLERANCE = Math.cos((1 * Math.PI) / 180);
/** How far off the seed's plane a neighbour may sit and still count (mm). */
const PLANE_TOLERANCE = 0.02;
/** Vertices closer than this are the same vertex when finding shared edges (mm). */
const WELD = 1e-4;

export type FlatRegion = {
  /** Unit normal, raw mesh coordinates (pointing out of the model). */
  normal: Vec3;
  /** Area in mm². */
  area: number;
  /** Triangle indices in the region. */
  triangles: Uint32Array;
};

export type CoplanarIndex = {
  /** Region id per triangle. */
  regionOf: Int32Array;
  regions: FlatRegion[];
};

const cache = new WeakMap<BufferGeometry, CoplanarIndex>();

/** Shared vertex ids per triangle corner, by welding positions on a 0.1 µm grid. */
function weld(positions: ArrayLike<number>, cornerCount: number): Uint32Array {
  const ids = new Uint32Array(cornerCount);
  const seen = new Map<string, number>();
  for (let i = 0; i < cornerCount; i += 1) {
    const key = `${Math.round(positions[i * 3] / WELD)},${Math.round(positions[i * 3 + 1] / WELD)},${Math.round(positions[i * 3 + 2] / WELD)}`;
    let id = seen.get(key);
    if (id === undefined) {
      id = seen.size;
      seen.set(key, id);
    }
    ids[i] = id;
  }
  return ids;
}

/** Per triangle: unit normal (zero for a degenerate one), plane offset, area, and the triangles sharing an edge with it. */
export type TriangleNeighbours = {
  normals: Float64Array;
  offsets: Float64Array;
  areas: Float64Array;
  neighbours: number[][];
};

const neighbourCache = new WeakMap<BufferGeometry, TriangleNeighbours>();

/** Find, or build and cache, which triangles of a non-indexed geometry touch along an edge. */
export function triangleNeighbours(geometry: BufferGeometry): TriangleNeighbours {
  const hit = neighbourCache.get(geometry);
  if (hit) return hit;

  const p = geometry.getAttribute("position").array;
  const triCount = Math.floor(p.length / 9);
  const corners = weld(p, triCount * 3);
  let vertexCount = 0;
  for (let i = 0; i < corners.length; i += 1) if (corners[i] >= vertexCount) vertexCount = corners[i] + 1;

  // Normals, plane offsets and areas.
  const normals = new Float64Array(triCount * 3);
  const offsets = new Float64Array(triCount);
  const areas = new Float64Array(triCount);
  for (let t = 0; t < triCount; t += 1) {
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
    const length = Math.hypot(nx, ny, nz);
    areas[t] = length / 2;
    if (length > 0) {
      normals[t * 3] = nx / length;
      normals[t * 3 + 1] = ny / length;
      normals[t * 3 + 2] = nz / length;
      offsets[t] = (nx * p[i] + ny * p[i + 1] + nz * p[i + 2]) / length;
    }
  }

  // Edge → triangles, keyed by the two welded vertex ids.
  const edgeOwner = new Map<number, number>();
  const neighbours: number[][] = Array.from({ length: triCount }, () => []);
  for (let t = 0; t < triCount; t += 1) {
    for (let k = 0; k < 3; k += 1) {
      const a = corners[t * 3 + k];
      const b = corners[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * vertexCount + b : b * vertexCount + a;
      const other = edgeOwner.get(key);
      if (other === undefined) {
        edgeOwner.set(key, t);
      } else if (other !== t) {
        neighbours[t].push(other);
        neighbours[other].push(t);
      }
    }
  }

  const out = { normals, offsets, areas, neighbours };
  neighbourCache.set(geometry, out);
  return out;
}

/** Find, or build and cache, the flat regions of a non-indexed geometry. */
export function coplanarIndex(geometry: BufferGeometry): CoplanarIndex {
  const hit = cache.get(geometry);
  if (hit) return hit;

  const { normals, offsets, areas, neighbours } = triangleNeighbours(geometry);
  const triCount = areas.length;

  // Flood fill from each unvisited triangle, comparing against the seed so the region can't drift.
  const regionOf = new Int32Array(triCount).fill(-1);
  const regions: FlatRegion[] = [];
  const stack: number[] = [];
  const members: number[] = [];
  for (let seed = 0; seed < triCount; seed += 1) {
    if (regionOf[seed] !== -1) continue;
    const id = regions.length;
    const sx = normals[seed * 3];
    const sy = normals[seed * 3 + 1];
    const sz = normals[seed * 3 + 2];
    const flat = areas[seed] > 0;
    const offset = offsets[seed];
    members.length = 0;
    stack.length = 0;
    stack.push(seed);
    regionOf[seed] = id;
    let area = 0;
    while (stack.length) {
      const t = stack.pop() as number;
      members.push(t);
      area += areas[t];
      if (!flat) continue;
      for (const n of neighbours[t]) {
        if (regionOf[n] !== -1 || areas[n] === 0) continue;
        const dot = sx * normals[n * 3] + sy * normals[n * 3 + 1] + sz * normals[n * 3 + 2];
        if (dot < COS_TOLERANCE || Math.abs(offsets[n] - offset) > PLANE_TOLERANCE) continue;
        regionOf[n] = id;
        stack.push(n);
      }
    }
    regions.push({ normal: [sx, sy, sz], area, triangles: Uint32Array.from(members) });
  }

  const index = { regionOf, regions };
  cache.set(geometry, index);
  return index;
}

/** The flat region a triangle belongs to. */
export function regionAt(geometry: BufferGeometry, triangle: number): FlatRegion | undefined {
  const index = coplanarIndex(geometry);
  const id = index.regionOf[triangle];
  return id === undefined || id < 0 ? undefined : index.regions[id];
}

/** The biggest flat region, the usual best face to print on. */
export function largestFlatRegion(geometry: BufferGeometry): FlatRegion | undefined {
  let best: FlatRegion | undefined;
  for (const region of coplanarIndex(geometry).regions) if (!best || region.area > best.area) best = region;
  return best;
}
