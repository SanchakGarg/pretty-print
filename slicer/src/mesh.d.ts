/** Types for mesh.js, so the app's tests can import it. */
export declare function writePlate3mf(
  objects: Array<{
    mesh: { vertices: ArrayLike<number>; triangles: ArrayLike<number> };
    name?: string;
    transform?: number[];
    paint?: { enforce?: number[]; block?: number[]; colour?: { base?: number; slots?: Record<string, number[]> } };
    filament?: number;
  }>,
  plate?: Record<string, string> | null,
): Uint8Array;
