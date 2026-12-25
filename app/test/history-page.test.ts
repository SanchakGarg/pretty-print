/** The History page: its address-bar filters and the words it puts on a run. */
import { describe, expect, it } from "vitest";

import { historyQuery, isFiltered, readHistoryParams, writeHistoryParams } from "@client/pages/history/params";
import { progressLine, rangeLine, runLength } from "@client/pages/history/words";

describe("history params", () => {
  it("reads and writes the address bar, dropping what is not valid", () => {
    const p = readHistoryParams(new URLSearchParams("q=gear&printer=M-7K3Q&status=paused&filament=PLA&source=printer&from=2026-12-01&to=nope&page=2&run=r1"));
    expect(p).toMatchObject({ q: "gear", printer: "M-7K3Q", status: "paused", filament: "PLA", source: "printer", from: "2026-12-01", to: null, page: 2, run: "r1" });
    expect(readHistoryParams(new URLSearchParams("status=lost&source=x&page=-3"))).toMatchObject({ status: null, source: null, page: 1 });
    expect(writeHistoryParams(p).toString()).toBe("q=gear&printer=M-7K3Q&status=paused&filament=PLA&source=printer&from=2026-12-01&page=2&run=r1");
  });

  it("asks the server without the drawer, and knows when it is filtered", () => {
    const p = readHistoryParams(new URLSearchParams("run=r1&page=3"));
    expect(historyQuery(p)).toEqual({ q: undefined, printer: undefined, status: undefined, filament: undefined, source: undefined, from: undefined, to: undefined, page: 3 });
    expect(isFiltered(p)).toBe(false);
    expect(isFiltered(readHistoryParams(new URLSearchParams("from=2026-12-01")))).toBe(true);
  });
});

describe("history words", () => {
  it("says the progress line with what the printer gave", () => {
    expect(progressLine({ layer: 12, totalLayers: 300, remainingMinutes: 12 })).toBe("layer 12/300 · 12 min left");
    expect(progressLine({ layer: null, totalLayers: null, remainingMinutes: 90 })).toBe("1 h 30 min left");
    expect(progressLine({ layer: null, totalLayers: null, remainingMinutes: null })).toBe("");
  });

  it("counts the range and the run's length", () => {
    expect(rangeLine(1, 50, 312)).toBe("1–50 of 312");
    expect(rangeLine(7, 50, 312)).toBe("301–312 of 312");
    const startedAt = "2026-12-23T10:00:00Z";
    expect(runLength({ startedAt, endedAt: "2026-12-23T11:10:00Z", status: "printed" })).toBe("1 h 10 min");
    expect(runLength({ startedAt, endedAt: null, status: "printing" }, Date.parse("2026-12-23T10:14:00Z"))).toBe("14 min");
    expect(runLength({ startedAt, endedAt: null, status: "failed" })).toBeNull();
  });
});
