/** Right-click menus: what goes in them, where they sit, the keys, and when the browser keeps its own. */
import { describe, expect, it, vi } from "vitest";

import { jobMenu, partMenu, plateLink } from "@client/pages/all-prints/menu";
import { rejectLock } from "@client/pages/all-prints/rules";
import { bedMenu, keyWords, objectMenu } from "@client/pages/plate-builder/menus";
import { PRINT_WORDS, plateCardMenu, plateJobMenu, platePageMenu, platePartMenu } from "@client/pages/plates/menu";
import {
  anchorFor,
  firstFocus,
  isChoosable,
  isMenuKey,
  joinMenus,
  keepsNativeMenu,
  lastFocus,
  movedFar,
  pageMenu,
  placeMenu,
  sectionsOf,
  stepFocus,
  tidyMenu,
  typeAhead,
  type ChoosableItem,
  type MenuEntry,
  type MenuItem,
} from "@client/ui/context-menu-logic";
import type { CopyView, JobView, PartView } from "@shared/api";

const act = (label: string, more: Partial<ChoosableItem> = {}): MenuItem => ({ label, onSelect: () => {}, ...more }) as MenuItem;
const SEP = { kind: "separator" } as const;
const labels = (items: readonly MenuItem[]) => items.map((i) => (i.kind === "separator" ? "—" : i.kind === "label" ? `[${i.label}]` : i.label));
const choosable = (entries: MenuEntry[]) => tidyMenu(entries).filter(isChoosable);
const find = (entries: MenuEntry[], label: string) => choosable(entries).find((i) => i.label === label);

describe("tidying a menu", () => {
  it("drops left-out items and stray separators", () => {
    expect(labels(tidyMenu([SEP, false, act("Open"), null, SEP, SEP, undefined, act("Copy"), SEP, ""]))).toEqual(["Open", "—", "Copy"]);
  });
  it("drops a heading with nothing under it", () => {
    expect(labels(tidyMenu([{ kind: "label", label: "Link" }, SEP, act("Back"), { kind: "label", label: "Empty" }]))).toEqual(["Back"]);
  });
  it("keeps one copy of the same words and one link to the same page", () => {
    const items = tidyMenu([
      { kind: "copy", label: "Copy J-7K3QX", text: "J-7K3QX" },
      SEP,
      { kind: "copy", label: "Copy code", text: "J-7K3QX" },
      { kind: "link", label: "Open", to: "/queue" },
      { kind: "link", label: "Open again", to: "/queue" },
      { kind: "link", label: "Open in a new tab", to: "/queue", newTab: true },
    ]);
    expect(labels(items)).toEqual(["Copy J-7K3QX", "—", "Open", "Open in a new tab"]);
  });
  it("joins the menus round the thing clicked, nearest first, with a line between", () => {
    const chip: MenuEntry[] = [{ kind: "copy", label: "Copy J-7K3QX", text: "J-7K3QX" }];
    const row: MenuEntry[] = [act("Open"), SEP, { kind: "copy", label: "Copy J-7K3QX", text: "J-7K3QX" }];
    expect(labels(joinMenus([chip, row]))).toEqual(["Copy J-7K3QX", "—", "Open"]);
    expect(labels(joinMenus([[], row]))).toEqual(["Open", "—", "Copy J-7K3QX"]);
  });
  it("splits it into runs, each with its heading", () => {
    const items = tidyMenu([{ kind: "label", label: "Link" }, act("Open link"), SEP, act("Back"), act("Reload")]);
    expect(sectionsOf(items).map((s) => [s.label, s.items.map((x) => x.item.label)])).toEqual([
      ["Link", ["Open link"]],
      [null, ["Back", "Reload"]],
    ]);
    // Indexes point back into the whole list, for the keys.
    expect(sectionsOf(items)[1]!.items.map((x) => x.index)).toEqual([3, 4]);
  });
});

describe("moving through it with the keys", () => {
  const items = tidyMenu([{ kind: "label", label: "Print" }, act("Open"), act("Approve", { disabled: "In review" }), SEP, act("Copy"), act("Cancel")]);
  // [Print] Open Approve — Copy Cancel  →  0 1 2 3 4 5

  it("starts at the first or last item, never a heading or line", () => {
    expect(firstFocus(items)).toBe(1);
    expect(lastFocus(items)).toBe(5);
  });
  it("steps over lines, lands on switched-off items, and wraps round", () => {
    expect(stepFocus(items, 1, 1)).toBe(2);
    expect(stepFocus(items, 2, 1)).toBe(4);
    expect(stepFocus(items, 5, 1)).toBe(1);
    expect(stepFocus(items, 1, -1)).toBe(5);
    expect(stepFocus(items, -1, -1)).toBe(5);
  });
  it("has nowhere to go in a menu of only lines", () => {
    expect(stepFocus([SEP], -1, 1)).toBe(-1);
  });
  it("jumps to the next item starting with the letters typed", () => {
    expect(typeAhead(items, -1, "c")).toBe(4);
    expect(typeAhead(items, 4, "c")).toBe(5);
    expect(typeAhead(items, 5, "c")).toBe(4);
    expect(typeAhead(items, 4, "ca")).toBe(5);
    expect(typeAhead(items, 1, "z")).toBe(1);
  });
  it("opens from the menu key or Shift F10 only", () => {
    expect(isMenuKey({ key: "ContextMenu", shiftKey: false })).toBe(true);
    expect(isMenuKey({ key: "F10", shiftKey: true })).toBe(true);
    expect(isMenuKey({ key: "F10", shiftKey: false })).toBe(false);
    expect(isMenuKey({ key: "F10", shiftKey: true, ctrlKey: true })).toBe(false);
  });
});

describe("where it sits", () => {
  const view = { width: 1000, height: 800 };
  const size = { width: 200, height: 300 };

  it("opens down and right of the pointer", () => {
    expect(placeMenu({ x: 100, y: 100 }, size, view)).toEqual({ left: 102, top: 102, maxHeight: null, flipX: false, flipY: false });
  });
  it("opens to the left near the right edge, and upwards near the bottom", () => {
    const p = placeMenu({ x: 950, y: 700 }, size, view);
    expect(p).toMatchObject({ flipX: true, flipY: true, left: 748, top: 398 });
  });
  it("is clamped inside the screen when it fits neither way", () => {
    const narrow = placeMenu({ x: 150, y: 20 }, { width: 200, height: 100 }, { width: 300, height: 800 });
    expect(narrow.left).toBe(92);
    expect(narrow.left + 200).toBeLessThanOrEqual(300 - 8);
    expect(narrow.flipX).toBe(false);
  });
  it("never starts above or left of the margin", () => {
    const p = placeMenu({ x: -40, y: -40 }, size, view);
    expect(p.left).toBe(8);
    expect(p.top).toBe(8);
  });
  it("scrolls when taller than the screen", () => {
    const p = placeMenu({ x: 100, y: 500 }, { width: 200, height: 900 }, view);
    expect(p).toMatchObject({ top: 8, maxHeight: 784 });
  });
  it("from the keys: under a small thing, over the middle of a big one", () => {
    expect(anchorFor({ left: 40, top: 100, width: 300, height: 40 })).toEqual({ x: 56, y: 140 });
    expect(anchorFor({ left: 0, top: 0, width: 800, height: 600 })).toEqual({ x: 400, y: 300 });
  });
  it("tells a right-click from a right-drag", () => {
    expect(movedFar({ x: 10, y: 10 }, { x: 12, y: 12 })).toBe(false);
    expect(movedFar({ x: 10, y: 10 }, { x: 14, y: 10 })).toBe(true);
  });
});

describe("when the browser keeps its own menu", () => {
  // Just enough of an element: `closest` matched against a list of what it sits in.
  const inside = (...matches: string[]) => ({ closest: (selector: string) => (selector.split(/,\s*/).some((s) => matches.includes(s)) ? {} : null) });

  it("inside text boxes, selects and editable things", () => {
    expect(keepsNativeMenu(inside("textarea"))).toBe(true);
    expect(keepsNativeMenu(inside("select"))).toBe(true);
    expect(keepsNativeMenu(inside('[contenteditable]:not([contenteditable="false"])'))).toBe(true);
    expect(keepsNativeMenu(inside("[data-native-menu]"))).toBe(true);
  });
  it("in a real text input (jsdom-free): the selector covers inputs but not tick boxes", () => {
    const selector: string[] = [];
    keepsNativeMenu({ closest: (s: string) => (selector.push(s), null) });
    expect(selector[0]).toMatch(/input:not\(\[type=checkbox\]\)/);
    expect(selector[0]).toMatch(/:not\(\[type=radio\]\)/);
  });
  it("whenever Shift is held", () => {
    expect(keepsNativeMenu(inside("div"), true)).toBe(true);
    expect(keepsNativeMenu(null, true)).toBe(true);
  });
  it("not elsewhere", () => {
    expect(keepsNativeMenu(inside("div"))).toBe(false);
    expect(keepsNativeMenu(null)).toBe(false);
    expect(keepsNativeMenu({})).toBe(false);
  });
});

describe("the menu for anywhere else", () => {
  const actions = { openLink: vi.fn(), openLinkInNewTab: vi.fn(), back: vi.fn(), forward: vi.fn(), reload: vi.fn() };
  const page = "http://localhost:3000/queue";

  it("is short: back, forward, reload and this page's link", () => {
    expect(labels(tidyMenu(pageMenu({ link: null, selection: "", canBack: true, canForward: true, page }, actions)))).toEqual(["Back", "Forward", "Reload", "Copy link to this page"]);
  });
  it("puts a link first, and a selection to copy", () => {
    const items = tidyMenu(pageMenu({ link: "http://localhost:3000/plates/P-AAAAA", selection: "hello", canBack: true, canForward: true, page }, actions));
    expect(labels(items)).toEqual(["[Link]", "Open link", "Open link in a new tab", "Copy link", "—", "Copy", "—", "Back", "Forward", "Reload", "Copy link to this page"]);
    expect(items.find((i) => i.kind === "copy" && i.label === "Copy link")).toMatchObject({ text: "http://localhost:3000/plates/P-AAAAA" });
  });
  it("switches Back and Forward off when there is nowhere to go", () => {
    const entries = pageMenu({ link: null, selection: "   ", canBack: false, canForward: false, page }, actions);
    expect(find(entries, "Back")?.disabled).toBe(true);
    expect(find(entries, "Forward")?.disabled).toBe(true);
    expect(find(entries, "Copy")).toBeUndefined();
  });
});

/* ---------- the menus on pages ---------- */

function part(jobCode: string, n: number, c: { printed?: number; planned?: number; waiting?: number } = {}, o: Partial<PartView> = {}): PartView {
  const copies: CopyView[] = [
    ...Array.from({ length: c.printed ?? 0 }, (): CopyView => ({ state: "printed", plate: { code: "P-AAAAA", status: "printed" }, objectCode: "P-AAAAA-01" })),
    ...Array.from({ length: c.planned ?? 0 }, (): CopyView => ({ state: "planned", plate: { code: "P-BBBBB", status: "ready" }, objectCode: "P-BBBBB-01" })),
    ...Array.from({ length: c.waiting ?? 0 }, (): CopyView => ({ state: "waiting", plate: null, objectCode: null })),
  ];
  return {
    id: `${jobCode}-${n}`,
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
    counts: { printed: c.printed ?? 0, printing: 0, planned: c.planned ?? 0, waiting: c.waiting ?? 0, total: copies.length },
    copies,
    plates: [],
    rejected: null,
    ...o,
  };
}

function job(code: string, state: JobView["state"], parts: PartView[]): JobView {
  const counts = parts.reduce((t, p) => ({ printed: t.printed + p.counts.printed, printing: 0, planned: t.planned + p.counts.planned, waiting: t.waiting + p.counts.waiting, total: t.total + p.counts.total }), {
    printed: 0,
    printing: 0,
    planned: 0,
    waiting: 0,
    total: 0,
  });
  return { id: code, code, title: `Print ${code}`, note: "", state, status: "queued", remarks: null, owner: { id: "u", code: "U-AAAA", name: "Ada", avatar: "u" }, parts, counts, place: null, plates: [], grams: null, demo: false, createdAt: "", updatedAt: "", doneAt: null };
}

const jobActions = () => ({ open: vi.fn(), approve: vi.fn(), reject: vi.fn(), pick: vi.fn() });

describe("a print's row in All prints", () => {
  it("in review: open, approve, select, copy and reject", () => {
    const j = job("J-AAAAA", "review", [part("J-AAAAA", 1, { waiting: 2 })]);
    const items = tidyMenu(jobMenu(j, false, jobActions()));
    expect(labels(items)).toEqual(["Open", "Approve", "Select", "—", "Copy J-AAAAA", "—", "Reject…"]);
    // It cannot go on a plate until it is approved, and says so.
    expect(find(jobMenu(j, false, jobActions()), "Select")?.disabled).toBe("In review: approve it first");
  });
  it("approving leaves out the rejected files, and says how many are left", () => {
    const j = job("J-AAAAA", "review", [part("J-AAAAA", 1, { waiting: 1 }), part("J-AAAAA", 2, { waiting: 1 }, { rejected: { reason: "", at: "" } }), part("J-AAAAA", 3, { waiting: 1 })]);
    expect(find(jobMenu(j, false, jobActions()), "Approve the other 2 files")).toBeDefined();
  });
  it("in the queue: its waiting parts go on a plate", () => {
    const j = job("J-AAAAA", "active", [part("J-AAAAA", 1, { waiting: 2 }), part("J-AAAAA", 2, { printed: 1 })]);
    expect(find(jobMenu(j, false, jobActions()), "Add to plate")).toMatchObject({ kind: "link", to: "/plates/new?parts=J-AAAAA-1" });
    expect(find(jobMenu(j, false, jobActions()), "Approve")).toBeUndefined();
  });
  it("with nothing waiting, or done: print it again, every part", () => {
    const j = job("J-AAAAA", "done", [part("J-AAAAA", 1, { printed: 2 }), part("J-AAAAA", 2, { printed: 1 })]);
    const items = jobMenu(j, false, jobActions());
    expect(find(items, "Print again")).toMatchObject({ to: "/plates/new?parts=J-AAAAA-1,J-AAAAA-2" });
    // A finished print is not rejected from here.
    expect(find(items, "Reject…")).toBeUndefined();
  });
  it("cannot be rejected while copies sit on a plate, and says why", () => {
    const j = job("J-AAAAA", "active", [part("J-AAAAA", 1, { planned: 2 })]);
    expect(find(jobMenu(j, false, jobActions()), "Reject…")?.disabled).toMatch(/on a plate/);
  });
  it("ticks and unticks, and copies the code", () => {
    const j = job("J-AAAAA", "active", [part("J-AAAAA", 1, { waiting: 1 })]);
    const a = jobActions();
    (find(jobMenu(j, false, a), "Select") as { onSelect: () => void }).onSelect();
    (find(jobMenu(j, true, a), "Unselect") as { onSelect: () => void }).onSelect();
    expect(a.pick.mock.calls).toEqual([[true], [false]]);
    // Partly ticked still offers Select (ticks the rest).
    expect(find(jobMenu(j, "some", a), "Select")).toBeDefined();
    expect(find(jobMenu(j, false, a), "Copy J-AAAAA")).toMatchObject({ kind: "copy", text: "J-AAAAA" });
  });
  it("rejected or cancelled: open and copy, nothing to plate", () => {
    const j = job("J-AAAAA", "rejected", [part("J-AAAAA", 1, { waiting: 1 })]);
    expect(labels(tidyMenu(jobMenu(j, false, jobActions())))).toEqual(["Open", "Select", "—", "Copy J-AAAAA"]);
    expect(find(jobMenu(j, false, jobActions()), "Select")?.disabled).toBe("The print is rejected");
  });
  it("a part's row: select it, plate just it, copy its code", () => {
    const j = job("J-AAAAA", "active", [part("J-AAAAA", 1, { waiting: 1 }), part("J-AAAAA", 2, { printed: 1 })]);
    expect(labels(tidyMenu(partMenu(j, j.parts[0]!, false, vi.fn())))).toEqual(["Select", "Add this part to a plate", "—", "Copy J-AAAAA-1"]);
    expect(find(partMenu(j, j.parts[1]!, true, vi.fn()), "Print this part again")).toMatchObject({ to: plateLink([j.parts[1]!]) });
    expect(find(partMenu(j, j.parts[1]!, true, vi.fn()), "Unselect")).toBeDefined();
  });
});

describe("the plate builder's menus", () => {
  const keys = keyWords(true);
  const act = { onTool: vi.fn(), onClone: vi.fn(), cloneWhy: null, onRemove: vi.fn() };
  it("one object: the tools with their keys, then Clone and Remove", () => {
    const onTool = vi.fn();
    const onClone = vi.fn();
    const items = objectMenu(1, { ...act, tools: true, keys, onTool, onClone });
    expect(labels(tidyMenu(items))).toEqual(["Lay on a face", "Rotate", "Scale", "Paint supports", "Paint colour", "—", "Clone", "Remove"]);
    (find(items, "Lay on a face") as { onSelect: () => void }).onSelect();
    expect(onTool).toHaveBeenCalledWith("flat");
    (find(items, "Clone") as { onSelect: () => void }).onSelect();
    expect(onClone).toHaveBeenCalled();
    expect(find(items, "Rotate")).toMatchObject({ keys: "R" });
    expect(find(items, "Remove")).toMatchObject({ danger: true, keys: "Del" });
  });
  it("Paint colour says why it is off on a printer with one nozzle", () => {
    const items = objectMenu(1, { ...act, tools: true, keys, toolWhy: (t) => (t === "colour" ? "Needs a printer with several nozzles or toolheads." : null) });
    expect(find(items, "Paint colour")).toMatchObject({ keys: "K", disabled: "Needs a printer with several nozzles or toolheads." });
    expect(find(items, "Paint supports")?.disabled).toBe(false);
  });
  it("Clone says why it is off", () => {
    expect(find(objectMenu(1, { ...act, tools: true, keys, cloneWhy: "This file was rejected." }), "Clone")?.disabled).toBe("This file was rejected.");
  });
  it("several objects: only Clone and Remove; the slice on screen: only Remove", () => {
    expect(labels(tidyMenu(objectMenu(3, { ...act, tools: true, keys })))).toEqual(["Clone 3 objects", "Remove 3 objects"]);
    expect(labels(tidyMenu(objectMenu(1, { ...act, tools: false, keys })))).toEqual(["Remove"]);
    expect(objectMenu(0, { ...act, tools: true, keys })).toEqual([]);
  });
  it("the empty bed: select all, arrange, orient, undo, redo, add parts", () => {
    const act = { selectAll: vi.fn(), arrange: vi.fn(), orient: vi.fn(), undo: vi.fn(), redo: vi.fn(), add: vi.fn() };
    const items = bedMenu({ objects: 4, canUndo: true, canRedo: false, arrangeOff: null }, keys, act);
    expect(labels(tidyMenu(items))).toEqual(["Select all", "Auto-arrange", "Auto orient everything", "—", "Undo", "Redo", "—", "Add parts"]);
    expect(find(items, "Redo")?.disabled).toBe(true);
    expect(find(items, "Undo")).toMatchObject({ disabled: false, keys: "⌘Z" });
    expect(find(bedMenu({ objects: 4, canUndo: true, canRedo: true, arrangeOff: "Loading the models" }, keys, act), "Auto-arrange")?.disabled).toBe("Loading the models");
  });
  it("offers Auto orient for the objects picked, when the builder gives it", () => {
    const onOrient = vi.fn();
    expect(find(objectMenu(2, { ...act, tools: true, keys, onOrient, orientOff: null }), "Auto orient 2 objects")).toMatchObject({ keys: "O", disabled: false });
    expect(find(objectMenu(1, { ...act, tools: true, keys }), "Auto orient")).toBeUndefined();
  });
  it("writes the keys for a Mac or not", () => {
    expect(keyWords(true)).toMatchObject({ all: "⌘A", redo: "⇧⌘Z" });
    expect(keyWords(false)).toMatchObject({ all: "Ctrl+A", redo: "Ctrl+Y" });
  });
});

describe("the plates' menus", () => {
  it("a card: open it here or in a new tab, its print button, edit, copy", () => {
    const run = vi.fn();
    const items = plateCardMenu({ code: "P-AAAAA", editable: true }, { ...PRINT_WORDS.send, run, blocked: null });
    expect(labels(tidyMenu(items))).toEqual(["Open", "Open in a new tab", "—", "Print", "Edit plate", "—", "Copy P-AAAAA"]);
    expect(find(items, "Open")).toMatchObject({ kind: "link", to: "/plates/P-AAAAA" });
    expect(find(items, "Open in a new tab")).toMatchObject({ newTab: true });
    (find(items, "Print") as { onSelect: () => void }).onSelect();
    expect(run).toHaveBeenCalled();
  });
  it("a card whose printer is not answering: Print says why it is off", () => {
    const items = plateCardMenu({ code: "P-AAAAA", editable: false }, { ...PRINT_WORDS["slice-send"], run: vi.fn(), blocked: "The H2C is not answering." });
    expect(find(items, "Slice and print")?.disabled).toBe("The H2C is not answering.");
    expect(find(items, "Edit plate")).toBeUndefined();
  });
  it("a card with nothing to press (printing, taken apart): open and copy only", () => {
    expect(labels(tidyMenu(plateCardMenu({ code: "P-AAAAA", editable: false }, null)))).toEqual(["Open", "Open in a new tab", "—", "Copy P-AAAAA"]);
  });
  it("the plate page: print again once printed, edit, download once sliced, copy", () => {
    const act = { printAgain: vi.fn(), download: vi.fn() };
    expect(labels(tidyMenu(platePageMenu({ code: "P-AAAAA", editable: false, hasFile: true, status: "printed" }, {}, act)))).toEqual(["Print again", "Download", "—", "Copy P-AAAAA"]);
    expect(labels(tidyMenu(platePageMenu({ code: "P-AAAAA", editable: true, hasFile: false, status: "draft" }, {}, act)))).toEqual(["Edit plate", "—", "Copy P-AAAAA"]);
  });
  it("the plate page: what its cards offer comes first, stopping and taking apart last", () => {
    const act = { printAgain: vi.fn(), download: vi.fn() };
    const run = vi.fn();
    const draft = { slice: { label: "Slice", run }, send: { label: "Send to print", run, blocked: "A demo plate is never sent to a printer." }, rename: { label: "Rename", run }, takeApart: { label: "Take apart", run } };
    const items = tidyMenu(platePageMenu({ code: "P-AAAAA", editable: true, hasFile: false, status: "draft" }, draft, act));
    expect(labels(items)).toEqual(["Slice", "Send to print", "Edit plate", "Rename", "—", "Copy P-AAAAA", "—", "Take apart"]);
    expect(find(items, "Send to print")?.disabled).toBe("A demo plate is never sent to a printer.");
    expect(find(items, "Take apart")).toMatchObject({ danger: true });
  });
  it("a print and a part listed on a plate", () => {
    expect(find(plateJobMenu("J-AAAAA"), "Open in All prints")).toMatchObject({ to: "/prints?job=J-AAAAA" });
    // A part row inside the print: its code, then the print's own menu.
    expect(labels(joinMenus([platePartMenu("J-AAAAA-2"), plateJobMenu("J-AAAAA")]))).toEqual(["Copy J-AAAAA-2", "—", "Open in All prints", "—", "Copy J-AAAAA"]);
  });
});

describe("printed by hand and rejecting one file, from the All prints menus", () => {
  const more = () => ({ ...jobActions(), byHand: vi.fn(), rejectFile: vi.fn() });

  it("a print in the queue offers its count by hand, at a part with copies waiting", () => {
    const j = job("J-AAAAA", "active", [part("J-AAAAA", 1, { printed: 1 }), part("J-AAAAA", 2, { waiting: 2 })]);
    const a = more();
    (find(jobMenu(j, false, a), "Printed by hand…") as { onSelect: () => void }).onSelect();
    expect(a.byHand).toHaveBeenCalledWith(j.parts[1]);
  });
  it("no count by hand in review, or with nothing left off a plate", () => {
    expect(find(jobMenu(job("J-AAAAA", "review", [part("J-AAAAA", 1, { waiting: 2 })]), false, more()), "Printed by hand…")).toBeUndefined();
    expect(find(jobMenu(job("J-AAAAA", "active", [part("J-AAAAA", 1, { planned: 2 })]), false, more()), "Printed by hand…")).toBeUndefined();
    // Already marked by hand: it can still be changed.
    expect(find(jobMenu(job("J-AAAAA", "active", [part("J-AAAAA", 1, { printed: 2 }, { printedByHand: 2 })]), false, more()), "Printed by hand…")).toBeDefined();
  });
  it("lists each file to reject on its own, and says why one cannot be", () => {
    const j = job("J-AAAAA", "active", [part("J-AAAAA", 1, { waiting: 1 }), part("J-AAAAA", 2, { planned: 1 })]);
    const a = more();
    const items = jobMenu(j, false, a);
    expect(labels(tidyMenu(items))).toContain("[Reject one file]");
    expect(find(items, "thing-2.stl…")?.disabled).toMatch(/on a plate/);
    (find(items, "thing-1.stl…") as { onSelect: () => void }).onSelect();
    expect(a.rejectFile).toHaveBeenCalledWith(j.parts[0]);
  });
  it("a single file is rejected with the whole print, not listed", () => {
    const j = job("J-AAAAA", "review", [part("J-AAAAA", 1, { waiting: 1 })]);
    expect(labels(tidyMenu(jobMenu(j, false, more())))).not.toContain("[Reject one file]");
  });
  it("many files: one entry that opens the print", () => {
    const j = job("J-AAAAA", "review", Array.from({ length: 8 }, (_, i) => part("J-AAAAA", i + 1, { waiting: 1 })));
    expect(find(jobMenu(j, false, more()), "Reject one file…")).toBeDefined();
  });
  it("a part's row: count by hand and reject just that file", () => {
    const j = job("J-AAAAA", "active", [part("J-AAAAA", 1, { waiting: 1 }), part("J-AAAAA", 2, { printed: 1 })]);
    const act = { byHand: vi.fn(), reject: vi.fn() };
    expect(labels(tidyMenu(partMenu(j, j.parts[0]!, false, vi.fn(), act)))).toEqual(["Select", "Add this part to a plate", "Printed by hand…", "—", "Copy J-AAAAA-1", "—", "Reject file…"]);
    // A copy printed on a plate holds the file, as the server says.
    expect(find(partMenu(j, j.parts[1]!, false, vi.fn(), act), "Reject file…")?.disabled).toMatch(/on a plate/);
    expect(find(partMenu(j, j.parts[1]!, false, vi.fn(), act), "Printed by hand…")?.disabled).toBe("Every copy is on a plate");
  });
  it("copies on failed or taken-apart plates do not hold the file", () => {
    const p = part("J-AAAAA", 1, { waiting: 1 }, { copies: [{ state: "waiting", plate: { code: "P-CCCCC", status: "failed" }, objectCode: null }] });
    expect(rejectLock({ state: "active" }, p)).toBeNull();
  });
});
