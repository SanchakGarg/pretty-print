import { Euler, MathUtils, Matrix4, Quaternion, Vector3, type BufferGeometry } from "three";
import { boundsFrom } from "./finish";
import type { Bounds, LoadedModel, Placement, Quat, Vec2, Vec3 } from "./types";

/*
 * Placement maths, all in slicer space (Z up, mm).
 *
 * A placement is { rotation, position, scale? }:
 *   scale:    a stretch along the mesh's own axes about c, before it turns (none: 1, 1, 1);
 *   rotation: a quaternion applied to the raw mesh about the centre c of its raw bbox;
 *   position: the plate point [x, y] under the centre of the rotated bbox.
 * After rotating, the model drops so its lowest point sits on z = 0.
 *
 * Written as a transform: world = T · R · S · (p − c), with
 *   R·S(p − c) the stretched and rotated points, whose bbox is B (centre b, lowest z  B.min.z),
 *   T          a shift by (x − b.x, y − b.y, −B.min.z).
 * The viewer draws that as a pivot group at T with quaternion R and scale S,
 * holding the mesh offset by −c, so the gizmo turns the model about c.
 */

export const IDENTITY_QUAT: Quat = [0, 0, 0, 1];
export const UNIT_SCALE: Vec3 = [1, 1, 1];

/** Is this the scale the file came at? */
export const isUnitScale = (s: Vec3) => s[0] === 1 && s[1] === 1 && s[2] === 1;

const toQuaternion = (q: Quat) => new Quaternion(q[0], q[1], q[2], q[3]).normalize();
const fromQuaternion = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w];

/**
 * The bbox of the mesh stretched by `scale` and rotated by `rotation` about
 * its raw bbox centre (the centre maps to the origin). Walks every vertex, so
 * memoise it per rotation.
 */
export function rotatedBounds(model: Pick<LoadedModel, "geometry" | "bounds">, rotation: Quat, scale: Vec3 = UNIT_SCALE): Bounds {
  const [cx, cy, cz] = model.bounds.center;
  const [kx, ky, kz] = scale;
  const q = toQuaternion(rotation);
  if (q.equals(new Quaternion())) {
    const [sx, sy, sz] = [model.bounds.size[0] * kx, model.bounds.size[1] * ky, model.bounds.size[2] * kz];
    return boundsFrom([-sx / 2, -sy / 2, -sz / 2], [sx / 2, sy / 2, sz / 2]);
  }
  // Rotation matrix entries, so the loop is plain arithmetic.
  const { x, y, z, w } = q;
  const m00 = 1 - 2 * (y * y + z * z);
  const m01 = 2 * (x * y - z * w);
  const m02 = 2 * (x * z + y * w);
  const m10 = 2 * (x * y + z * w);
  const m11 = 1 - 2 * (x * x + z * z);
  const m12 = 2 * (y * z - x * w);
  const m20 = 2 * (x * z - y * w);
  const m21 = 2 * (y * z + x * w);
  const m22 = 1 - 2 * (x * x + y * y);
  const array = model.geometry.getAttribute("position").array;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < array.length; i += 3) {
    const px = (array[i] - cx) * kx;
    const py = (array[i + 1] - cy) * ky;
    const pz = (array[i + 2] - cz) * kz;
    const rx = m00 * px + m01 * py + m02 * pz;
    const ry = m10 * px + m11 * py + m12 * pz;
    const rz = m20 * px + m21 * py + m22 * pz;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
    if (rz < minZ) minZ = rz;
    if (rz > maxZ) maxZ = rz;
  }
  return boundsFrom([minX, minY, minZ], [maxX, maxY, maxZ]);
}

const boundsCache = new WeakMap<BufferGeometry, Map<string, Bounds>>();

/** rotatedBounds, remembered per geometry, rotation and scale (the last 32 of each geometry). */
export function rotatedBoundsCached(model: Pick<LoadedModel, "geometry" | "bounds">, rotation: Quat, scale: Vec3 = UNIT_SCALE): Bounds {
  let byRotation = boundsCache.get(model.geometry);
  if (!byRotation) {
    byRotation = new Map();
    boundsCache.set(model.geometry, byRotation);
  }
  const key = [...rotation, ...scale].map((n) => n.toFixed(9)).join(",");
  let box = byRotation.get(key);
  if (!box) {
    box = rotatedBounds(model, rotation, scale);
    byRotation.set(key, box);
    if (byRotation.size > 32) byRotation.delete(byRotation.keys().next().value as string);
  }
  return box;
}

/** The z shift that puts the lowest point of a rotated model on the plate. */
export function dropToBed(rotated: Bounds): number {
  return -rotated.min[2];
}

export type PlacedTransform = {
  /** Where the pivot group goes (T above). */
  translation: Vec3;
  /** The pivot group's quaternion (R above). */
  rotation: Quat;
  /** The pivot group's scale (S above). */
  scale: Vec3;
  /** The mesh's offset inside the pivot (−c). */
  meshOffset: Vec3;
  /** The model's bbox on the plate, in slicer space. */
  world: Bounds;
  /** The rotated bbox about the origin (B above), for later moves. */
  rotated: Bounds;
};

/** Everything the viewer needs to draw a model at a placement. Pass `rotated` if you already have it. */
export function placeModel(model: Pick<LoadedModel, "geometry" | "bounds">, placement: Placement, rotated?: Bounds): PlacedTransform {
  const scale = placement.scale ?? UNIT_SCALE;
  const box = rotated ?? rotatedBoundsCached(model, placement.rotation, scale);
  const [x, y] = placement.position;
  const lift = dropToBed(box);
  const translation: Vec3 = [x - box.center[0], y - box.center[1], lift];
  const [cx, cy, cz] = model.bounds.center;
  return {
    translation,
    rotation: placement.rotation,
    scale,
    meshOffset: [-cx, -cy, -cz],
    world: boundsFrom(
      [box.min[0] + translation[0], box.min[1] + translation[1], 0],
      [box.max[0] + translation[0], box.max[1] + translation[1], box.max[2] + lift],
    ),
    rotated: box,
  };
}

/**
 * The placement as one 4×4 matrix, column-major (three's Matrix4.elements):
 * it maps raw mesh coordinates (as in the file) to plate coordinates (mm, Z
 * up, origin at the plate's front-left corner). That is T · R · S · translate(−c).
 * This is what goes to the slicer.
 */
export function placementMatrix(model: Pick<LoadedModel, "geometry" | "bounds">, placement: Placement, rotated?: Bounds): number[] {
  const placed = placeModel(model, placement, rotated);
  return matrixOf(placed);
}

/** The matrix of an already placed transform (see placementMatrix). */
export function matrixOf(placed: PlacedTransform): number[] {
  const m = new Matrix4().compose(
    new Vector3(...placed.translation),
    toQuaternion(placed.rotation),
    new Vector3(...placed.scale),
  );
  m.multiply(new Matrix4().makeTranslation(...placed.meshOffset));
  return [...m.elements];
}

/** The plate position of a pivot that was dragged to `translation` (inverse of placeModel). */
export function positionFromTranslation(translation: Vec3 | Vector3, rotated: Bounds): Vec2 {
  const [tx, ty] = Array.isArray(translation) ? translation : [translation.x, translation.y];
  return [tx + rotated.center[0], ty + rotated.center[1]];
}

/**
 * The rotation that turns a face of the model (normal `faceNormal` in raw mesh
 * coordinates) to point straight down (−Z), applied on top of `current`. The
 * turn is the shortest one, so the model keeps its heading where it can.
 * A stretched model's faces lean differently, so its normals are stretched
 * the other way (normals take the inverse scale).
 */
export function layFlatRotation(faceNormal: Vec3, current: Quat = IDENTITY_QUAT, scale: Vec3 = UNIT_SCALE): Quat {
  const q = toQuaternion(current);
  const n = new Vector3(faceNormal[0] / scale[0], faceNormal[1] / scale[1], faceNormal[2] / scale[2]).normalize().applyQuaternion(q);
  const turn = new Quaternion().setFromUnitVectors(n, new Vector3(0, 0, -1));
  return fromQuaternion(turn.multiply(q).normalize());
}

/** Euler degrees (three's "XYZ" order: rotate about X, then Y, then Z, each about the turned axes) to a quaternion. */
export function eulerDegToQuat([x, y, z]: Vec3): Quat {
  const e = new Euler(MathUtils.degToRad(x), MathUtils.degToRad(y), MathUtils.degToRad(z), "XYZ");
  return fromQuaternion(new Quaternion().setFromEuler(e));
}

/** A quaternion to Euler degrees ("XYZ"), rounded to 0.01° and with −0 cleaned up. */
export function quatToEulerDeg(q: Quat): Vec3 {
  const e = new Euler().setFromQuaternion(toQuaternion(q), "XYZ");
  const clean = (r: number) => {
    const d = Math.round(MathUtils.radToDeg(r) * 100) / 100;
    return Object.is(d, -0) || d === -180 ? Math.abs(d) : d;
  };
  return [clean(e.x), clean(e.y), clean(e.z)];
}

/** Two rotations the same to within ~0.01°? (q and −q are the same rotation.) */
export function sameRotation(a: Quat, b: Quat): boolean {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return dot > 1 - 1e-8;
}

/** Compose: turn by `by` (in plate axes) after `current`. */
export function rotateBy(current: Quat, by: Quat): Quat {
  return fromQuaternion(toQuaternion(by).multiply(toQuaternion(current)).normalize());
}

/** A quaternion from a three Quaternion. */
export function quatFrom(q: Quaternion): Quat {
  return fromQuaternion(q.clone().normalize());
}

/** The area-weighted normal of one triangle of a non-indexed geometry (raw coordinates). */
export function triangleNormal(geometry: BufferGeometry, triangle: number): Vec3 {
  const a = geometry.getAttribute("position").array;
  const i = triangle * 9;
  const ux = a[i + 3] - a[i];
  const uy = a[i + 4] - a[i + 1];
  const uz = a[i + 5] - a[i + 2];
  const vx = a[i + 6] - a[i];
  const vy = a[i + 7] - a[i + 1];
  const vz = a[i + 8] - a[i + 2];
  const n = new Vector3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx).normalize();
  return [n.x, n.y, n.z];
}
