/** What the job search offers for a plate (plate builder's Add parts, Plates page's New plate), and All prints' rules for it. */
import { describe, expect, it } from "vitest";

import { bulkPicks, canPlate, jobLock, partLock, platePicks } from "@client/pages/all-prints/rules";
import { jobPicks, offerJobs, offerOf, searchOffers, standingOf } from "@client/pages/plate-builder/offers";
import type { CopyView, JobView, PartView } from "@shared/api";
import { JOB_FILTER_TABS, matchesFilter } from "@shared/progress";

type Copies = { printed?: number; printing?: number; planned?: number; waiting?: number };

let next = 0;
function part(jobCode: string, n: number, c: Copies = {}, o: Partial<PartView> = {}): PartView {
  const order: Array<[CopyView["state"], number]> = [
    ["printed", c.printed ?? 0],
    ["printing", c.printing ?? 0],
    ["planned", c.planned ?? 0],
    ["waiting", c.waiting ?? 0],
  ];
  const copies = order.flatMap(([state, k]) => Array.from({ length: k }, (_, i): CopyView => (state === "waiting" ? { state, plate: null, objectCode: null } : { state, plate: { code: "P-AAAAA", status: "ready" }, objectCode: `P-AAAAA-${String(i + 1).padStart(2, "0")}` })));
  const counts = { printed: c.printed ?? 0, printing: c.printing ?? 0, planned: c.planned ?? 0, waiting: c.waiting ?? 0, total: copies.length };
  next += 1;
  return {
    id: `part-${next}`,
    code: `${jobCode}-${n}`,
    n,
    jobCode,
    modelName: `thing-${n}.stl`,
    modelFormat: "stl",
    modelBytes: 84,
    size: null,
    grams: 10,
    weighing: false,
    quantity: copies.length,
    printedByHand: 0,
    material: "PLA",
    colourName: "Black",
    colourHex: "#000000",
    pictureUrl: null,
    modelUrl: "",
    meshUrl: "",
    sourceUrl: null,
    counts,
    copies,
    plates: [],
    rejected: null,
    ...o,
  };
}

function job(code: string, state: JobView["state"], parts: PartView[], o: Partial<JobView> = {}): JobView {
  return {
    id: code,
    code,
    title: `Print ${code}`,
    note: "",
    state,
    status: "queued",
    remarks: null,
    owner: { id: `u-${code}`, code: "U-AAAA", name: "Ada Lovelace", avatar: `u-${code}` },
    parts,
    counts: { printed: 0, printing: 0, planned: 0, waiting: 0, total: 0 },
    place: null,
    plates: [],
    grams: null,
    demo: false,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    doneAt: null,
    ...o,
  };
}

const REJECTED = { reason: "", at: "2026-12-01T00:00:00Z" };

describe("a part on offer", () => {
  it("offers the waiting copies of a job in the queue", () => {
    const p = part("J-AAAAA", 1, { printed: 1, waiting: 2 });
    expect(offerOf({ state: "active" }, p)).toMatchObject({ free: [2, 3], standing: "2 copies waiting" });
  });
  it("leaves out copies already on the builder", () => {
    const p = part("J-AAAAA", 1, { waiting: 3 });
    expect(offerOf({ state: "active" }, p, new Set([1, 3])).free).toEqual([2]);
    expect(offerOf({ state: "active" }, p, new Set([1, 3])).standing).toBe("1 copy waiting");
  });
  it("says why nothing is waiting", () => {
    expect(standingOf({ state: "active" }, part("J-A", 1, { printed: 2 }))).toBe("Printed");
    expect(standingOf({ state: "active" }, part("J-A", 1, { planned: 1, printing: 1 }))).toBe("All on plates");
    expect(standingOf({ state: "active" }, part("J-A", 1, { printed: 1, planned: 1 }))).toBe("Printed or on plates");
    expect(standingOf({ state: "done" }, part("J-A", 1, { waiting: 1 }))).toBe("Marked done");
  });
  it("offers nothing waiting for a job that is done: it goes on as extras", () => {
    const p = part("J-AAAAA", 1, { waiting: 2 });
    expect(offerOf({ state: "done" }, p)).toMatchObject({ free: [], standing: "Marked done" });
  });
});

describe("the jobs on offer", () => {
  it("lists jobs in the queue or done, never review, rejected or cancelled ones, nor rejected files", () => {
    const list = offerJobs([
      job("J-QUEUE", "active", [part("J-QUEUE", 1, { planned: 1 }), part("J-QUEUE", 2, { waiting: 1 }, { rejected: REJECTED })]),
      job("J-DONEE", "done", [part("J-DONEE", 1, { printed: 1 })]),
      job("J-REVEW", "review", [part("J-REVEW", 1, { waiting: 1 })]),
      job("J-REJEC", "rejected", [part("J-REJEC", 1, { waiting: 1 })]),
      job("J-CANCL", "withdrawn", [part("J-CANCL", 1, { waiting: 1 })]),
    ]);
    expect(list.map((j) => [j.code, j.parts.map((p) => p.part.code)])).toEqual([
      ["J-QUEUE", ["J-QUEUE-1"]],
      ["J-DONEE", ["J-DONEE-1"]],
    ]);
  });
  it("puts jobs with copies waiting first, keeping the order otherwise", () => {
    const list = offerJobs([job("J-OLD01", "done", [part("J-OLD01", 1, { printed: 1 })]), job("J-WAIT1", "active", [part("J-WAIT1", 1, { waiting: 1 })]), job("J-OLD02", "active", [part("J-OLD02", 1, { planned: 1 })])]);
    expect(list.map((j) => j.code)).toEqual(["J-WAIT1", "J-OLD01", "J-OLD02"]);
  });
  it("keeps to one filament when asked", () => {
    const list = offerJobs([job("J-MIXED", "active", [part("J-MIXED", 1, { waiting: 1 }), part("J-MIXED", 2, { waiting: 1 }, { material: "PETG", colourName: "White" })])], {
      filament: { material: "PETG", colourName: "White" },
    });
    expect(list[0]!.parts.map((p) => p.part.code)).toEqual(["J-MIXED-2"]);
  });
  it("uses the builder's own free numbers for parts it knows", () => {
    const p = part("J-KNOWN", 1, { planned: 2 });
    const list = offerJobs([job("J-KNOWN", "active", [p])], { known: [{ part: p, jobTitle: "Known", free: [2, 3] }] });
    // 3 is an extra copy's number: only the job's own count as free.
    expect(list[0]!.parts[0]).toMatchObject({ free: [2], standing: "1 copy waiting" });
  });
  it("still offers copies the builder could put back when the page did not bring their job", () => {
    const p = part("J-GONE1", 1, { planned: 1 });
    const list = offerJobs([], { known: [{ part: p, jobTitle: "Gone", free: [1] }] });
    expect(list).toEqual([{ code: "J-GONE1", title: "Gone", owner: null, parts: [{ part: p, free: [1], standing: "1 copy waiting" }] }]);
  });
});

describe("searching the offers", () => {
  const list = offerJobs([
    job("J-GEARS", "active", [part("J-GEARS", 1, { waiting: 1 }, { modelName: "gear.stl" }), part("J-GEARS", 2, { waiting: 1 }, { modelName: "axle.stl" })], { title: "Gearbox" }),
    job("J-VASE1", "done", [part("J-VASE1", 1, { printed: 1 }, { modelName: "vase.stl" })], { title: "Vase", owner: { id: "u2", code: "U-BBBB", name: "Grace Hopper", avatar: "u2" } }),
  ]);
  it("keeps every part of a job whose title or owner matches", () => {
    expect(searchOffers(list, "gearbox").map((j) => j.parts.length)).toEqual([2]);
    expect(searchOffers(list, "grace").map((j) => j.code)).toEqual(["J-VASE1"]);
  });
  it("keeps only the parts whose file or code matches", () => {
    expect(searchOffers(list, "axle").map((j) => j.parts.map((p) => p.part.code))).toEqual([["J-GEARS-2"]]);
    expect(searchOffers(list, "j-gears-1").map((j) => j.parts.map((p) => p.part.code))).toEqual([["J-GEARS-1"]]);
  });
  it("reads codes as the server does", () => {
    expect(searchOffers(list, "j-vase1").map((j) => j.code)).toEqual(["J-VASE1"]);
    expect(searchOffers(list, "J-VASEL").map((j) => j.code)).toEqual(["J-VASE1"]);
  });
  it("shows everything with no search", () => {
    expect(searchOffers(list, "  ")).toEqual(list);
  });
});

describe("ticking a whole job", () => {
  it("picks its parts with copies waiting, or every part when none has any", () => {
    const [waiting] = offerJobs([job("J-SOME1", "active", [part("J-SOME1", 1, { waiting: 1 }), part("J-SOME1", 2, { printed: 1 })])]);
    expect(jobPicks(waiting!).map((p) => p.part.code)).toEqual(["J-SOME1-1"]);
    const [none] = offerJobs([job("J-NONE1", "done", [part("J-NONE1", 1, { printed: 1 }), part("J-NONE1", 2, { printed: 2 })])]);
    expect(jobPicks(none!).map((p) => p.part.code)).toEqual(["J-NONE1-1", "J-NONE1-2"]);
  });
});

describe("All prints: what can go on a plate", () => {
  it("takes any part of a job in the queue or done, even with nothing waiting", () => {
    expect(canPlate({ state: "active" }, { rejected: null })).toBe(true);
    expect(canPlate({ state: "done" }, { rejected: null })).toBe(true);
    expect(partLock({ state: "done" }, {})).toBeNull();
  });
  it("still refuses review, rejected and cancelled jobs, and rejected files", () => {
    expect(canPlate({ state: "review" }, {})).toBe(false);
    expect(canPlate({ state: "active" }, { rejected: REJECTED })).toBe(false);
    expect(partLock({ state: "review" }, {})).toBe("In review: approve it first");
    expect(partLock({ state: "rejected" }, {})).toBe("The print is rejected");
    expect(partLock({ state: "withdrawn" }, {})).toBe("Cancelled");
    expect(partLock({ state: "active" }, { rejected: REJECTED })).toBe("This file was rejected");
    expect(jobLock(job("J-ALLRJ", "active", [part("J-ALLRJ", 1, { waiting: 1 }, { rejected: REJECTED })]))).toBe("Every file was rejected");
    expect(jobLock(job("J-DONE2", "done", [part("J-DONE2", 1, { printed: 1 })]))).toBeNull();
  });
  it("ticks a print's waiting parts, or every part to print it again", () => {
    const mixed = job("J-MIX01", "active", [part("J-MIX01", 1, { waiting: 1 }), part("J-MIX01", 2, { planned: 1 })]);
    expect(platePicks(mixed).map((p) => p.code)).toEqual(["J-MIX01-1"]);
    const done = job("J-DONE3", "done", [part("J-DONE3", 1, { waiting: 1 }), part("J-DONE3", 2, { printed: 1 })]);
    expect(platePicks(done).map((p) => p.code)).toEqual(["J-DONE3-1", "J-DONE3-2"]);
  });
  it("ticks only waiting parts across many prints, unless none is waiting", () => {
    const waiting = job("J-WAIT2", "active", [part("J-WAIT2", 1, { waiting: 2 })]);
    const planned = job("J-PLAN2", "active", [part("J-PLAN2", 1, { planned: 1 })]);
    const done = job("J-DONE4", "done", [part("J-DONE4", 1, { printed: 1 })]);
    expect(bulkPicks([waiting, planned, done]).map(([, p]) => p.code)).toEqual(["J-WAIT2-1"]);
    expect(bulkPicks([planned, done]).map(([, p]) => p.code)).toEqual(["J-PLAN2-1", "J-DONE4-1"]);
    expect(bulkPicks([planned]).map(([, p]) => p.code)).toEqual(["J-PLAN2-1"]);
  });
});

describe("the hidden printable filter", () => {
  it("holds jobs in the queue (whatever their copies do) and done ones, and is not a tab", () => {
    for (const s of ["queued", "partly_planned", "planned", "printing", "partly_printed", "done"] as const) expect(matchesFilter(s, "printable")).toBe(true);
    for (const s of ["in_review", "rejected", "withdrawn"] as const) expect(matchesFilter(s, "printable")).toBe(false);
    expect(JOB_FILTER_TABS).not.toContain("printable");
  });
});
