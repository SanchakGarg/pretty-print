import { describe, expect, it } from "vitest";

import { splitLayout, startLayout } from "@client/pages/plate-builder/layout";
import { cleanName } from "@client/pages/plate-builder/objects";
import { EMPTY_PAINT } from "@shared/geometry/paint";

const M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 40, 50, 0, 1];

describe("splitLayout", () => {
  const start = startLayout([
    { id: "a", copies: [1, 2], paint: { enforce: [3], block: [], colour: { base: 2, slots: { "1": [4] } } } },
    { id: "b", copies: 1 },
  ]);

  it("swaps each copy of the whole for one copy of every piece, same number, same matrix, same place in the list", () => {
    const out = splitLayout(start, "a", ["p", "q"], { "a#1": M });
    expect(out.copies.map((c) => c.id)).toEqual(["p#1", "q#1", "p#2", "q#2", "b#1"]);
    expect(out.copies[0]!.from).toEqual(M);
    expect(out.copies[1]!.from).toEqual(M);
    expect(out.copies[2]!.from).toBeUndefined();
    expect(out.copies.every((c) => c.at === null || c.partId === "b")).toBe(true);
  });

  it("keeps only the colour the whole printed in", () => {
    const out = splitLayout(start, "a", ["p", "q"], {});
    expect(out.paint.a).toBeUndefined();
    expect(out.paint.p).toEqual({ ...EMPTY_PAINT, colour: { base: 2, slots: {} } });
    expect(out.paint.b).toEqual(EMPTY_PAINT);
  });

  it("leaves a plate without the whole alone", () => {
    expect(splitLayout(start, "z", ["p"], {})).toBe(start);
  });
});

describe("cleanName", () => {
  it("drops the file's ending", () => {
    expect(cleanName("hook_v3.STL")).toBe("hook_v3");
    expect(cleanName("Lid - Body 2.step")).toBe("Lid - Body 2");
    expect(cleanName("plain")).toBe("plain");
  });
});
