/**
 * Split to objects on the server, the pure parts: how a saved plate is
 * rewritten (and back), which sets of pieces count as together, why a split is
 * refused, and that retired parts stay off plates.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { groupSets, joinContents, splitContents, type PlateContents, type PlateObj } from "@server/split-rewrite";

let server: { plates: typeof import("@server/plates"); again: typeof import("@server/print-again"); split: typeof import("@server/split") };

beforeAll(async () => {
  // The database client reads this on import; nothing here connects.
  process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";
  server = { plates: await import("@server/plates"), again: await import("@server/print-again"), split: await import("@server/split") };
});

const at = (x: number, y = 0) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1];
const obj = (partId: string, n: number, x: number, extra = false): PlateObj => ({ partId, n, matrix: at(x), extra });
const colour = { enforce: [1], block: [2], colour: { base: 2, slots: { "3": [4, 5] } } };
const plain = { enforce: [], block: [] };

const plate = (): PlateContents => ({
  objects: [obj("other", 1, 0), obj("P", 2, 40), obj("P", 3, 80, true), obj("late", 4, 120)],
  items: [
    { partId: "other", paint: plain, position: 0 },
    { partId: "P", paint: colour, position: 1 },
    { partId: "late", paint: plain, position: 2 },
  ],
});

describe("splitting a saved plate", () => {
  it("swaps each copy for one object per piece, same matrix and extra flag, numbered after the highest", () => {
    const out = splitContents(plate(), "P", ["a", "b"])!;
    expect(out.objects.map((o) => [o.partId, o.n, o.matrix[12], o.extra])).toEqual([
      ["other", 1, 0, false],
      ["late", 4, 120, false],
      ["a", 5, 40, false],
      ["b", 6, 40, false],
      ["a", 7, 80, true],
      ["b", 8, 80, true],
    ]);
  });

  it("puts the pieces where the whole was in the part list, keeping only the colour base", () => {
    const out = splitContents(plate(), "P", ["a", "b"])!;
    expect(out.items.map((i) => i.partId)).toEqual(["other", "a", "b", "late"]);
    expect(out.items.map((i) => i.position)).toEqual([0, 1, 2, 3]);
    expect(out.items[1]!.paint).toEqual({ enforce: [], block: [], colour: { base: 2, slots: {} } });
    expect(splitContents({ objects: plate().objects, items: [{ partId: "P", paint: plain, position: 0 }] }, "P", ["a"])!.items[0]!.paint).toEqual({ enforce: [], block: [] });
  });

  it("leaves a plate that does not hold the whole alone", () => {
    expect(splitContents({ objects: [obj("other", 1, 0)], items: [{ partId: "other", paint: plain, position: 0 }] }, "P", ["a", "b"])).toBeNull();
  });
});

describe("joining pieces back", () => {
  it("is the reverse of a split: each set of pieces is one whole again", () => {
    const split = splitContents(plate(), "P", ["a", "b"])!;
    const joined = joinContents(split, "P", ["a", "b"]);
    expect(joined).toHaveProperty("contents");
    const { contents } = joined as { contents: PlateContents };
    expect(contents.objects.filter((o) => o.partId === "P").map((o) => [o.matrix[12], o.extra])).toEqual([
      [40, false],
      [80, true],
    ]);
    expect(contents.objects.filter((o) => o.partId === "other" || o.partId === "late")).toHaveLength(2);
    expect(contents.items.map((i) => i.partId)).toEqual(["other", "P", "late"]);
    expect(contents.items.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(contents.items[1]!.paint).toEqual({ enforce: [], block: [], colour: { base: 2, slots: {} } });
  });

  it("matches matrices within 0.01 and no more", () => {
    const near: PlateObj[] = [obj("a", 1, 10), { ...obj("b", 2, 10), matrix: at(10.005) }];
    expect(groupSets(near, ["a", "b"])).toHaveLength(1);
    const apart: PlateObj[] = [obj("a", 1, 10), { ...obj("b", 2, 10), matrix: at(10.02) }];
    expect(groupSets(apart, ["a", "b"])).toBeNull();
  });

  it("pairs several copies by where they sit, whatever order they are numbered in", () => {
    const list = [obj("a", 1, 0), obj("a", 2, 50), obj("b", 3, 50), obj("b", 4, 0)];
    const sets = groupSets(list, ["a", "b"])!;
    expect(sets.map((s) => s.objects.map((o) => o.n))).toEqual([
      [1, 4],
      [2, 3],
    ]);
  });

  it("refuses sets that are not complete: a piece missing, left over, or an extra beside a real copy", () => {
    expect(groupSets([obj("a", 1, 0), obj("a", 2, 50), obj("b", 3, 0)], ["a", "b"])).toBeNull();
    expect(groupSets([obj("a", 1, 0), obj("b", 2, 0, true)], ["a", "b"])).toBeNull();
    expect(groupSets([obj("a", 1, 0)], ["a", "b"])).toBeNull();
  });

  it("says moved when a saved plate holds pieces that no longer sit together", () => {
    const moved: PlateContents = { objects: [obj("a", 1, 0), obj("b", 2, 30)], items: [{ partId: "a", paint: plain, position: 0 }, { partId: "b", paint: plain, position: 1 }] };
    expect(joinContents(moved, "P", ["a", "b"])).toEqual({ moved: true });
    expect(joinContents({ objects: [obj("other", 1, 0)], items: [{ partId: "other", paint: plain, position: 0 }] }, "P", ["a", "b"])).toBeNull();
  });
});

describe("why a split is refused", () => {
  const part = { code: "J-7K3QX-1", printedByHand: 0, rejected: false };
  it("allows an untouched part, even on plates waiting to be sliced or printed", () => {
    expect(server.split.whyNotNow([part], [{ plateCode: "P-1", status: "draft" }, { plateCode: "P-2", status: "ready" }, { plateCode: "P-3", status: "failed" }, { plateCode: "P-4", status: "cancelled" }])).toBeNull();
  });
  it("refuses a copy that printed, is printing or is being sent", () => {
    expect(server.split.whyNotNow([part], [{ plateCode: "P-1", status: "printed" }])).toMatch(/already printed on P-1/);
    expect(server.split.whyNotNow([part], [{ plateCode: "P-1", status: "printing" }])).toMatch(/printing on P-1/);
    expect(server.split.whyNotNow([part], [{ plateCode: "P-1", status: "sending" }])).toMatch(/printing on P-1/);
  });
  it("refuses copies printed by hand, a plate being sliced, and a rejected file", () => {
    expect(server.split.whyNotNow([{ ...part, printedByHand: 1 }], [])).toMatch(/printed by hand/);
    expect(server.split.whyNotNow([part], [{ plateCode: "P-9", status: "slicing" }])).toMatch(/P-9 is being sliced/);
    expect(server.split.whyNotNow([{ ...part, rejected: true }], [])).toMatch(/rejected/);
  });
  it("words the same for joining", () => {
    expect(server.split.whyNotNow([part], [{ plateCode: "P-1", status: "printed" }], "joined")).toMatch(/cannot be joined/);
  });
});

describe("retired parts stay off plates", () => {
  const live = { code: "J-7K3QX-1", jobCode: "J-7K3QX", state: "active" as const, rejected: false, free: 3 };
  it("refuses a retired part, for copies and for extras", () => {
    expect(server.plates.refusal({ ...live, retired: true }, 1)).toBe("J-7K3QX-1 was split into pieces, so it cannot go on a plate.");
    expect(server.plates.refusal({ ...live, retired: true }, { copies: 0, extras: 2 })).toMatch(/split into pieces/);
    expect(server.plates.refusal({ ...live, retired: false }, 1)).toBeNull();
  });
  it("leaves a retired part out when a plate is printed again", () => {
    const base = { partId: "a", code: "J-7K3QX-1", jobCode: "J-7K3QX", title: "Gear", state: "active" as const, rejected: false, paint: plain, matrices: [at(0)], free: 1 };
    const plan = server.again.againPlan([base, { ...base, partId: "b", code: "J-7K3QX-2", retired: true }]);
    expect(plan.kept.map((k) => k.partId)).toEqual(["a"]);
    expect(plan.left).toEqual([{ partCode: "J-7K3QX-2", jobCode: "J-7K3QX", title: "Gear", why: "it was split into pieces" }]);
  });
});
