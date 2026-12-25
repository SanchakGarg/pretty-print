import { Color, DoubleSide, BackSide, NotEqualStencilFunc, ReplaceStencilOp, BufferAttribute, BufferGeometry, Group, Mesh, ShaderMaterial, Vector2, type Object3D, type WebGLRenderer } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

/*
 * Models drawn with markers: three flat tones, hatching in the shade, a thick
 * ink line round the outside and a thinner one along sharp edges.
 */

const INK = "#17142e";
const PICKED = "#ff3d7f";
const WRONG = "#c4122f";
/** Edges sharper than this get a line; anything flatter shades as one curve. */
const CREASE = Math.cos((34 * Math.PI) / 180);

type Prepared = { creases: LineSegmentsGeometry | null };
const prepared = new WeakMap<BufferGeometry, Prepared>();

/**
 * Get a loaded model ready to be drawn. Models come as loose triangles, so
 * this finds which corners touch, then gives the geometry normals that are
 * smooth across curves (`normal`), normals that agree at every corner so the
 * outline has no gaps (`around`), and the list of sharp edges. Triangles keep
 * their order. Done once per geometry.
 */
export function prepareInk(geometry: BufferGeometry): Prepared {
  const done = prepared.get(geometry);
  if (done) return done;

  const p = geometry.getAttribute("position").array;
  const corners = p.length / 3;
  const triangles = Math.floor(corners / 3);

  // Same place (to a micron-ish grid) = same corner. Open-addressed hash table.
  let bits = 4;
  while (1 << bits < corners * 1.6) bits += 1;
  const mask = (1 << bits) - 1;
  const table = new Int32Array(1 << bits).fill(-1);
  const same = new Int32Array(corners);
  const grid = new Int32Array(corners * 3);
  for (let i = 0; i < corners * 3; i += 1) grid[i] = Math.round(p[i]! * 1000);
  for (let v = 0; v < corners; v += 1) {
    const x = grid[v * 3]!;
    const y = grid[v * 3 + 1]!;
    const z = grid[v * 3 + 2]!;
    let slot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    for (;;) {
      const other = table[slot]!;
      if (other < 0) {
        table[slot] = v;
        same[v] = v;
        break;
      }
      if (grid[other * 3] === x && grid[other * 3 + 1] === y && grid[other * 3 + 2] === z) {
        same[v] = other;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }

  // Face normals: unit for angles, area-weighted for averaging.
  const unit = new Float32Array(triangles * 3);
  const weighted = new Float32Array(triangles * 3);
  for (let t = 0; t < triangles; t += 1) {
    const i = t * 9;
    const ux = p[i + 3]! - p[i]!;
    const uy = p[i + 4]! - p[i + 1]!;
    const uz = p[i + 5]! - p[i + 2]!;
    const vx = p[i + 6]! - p[i]!;
    const vy = p[i + 7]! - p[i + 1]!;
    const vz = p[i + 8]! - p[i + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    weighted.set([nx, ny, nz], t * 3);
    unit.set([nx / length, ny / length, nz / length], t * 3);
  }

  // Corners at the same place, as linked lists.
  const next = new Int32Array(corners).fill(-1);
  const head = new Int32Array(corners).fill(-1);
  for (let v = 0; v < triangles * 3; v += 1) {
    next[v] = head[same[v]!]!;
    head[same[v]!] = v;
  }

  const normal = new Float32Array(corners * 3);
  const around = new Float32Array(corners * 3);
  for (let v = 0; v < triangles * 3; v += 1) {
    const f = Math.floor(v / 3) * 3;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let ax = 0;
    let ay = 0;
    let az = 0;
    for (let o = head[same[v]!]!; o >= 0; o = next[o]!) {
      const g = Math.floor(o / 3) * 3;
      ax += unit[g]!;
      ay += unit[g + 1]!;
      az += unit[g + 2]!;
      if (unit[f]! * unit[g]! + unit[f + 1]! * unit[g + 1]! + unit[f + 2]! * unit[g + 2]! >= CREASE) {
        sx += weighted[g]!;
        sy += weighted[g + 1]!;
        sz += weighted[g + 2]!;
      }
    }
    const s = Math.hypot(sx, sy, sz) || 1;
    const a = Math.hypot(ax, ay, az) || 1;
    normal.set([sx / s, sy / s, sz / s], v * 3);
    around.set([ax / a, ay / a, az / a], v * 3);
  }
  geometry.setAttribute("normal", new BufferAttribute(normal, 3));
  geometry.setAttribute("around", new BufferAttribute(around, 3));

  // Sharp edges: two faces meeting at an angle, or an edge with only one face.
  const open = new Map<number, number>();
  const lines: number[] = [];
  const add = (a: number, b: number) => lines.push(p[a * 3]!, p[a * 3 + 1]!, p[a * 3 + 2]!, p[b * 3]!, p[b * 3 + 1]!, p[b * 3 + 2]!);
  for (let t = 0; t < triangles; t += 1) {
    for (let k = 0; k < 3; k += 1) {
      const a = same[t * 3 + k]!;
      const b = same[t * 3 + ((k + 1) % 3)]!;
      if (a === b) continue;
      const key = a < b ? a * corners + b : b * corners + a;
      const other = open.get(key);
      if (other === undefined) {
        open.set(key, t);
        continue;
      }
      open.delete(key);
      const f = t * 3;
      const g = other * 3;
      if (unit[f]! * unit[g]! + unit[f + 1]! * unit[g + 1]! + unit[f + 2]! * unit[g + 2]! < CREASE) add(a, b);
    }
  }
  for (const key of open.keys()) add(Math.floor(key / corners), key % corners);

  // A model that is all creases (a scan, a screw thread) would drown in ink.
  const count = lines.length / 6;
  const creases = count > 0 && count < 60_000 ? new LineSegmentsGeometry().setPositions(lines) : null;
  const result = { creases };
  prepared.set(geometry, result);
  geometry.addEventListener("dispose", () => {
    creases?.dispose();
    prepared.delete(geometry);
  });
  return result;
}

/**
 * The plastic's colour, a little more vivid, like a marker. Black plastic is
 * drawn as a deep grey, or the ink lines would vanish into it.
 */
export function drawnColour(hex: string): Color {
  const c = new Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  if (hsl.s > 0.08) c.setHSL(hsl.h, Math.min(1, hsl.s * 1.15), hsl.l);
  const { r, g, b } = c.clone().convertLinearToSRGB();
  const light = 0.299 * r + 0.587 * g + 0.114 * b;
  if (light < 0.3) c.lerp(new Color("#8d8d9c"), 0.42 - light);
  return c;
}

function tones(colour: string) {
  return new ShaderMaterial({
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1.5,
    polygonOffsetUnits: 1.5,
    uniforms: { colour: { value: drawnColour(colour) }, warn: { value: 0 }, scale: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      void main() {
        vNormal = normalMatrix * normal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 colour;
      uniform float warn;
      uniform float scale;
      varying vec3 vNormal;
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        // The light hangs over the viewer's left shoulder, whichever way the model turns.
        float l = dot(n, normalize(vec3(-0.45, 0.78, 0.55)));
        vec3 base = mix(colour, vec3(1.0, 0.09, 0.05), warn);
        float tone = l > 0.5 ? 1.0 : l > 0.02 ? 0.72 : 0.48;
        // Hatching where it is darkest.
        float stripe = mod(gl_FragCoord.x + gl_FragCoord.y * 0.9, 10.0 * scale);
        if (l <= 0.02 && stripe < 2.6 * scale) tone *= 0.42;
        gl_FragColor = vec4(base * tone + (l > 0.93 ? 0.12 : 0.0), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

function outline(width: number) {
  return new ShaderMaterial({
    side: BackSide,
    uniforms: { ink: { value: new Color(INK) }, width: { value: width }, size: { value: new Vector2(1, 1) } },
    vertexShader: /* glsl */ `
      attribute vec3 around;
      uniform float width;
      uniform vec2 size;
      void main() {
        vec4 at = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec2 out2 = (projectionMatrix * vec4(normalMatrix * around, 0.0)).xy * size;
        float len = length(out2);
        if (len > 0.0001) at.xy += (out2 / len) * width * 2.0 / size * at.w;
        gl_Position = at;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 ink;
      void main() {
        gl_FragColor = vec4(ink, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/** A flat cartoon shadow, thrown across the bed. It slides away as the model lifts. */
export function makeShadow(geometry: BufferGeometry): Mesh<BufferGeometry, ShaderMaterial> {
  const shadow = new Mesh(
    geometry,
    new ShaderMaterial({
      transparent: true,
      side: DoubleSide,
      // Each spot is darkened once, however many triangles lie over it. Needs a canvas with a stencil.
      depthWrite: false,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: NotEqualStencilFunc,
      stencilZPass: ReplaceStencilOp,
      vertexShader: /* glsl */ `
        void main() {
          vec4 at = modelMatrix * vec4(position, 1.0);
          at.xy += max(at.z, 0.0) * vec2(0.34, 0.2);
          at.z = 0.3;
          gl_Position = projectionMatrix * viewMatrix * at;
        }`,
      fragmentShader: /* glsl */ `
        void main() {
          gl_FragColor = vec4(0.09, 0.08, 0.18, 0.2);
        }`,
    }),
  );
  shadow.raycast = () => {};
  shadow.frustumCulled = false;
  return shadow;
}

export type InkModel = {
  /** Holds the meshes. Position and turn this, or put it in a group. */
  object: Group;
  /** The mesh to point at: its triangles are in the file's order. */
  body: Mesh;
  setColour(hex: string): void;
  /** plain, picked (a thick pink line), or wrong (red). */
  setLook(look: "plain" | "picked" | "wrong"): void;
  /** Free this model's materials. The geometry belongs to the load cache. */
  dispose(): void;
};

const LINE = 2.6;

/** One drawn model. Many can share a geometry, so copies are cheap. */
export function makeInkModel(geometry: BufferGeometry, colour: string): InkModel {
  const { creases } = prepareInk(geometry);
  const fill = tones(colour);
  const ink = outline(LINE);
  const body = new Mesh(geometry, fill);
  const shell = new Mesh(geometry, ink);
  shell.raycast = () => {};
  const object = new Group();
  object.add(shell, body);

  const buffer = new Vector2();
  // Line widths are in screen pixels, whatever the canvas size and sharpness.
  const measure = (gl: WebGLRenderer) => {
    gl.getDrawingBufferSize(buffer);
    const ratio = gl.getPixelRatio();
    ink.uniforms.size!.value.copy(buffer).divideScalar(ratio);
    fill.uniforms.scale!.value = ratio;
  };
  body.onBeforeRender = (gl) => measure(gl);
  shell.onBeforeRender = (gl) => measure(gl);

  let line: LineMaterial | null = null;
  if (creases) {
    line = new LineMaterial({ color: INK, linewidth: 1.7 });
    const edges = new LineSegments2(creases, line);
    edges.raycast = () => {};
    object.add(edges);
  }

  return {
    object,
    body,
    setColour: (hex) => fill.uniforms.colour!.value.copy(drawnColour(hex)),
    setLook: (look) => {
      ink.uniforms.width!.value = look === "plain" ? LINE : LINE * 1.9;
      ink.uniforms.ink!.value.set({ plain: INK, picked: PICKED, wrong: WRONG }[look]);
      fill.uniforms.warn!.value = look === "wrong" ? 0.94 : 0;
    },
    dispose: () => {
      fill.dispose();
      ink.dispose();
      line?.dispose();
    },
  };
}

/**
 * The triangles of a model whose mask byte is `value` (a colour painted on it), as their own shape, with the
 * smooth normals the drawing gives the whole model so they shade the same. Null when there are none.
 */
export function maskedTriangles(geometry: BufferGeometry, mask: Uint8Array, value: number): BufferGeometry | null {
  prepareInk(geometry);
  const p = geometry.getAttribute("position").array;
  const n = geometry.getAttribute("normal").array;
  let count = 0;
  for (let t = 0; t < mask.length; t += 1) if (mask[t] === value) count += 1;
  if (count === 0) return null;
  const position = new Float32Array(count * 9);
  const normal = new Float32Array(count * 9);
  let o = 0;
  for (let t = 0; t < mask.length; t += 1) {
    if (mask[t] !== value) continue;
    for (let k = 0; k < 9; k += 1) {
      position[o + k] = p[t * 9 + k]!;
      normal[o + k] = n[t * 9 + k]!;
    }
    o += 9;
  }
  const out = new BufferGeometry();
  out.setAttribute("position", new BufferAttribute(position, 3));
  out.setAttribute("normal", new BufferAttribute(normal, 3));
  return out;
}

/**
 * The marker tones for a colour painted on a model: the same shading as the model under it, drawn just in
 * front of it (the model itself is pushed back a little), so the ink lines stay on top of both.
 */
export function patchMaterial(colour: string): ShaderMaterial {
  const material = tones(colour);
  material.polygonOffset = false;
  return material;
}

/** A patch of painted colour (from maskedTriangles) as a mesh to put beside the model's own. Dispose its material and geometry when done. */
export function makePatch(shape: BufferGeometry, colour: string): Mesh<BufferGeometry, ShaderMaterial> {
  const material = patchMaterial(colour);
  const mesh = new Mesh(shape, material);
  mesh.raycast = () => {};
  // Hatching as fine as the model's, whatever the screen.
  mesh.onBeforeRender = (gl) => {
    material.uniforms.scale!.value = gl.getPixelRatio();
  };
  return mesh;
}

/** Set a patch's colour, as a model's setColour does. */
export const setPatchColour = (material: ShaderMaterial, hex: string) => material.uniforms.colour!.value.copy(drawnColour(hex));

/** Free everything drawn under an object that this file did not make (planes, textures). */
export function disposeTree(root: Object3D) {
  root.traverse((node) => {
    if (node instanceof Mesh && node.userData.own) {
      node.geometry.dispose();
      node.material.map?.dispose();
      node.material.dispose();
    }
  });
}

