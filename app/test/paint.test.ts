import { BoxGeometry, CylinderGeometry } from "three";
import { describe, expect, it } from "vitest";

import { PAINT_ENFORCE, PAINT_NONE, fillRegion, paintFill, paintSphere } from "@shared/geometry/paint";

// A box's faces come +x, -x, +y, -y, +z, -z, two triangles each.
const TOP = [8, 9];
const box = () => new BoxGeometry(10, 10, 10).toNonIndexed();
/** Eight flat sides 45° apart, with flat caps; along y. */
const prism = () => new CylinderGeometry(5, 5, 10, 8, 1).toNonIndexed();
const painted = (mask: Uint8Array) => [...mask.keys()].filter((t) => mask[t] === PAINT_ENFORCE);

describe("the circle and sphere brushes", () => {
  it("the circle only paints faces turned towards the eye", () => {
    const geometry = box();
    const mask = new Uint8Array(12);
    paintSphere(geometry, mask, PAINT_ENFORCE, 8, [0, 0, 5], 20, [0, 0, 100]);
    expect(painted(mask)).toEqual(TOP);
  });

  it("the sphere paints everything inside it, back sides too", () => {
    const geometry = box();
    const mask = new Uint8Array(12);
    paintSphere(geometry, mask, PAINT_ENFORCE, 8, [0, 0, 5], 20, null);
    expect(painted(mask)).toHaveLength(12);
  });
});

describe("fill", () => {
  it("fills one flat face of a box and stops at its edges", () => {
    const geometry = box();
    const mask = new Uint8Array(12);
    expect(paintFill(geometry, mask, PAINT_ENFORCE, 8, 5)).toBe(true);
    expect(painted(mask)).toEqual(TOP);
  });

  it("stays on one side of the prism when the bend allowed is small", () => {
    const geometry = prism();
    const region = fillRegion(geometry, 0, 5);
    expect(region).toHaveLength(2);
  });

  it("goes round all eight sides across the 45° bends, but not onto the caps", () => {
    const geometry = prism();
    const region = fillRegion(geometry, 0, 50);
    expect(region).toHaveLength(16);
  });

  it("rubs out a filled face", () => {
    const geometry = box();
    const mask = new Uint8Array(12).fill(PAINT_ENFORCE);
    paintFill(geometry, mask, PAINT_NONE, 8, 5);
    expect(painted(mask)).toHaveLength(10);
    expect(paintFill(geometry, mask, PAINT_NONE, 8, 5)).toBe(false);
  });
});
