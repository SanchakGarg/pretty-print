/**
 * Binary STL from non-indexed triangles (positions: x y z per corner, three corners a triangle).
 * Flat normals from the winding; coordinates are written as they are, no recentering.
 */
export function writeStl(positions: ArrayLike<number>, name = "pretty-print"): Uint8Array {
  const triangles = Math.floor(positions.length / 9);
  const out = new Uint8Array(84 + triangles * 50);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode(name.slice(0, 79)), 0);
  view.setUint32(80, triangles, true);
  let at = 84;
  for (let t = 0; t < triangles; t += 1) {
    const p = t * 9;
    const ux = positions[p + 3] - positions[p];
    const uy = positions[p + 4] - positions[p + 1];
    const uz = positions[p + 5] - positions[p + 2];
    const vx = positions[p + 6] - positions[p];
    const vy = positions[p + 7] - positions[p + 1];
    const vz = positions[p + 8] - positions[p + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    view.setFloat32(at, nx, true);
    view.setFloat32(at + 4, ny, true);
    view.setFloat32(at + 8, nz, true);
    for (let i = 0; i < 9; i += 1) view.setFloat32(at + 12 + i * 4, positions[p + i], true);
    at += 50;
  }
  return out;
}
