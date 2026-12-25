import type { BufferGeometry } from "three";

/** A quaternion `[x, y, z, w]`, in slicer coordinates (same layout as three's `Quaternion.toArray()`). */
export type Quat = [number, number, number, number];
/** A point on the plate, in millimetres: `[x, y]`. */
export type Vec2 = [number, number];
/** A point or size in slicer space, in millimetres: `[x, y, z]`. */
export type Vec3 = [number, number, number];

export type ModelFormat = "stl" | "3mf";

/** An axis-aligned box in slicer space, in millimetres. */
export type Bounds = { min: Vec3; max: Vec3; size: Vec3; center: Vec3 };

/**
 * Where a model sits: its rotation about its own bbox centre, and the plate
 * point under the centre of its rotated bbox. `scale` stretches it along its
 * own axes before it turns; none means as the file has it.
 */
export type Placement = { rotation: Quat; position: Vec2; scale?: Vec3 };

/**
 * One mesh object of a 3MF, as it lands in the merged geometry. Triangles
 * `triangleStart … triangleStart + triangleCount - 1` of the merged geometry are
 * that object's triangles, in the order its `<triangles>` lists them. An STL is
 * one part covering every triangle.
 */
export type ModelPart = {
  /** The 3MF object id of the mesh (the leaf, not the component wrapper). `"0"` for an STL. */
  objectId: string;
  /** The model file inside the 3MF that holds the mesh, e.g. `3D/Objects/object_1.model`. Empty for an STL. */
  path: string;
  /** The object's `name`, or its build item's wrapper name, when the file gives one. */
  name?: string;
  /** Which `<build><item>` this instance came from (0-based). 0 for an STL. */
  buildItem: number;
  triangleStart: number;
  triangleCount: number;
};

/**
 * A model ready to draw. The geometry is non-indexed (three vertices per
 * triangle, triangle i at positions 9i … 9i+8), in slicer coordinates: Z up,
 * millimetres, exactly as the file places it. It has `position` and flat
 * per-face `normal` attributes.
 */
export type LoadedModel = {
  geometry: BufferGeometry;
  triangleCount: number;
  /** The raw bbox of the geometry as loaded (no placement applied). */
  bounds: Bounds;
  parts: ModelPart[];
};

/** Fetch and parse progress. `fraction` is 0–1 when known, `null` when the server sent no length. */
export type LoadProgress = { phase: "fetching" | "parsing"; fraction: number | null };
