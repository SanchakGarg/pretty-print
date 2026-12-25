/**
 * Meshes in and out.
 *
 * Every model, STL or 3MF, is read into one indexed triangle list in a fixed
 * "canonical" order. That order matters: support painting is stored per
 * triangle index, so the web viewer paints on the canonical mesh (served by
 * POST /mesh as binary STL) and the slice reads the same indices back.
 *
 *   STL  — triangles in file order.
 *   3MF  — build items in document order; for each, the object's own mesh
 *          triangles in order, or its components depth-first in order.
 *          Transforms (component, then item) and the unit are baked in.
 */
import fs from "node:fs";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { colourByTriangle, encodeColourState } from "./paint.js";

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Merges identical vertices so the slicer sees a closed solid, not a soup. */
class MeshBuilder {
  constructor() {
    this.index = new Map();
    this.vertices = [];
    this.triangles = [];
  }
  vertex(x, y, z) {
    // Exact float equality is what STL exporters produce for shared corners.
    const key = `${x},${y},${z}`;
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.vertices.length / 3;
      this.vertices.push(x, y, z);
      this.index.set(key, i);
    }
    return i;
  }
  triangle(a, b, c) {
    this.triangles.push(a, b, c);
  }
  done() {
    return { vertices: Float64Array.from(this.vertices), triangles: Uint32Array.from(this.triangles) };
  }
}

function readStl(buffer) {
  const mesh = new MeshBuilder();
  const binaryCount = buffer.length >= 84 ? buffer.readUInt32LE(80) : -1;
  if (binaryCount >= 0 && 84 + binaryCount * 50 === buffer.length) {
    for (let t = 0; t < binaryCount; t++) {
      const o = 84 + t * 50 + 12; // skip the normal
      const ids = [0, 1, 2].map((k) =>
        mesh.vertex(buffer.readFloatLE(o + k * 12), buffer.readFloatLE(o + k * 12 + 4), buffer.readFloatLE(o + k * 12 + 8)),
      );
      mesh.triangle(ids[0], ids[1], ids[2]);
    }
    return mesh.done();
  }
  const text = buffer.toString("latin1");
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  const corner = [];
  for (let m; (m = re.exec(text)); ) {
    corner.push(mesh.vertex(Number(m[1]), Number(m[2]), Number(m[3])));
    if (corner.length === 3) {
      mesh.triangle(corner[0], corner[1], corner[2]);
      corner.length = 0;
    }
  }
  return mesh.done();
}

const UNIT_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

/** 3MF "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" (row vectors: p' = p·M). */
function parseTransform(text) {
  if (!text) return null;
  const n = text.trim().split(/\s+/).map(Number);
  return n.length === 12 && n.every(Number.isFinite) ? n : null;
}
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
/** a then b: p·A·B */
function compose(a, b) {
  const out = new Array(12);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c] + (r === 3 ? b[9 + c] : 0);
    }
  }
  return out;
}
function apply(m, x, y, z) {
  return [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
}

const attr = (tag, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return m ? m[1] : null;
};

/** One model part (a .model file): its unit and objects by id. */
function parseModelXml(xml) {
  const unit = UNIT_MM[attr(/<model\b[^>]*>/.exec(xml)?.[0] ?? "", "unit") ?? "millimeter"] ?? 1;
  const objects = new Map();
  const objectRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  for (let m; (m = objectRe.exec(xml)); ) {
    const id = attr(m[1], "id");
    const body = m[2];
    const meshMatch = /<mesh\b[^>]*>([\s\S]*?)<\/mesh>/.exec(body);
    if (meshMatch) {
      const v = [];
      for (const vm of meshMatch[1].matchAll(/<vertex\b([^>]*)\/?>/g)) {
        v.push(Number(attr(vm[1], "x")), Number(attr(vm[1], "y")), Number(attr(vm[1], "z")));
      }
      const t = [];
      for (const tm of meshMatch[1].matchAll(/<triangle\b([^>]*)\/?>/g)) {
        t.push(Number(attr(tm[1], "v1")), Number(attr(tm[1], "v2")), Number(attr(tm[1], "v3")));
      }
      objects.set(id, { mesh: { v, t } });
      continue;
    }
    const components = [];
    for (const cm of body.matchAll(/<component\b([^>]*)\/?>/g)) {
      components.push({
        objectId: attr(cm[1], "objectid"),
        path: attr(cm[1], "p:path"),
        transform: parseTransform(attr(cm[1], "transform")),
      });
    }
    objects.set(id, { components });
  }
  const items = [];
  const build = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(xml)?.[1] ?? "";
  for (const im of build.matchAll(/<item\b([^>]*)\/?>/g)) {
    items.push({ objectId: attr(im[1], "objectid"), transform: parseTransform(attr(im[1], "transform")) });
  }
  return { unit, objects, items };
}

function read3mf(buffer) {
  const files = unzipSync(new Uint8Array(buffer));
  const text = (name) => {
    const key = Object.keys(files).find((k) => k.toLowerCase() === name.replace(/^\//, "").toLowerCase());
    return key ? strFromU8(files[key]) : null;
  };
  const rels = text("_rels/.rels") ?? "";
  const start =
    /<Relationship\b[^>]*Type="[^"]*3dmodel"[^>]*>/i.exec(rels)?.[0].match(/Target="([^"]+)"/)?.[1] ?? "/3D/3dmodel.model";
  const parts = new Map();
  const part = (p) => {
    const key = p.replace(/^\//, "");
    if (!parts.has(key)) {
      const xml = text(key);
      if (!xml) throw Object.assign(new Error(`3MF is missing ${p}`), { status: 422 });
      parts.set(key, parseModelXml(xml));
    }
    return parts.get(key);
  };

  const root = part(start);
  const mesh = new MeshBuilder();
  const walk = (partKey, objectId, transform, depth) => {
    if (depth > 16) throw Object.assign(new Error("3MF components nest too deep"), { status: 422 });
    const model = part(partKey);
    const object = model.objects.get(objectId);
    if (!object) return;
    const scale = model.unit;
    if (object.mesh) {
      const { v, t } = object.mesh;
      const ids = new Array(v.length / 3);
      for (let i = 0; i < v.length; i += 3) {
        const [x, y, z] = apply(transform, v[i] * scale, v[i + 1] * scale, v[i + 2] * scale);
        ids[i / 3] = mesh.vertex(x, y, z);
      }
      for (let i = 0; i < t.length; i += 3) mesh.triangle(ids[t[i]], ids[t[i + 1]], ids[t[i + 2]]);
      return;
    }
    for (const c of object.components) {
      const local = c.transform ? c.transform.map((n, i) => (i >= 9 ? n * scale : n)) : IDENTITY;
      walk(c.path ? c.path.replace(/^\//, "") : partKey, c.objectId, compose(local, transform), depth + 1);
    }
  };
  const startKey = start.replace(/^\//, "");
  const items = root.items.length ? root.items : [...root.objects.keys()].map((objectId) => ({ objectId, transform: null }));
  for (const item of items) {
    const t = item.transform ? item.transform.map((n, i) => (i >= 9 ? n * root.unit : n)) : IDENTITY;
    walk(startKey, item.objectId, t, 0);
  }
  const done = mesh.done();
  if (done.triangles.length === 0) throw Object.assign(new Error("No triangles found in the 3MF"), { status: 422 });
  return done;
}

/** Any supported model file → canonical { vertices, triangles }. */
export function readMesh(file) {
  const buffer = fs.readFileSync(file);
  const isZip = buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50;
  return isZip ? read3mf(buffer) : readStl(buffer);
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** Canonical mesh → binary STL, for the viewer to paint on. */
export function toBinaryStl({ vertices, triangles }) {
  const count = triangles.length / 3;
  const out = Buffer.alloc(84 + count * 50);
  out.write("pretty-print canonical mesh", 0, "latin1");
  out.writeUInt32LE(count, 80);
  for (let t = 0; t < count; t++) {
    const o = 84 + t * 50;
    const p = [0, 1, 2].map((k) => {
      const i = triangles[t * 3 + k] * 3;
      return [vertices[i], vertices[i + 1], vertices[i + 2]];
    });
    const u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    const w = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...n) || 1;
    out.writeFloatLE(n[0] / len, o);
    out.writeFloatLE(n[1] / len, o + 4);
    out.writeFloatLE(n[2] / len, o + 8);
    for (let k = 0; k < 3; k++) {
      out.writeFloatLE(p[k][0], o + 12 + k * 12);
      out.writeFloatLE(p[k][1], o + 16 + k * 12);
      out.writeFloatLE(p[k][2], o + 20 + k * 12);
    }
  }
  return out;
}

/**
 * Bambu/Prusa triangle-selector code for an unsplit triangle: two bits of
 * "split sides" (0) then two bits of state, as one hex nibble.
 * 1 = enforcer → "4", 2 = blocker → "8".
 */
const PAINT = { enforce: "4", block: "8" };

/** Column-major 4×4 (three.js Matrix4.elements) applied to a point. */
function applyColumnMajor(e, x, y, z) {
  return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
}

const fmt = (n) => (Math.abs(n) < 1e-9 ? "0" : String(Math.round(n * 1e6) / 1e6));
const xmlEscape = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

/**
 * Plate objects → a plain 3MF the CLI loads as models.
 *
 * Each object: { mesh, name, transform?: number[16] column-major, mm, Z up,
 * paint?: { enforce?: number[], block?: number[], colour?: { slots: { "2": number[] } } } (canonical
 * triangle indices; colour is painted filament slots, written as paint_color),
 * filament?: 1-based filament slot the whole object prints in (its `extruder`) }. Transforms are baked into the vertices, so
 * placement survives loading whatever the loader thinks of build-item matrices.
 *
 * The CLI refuses --load-filament-ids and --clone-objects for 3MF input, so
 * copies are written out as separate objects (by the caller) and each
 * object's filament goes in Metadata/model_settings.config, as Bambu Studio
 * stores it.
 */
export function writePlate3mf(objects, plate = null) {
  const parts = [];
  objects.forEach((object, index) => {
    const { vertices, triangles } = object.mesh;
    const e = object.transform && object.transform.length === 16 ? object.transform : null;
    const paint = new Map();
    for (const t of object.paint?.enforce ?? []) paint.set(t, PAINT.enforce);
    for (const t of object.paint?.block ?? []) paint.set(t, PAINT.block); // a blocker wins
    // Painted colours: a triangle may have a support paint and a colour at once.
    const colours = new Map([...colourByTriangle(object.paint?.colour)].map(([t, slot]) => [t, encodeColourState(slot)]));

    const vxml = [];
    for (let i = 0; i < vertices.length; i += 3) {
      const [x, y, z] = e ? applyColumnMajor(e, vertices[i], vertices[i + 1], vertices[i + 2]) : [vertices[i], vertices[i + 1], vertices[i + 2]];
      vxml.push(`<vertex x="${fmt(x)}" y="${fmt(y)}" z="${fmt(z)}"/>`);
    }
    // A mirroring transform flips every face inside out; swap winding back.
    const det = e ? e[0] * (e[5] * e[10] - e[9] * e[6]) - e[4] * (e[1] * e[10] - e[9] * e[2]) + e[8] * (e[1] * e[6] - e[5] * e[2]) : 1;
    const txml = [];
    for (let t = 0; t < triangles.length / 3; t++) {
      const [a, b, c] = [triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]];
      const p = paint.get(t);
      const k = colours.get(t);
      const [v2, v3] = det < 0 ? [c, b] : [b, c];
      txml.push(`<triangle v1="${a}" v2="${v2}" v3="${v3}"${p ? ` paint_supports="${p}"` : ""}${k ? ` paint_color="${k}"` : ""}/>`);
    }
    parts.push(
      `<object id="${index + 1}" type="model" name="${xmlEscape(object.name ?? `object ${index + 1}`)}"><mesh><vertices>${vxml.join("")}</vertices><triangles>${txml.join("")}</triangles></mesh></object>`,
    );
  });
  const build = objects.map((_, i) => `<item objectid="${i + 1}"/>`).join("");
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${parts.join("")}</resources><build>${build}</build></model>`;

  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>${objects
    .map(
      (o, i) =>
        `<object id="${i + 1}"><metadata key="name" value="${xmlEscape(o.name ?? `object ${i + 1}`)}"/><metadata key="extruder" value="${Math.max(1, Number(o.filament) || 1)}"/></object>`,
    )
    .join("")}${plate ? `<plate><metadata key="plater_id" value="1"/>${Object.entries(plate).map(([k, v]) => `<metadata key="${xmlEscape(k)}" value="${xmlEscape(String(v))}"/>`).join("")}</plate>` : ""}</config>`;

  return zipSync(
    {
      "Metadata/model_settings.config": strToU8(settings),
      "[Content_Types].xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
      ),
      "_rels/.rels": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
      ),
      "3D/3dmodel.model": strToU8(model),
    },
    // Stored, not deflated: the CLI reads it from the same disk a moment later,
    // and deflating a big plate in JS took longer than slicing it.
    { level: 0 },
  );
}

// ---------------------------------------------------------------------------
// Refinement for painting
// ---------------------------------------------------------------------------

/** Painting is per triangle, so big flat faces need more of them. */
const PAINT_EDGE_MM = 3;
const PAINT_TRIANGLE_BUDGET = 150_000;

/** One even 1→4 split: every edge's midpoint is shared, so the mesh stays watertight. */
function subdivide({ vertices, triangles }) {
  const v = Array.from(vertices);
  const mids = new Map();
  const mid = (a, b) => {
    const k = a < b ? `${a}_${b}` : `${b}_${a}`;
    let i = mids.get(k);
    if (i === undefined) {
      i = v.length / 3;
      v.push((v[a * 3] + v[b * 3]) / 2, (v[a * 3 + 1] + v[b * 3 + 1]) / 2, (v[a * 3 + 2] + v[b * 3 + 2]) / 2);
      mids.set(k, i);
    }
    return i;
  };
  const t = [];
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]];
    const ab = mid(a, b);
    const bc = mid(b, c);
    const ca = mid(c, a);
    t.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  return { vertices: Float64Array.from(v), triangles: Uint32Array.from(t) };
}

/** The 90th-percentile longest edge: a few slivers should not force a split. */
function longEdge({ vertices, triangles }) {
  const lengths = [];
  for (let i = 0; i < triangles.length; i += 3) {
    let longest = 0;
    for (let k = 0; k < 3; k++) {
      const a = triangles[i + k] * 3;
      const b = triangles[i + ((k + 1) % 3)] * 3;
      longest = Math.max(longest, Math.hypot(vertices[a] - vertices[b], vertices[a + 1] - vertices[b + 1], vertices[a + 2] - vertices[b + 2]));
    }
    lengths.push(longest);
  }
  lengths.sort((x, y) => x - y);
  return lengths[Math.floor(lengths.length * 0.9)] ?? 0;
}

/**
 * The canonical mesh: the file's triangles, evenly subdivided until most
 * edges are under 3 mm or another split would pass 150k triangles. Same
 * input, same output, so the viewer's paint indices match the slice.
 */
export function readCanonicalMesh(file) {
  let mesh = readMesh(file);
  while (mesh.triangles.length / 3 * 4 <= PAINT_TRIANGLE_BUDGET && longEdge(mesh) > PAINT_EDGE_MM) {
    mesh = subdivide(mesh);
  }
  return mesh;
}
