import { describe, expect, it } from "vitest";

import { pageList } from "@client/ui/pager-logic";

describe("pageList", () => {
  it("is page 1 for one page, or nonsense", () => {
    expect(pageList(1, 1)).toEqual([1]);
    expect(pageList(3, 0)).toEqual([1]);
    expect(pageList(1, -4)).toEqual([1]);
  });
  it("shows every page up to 7", () => {
    for (let page = 1; page <= 7; page++) expect(pageList(page, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it("gaps the middle from 8 pages", () => {
    expect(pageList(1, 8)).toEqual([1, 2, "gap", 8]);
    expect(pageList(4, 8)).toEqual([1, 2, 3, 4, 5, "gap", 8]);
    expect(pageList(5, 8)).toEqual([1, "gap", 4, 5, 6, 7, 8]);
  });
  it("shows the first and last", () => {
    expect(pageList(1, 20)).toEqual([1, 2, "gap", 20]);
    expect(pageList(20, 20)).toEqual([1, "gap", 19, 20]);
  });
  it("shows the neighbours in the middle", () => {
    expect(pageList(10, 20)).toEqual([1, "gap", 9, 10, 11, "gap", 20]);
    expect(pageList(5, 20)).toEqual([1, "gap", 4, 5, 6, "gap", 20]);
  });
  it("fills a one-page gap near the edges", () => {
    expect(pageList(3, 20)).toEqual([1, 2, 3, 4, "gap", 20]);
    expect(pageList(18, 20)).toEqual([1, "gap", 17, 18, 19, 20]);
  });
  it("clamps the page", () => {
    expect(pageList(99, 20)).toEqual(pageList(20, 20));
    expect(pageList(0, 20)).toEqual(pageList(1, 20));
  });
});
