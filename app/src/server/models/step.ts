import { createRequire } from "node:module";

import { uniqueNames } from "@shared/geometry/pieces";
import { write3mf, type MeshObject } from "./write-3mf";

/*
 * STEP to 3MF with OpenCascade (occt-import-js, WASM). Each solid becomes one
 * named object, so a STEP assembly keeps its bodies apart. Sizes come out in
 * millimetres whatever unit the file was drawn in.
 */

type OcctMesh = { name?: string; attributes: { position: { array: ArrayLike<number> } }; index: { array: ArrayLike<number> } };
type OcctNode = { name?: string; meshes?: number[]; children?: OcctNode[] };
type OcctResult = { success: boolean; root?: OcctNode; meshes?: OcctMesh[] };
type Occt = { ReadStepFile(content: Uint8Array, params: object | null): OcctResult };

/** How finely curves are cut into triangles: absolute millimetres off the true surface, and radians between neighbours. */
export const TESSELLATION = { linearUnit: "millimeter", linearDeflectionType: "absolute_value", linearDeflection: 0.02, angularDeflection: 0.2 } as const;
/** Cut coarser, once, when the fine cut comes out past this many triangles. */
const COARSE = { ...TESSELLATION, linearDeflection: 0.1, angularDeflection: 0.5 } as const;
const MAX_TRIANGLES = 3_000_000;

let loading: Promise<Occt> | null = null;
function occt(): Promise<Occt> {
  // The package is CommonJS and loads its .wasm from beside itself.
  loading ??= (createRequire(import.meta.url)("occt-import-js") as () => Promise<Occt>)();
  return loading;
}

/** Names the library gives every solid when the file names none. */
const GENERIC = /^(solid|shell|body|manifold_solid_brep|faceted_brep|open shell|part|mesh|object)?\s*\d*$/i;

/** A name per mesh: its own when it says something, else the nearest assembly node that holds it. */
function namesOf(result: OcctResult, meshes: OcctMesh[]): string[] {
  const fromTree = new Map<number, string>();
  const walk = (node: OcctNode) => {
    const own = node.meshes ?? [];
    const label = (node.name ?? "").trim();
    if (label && own.length > 0) own.forEach((mesh, i) => fromTree.set(mesh, own.length === 1 ? label : `${label} ${i + 1}`));
    node.children?.forEach(walk);
  };
  if (result.root) walk(result.root);
  const names = meshes.map((mesh, i) => {
    const own = (mesh.name ?? "").trim();
    return own && !GENERIC.test(own) ? own : (fromTree.get(i) ?? (own && !/^solid$/i.test(own) ? own : ""));
  });
  let blank = 0;
  return uniqueNames(names.map((n) => n || `Body ${(blank += 1)}`));
}

/** The 3MF for a STEP file's bytes. Throws an Error that says why when it cannot. */
export async function stepTo3mf(bytes: Uint8Array): Promise<Uint8Array> {
  const lib = await occt();
  let result: OcctResult;
  try {
    result = lib.ReadStepFile(bytes, TESSELLATION);
    const total = (result.meshes ?? []).reduce((n, m) => n + m.index.array.length / 3, 0);
    if (result.success && total > MAX_TRIANGLES) result = lib.ReadStepFile(bytes, COARSE);
  } catch (error) {
    throw new Error(`the file could not be read (${(error as Error).message})`);
  }
  if (!result.success) throw new Error("it is not a STEP file the reader understands.");
  const all = result.meshes ?? [];
  const names = namesOf(result, all);
  const objects: MeshObject[] = all.flatMap((m, i) => (m.index.array.length >= 3 ? [{ name: names[i]!, vertices: m.attributes.position.array, triangles: m.index.array }] : []));
  if (objects.length === 0) throw new Error("it has no solid bodies in it (only surfaces or wires, or nothing).");
  return write3mf(objects);
}
