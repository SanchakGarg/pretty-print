import { Box3, DoubleSide, Group, Matrix4, Mesh, NoToneMapping, PerspectiveCamera, Scene, ShaderMaterial, WebGLRenderer, type BufferGeometry } from "three";

import type { ColourPaint } from "@shared/api";
import { colourToMask, paintedSlots } from "@shared/geometry/paint";
import type { PrinterBed } from "@shared/geometry/printers";
import type { LoadedModel, Vec3 } from "@shared/geometry/types";

import { BED_MARGIN, makeBed } from "./bed";
import { BED_VIEW, FOV, MODEL_VIEW, frame } from "./framing";
import { disposeTree, drawnColour, makeInkModel, makePatch, maskedTriangles, prepareInk } from "./ink";

/*
 * Small PNG drawings of models and plates, made off screen and kept on the
 * server, so lists show pictures instead of loading every model.
 */

let renderer: WebGLRenderer | null = null;

function studio(width: number, height: number, ratio = 2) {
  if (!renderer) {
    renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.toneMapping = NoToneMapping;
    renderer.setClearColor(0, 0);
    renderer.domElement.addEventListener("webglcontextlost", () => {
      renderer = null;
    });
  }
  renderer.setPixelRatio(ratio);
  renderer.setSize(width, height, false);
  return renderer;
}

export type Item = {
  model: LoadedModel;
  /** Its colour (its base slot's, on a plate of several colours). */
  colour: string;
  /** Column-major 4×4 onto the bed. Left out: as the file has it. */
  matrix?: number[];
  /** Colour painted on it: each slot's colour (slot 1 first) and its part's colour paint. */
  painted?: { slots: readonly string[]; colour: ColourPaint };
};

/** The colours painted on a model, as meshes to add to its drawing: marker patches, or plain plastic for the printer. */
function patchesOf(item: Item, look: Look): Array<{ mesh: Mesh; dispose: () => void }> {
  if (!item.painted) return [];
  const { geometry, triangleCount } = item.model;
  const mask = colourToMask(item.painted.colour, triangleCount);
  return paintedSlots(mask).flatMap((slot) => {
    const shape = maskedTriangles(geometry, mask, slot);
    if (!shape) return [];
    const colour = item.painted!.slots[slot - 1] ?? item.colour;
    if (look === "printer") {
      const drawn = makePrinterModel(shape, colour);
      const mesh = drawn.object.children[0] as Mesh;
      // Just in front of the model's own surface.
      (mesh.material as ShaderMaterial).polygonOffset = true;
      (mesh.material as ShaderMaterial).polygonOffsetFactor = -1;
      (mesh.material as ShaderMaterial).polygonOffsetUnits = -1;
      return [{ mesh, dispose: () => (drawn.dispose(), shape.dispose()) }];
    }
    const mesh = makePatch(shape, colour);
    return [{ mesh, dispose: () => (mesh.material.dispose(), shape.dispose()) }];
  });
}

/** How the models are drawn: with markers, or plainly lit for the printer's screen. */
type Look = "ink" | "printer";

/**
 * For the printer's screen: plainly lit plastic, no ink. The screen is dark,
 * so a dark outline would vanish into it, and hatching turns to mush at
 * 128 px. Soft light from over the left shoulder, a little fill from the
 * right, a dull shine: the shape reads at a glance, as in Bambu Studio's.
 */
function makePrinterModel(geometry: BufferGeometry, colour: string) {
  // Normals smooth across curves and sharp at creases, as the marker drawing has them.
  prepareInk(geometry);
  const material = new ShaderMaterial({
    side: DoubleSide,
    uniforms: { colour: { value: drawnColour(colour) } },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      void main() {
        vNormal = normalMatrix * normal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 colour;
      varying vec3 vNormal;
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 key = normalize(vec3(-0.45, 0.7, 0.6));
        vec3 fill = normalize(vec3(0.7, -0.15, 0.45));
        float light = 0.36 + 0.62 * max(dot(n, key), 0.0) + 0.2 * max(dot(n, fill), 0.0);
        float shine = pow(max(dot(n, normalize(key + vec3(0.0, 0.0, 1.0))), 0.0), 28.0) * 0.16;
        gl_FragColor = vec4(colour * light + shine, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const object = new Group();
  object.add(new Mesh(geometry, material));
  return { object, dispose: () => material.dispose() };
}

/** Draw onto the shared canvas and hand it back; read it before the next drawing. */
async function paint(items: Item[], bed: PrinterBed | null, width: number, height: number, view: Vec3, look: Look = "ink", ratio = 2): Promise<HTMLCanvasElement> {
  const scene = new Scene();
  const boxes: Array<{ min: Vec3; max: Vec3 }> = [];
  const models = items.map((item) => {
    const { model, colour, matrix } = item;
    const drawn = look === "printer" ? makePrinterModel(model.geometry, colour) : makeInkModel(model.geometry, colour);
    const patches = patchesOf(item, look);
    for (const p of patches) drawn.object.add(p.mesh);
    const m = matrix ? new Matrix4().fromArray(matrix) : new Matrix4();
    drawn.object.applyMatrix4(m);
    scene.add(drawn.object);
    const box = new Box3().setFromArray([...model.bounds.min, ...model.bounds.max]).applyMatrix4(m);
    boxes.push({ min: box.min.toArray(), max: box.max.toArray() });
    return { dispose: () => (drawn.dispose(), patches.forEach((p) => p.dispose())) };
  });
  if (bed) {
    const { width: w, depth: d } = bed;
    scene.add(await makeBed(bed));
    boxes.push({ min: [-BED_MARGIN, -BED_MARGIN, 0], max: [w + BED_MARGIN, d + BED_MARGIN, 0] });
  }
  if (boxes.length === 0) throw new Error("There is nothing to draw.");
  const camera = new PerspectiveCamera(FOV, width / height);
  frame(camera, boxes, view, bed ? 1.02 : look === "printer" ? 1.04 : 1.1);
  const gl = studio(width, height, ratio);
  gl.render(scene, camera);
  models.forEach((m) => m.dispose());
  disposeTree(scene);
  return gl.domElement;
}

async function pngOf(canvas: HTMLCanvasElement): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not draw the picture.");
  return blob;
}

async function shoot(items: Item[], bed: PrinterBed | null, width: number, height: number, view: Vec3): Promise<Blob> {
  return pngOf(await paint(items, bed, width, height, view));
}

/** A smaller copy, halving at a time so every pixel is an average of the ones it covers (as Bambu Studio shrinks its own). */
function shrink(source: HTMLCanvasElement, side: number): HTMLCanvasElement {
  let from = source;
  do {
    const size = Math.max(side, Math.floor(from.width / 2));
    const next = document.createElement("canvas");
    next.width = size;
    next.height = size;
    const g = next.getContext("2d");
    if (!g) throw new Error("Could not draw the picture.");
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(from, 0, 0, size, size);
    from = next;
  } while (from.width > side);
  return from;
}

/** One drawing at a time: they share a canvas. */
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = line.then(task, task);
  line = run.catch(() => {});
  return run;
}

export const drawModel = (model: LoadedModel, colour: string) => inTurn(() => shoot([{ model, colour }], null, 320, 240, MODEL_VIEW));

export const drawPlate = (bed: PrinterBed, items: Item[]) => inTurn(() => shoot(items, bed, 480, 360, BED_VIEW));

/** Bambu Studio's plate pictures: 512 px, and 128 px for the small one (PartPlate.hpp, bbs_3mf.hpp). */
const PRINTER_PICTURE = { large: 512, small: 128 } as const;

/** Bambu Studio's isometric view for plate pictures (Iso_3): from the front right, 45° up. */
const PRINTER_VIEW: Vec3 = [0.5, -0.5, Math.SQRT1_2];

/**
 * The pictures the printer shows on its screen for a plate: the objects
 * alone, filling a square, on a clear background, in their plastic's colour.
 */
export const drawPrinterPicture = (items: Item[]) =>
  inTurn(async () => {
    const canvas = await paint(items, null, PRINTER_PICTURE.large, PRINTER_PICTURE.large, PRINTER_VIEW, "printer", 1);
    const large = await pngOf(canvas);
    const small = await pngOf(shrink(canvas, PRINTER_PICTURE.small));
    return { large, small };
  });
