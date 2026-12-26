import { autoArrange, boundsProblem } from "@shared/geometry/arrange";
import { ensureBvh } from "@shared/geometry/bvh";
import { UNIT_SCALE, matrixOf, placeModel, quatFrom, rotatedBoundsCached, type PlacedTransform } from "@shared/geometry/placement";
import type { PlateRect, PrinterBed } from "@shared/geometry/printers";
import type { LoadedModel, Quat, Vec2, Vec3 } from "@shared/geometry/types";
import { EMPTY_PAINT } from "@shared/geometry/paint";
import type { PartPaint } from "@shared/api";
import { Matrix4, Quaternion, Vector3 } from "three";

/*
 * What is on one plate, without any drawing. Every copy has its own spot and
 * its own turn; the copies of a part share where supports and colours are
 * painted (the server keeps one paint per part on a plate, on the model
 * itself, so it holds however each copy is turned): a clone or a pasted copy
 * comes in the same colours.
 */

/** How one copy is drawn: its own turn and size, and its part's paint. */
export type Pose = { rotation: Quat; scale: Vec3; paint: PartPaint };
/**
 * One physical copy on the bed. `n` is its copy number within the part (for
 * "copy 3"). `at` is the middle of its footprint, or null until a spot is
 * found. `scale` stretches it along its own axes (1 is as the file has it).
 * `from` is a matrix the server sent, turned into a turn, a size and a spot
 * once the model has loaded.
 */
export type Copy = { id: string; partId: string; n: number; at: Vec2 | null; rotation: Quat; scale: Vec3; from?: number[] };
/** `paint` is keyed by part, and has an entry for every part with a copy on the plate. */
export type Layout = { paint: Record<string, PartPaint>; copies: Copy[] };

export type Models = Record<string, LoadedModel | undefined>;
export type Placed = { copy: Copy; model: LoadedModel; pose: Pose; transform: PlacedTransform };

const STRAIGHT: Quat = [0, 0, 0, 1];

export const copyId = (partId: string, n: number) => `${partId}#${n}`;

/** One entry per part: which copy numbers go on (or how many, numbered from 1), and optionally where they were. */
export type StartPart = { id: string; copies: number | number[]; paint?: PartPaint; matrices?: number[][] };

export function startLayout(parts: StartPart[]): Layout {
  const numbers = (p: StartPart) => (typeof p.copies === "number" ? Array.from({ length: p.copies }, (_, k) => k + 1) : p.copies);
  return {
    paint: Object.fromEntries(parts.map((p) => [p.id, p.paint ?? EMPTY_PAINT])),
    copies: parts.flatMap((p) =>
      numbers(p).map((n, k): Copy => ({ id: copyId(p.id, n), partId: p.id, n, at: null, rotation: STRAIGHT, scale: UNIT_SCALE, ...(p.matrices?.[k] ? { from: p.matrices[k] } : {}) })),
    ),
  };
}

/** More copies of a part, after the ones already there. They start straight; a part new to the plate starts unpainted. */
export function addCopies(layout: Layout, partId: string, numbers: number[], paint: PartPaint = EMPTY_PAINT): Layout {
  const have = new Set(layout.copies.map((c) => c.id));
  const more = numbers.filter((n) => !have.has(copyId(partId, n))).map((n): Copy => ({ id: copyId(partId, n), partId, n, at: null, rotation: STRAIGHT, scale: UNIT_SCALE }));
  if (more.length === 0) return layout;
  return { paint: layout.paint[partId] ? layout.paint : { ...layout.paint, [partId]: paint }, copies: [...layout.copies, ...more] };
}

/** Take these copies off. A part with no copies left goes with them. */
export function removeCopies(layout: Layout, ids: ReadonlySet<string> | readonly string[]): Layout {
  const gone = ids instanceof Set ? ids : new Set(ids);
  const copies = layout.copies.filter((c) => !gone.has(c.id));
  if (copies.length === layout.copies.length) return layout;
  const left = new Set(copies.map((c) => c.partId));
  return { paint: Object.fromEntries(Object.entries(layout.paint).filter(([id]) => left.has(id))), copies };
}

/** What is painted on a part (supports and colour), for all its copies. */
export const setPaint = (layout: Layout, partId: string, paint: PartPaint): Layout => (layout.paint[partId] ? { ...layout, paint: { ...layout.paint, [partId]: paint } } : layout);

/** Change some of what is painted on a part (its supports, or its colour), keeping the rest. */
export const patchPaint = (layout: Layout, partId: string, patch: Partial<PartPaint>): Layout => {
  const now = layout.paint[partId];
  return now ? setPaint(layout, partId, { ...now, ...patch }) : layout;
};

/** Change the paint of every part on the plate at once (a printer without colour drops it). Unchanged parts stay the same objects. */
export function mapPaint(layout: Layout, step: (paint: PartPaint, partId: string) => PartPaint): Layout {
  let changed = false;
  const paint = Object.fromEntries(
    Object.entries(layout.paint).map(([id, p]) => {
      const next = step(p, id);
      changed ||= next !== p;
      return [id, next];
    }),
  );
  return changed ? { ...layout, paint } : layout;
}

/**
 * Split to objects: each copy of `whole` becomes one copy of every piece, with the same copy number, in its
 * place in the list. The pieces are in the file's own frame, so the whole copy's matrix (copy id → matrix,
 * raw mesh → plate) places each one exactly where it was; `settle` reads it once the pieces' models load.
 * A copy with no matrix (not placed yet) gets none either. Paint keeps only the colour the whole printed in:
 * the strokes were on the whole's triangles.
 */
export function splitLayout(layout: Layout, whole: string, pieces: readonly string[], matrices: Readonly<Record<string, number[]>>): Layout {
  if (!pieces.length || !layout.copies.some((c) => c.partId === whole)) return layout;
  const copies = layout.copies.flatMap((c): Copy[] => {
    if (c.partId !== whole) return [c];
    const from = matrices[c.id] ?? c.from;
    return pieces.map((id) => ({ id: copyId(id, c.n), partId: id, n: c.n, at: null, rotation: STRAIGHT, scale: UNIT_SCALE, ...(from ? { from } : {}) }));
  });
  const had = layout.paint[whole];
  const piecePaint: PartPaint = { ...EMPTY_PAINT, ...(had?.colour ? { colour: { base: had.colour.base, slots: {} } } : {}) };
  const paint = Object.fromEntries(Object.entries(layout.paint).filter(([id]) => id !== whole));
  for (const id of pieces) paint[id] ??= piecePaint;
  return { paint, copies };
}

/** The parts with a copy on this plate. */
export const partsOn = (layout: Layout) => new Set(layout.copies.map((c) => c.partId));

export const takeOff = (layout: Layout, partId: string): Layout => removeCopies(layout, layout.copies.filter((c) => c.partId === partId).map((c) => c.id));

/** The nearest spot where a footprint of this size is wholly on the bed. */
export function keepOnBed([x, y]: Vec2, [w, d]: readonly [number, number, ...number[]], bed: Pick<PrinterBed, "width" | "depth">): Vec2 {
  const fit = (v: number, size: number, length: number) => (size >= length ? length / 2 : Math.max(size / 2, Math.min(length - size / 2, v)));
  return [fit(x, w, bed.width), fit(y, d, bed.depth)];
}

/**
 * A matrix from the server (raw mesh → plate, see placementMatrix) as a turn,
 * a size and a spot. The matrix is T · R · S · translate(−c), so T = t + R·S·c.
 */
export function fromMatrix(model: LoadedModel, matrix: number[]): { rotation: Quat; scale: Vec3; at: Vec2 } {
  const t = new Vector3();
  const q = new Quaternion();
  const k = new Vector3();
  new Matrix4().fromArray(matrix).decompose(t, q, k);
  const rotation = quatFrom(q);
  const scale: Vec3 = [k.x, k.y, k.z].map((v) => Math.round(v * 10000) / 10000) as Vec3;
  const box = rotatedBoundsCached(model, rotation, scale);
  const centre = new Vector3(...model.bounds.center).multiply(new Vector3(...scale)).applyQuaternion(q);
  const at: Vec2 = [t.x + centre.x + box.center[0], t.y + centre.y + box.center[1]];
  return { rotation, scale, at: [round(at[0]), round(at[1])] };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** Turn server matrices into turns and spots, each copy its own. */
function restore(layout: Layout, models: Models): Layout {
  if (!layout.copies.some((c) => c.from)) return layout;
  const copies = layout.copies.map((c) => {
    const model = models[c.partId];
    if (!c.from || !model) return c;
    const { rotation, scale, at } = fromMatrix(model, c.from);
    const { from: _done, ...rest } = c;
    return { ...rest, rotation, scale, at };
  });
  return { ...layout, copies };
}

/** Space left round each copy when finding it a spot, mm. */
const GAP = 6;

/** A copy's footprint on the bed, turned and sized as it is. */
const footprint = (c: Copy, models: Models) => rotatedBoundsCached(models[c.partId]!, c.rotation, c.scale).size;

/** The bed space a copy covers, with no gap. */
function rectOf(c: Copy, models: Models): PlateRect {
  const [w, d] = footprint(c, models);
  const [x, y] = c.at!;
  return [x - w / 2, y - d / 2, x + w / 2, y + d / 2];
}

/** Spots for every copy that has none, leaving the others alone. Copies that do not fit wait beside the bed. */
export function findSpots(layout: Layout, models: Models, bed: PrinterBed): Record<string, Vec2> {
  const taken = layout.copies.filter((c) => c.at).map((c) => rectOf(c, models));
  const loose = layout.copies.filter((c) => !c.at).map((c) => ({ id: c.id, size: [footprint(c, models)[0], footprint(c, models)[1]] as Vec2 }));
  if (loose.length === 0) return {};
  return autoArrange(loose, bed, GAP, taken).positions;
}

/** Give every copy without a spot one. Does nothing until all the models have loaded. */
export function settle(layout: Layout, models: Models, bed: PrinterBed): Layout {
  if (layout.copies.some((c) => !models[c.partId])) return layout;
  const restored = restore(layout, models);
  if (restored.copies.every((c) => c.at)) return restored;
  const spots = findSpots(restored, models, bed);
  return { ...restored, copies: restored.copies.map((c) => (c.at ? c : { ...c, at: spots[c.id]! })) };
}

export const moveTo = (layout: Layout, id: string, at: Vec2): Layout => ({ ...layout, copies: layout.copies.map((c) => (c.id === id ? { ...c, at } : c)) });

/** Forget every spot, so `settle` lays the whole plate out again. */
export const tidy = (layout: Layout): Layout => ({ ...layout, copies: layout.copies.map((c) => ({ ...c, at: null })) });

/**
 * The same plate on another bed: everything slides back onto it, and only
 * what then sticks out or runs into something gets a new spot.
 */
export function refit(layout: Layout, models: Models, bed: PrinterBed): Layout {
  if (layout.copies.some((c) => !models[c.partId] || !c.at)) return settle(layout, models, bed);
  const slid: Layout = {
    ...layout,
    copies: layout.copies.map((c) => ({ ...c, at: keepOnBed(c.at!, footprint(c, models), bed) })),
  };
  const wrong = troubles(placeAll(slid, models), bed);
  if (wrong.size === 0) return slid;
  return settle({ ...slid, copies: slid.copies.map((c) => (wrong.has(c.id) ? { ...c, at: null } : c)) }, models, bed);
}

/**
 * Turn some copies, each to its own new turn (copy id → turn); the others,
 * other copies of the same part included, stay as they are. Each keeps its
 * spot if it can: a new footprint may stick out over the edge (slide it back)
 * or into a neighbour (find a new spot).
 */
export function turn(layout: Layout, turns: Readonly<Record<string, Quat>>, models: Models, bed: PrinterBed): Layout {
  return changeCopies(layout, turns, (c, rotation) => ({ ...c, rotation }), models, bed);
}

/** Change some copies' shape on the bed; each keeps its spot if it can, slides back onto the bed, or finds a new one. */
function changeCopies<T>(layout: Layout, changes: Readonly<Record<string, T>>, apply: (c: Copy, change: T) => Copy, models: Models, bed: PrinterBed): Layout {
  const ids = new Set(Object.keys(changes).filter((id) => layout.copies.some((c) => c.id === id && models[c.partId])));
  if (ids.size === 0) return layout;
  const turned: Layout = {
    ...layout,
    copies: layout.copies.map((c) => {
      if (!ids.has(c.id)) return c;
      const next = apply(c, changes[c.id]!);
      return next.at ? { ...next, at: keepOnBed(next.at, footprint(next, models), bed) } : next;
    }),
  };
  const wrong = troubles(placeAll(turned, models), bed);
  return settle({ ...turned, copies: turned.copies.map((c) => (ids.has(c.id) && wrong.has(c.id) ? { ...c, at: null } : c)) }, models, bed);
}

/** Make some copies bigger or smaller (copy id → scale), keeping their spots where they can, as `turn` does. */
export function rescale(layout: Layout, scales: Readonly<Record<string, Vec3>>, models: Models, bed: PrinterBed): Layout {
  return changeCopies(layout, scales, (c, scale) => ({ ...c, scale }), models, bed);
}

/**
 * Another copy of each of these, turned the same way and set down right
 * beside it (to its right, left, behind or in front), clear of everything.
 * With no room there it goes wherever there is, or waits beside the bed.
 * `wanted` pairs the copy to clone with the new copy's number.
 */
export function cloneCopies(layout: Layout, wanted: ReadonlyArray<{ of: string; n: number }>, models: Models, bed: PrinterBed): Layout {
  let out = layout;
  for (const { of, n } of wanted) {
    const source = out.copies.find((c) => c.id === of);
    if (!source || !models[source.partId] || out.copies.some((c) => c.id === copyId(source.partId, n))) continue;
    const copy: Copy = { id: copyId(source.partId, n), partId: source.partId, n, at: null, rotation: source.rotation, scale: source.scale };
    out = { ...out, copies: [...out.copies, { ...copy, at: source.at && spotBeside(source, out, models, bed) }] };
  }
  return out === layout ? layout : settle(out, models, bed);
}

/** The first clear spot beside a copy for a twin of it (the same footprint), or null. */
function spotBeside(source: Copy, layout: Layout, models: Models, bed: PrinterBed): Vec2 | null {
  const [w, d] = footprint(source, models);
  const [x, y] = source.at!;
  const taken = layout.copies.filter((c) => c.at).map((c) => rectOf(c, models));
  const clear = ([cx, cy]: Vec2) => {
    const [x0, y0, x1, y1] = [cx - w / 2, cy - d / 2, cx + w / 2, cy + d / 2];
    if (x0 < 0 || y0 < 0 || x1 > bed.width || y1 > bed.depth) return false;
    return taken.every((r) => x1 + GAP <= r[0] || x0 - GAP >= r[2] || y1 + GAP <= r[1] || y0 - GAP >= r[3]);
  };
  const near: Vec2[] = [
    [x + w + GAP, y],
    [x - w - GAP, y],
    [x, y + d + GAP],
    [x, y - d - GAP],
  ];
  const spot = near.find(clear);
  return spot ? [round(spot[0]), round(spot[1])] : null;
}

/**
 * The plate as an arranger laid it out: each copy it placed takes the turn
 * and spot of its matrix (raw mesh → plate, as fromMatrix reads). Those it
 * could not fit (`left`) wait in a row beside the bed, turned as it said.
 * Copies it did not mention stay put.
 */
export function arranged(layout: Layout, placements: Readonly<Record<string, number[]>>, left: readonly string[], models: Models, bed: PrinterBed, gap = GAP): Layout {
  // The slicer's arranger gives up early (it packs each object a little bigger, and keeps its own margins):
  // whatever it left over gets a second try here, in the space between what it placed.
  const spots = left.length ? fillGaps(layout, placements, left, models, bed, gap) : {};
  const out = new Set(left.filter((id) => !spots[id]));
  let parkY = 0;
  const copies = layout.copies.map((c) => {
    if (spots[c.id]) return { ...c, at: spots[c.id]! };
    const model = models[c.partId];
    const matrix = placements[c.id];
    if (!model || (!matrix && !out.has(c.id))) return c;
    const placed = matrix ? { ...c, ...fromMatrix(model, matrix) } : c;
    if (!out.has(c.id)) return placed;
    const [w, d] = footprint(placed, models);
    const at: Vec2 = [round(bed.width + GAP * 2 + w / 2), round(parkY + d / 2)];
    parkY += d + GAP;
    return { ...placed, at };
  });
  return { ...layout, copies };
}

/** Spots on the bed for the copies the slicer left over, round where it put the rest and clear of the no-go zones. */
function fillGaps(layout: Layout, placements: Readonly<Record<string, number[]>>, left: readonly string[], models: Models, bed: PrinterBed, gap: number): Record<string, Vec2> {
  const out = new Set(left);
  const taken: PlateRect[] = [...bed.excludeAreas];
  const loose: { id: string; size: Vec2 }[] = [];
  for (const c of layout.copies) {
    const model = models[c.partId];
    if (!model) continue;
    const matrix = placements[c.id];
    const now = matrix ? { ...c, ...fromMatrix(model, matrix) } : c;
    if (out.has(c.id)) {
      const [w, d] = footprint(now, models);
      loose.push({ id: c.id, size: [w, d] });
    } else if (now.at) taken.push(rectOf(now, models));
  }
  if (!loose.length) return {};
  const result = autoArrange(loose, bed, gap, taken);
  const fitted = new Set(result.overflow);
  return Object.fromEntries(Object.entries(result.positions).filter(([id]) => !fitted.has(id)).map(([id, [x, y]]) => [id, [round(x), round(y)] as Vec2]));
}

export function placeAll(layout: Layout, models: Models): Placed[] {
  return layout.copies.flatMap((copy) => {
    const model = models[copy.partId];
    const paint = layout.paint[copy.partId];
    if (!model || !paint || !copy.at) return [];
    return [{ copy, model, pose: { rotation: copy.rotation, scale: copy.scale, paint }, transform: placeModel(model, { rotation: copy.rotation, scale: copy.scale, position: copy.at }) }];
  });
}

/** Do two placed models really run into each other? Boxes first, then the shapes themselves. */
export function collide(a: Placed, b: Placed): boolean {
  const [p, q] = [a.transform.world, b.transform.world];
  if (p.max[0] <= q.min[0] || q.max[0] <= p.min[0] || p.max[1] <= q.min[1] || q.max[1] <= p.min[1]) return false;
  ensureBvh(a.model.geometry);
  ensureBvh(b.model.geometry);
  const toA = new Matrix4().fromArray(matrixOf(a.transform)).invert().multiply(new Matrix4().fromArray(matrixOf(b.transform)));
  return a.model.geometry.boundsTree!.intersectsGeometry(b.model.geometry, toA);
}

export type Trouble = "off" | "tall" | "bump";

/** What each trouble is called next to a copy: never colour alone. */
export const TROUBLE_WORD: Record<Trouble, string> = { off: "Doesn't fit", tall: "Too tall", bump: "Touching" };

/** The copies not wholly on the bed (or in a no-go zone): saving and slicing leave them out. */
export const offBed = (trouble: Map<string, Trouble>) => new Set([...trouble].filter(([, t]) => t === "off").map(([id]) => id));

/** What is wrong, per copy. Empty when the plate can be printed. */
export function troubles(placed: Placed[], bed: PrinterBed): Map<string, Trouble> {
  const out = new Map<string, Trouble>();
  for (const item of placed) {
    const problem = boundsProblem(item.transform.world, bed);
    if (problem) out.set(item.copy.id, problem === "too-tall" ? "tall" : "off");
  }
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      if (!collide(placed[i]!, placed[j]!)) continue;
      for (const { copy } of [placed[i]!, placed[j]!]) if (!out.has(copy.id)) out.set(copy.id, "bump");
    }
  }
  return out;
}

/** The copies that cannot print where they are, whatever is done to their neighbours. */
export const misfits = (trouble: Map<string, Trouble>) => [...trouble].filter(([, t]) => t !== "bump").map(([id]) => id);

/** Why it cannot be sliced yet, in words, or null when it can. */
export function whyNot(trouble: Map<string, Trouble>, printer: string): string | null {
  const count = (kind: Trouble) => [...trouble.values()].filter((t) => t === kind).length;
  // Objects off the bed do not stop it: they are left out of what is saved and sliced (see offBed).
  if (count("tall")) return `Something is too tall for the ${printer}. Lay it flat or use the other printer.`;
  if (count("bump")) return "Some objects are touching. Drag them apart, or auto-arrange.";
  return null;
}
