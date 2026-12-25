import { BoxGeometry } from "three";
import { describe, expect, it } from "vitest";

import { addCopies, arranged, cloneCopies, collide, fromMatrix, keepOnBed, mapPaint, misfits, moveTo, offBed, patchPaint, placeAll, refit, removeCopies, rescale, settle as settleOn, setPaint, startLayout, takeOff, tidy, troubles, turn, whyNot, type Layout } from "@client/pages/plate-builder/layout";
import { boundsFrom } from "@shared/geometry/finish";
import { matrixOf, rotatedBounds } from "@shared/geometry/placement";
import type { PrinterBed } from "@shared/geometry/printers";
import type { LoadedModel, Quat, Vec2 } from "@shared/geometry/types";

const P2S_BED: PrinterBed = { name: "Bambu Lab P2S", width: 256, depth: 256, height: 256, origin: [0, 0], excludeAreas: [], keepClearAreas: [[153, 235, 216, 256]] };
const H2C_BED: PrinterBed = { name: "Bambu Lab H2C", width: 330, depth: 320, height: 325, origin: [0, 0], excludeAreas: [], keepClearAreas: [[145, 310, 251, 326]] };
const bed = P2S_BED;

/** A box standing on z = 0 with its corner at the origin, as a loaded file would be. */
function box(w: number, d: number, h: number): LoadedModel {
  const geometry = new BoxGeometry(w, d, h).toNonIndexed().translate(w / 2, d / 2, h / 2);
  return { geometry, triangleCount: 12, bounds: boundsFrom([0, 0, 0], [w, d, h]), parts: [] };
}

const settle = (layout: Layout, models: Record<string, LoadedModel>) => settleOn(layout, models, bed);

describe("copies on the bed", () => {
  it("shows every copy, each in its own spot, none touching", () => {
    const models = { a: box(60, 40, 20) };
    const layout = settle(startLayout([{ id: "a", copies: 3 }]), models);
    const placed = placeAll(layout, models);
    expect(placed).toHaveLength(3);
    expect(new Set(placed.map((p) => p.copy.at!.join())).size).toBe(3);
    expect(troubles(placed, bed).size).toBe(0);
  });

  it("gives the slicer a matrix that lands the model where it was put", () => {
    const models = { a: box(60, 40, 20) };
    const layout: Layout = { ...startLayout([{ id: "a", copies: 1 }]), copies: [{ id: "a#1", partId: "a", n: 1, at: [100, 50], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }] };
    const m = matrixOf(placeAll(layout, models)[0]!.transform);
    // The file's corner (0, 0, 0) lands half a footprint before the middle, on the bed.
    expect([m[12], m[13], m[14]]).toEqual([70, 30, 0]);
  });

  it("adds copies without moving the ones already placed, and takes chosen ones away", () => {
    const start: Layout = { ...startLayout([{ id: "a", copies: [3] }]), copies: [{ id: "a#3", partId: "a", n: 3, at: [30, 30], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }] };
    const more = addCopies(start, "a", [3, 4, 5]);
    expect(more.copies.map((c) => [c.n, c.at])).toEqual([[3, [30, 30]], [4, null], [5, null]]);
    const settled = settle(more, { a: box(40, 40, 10) });
    expect(settled.copies[0]!.at).toEqual([30, 30]);
    expect(removeCopies(settled, ["a#4"]).copies.map((c) => c.id)).toEqual(["a#3", "a#5"]);
  });

  it("forgets a part once its last copy is removed, and brings a new one in straight", () => {
    const two = startLayout([{ id: "a", copies: 1 }, { id: "b", copies: 2 }]);
    const gone = removeCopies(two, new Set(["a#1"]));
    expect(Object.keys(gone.paint)).toEqual(["b"]);
    const back = addCopies(gone, "a", [1]);
    expect(back.copies.find((c) => c.id === "a#1")!.rotation).toEqual([0, 0, 0, 1]);
    expect(back.paint.a).toEqual({ enforce: [], block: [] });
    expect(removeCopies(two, ["nothing"])).toBe(two);
  });

  it("parks what does not fit beside the bed, and still lets the rest be saved", () => {
    const models = { a: box(200, 200, 10) };
    const placed = placeAll(settle(startLayout([{ id: "a", copies: 3 }]), models), models);
    const trouble = troubles(placed, bed);
    expect([...trouble.values()]).toEqual(["off", "off"]);
    expect(whyNot(trouble, "P2S")).toBeNull();
    expect(misfits(trouble)).toHaveLength(2);
    expect([...offBed(trouble)].sort()).toEqual(["a#2", "a#3"]);
  });

  it("puts a plate's own objects back where the server says they were", () => {
    const models = { a: box(60, 40, 20) };
    const turned: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    const first: Layout = { paint: { a: { enforce: [], block: [] } }, copies: [{ id: "a#1", partId: "a", n: 1, at: [100, 80], rotation: turned, scale: [1, 1, 1] }] };
    const matrix = matrixOf(placeAll(first, models)[0]!.transform);
    expect(fromMatrix(models.a, matrix).at).toEqual([100, 80]);
    const again = settle(startLayout([{ id: "a", copies: [2], matrices: [matrix] }]), models);
    expect(again.copies[0]!.at).toEqual([100, 80]);
    expect(again.copies[0]!.from).toBeUndefined();
    expect(again.copies[0]!.rotation.map((v) => Math.round(v * 1e6) / 1e6)).toEqual(turned.map((v) => Math.round(v * 1e6) / 1e6));
  });
});

describe("changing the plate", () => {
  const models = { a: box(60, 40, 20), b: box(30, 30, 10) };
  const start = () => settle(startLayout([{ id: "a", copies: 2 }, { id: "b", copies: 1 }]), models);
  /** A quarter turn about X: the box stands on its long side. */
  const upended: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];

  it("waits for every model before finding spots", () => {
    const layout = startLayout([{ id: "a", copies: 1 }, { id: "b", copies: 1 }]);
    expect(settle(layout, { a: models.a })).toBe(layout);
  });
  it("moves one copy and leaves its twin", () => {
    const before = start();
    const after = moveTo(before, "a#2", [100, 200]);
    expect(after.copies.find((c) => c.id === "a#2")!.at).toEqual([100, 200]);
    expect(after.copies.find((c) => c.id === "a#1")).toBe(before.copies.find((c) => c.id === "a#1"));
  });
  it("tidies up prints that were left touching", () => {
    const heap = start().copies.reduce((l, c) => moveTo(l, c.id, [60, 60]), start());
    expect(troubles(placeAll(heap, models), bed).size).toBe(3);
    expect(troubles(placeAll(settle(tidy(heap), models), models), bed).size).toBe(0);
  });
  it("turns one copy and leaves its twin standing, keeping its spot when it still fits", () => {
    const before = moveTo(moveTo(moveTo(start(), "a#1", [60, 60]), "a#2", [160, 60]), "b#1", [60, 180]);
    const after = turn(before, { "a#1": upended }, models, bed);
    expect(after.copies.map((c) => c.at)).toEqual(before.copies.map((c) => c.at));
    const [one, two] = placeAll(after, models).filter((p) => p.copy.partId === "a");
    expect(one!.transform.world.size[2]).toBeCloseTo(40);
    expect(one!.transform.world.min[2]).toBeCloseTo(0);
    expect(two!.transform.world.size[2]).toBeCloseTo(20);
    expect(after.copies.find((c) => c.id === "a#2")).toBe(before.copies.find((c) => c.id === "a#2"));
  });
  it("turns several copies at once, each its own way", () => {
    const before = moveTo(moveTo(start(), "a#1", [60, 60]), "a#2", [160, 60]);
    const spun: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    const after = turn(before, { "a#1": upended, "a#2": spun }, models, bed);
    expect(after.copies.find((c) => c.id === "a#1")!.rotation).toEqual(upended);
    expect(after.copies.find((c) => c.id === "a#2")!.rotation).toEqual(spun);
    expect(turn(before, { nothing: spun }, models, bed)).toBe(before);
  });
  it("finds a new spot for a print that would turn into its neighbour", () => {
    const tall = { a: box(20, 20, 100), b: box(30, 30, 10) };
    const before = moveTo(moveTo(settle(startLayout([{ id: "a", copies: 1 }, { id: "b", copies: 1 }]), tall), "a#1", [60, 60]), "b#1", [60, 95]);
    expect(troubles(placeAll(before, tall), bed).size).toBe(0);
    const after = turn(before, { "a#1": upended }, tall, bed);
    expect(troubles(placeAll(after, tall), bed).size).toBe(0);
    expect(after.copies.find((c) => c.id === "b#1")!.at).toEqual([60, 95]);
  });
  it("keeps paint for the whole part, whichever way a copy is turned", () => {
    const paint = { enforce: [1, 2], block: [] };
    const painted = setPaint(start(), "a", paint);
    expect(painted.paint.a).toBe(paint);
    expect(turn(painted, { "a#1": upended }, models, bed).paint.a).toBe(paint);
    expect(setPaint(painted, "nothing", paint)).toBe(painted);
  });
  it("clones and pastes copies in the part's colours: the paint is the part's, shared by every copy", () => {
    const colour = { base: 2, slots: { "3": [4, 5] } };
    const painted = setPaint(start(), "a", { enforce: [], block: [1], colour });
    const cloned = cloneCopies(painted, [{ of: "a#1", n: 3 }], models, bed);
    expect(cloned.copies.map((c) => c.id)).toContain("a#3");
    expect(cloned.paint.a).toBe(painted.paint.a);
    expect(placeAll(cloned, models).find((p) => p.copy.id === "a#3")!.pose.paint.colour).toEqual(colour);
    // Paste (Ctrl+V) is a clone of what was copied, so it comes in the same colours.
    const pasted = cloneCopies(cloned, [{ of: "a#3", n: 4 }], models, bed);
    expect(placeAll(pasted, models).find((p) => p.copy.id === "a#4")!.pose.paint.colour).toEqual(colour);
    // More copies of a part already on the plate keep its paint; a new part brings its own.
    expect(addCopies(pasted, "a", [5]).paint.a).toBe(painted.paint.a);
    expect(addCopies(pasted, "c", [1], { enforce: [], block: [], colour: { base: 1, slots: {} } }).paint.c!.colour).toEqual({ base: 1, slots: {} });
  });
  it("changes one kind of paint, keeping the other", () => {
    const painted = setPaint(start(), "a", { enforce: [1], block: [], colour: { base: 2, slots: {} } });
    expect(patchPaint(painted, "a", { colour: { base: 3, slots: { "1": [0] } } }).paint.a).toEqual({ enforce: [1], block: [], colour: { base: 3, slots: { "1": [0] } } });
    expect(patchPaint(painted, "a", { enforce: [2], block: [3] }).paint.a!.colour).toEqual({ base: 2, slots: {} });
    const plain = mapPaint(painted, (p) => (p.colour ? { enforce: p.enforce, block: p.block } : p));
    expect(plain.paint.a).toEqual({ enforce: [1], block: [] });
    expect(plain.paint.b).toBe(painted.paint.b);
  });
  it("clones a copy beside it, turned the same way, without moving anything", () => {
    const before = turn(moveTo(start(), "a#1", [100, 100]), { "a#1": upended }, models, bed);
    const after = cloneCopies(before, [{ of: "a#1", n: 3 }], models, bed);
    const twin = after.copies.find((c) => c.id === "a#3")!;
    expect(twin.rotation).toEqual(upended);
    expect(twin.at).not.toBeNull();
    expect(Math.abs(twin.at![0] - 100) + Math.abs(twin.at![1] - 100)).toBeGreaterThan(0);
    expect(troubles(placeAll(after, models), bed).size).toBe(0);
    for (const c of before.copies) expect(after.copies.find((x) => x.id === c.id)).toBe(c);
    // A number already on the plate is left alone.
    expect(cloneCopies(after, [{ of: "a#1", n: 3 }], models, bed)).toBe(after);
  });
  it("lays out as an arranger said: a turn and a spot per copy, the unfitted beside the bed", () => {
    const before = start();
    const spun: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    const keep = placeAll(turn(moveTo(moveTo(before, "a#2", [200, 200]), "a#1", [100, 80]), { "a#1": spun }, models, bed), models)[0]!;
    const matrix = matrixOf(keep.transform);
    const after = arranged(before, { "a#1": matrix }, ["a#2"], models, bed);
    const one = after.copies.find((c) => c.id === "a#1")!;
    expect(one.at).toEqual([100, 80]);
    expect(one.rotation.map((v) => Math.round(v * 1e6) / 1e6)).toEqual(spun.map((v) => Math.round(v * 1e6) / 1e6));
    // `a#2` was left, but there is room: it gets a spot on the bed after all, clear of the rest.
    const two = after.copies.find((c) => c.id === "a#2")!;
    expect(two.at![0]).toBeLessThan(bed.width);
    expect(troubles(placeAll(after, models), bed).size).toBe(0);
    // `b#1` was not mentioned: unchanged.
    expect(after.copies.find((c) => c.id === "b#1")).toBe(before.copies.find((c) => c.id === "b#1"));
  });
  it("parks what the arranger left when there really is no room", () => {
    const models = { a: box(200, 200, 10) };
    const before = settle(startLayout([{ id: "a", copies: 2 }]), models);
    const first = placeAll(before, models).find((p) => p.copy.id === "a#1")!;
    const after = arranged(before, { "a#1": matrixOf(first.transform) }, ["a#2"], models, bed);
    expect(after.copies.find((c) => c.id === "a#2")!.at![0]).toBeGreaterThan(bed.width);
  });
  it("packs to the spacing asked for, however small", () => {
    const models = { a: box(20, 20, 10) };
    const before = moveTo(settle(startLayout([{ id: "a", copies: 3 }]), models), "a#1", [10, 10]);
    const corner = matrixOf(placeAll(before, models).find((p) => p.copy.id === "a#1")!.transform);
    const after = arranged(before, { "a#1": corner }, ["a#2", "a#3"], models, bed, 0.1);
    const xs = after.copies.map((c) => c.at!).filter(([, y]) => Math.abs(y - 10) < 0.01).map(([x]) => x).sort((p, q) => p - q);
    expect(xs.length).toBeGreaterThanOrEqual(2);
    expect(xs[1]! - xs[0]!).toBeCloseTo(20.1, 3);
  });
  it("slides everything onto a smaller bed, moving only what then clashes", () => {
    const big = H2C_BED;
    const spread = moveTo(moveTo(moveTo(start(), "a#1", [60, 60]), "a#2", [300, 300]), "b#1", [60, 180]);
    const after = refit(spread, models, bed);
    expect(after.copies.find((c) => c.id === "a#1")!.at).toEqual([60, 60]);
    expect(after.copies.find((c) => c.id === "b#1")!.at).toEqual([60, 180]);
    expect(troubles(placeAll(after, models), bed).size).toBe(0);
    expect(refit(spread, models, big).copies.map((c) => c.at)).toEqual(spread.copies.map((c) => c.at));
  });
  it("takes a part off with all its copies", () => {
    const after = takeOff(start(), "a");
    expect(after.copies.map((c) => c.partId)).toEqual(["b"]);
    expect(Object.keys(after.paint)).toEqual(["b"]);
  });
});

describe("dragging", () => {
  it("stops at the edge of the bed", () => {
    expect(keepOnBed([-50, 500], [60, 40], bed)).toEqual([30, bed.depth - 20]);
    expect(keepOnBed([100, 100], [60, 40], bed)).toEqual([100, 100]);
  });
  it("centres something bigger than the bed", () => {
    expect(keepOnBed([0, 0], [400, 40], bed)[0]).toBe(bed.width / 2);
  });
});

describe("touching", () => {
  const at = (x: number, y: number, model: LoadedModel, id: string) =>
    placeAll({ paint: { a: { enforce: [], block: [] } }, copies: [{ id, partId: "a", n: 1, at: [x, y] as Vec2, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }] }, { a: model })[0]!;

  it("notices two prints running into each other", () => {
    const model = box(40, 40, 20);
    expect(collide(at(50, 50, model, "a"), at(75, 50, model, "b"))).toBe(true);
    expect(collide(at(50, 50, model, "a"), at(95, 50, model, "b"))).toBe(false);
    const trouble = troubles([at(50, 50, model, "a"), at(75, 50, model, "b")], bed);
    expect(whyNot(trouble, "P2S")).toMatch(/touching/);
  });
  it("notices copies in exactly the same spot, and a small print swallowed by a big one", () => {
    const model = box(40, 40, 20);
    expect(collide(at(50, 50, model, "a"), at(50, 50, model, "b"))).toBe(true);
    expect(collide(at(50, 50, box(80, 80, 40), "a"), at(50, 50, box(10, 10, 10), "b"))).toBe(true);
    expect(collide(at(50, 50, box(10, 10, 10), "a"), at(50, 50, box(80, 80, 40), "b"))).toBe(true);
  });
  it("lets something sit in the crook of an L, where only the boxes overlap", async () => {
    const { mergeGeometries } = await import("three/examples/jsm/utils/BufferGeometryUtils.js");
    const l = mergeGeometries([box(80, 10, 10).geometry, box(10, 80, 10).geometry]);
    const el: LoadedModel = { geometry: l, triangleCount: 24, bounds: boundsFrom([0, 0, 0], [80, 80, 10]), parts: [] };
    expect(collide(at(60, 60, el, "l"), at(75, 75, box(30, 30, 10), "b"))).toBe(false);
  });
});

describe("scale", () => {
  it("stretches the box along the model's own axes", () => {
    const b = rotatedBounds(box(60, 40, 20), [0, 0, 0, 1], [2, 1, 1]);
    expect(b.size.map((n) => Math.round(n * 1000) / 1000)).toEqual([120, 40, 20]);
    // Stretched in X, then turned a quarter about Z: the stretch runs along Y.
    const turned = rotatedBounds(box(60, 40, 20), [0, 0, Math.SQRT1_2, Math.SQRT1_2], [2, 1, 1]);
    expect(turned.size.map((n) => Math.round(n * 1000) / 1000)).toEqual([40, 120, 20]);
  });

  it("comes back from the slicer's matrix with its turn, size and spot", () => {
    const models = { a: box(60, 40, 20) };
    const turned: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    const layout: Layout = { paint: { a: { enforce: [], block: [] } }, copies: [{ id: "a#1", partId: "a", n: 1, at: [100, 80], rotation: turned, scale: [1.5, 0.5, 2] }] };
    const placed = placeAll(layout, models)[0]!;
    expect(placed.transform.world.size.map((n) => Math.round(n * 1000) / 1000)).toEqual([20, 90, 40]);
    const back = fromMatrix(models.a, matrixOf(placed.transform));
    expect(back.scale).toEqual([1.5, 0.5, 2]);
    expect(back.at).toEqual([100, 80]);
    expect(back.rotation.map((n) => Math.round(n * 1e6) / 1e6)).toEqual(turned.map((n) => Math.round(n * 1e6) / 1e6));
  });

  it("slides a copy that grew over the edge back onto the bed", () => {
    const models = { a: box(60, 40, 20) };
    const layout: Layout = { paint: { a: { enforce: [], block: [] } }, copies: [{ id: "a#1", partId: "a", n: 1, at: [40, 30], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }] };
    const bigger = rescale(layout, { "a#1": [2, 2, 2] }, models, bed);
    const placed = placeAll(bigger, models)[0]!;
    expect(placed.copy.scale).toEqual([2, 2, 2]);
    expect(placed.transform.world.min[0]).toBeGreaterThanOrEqual(0);
    expect(placed.transform.world.min[1]).toBeGreaterThanOrEqual(0);
    expect(troubles([placed], bed).size).toBe(0);
  });
});
