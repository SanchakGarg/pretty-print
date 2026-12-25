import { describe, expect, it } from "vitest";

import type { JobRow } from "@server/printer-jobs";
import type { PrinterJobView, PrinterView } from "@shared/api";
import { ENDED, jobShownOf, onPrinter, tookOf } from "../src/client/pages/printers/words";

// The module opens a database handle on import; it connects only when queried.
process.env.DATABASE_URL ??= "postgres://unused@localhost/unused";
const { endedOf, toJobView } = await import("@server/printer-jobs");

const row: JobRow = {
  printerId: "p1",
  code: "P-ABCDE",
  name: "Lids",
  status: "printed",
  revision: 2,
  thumbPath: null,
  printPicturePath: null,
  material: "PLA",
  colourName: "Black",
  colourHex: "#111111",
  filaments: null,
  grams: 42,
  seconds: 3600,
  taskName: "P-ABCDE",
  progress: null,
  printError: null,
  sentAt: new Date("2026-01-01T10:00:00Z"),
  finishedAt: new Date("2026-01-01T11:30:00Z"),
  objectCount: 3,
};

describe("a printer's job names its filaments", () => {
  it("names the one in its columns on a plate from before", () => {
    expect(toJobView(row).filaments).toEqual([{ material: "PLA", colourName: "Black", colourHex: "#111111" }]);
  });
  it("names every filament a combined plate prints with", () => {
    const two = [
      { material: "PLA", colourName: "Black", colourHex: "#111111", profile: "a", tray: null, extruder: 0 },
      { material: "PETG", colourName: "Red", colourHex: "#cc0000", profile: "b", tray: null, extruder: 1 },
    ];
    expect(toJobView({ ...row, filaments: two }).filaments.map((f) => f.material)).toEqual(["PLA", "PETG"]);
  });
});

describe("how a print ended", () => {
  it("is nothing while it is on the printer", () => {
    expect(endedOf("sending", null)).toBeNull();
    expect(endedOf("printing", null)).toBeNull();
  });
  it("is printed, failed or cancelled", () => {
    expect(endedOf("printed", null)).toBe("printed");
    expect(endedOf("failed", "Nozzle clogged")).toBe("failed");
    expect(endedOf("failed", null)).toBe("failed");
    expect(endedOf("failed", "Stopped from here.")).toBe("cancelled");
    expect(endedOf("failed", "The print was stopped on the printer.")).toBe("cancelled");
    expect(endedOf("failed", "Error 0300400C")).toBe("cancelled");
  });
});

describe("a job as the card shows it", () => {
  it("maps the row, with the picture address and dates", () => {
    const view = toJobView({ ...row, thumbPath: "plates/p.png" });
    expect(view).toMatchObject({ code: "P-ABCDE", ended: "printed", objectCount: 3, grams: 42, finishedAt: "2026-01-01T11:30:00.000Z" });
    expect(view.pictureUrl).toMatch(/^\/api\/plates\/P-ABCDE\/picture\?v=/);
    expect(toJobView(row).pictureUrl).toBeNull();
  });
  it("gives the objects-only picture when one is kept, and says when it is not", () => {
    const kept = toJobView({ ...row, thumbPath: "plates/p.png", printPicturePath: "plates/printer-p.png" });
    expect(kept.hasPrinterPicture).toBe(true);
    expect(kept.printerPictureUrl).toMatch(/^\/api\/plates\/P-ABCDE\/printer-picture\?v=/);
    const none = toJobView({ ...row, thumbPath: "plates/p.png", printPicturePath: null });
    expect(none.hasPrinterPicture).toBe(false);
    expect(none.printerPictureUrl).toBeNull();
    expect(none.pictureUrl).not.toBeNull();
  });
});

const job = (over: Partial<PrinterJobView> = {}): PrinterJobView => ({ ...toJobView(row), ...over });
const printer = (live: PrinterView["live"], j: PrinterJobView | null) => ({ live, job: j });
const online = (over: object) => ({ connection: "online", gcodeState: "IDLE", subtask: null, ...over }) as PrinterView["live"];

describe("what the job section shows", () => {
  it("shows the plate on it, from the printer's own word", () => {
    const now = job({ status: "printing", ended: null });
    expect(jobShownOf(printer(online({ gcodeState: "RUNNING", subtask: "P-ABCDE" }), now))).toMatchObject({ kind: "now", live: true });
  });
  it("calls a print of another name someone else's", () => {
    expect(jobShownOf(printer(online({ gcodeState: "RUNNING", subtask: "benchy" }), job({ ended: null })))).toEqual({ kind: "other" });
  });
  it("falls back to our record when it is not answering", () => {
    expect(jobShownOf(printer(null, job({ status: "printing", ended: null })))).toMatchObject({ kind: "now", live: false });
  });
  it("shows the last plate when idle, or nothing", () => {
    expect(jobShownOf(printer(online({}), job()))).toMatchObject({ kind: "last" });
    expect(jobShownOf(printer(online({}), null))).toEqual({ kind: "none" });
    expect(onPrinter(job())).toBe(false);
  });
  it("shows a print started on the printer when it is newer than the last plate", () => {
    const outside = { id: "r1", name: "Back-Motor-Mount", file: null, ended: "printed" as const, filaments: [], gramsEstimated: null, gramsUsed: null, percent: 100, layer: null, totalLayers: null, error: null, endedAt: null, pictureUrl: null };
    const plate = job({ sentAt: "2026-12-20T10:00:00Z", finishedAt: "2026-12-20T12:00:00Z" });
    expect(jobShownOf({ ...printer(online({}), plate), lastOutside: { ...outside, startedAt: "2026-12-24T16:00:00Z" } })).toMatchObject({ kind: "outside" });
    expect(jobShownOf({ ...printer(online({}), plate), lastOutside: { ...outside, startedAt: "2026-12-19T16:00:00Z" } })).toMatchObject({ kind: "last" });
    expect(jobShownOf({ ...printer(online({}), null), lastOutside: { ...outside, startedAt: "2026-12-19T16:00:00Z" } })).toMatchObject({ kind: "outside" });
    // Printing now still wins.
    expect(jobShownOf({ ...printer(online({ gcodeState: "RUNNING", subtask: "x" }), plate), lastOutside: { ...outside, startedAt: "2026-12-24T16:00:00Z" } })).toEqual({ kind: "other" });
  });
  it("says how long it took, and has a word for each ending", () => {
    expect(tookOf({ sentAt: "2026-01-01T10:00:00Z", finishedAt: "2026-01-01T11:30:00Z" })).toBe(5400);
    expect(tookOf({ sentAt: null, finishedAt: "2026-01-01T11:30:00Z" })).toBeNull();
    expect(Object.values(ENDED).map((e) => e.word)).toEqual(["Printed", "Failed", "Cancelled"]);
  });
});
