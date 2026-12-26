import { unzipSync, strFromU8 } from "fflate";

/*
 * Reading an arranged 3MF back, and turning what the arranger did into our
 * matrices. Bambu Studio re-centres every mesh on load (its vertices come out
 * round the middle of the bounding box) and puts the position in the build
 * item, so a transform cannot be read straight off the file. Instead each
 * object's vertices are put back into plate space and compared with where
 * they were sent: the arranger only slides objects and turns them round Z,
 * so the difference is one turn and one shift.
 */

const attrs = (tag) => {
  const out = {};
  for (const [, key, value] of tag.matchAll(/([\w:]+)="([^"]*)"/g)) out[key] = value;
  return out;
};

/** A 3MF transform (nine matrix numbers, then the shift) applied to a point. Row-vector convention. */
function applyItem(m, x, y, z) {
  return [m[0] * x + m[3] * y + m[6] * z + m[9], m[1] * x + m[4] * y + m[7] * z + m[10], m[2] * x + m[5] * y + m[8] * z + m[11]];
}

/** a then b, both 3MF transforms. */
function compose(a, b) {
  const out = new Array(12).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  const t = applyItem(b, a[9], a[10], a[11]);
  out[9] = t[0];
  out[10] = t[1];
  out[11] = t[2];
  return out;
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const numbers = (text) => (text ? text.trim().split(/\s+/).map(Number) : IDENTITY);

/**
 * An exported 3MF → one entry per build item, in file order:
 *   { name, plate, vertices }   vertices in plate space (Float64Array, x y z …)
 * `plate` counts from 1: 2 or more is a plate the arranger had to add.
 */
export function readArranged(buffer) {
  const files = unzipSync(new Uint8Array(buffer));
  const text = (name) => (files[name] ? strFromU8(files[name]) : "");
  const models = new Map();
  const model = (path) => {
    const key = path.replace(/^\//, "");
    if (!models.has(key)) {
      const xml = text(key);
      const objects = new Map();
      for (const [, open, body] of xml.matchAll(/<object ([^>]*)>([\s\S]*?)<\/object>/g)) {
        const { id } = attrs(open);
        const vertices = [...body.matchAll(/<vertex ([^>]*)\/>/g)].flatMap(([, a]) => {
          const v = attrs(a);
          return [Number(v.x), Number(v.y), Number(v.z)];
        });
        const components = [...body.matchAll(/<component ([^>]*)\/>/g)].map(([, a]) => {
          const c = attrs(a);
          return { path: c["p:path"] ?? null, objectId: c.objectid, transform: numbers(c.transform) };
        });
        objects.set(id, { vertices, components });
      }
      models.set(key, objects);
    }
    return models.get(key);
  };

  const main = text("3D/3dmodel.model");
  const root = model("3D/3dmodel.model");
  const walk = (inPath, objectId, transform, out, depth = 0) => {
    const object = model(inPath).get(objectId);
    if (!object || depth > 8) return;
    for (let i = 0; i < object.vertices.length; i += 3) out.push(...applyItem(transform, object.vertices[i], object.vertices[i + 1], object.vertices[i + 2]));
    for (const c of object.components) walk(c.path ?? inPath, c.objectId, compose(c.transform, transform), out, depth + 1);
  };

  // Names and plates, from Metadata/model_settings.config.
  const settings = text("Metadata/model_settings.config");
  const names = new Map();
  for (const [, id, body] of settings.matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)(?=<object |<plate>|<\/config>)/g)) {
    const m = body.match(/<metadata key="name" value="([^"]*)"/);
    if (m) names.set(id, m[1]);
  }
  const plateOf = new Map();
  for (const [, body] of settings.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
    const plate = Number(body.match(/key="plater_id" value="(\d+)"/)?.[1] ?? 1);
    for (const [, id] of body.matchAll(/<metadata key="object_id" value="(\d+)"/g)) plateOf.set(id, plate);
  }

  const build = main.match(/<build[\s\S]*?<\/build>/)?.[0] ?? "";
  return [...build.matchAll(/<item ([^>]*)\/>/g)].map(([, a]) => {
    const item = attrs(a);
    const vertices = [];
    walk("3D/3dmodel.model", item.objectid, numbers(item.transform), vertices);
    return { name: names.get(item.objectid) ?? "", plate: plateOf.get(item.objectid) ?? 1, vertices: Float64Array.from(vertices) };
  });
}

/**
 * How the arranger moved one object: the same vertices before and after,
 * as { angle, shift: [x, y, z] } where a point p goes to Rz(angle)·p + shift
 * (a least-squares fit of a turn about Z, so tilts cannot sneak in).
 * `residual` is the worst vertex the fit missed, in mm; big means the
 * vertices did not correspond.
 */
export function movement(before, after) {
  const n = before.length / 3;
  if (n === 0 || after.length !== before.length) throw new Error("The arranged model does not match the one that was sent");
  const mean = (v) => [0, 1, 2].map((a) => { let s = 0; for (let i = a; i < v.length; i += 3) s += v[i]; return s / n; });
  const cb = mean(before);
  const ca = mean(after);
  let dot = 0;
  let cross = 0;
  for (let i = 0; i < before.length; i += 3) {
    const bx = before[i] - cb[0];
    const by = before[i + 1] - cb[1];
    const ax = after[i] - ca[0];
    const ay = after[i + 1] - ca[1];
    dot += bx * ax + by * ay;
    cross += bx * ay - by * ax;
  }
  const angle = Math.atan2(cross, dot);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const shift = [ca[0] - (c * cb[0] - s * cb[1]), ca[1] - (s * cb[0] + c * cb[1]), ca[2] - cb[2]];
  let residual = 0;
  for (let i = 0; i < before.length; i += 3) {
    const x = c * before[i] - s * before[i + 1] + shift[0];
    const y = s * before[i] + c * before[i + 1] + shift[1];
    residual = Math.max(residual, Math.hypot(x - after[i], y - after[i + 1], before[i + 2] + shift[2] - after[i + 2]));
  }
  return { angle, shift, residual };
}

/**
 * Our matrix (raw mesh → plate, column-major) after the object was moved:
 * the movement applied on top of where it was. A tilt stays in the matrix
 * untouched, since the turn is about Z and comes after it.
 */
export function moved(matrix, { angle, shift }) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const m = matrix.slice();
  // Rz acts on each column's x and y; the shift only on the last column.
  for (let col = 0; col < 4; col++) {
    const x = matrix[col * 4];
    const y = matrix[col * 4 + 1];
    m[col * 4] = c * x - s * y;
    m[col * 4 + 1] = s * x + c * y;
  }
  m[12] += shift[0];
  m[13] += shift[1];
  m[14] += shift[2];
  return m;
}

/**
 * The matrix (column-major, raw mesh → plate) that takes the raw vertices to where they came back, for a
 * move that may tilt as well as turn and slide (Auto orient). A least-squares fit of an affine map over the
 * same vertices, worked from their middle so big plate numbers do not swamp it. `residual` is the worst
 * vertex it missed, in mm: big means the vertices did not correspond.
 */
export function fitMatrix(raw, after) {
  const n = raw.length / 3;
  if (n < 4 || after.length !== raw.length) throw new Error("The oriented model does not match the one that was sent");
  const c = [0, 1, 2].map((a) => { let s = 0; for (let i = a; i < raw.length; i += 3) s += raw[i]; return s / n; });
  // S = Σ p pᵀ and B = Σ p qᵀ, with p = (x−c, 1) and q the vertex after.
  const S = Array.from({ length: 4 }, () => new Array(4).fill(0));
  const B = Array.from({ length: 4 }, () => new Array(3).fill(0));
  for (let i = 0; i < raw.length; i += 3) {
    const p = [raw[i] - c[0], raw[i + 1] - c[1], raw[i + 2] - c[2], 1];
    for (let r = 0; r < 4; r++) {
      for (let k = 0; k < 4; k++) S[r][k] += p[r] * p[k];
      for (let a = 0; a < 3; a++) B[r][a] += p[r] * after[i + a];
    }
  }
  // Solve S·W = B by Gauss–Jordan with partial pivoting: W's columns are the rows of the map.
  const A = S.map((row, r) => [...row, ...B[r]]);
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    for (let r = col + 1; r < 4; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    if (Math.abs(A[pivot][col]) < 1e-9) throw new Error("The model is too flat to tell how it was turned");
    [A[col], A[pivot]] = [A[pivot], A[col]];
    const d = A[col][col];
    for (let k = 0; k < 7; k++) A[col][k] /= d;
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = A[r][col];
      if (f !== 0) for (let k = 0; k < 7; k++) A[r][k] -= f * A[col][k];
    }
  }
  // Row a of the map: A[0..2][4+a] the linear part (for x−c), A[3][4+a] the shift; fold c back into the shift.
  const m = new Array(16).fill(0);
  for (let a = 0; a < 3; a++) {
    const lin = [A[0][4 + a], A[1][4 + a], A[2][4 + a]];
    m[a] = lin[0];
    m[4 + a] = lin[1];
    m[8 + a] = lin[2];
    m[12 + a] = A[3][4 + a] - (lin[0] * c[0] + lin[1] * c[1] + lin[2] * c[2]);
  }
  m[15] = 1;
  let residual = 0;
  for (let i = 0; i < raw.length; i += 3) {
    const [x, y, z] = [raw[i], raw[i + 1], raw[i + 2]];
    for (let a = 0; a < 3; a++) {
      const v = m[a] * x + m[4 + a] * y + m[8 + a] * z + m[12 + a];
      residual = Math.max(residual, Math.abs(v - after[i + a]));
    }
  }
  return { matrix: m, residual };
}
