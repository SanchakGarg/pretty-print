import type { ColourPaint, PartPaint, PlateFilament, PrinterView } from "@shared/api";
import { colourOf, filamentById, isFilamentId } from "@shared/filaments";
import { MAX_SLOTS, filamentCapacity, isToolchanger, multiFilament, nozzleCount } from "@shared/nozzles";
import { clashWords, kindClash, plateSlotsUsed } from "@shared/plate-filaments";
import { groupByFilament } from "@shared/progress";
import { familyOf } from "@shared/colour-family";
import { colourDistance, family } from "@shared/tray-match";

import { bestFilament, profilesOf, type Printer } from "./choices";

/*
 * A plate's filaments in the builder: the spools loaded on its printer, the
 * list of filament slots the plate prints with (slot 1 first), and each
 * part's base slot. Pure, so it can be tested without a printer.
 *
 * A printer that holds one filament prints one per plate. One that holds
 * several (an AMS, or several nozzles or toolheads) starts a plate with a box
 * per filament it holds, filled from what is loaded there: each part starts
 * in the box nearest the colour it asked for, and colour can be painted on
 * it, one kind of filament per nozzle.
 */

/** One loaded spool, AMS tray or toolhead filament, as the colour strip shows it. */
export type Spool = {
  /** Stable key for lists: "tray-3", "head-1". */
  key: string;
  /** Bambu: the AMS tray (an ams_mapping index). Null on a toolchanger. */
  tray: number | null;
  /** A toolchanger's toolhead it is loaded on (0 is T1). Null on a Bambu. */
  toolhead: number | null;
  /** The nozzle or toolhead it feeds (H2: 0 right, 1 left). Null when not said. */
  extruder: number | null;
  /** Where it sits, short: "AMS 1 · 3", "T2", "Ext". */
  place: string;
  /** What the printer says it holds ("PLA", "PETG-CF"). */
  type: string | null;
  colourHex: string | null;
  /** A multicolour spool's colours, when the printer reports more than one. */
  colourStops: string[] | null;
  /** The filament profile it matched, when it matched one. */
  profileName: string | null;
  colourId: string | null;
};

/**
 * Every loaded spool or toolhead a printer reports, in its own order. Empty while it is offline. `empty`:
 * its empty AMS slots too, in their places (for showing; nothing can print from them).
 */
export function spoolsOf(printer: Pick<Printer, "trays">, { empty = false }: { empty?: boolean } = {}): Spool[] {
  const trays = (printer.trays ?? []).filter((t) => t.type || (empty && !/^(toolhead|spool)/i.test(t.label)));
  const outside = trays.filter((t) => /^spool$/i.test(t.label)).length;
  return trays.map((t) => {
    const head = /^toolhead\s+(\d+)/i.exec(t.label);
    const toolhead = head ? Number(head[1]) - 1 : null;
    const place = toolhead !== null ? `T${toolhead + 1}` : /^spool$/i.test(t.label) ? (outside > 1 ? (t.tray === 254 ? "Ext L" : "Ext R") : "Ext") : t.label;
    return {
      key: toolhead !== null ? `head-${toolhead}` : `tray-${t.tray}`,
      tray: toolhead !== null ? null : t.tray,
      toolhead,
      extruder: toolhead ?? (typeof t.extruder === "number" ? t.extruder : null),
      place,
      type: t.type,
      colourHex: t.colourHex ?? null,
      colourStops: t.colourStops ?? null,
      profileName: t.profileName,
      colourId: t.colourId,
    };
  });
}

/**
 * Every place a printer holds filament, in its own order, as a box's popover shows them: what is loaded, and
 * its empty AMS slots in their places; on a toolchanger every toolhead from T1, empty ones too. Empty while
 * it is offline.
 */
export function placesToPick(printer: Pick<Printer, "code" | "look" | "engine" | "trays">, view?: PrinterView): Spool[] {
  const spools = spoolsOf(printer, { empty: true });
  if (!isToolchanger(lookOf(printer, view), liveOf(printer, view)) || spools.length === 0) return spools;
  const heads = Math.max(capacityOf(printer, view), ...spools.map((s) => (s.toolhead ?? 0) + 1));
  return Array.from(
    { length: heads },
    (_, i): Spool => spools.find((s) => s.toolhead === i) ?? { key: `head-${i}`, tray: null, toolhead: i, extruder: i, place: `T${i + 1}`, type: null, colourHex: null, colourStops: null, profileName: null, colourId: null },
  );
}

/** How the app reaches a printer, from what the builder knows: its live view when there is one, else its slicer. */
export const lookOf = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) => ({
  look: printer.look,
  link: view?.code === printer.code ? view.link : printer.engine === "bambu" ? ("bambu" as const) : ("moonraker" as const),
});

/** The printer's live report, when `view` is it. */
const liveOf = (printer: Pick<Printer, "code">, view?: PrinterView) => (view?.code === printer.code ? view.live : null);

/** Colour can be painted on a plate for this printer: it has several nozzles or toolheads, or an AMS. */
export const canPaintColour = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) => multiFilament(lookOf(printer, view), liveOf(printer, view));

/** How many filament boxes this printer starts a plate with (see `filamentCapacity`). */
export const capacityOf = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) => filamentCapacity(lookOf(printer, view), liveOf(printer, view));

/** One nozzle takes every filament: a printer with a single nozzle (a P2S). */
export const singleNozzleOf = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) => {
  const l = lookOf(printer, view);
  return !isToolchanger(l, liveOf(printer, view)) && nozzleCountOf(printer, view) < 2;
};
const nozzleCountOf = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) => nozzleCount(lookOf(printer, view), liveOf(printer, view));

/** A spool of this material (any PLA for PLA). */
export const sameMaterial = (spool: Pick<Spool, "type">, material: string) => Boolean(spool.type) && family(spool.type) === family(material);

/** The material people ask for ("PETG") that a spool holds ("PETG-CF" is PETG), or null when it is none of them. */
export function materialOfSpool(spool: Pick<Spool, "type">): string | null {
  const kind = family(spool.type);
  return isFilamentId(kind) ? kind : null;
}

/**
 * Why a spool cannot join the plate's filaments, or null when it can: it puts two kinds of filament on one
 * nozzle or toolhead (on a one-nozzle printer, on the nozzle). Null for one already on the plate.
 */
export function spoolClash(filaments: readonly PlateFilament[], spool: Spool, nozzleName: (index: number) => string, singleNozzle = false): string | null {
  if (slotOfSpool(filaments, spool) || (spool.extruder === null && !singleNozzle)) return null;
  const material = materialOfSpool(spool) ?? spool.type ?? "";
  const clash = kindClash([...filaments, { material }], [...filaments.map((f) => f.extruder), spool.extruder], singleNozzle);
  return clash ? clashWords(clash, singleNozzle ? "the nozzle" : `the ${nozzleName(clash.extruder)}`) : null;
}

/** The loaded spool of this material nearest to a colour, or null when none of it is loaded. `ok` can rule spools out. */
export function nearestSpool(spools: readonly Spool[], material: string, colourHex: string, ok: (spool: Spool) => boolean = () => true): Spool | null {
  let best: { spool: Spool; d: number } | null = null;
  for (const spool of spools) {
    if (!sameMaterial(spool, material) || !ok(spool)) continue;
    const d = spool.colourHex ? colourDistance(spool.colourHex, colourHex) : 999;
    if (!best || d < best.d) best = { spool, d };
  }
  return best?.spool ?? null;
}

/** The name of the colour people can ask for in this material that is nearest to a spool's colour: plates are named in those. */
export function paletteName(material: string, colourHex: string | null): string {
  const colours = filamentById(material)?.colours ?? [];
  if (!colourHex || colours.length === 0) return colours[0]?.name ?? "Black";
  return colours.reduce((a, b) => (colourDistance(b.hex, colourHex) < colourDistance(a.hex, colourHex) ? b : a)).name;
}

/** The filament profile for a spool: the one it matched, if the printer offers it for this material, else the best for its colour. */
export function spoolProfile(printer: Printer, spool: Spool, material: string): string {
  if (spool.profileName && profilesOf(printer, material).some((p) => p.name === spool.profileName)) return spool.profileName;
  return bestFilament(printer, material, spool.colourId ?? colourOf(material, paletteName(material, spool.colourHex))?.id ?? null);
}

/** A plate filament that prints from this spool. */
export function spoolFilament(printer: Printer, spool: Spool, material: string): PlateFilament {
  const colourHex = spool.colourHex ?? colourOf(material, paletteName(material, null))?.hex ?? "#2b2b2b";
  return {
    material,
    colourName: paletteName(material, spool.colourHex),
    colourHex,
    profile: spoolProfile(printer, spool, material),
    spoolColourId: null,
    tray: spool.tray,
    extruder: spool.extruder,
  };
}

/** A plate filament tied to no spool: the colour asked for, with the plate's profile. */
export const looseFilament = (material: string, colourName: string, colourHex: string, profile: string): PlateFilament => ({
  material,
  colourName,
  colourHex,
  profile,
  spoolColourId: null,
  tray: null,
  extruder: null,
});

/** The plate filament prints from this spool. */
export const fromSpool = (filament: Pick<PlateFilament, "tray" | "extruder">, spool: Spool) =>
  spool.tray !== null ? filament.tray === spool.tray : filament.tray === null && filament.extruder === spool.toolhead;

/** The slot (from 1) of the plate's filament printing from this spool, or 0 when none does. */
export const slotOfSpool = (filaments: readonly PlateFilament[], spool: Spool) => filaments.findIndex((f) => fromSpool(f, spool)) + 1;

/** The slot for a spool: the plate's one that prints from it, or a new one added at the end. */
export function withSpool(filaments: readonly PlateFilament[], printer: Printer, spool: Spool, material: string): { filaments: PlateFilament[]; slot: number } {
  const slot = slotOfSpool(filaments, spool);
  if (slot) return { filaments: [...filaments], slot };
  return { filaments: [...filaments, spoolFilament(printer, spool, material)], slot: filaments.length + 1 };
}

/** What a part asked for. */
/** `material`: the part's own, when it is not the plate's. */
export type Asked = { id: string; material?: string; colourName: string; colourHex: string };

/** A box with nothing in it yet: no material, no profile, a neutral colour, tied to no spool. */
export const emptyBox = (): PlateFilament => ({ material: "", colourName: "", colourHex: "#d9d4cc", profile: "", spoolColourId: null, tray: null, extruder: null });

/** The box has nothing chosen for it (never painted with, never saved). */
export const isEmptyBox = (f: Pick<PlateFilament, "material">) => !f.material;

/** A place in the printer's row of filaments: its box, and the spool (AMS tray or toolhead) it stands for. */
type Place = { box: PlateFilament; tray: number | null; toolhead: number | null };

/** One place per filament the printer can hold, in its own order: AMS slots and outside spools; or toolheads from T1, empty ones too. */
function placesOf(printer: Printer, view: PrinterView | undefined): Place[] {
  const capacity = capacityOf(printer, view);
  const toolchanger = isToolchanger(lookOf(printer, view), liveOf(printer, view));
  const boxOf = (spool: Spool): PlateFilament => {
    const material = materialOfSpool(spool) ?? spool.type ?? "";
    return material ? spoolFilament(printer, spool, material) : emptyBox();
  };
  if (toolchanger) {
    const places: Place[] = Array.from({ length: capacity }, (_, i) => ({ box: emptyBox(), tray: null, toolhead: i }));
    for (const spool of spoolsOf(printer, { empty: true })) if (spool.toolhead !== null && places[spool.toolhead]) places[spool.toolhead]!.box = boxOf(spool);
    return places;
  }
  const places: Place[] = spoolsOf(printer, { empty: true }).map((spool) => ({ box: boxOf(spool), tray: spool.tray, toolhead: null }));
  while (places.length < capacity) places.push({ box: emptyBox(), tray: null, toolhead: null });
  return places.slice(0, MAX_SLOTS);
}

/** The filaments' nozzles for the kind rule: on one nozzle every box is on it. */
const nozzlesOfBoxes = (list: readonly PlateFilament[]) => list.map((f) => f.extruder);

/**
 * The boxes a plate starts with, and each part's base slot. One box per filament the printer can hold, from
 * what is loaded there (an empty box where nothing is, or nothing is known). Each part then takes the nearest
 * box of its material that keeps one kind per nozzle; failing that, a new box of its own colour, tied to no
 * spool, while there are fewer than 10 boxes. A printer that holds one filament gets one box.
 */
export function startPalette(printer: Printer, view: PrinterView | undefined, parts: readonly Asked[], material: string, profile: string): { filaments: PlateFilament[]; base: Record<string, number> } {
  const all = parts.map((p) => ({ ...p, material: p.material ?? material }));
  const capacity = capacityOf(printer, view);
  if (capacity <= 1) {
    const first = all[0];
    const one = first ? startOneFilament(printer, first.material, first.colourName, first.colourHex, first.material === material || !first.material ? profile : bestFilament(printer, first.material, colourOf(first.material, first.colourName)?.id ?? null) || profile) : looseFilament(material, "Black", "#2b2b2b", profile);
    return { filaments: [one], base: Object.fromEntries(parts.map((p) => [p.id, 1])) };
  }
  const single = singleNozzleOf(printer, view);
  let filaments = placesOf(printer, view).map((p) => p.box);
  const base: Record<string, number> = {};
  const used = new Set<number>();
  // The material with the fewest boxes loaded picks first, so it gets a nozzle; the plate's own wins a tie.
  const loadedOf = (m: string) => filaments.filter((f) => !isEmptyBox(f) && family(f.material) === family(m)).length;
  const ordered = [...all].sort((a, b) => loadedOf(a.material) - loadedOf(b.material) || Number(b.material === material) - Number(a.material === material));
  for (const part of ordered) {
    const own = part.material === material && profile ? profile : bestFilament(printer, part.material, colourOf(part.material, part.colourName)?.id ?? null) || profile;
    const got = boxForPart(printer, filaments, used, part, single, own);
    filaments = got.filaments;
    used.add(got.slot);
    base[part.id] = got.slot;
  }
  const inOrder = orderPalette(filaments, printer, view);
  return { filaments: inOrder.filaments, base: Object.fromEntries(parts.map((p) => [p.id, inOrder.slotMap.get(base[p.id] ?? 1) ?? 1])) };
}

/**
 * The nozzle a box tied to no spool prints with, for the kind rule: the one already printing its kind among
 * the boxes in use, else the one a spool of it is loaded on (unless that mixes kinds there), else none. None on
 * a one-nozzle printer.
 */
export function looseExtruder(inUse: readonly PlateFilament[], material: string, colourHex: string, spools: readonly Spool[], single: boolean): number | null {
  if (single) return null;
  const wanted = [...inUse.filter((f) => family(f.material) === family(material)).map((f) => f.extruder), nearestSpool(spools, material, colourHex)?.extruder];
  const fits = (e: number | null | undefined) => e != null && !kindClash([...inUse, { material }], [...inUse.map((f) => f.extruder), e], single);
  return wanted.find(fits) ?? null;
}

/**
 * The box a part takes: the nearest of its material that keeps one kind per nozzle with the boxes in use
 * (`used`: slots from 1); failing that, a new box of its own colour with `profile`, tied to no spool, while
 * there are fewer than 10; failing that, the first box of its material (or box 1).
 */
export function boxForPart(printer: Printer, filaments: readonly PlateFilament[], used: Iterable<number>, part: { material: string; colourName: string; colourHex: string }, single: boolean, profile: string): { filaments: PlateFilament[]; slot: number } {
  const inUse = [...new Set(used)];
  let best: { slot: number; d: number } | null = null;
  filaments.forEach((f, i) => {
    if (isEmptyBox(f) || family(f.material) !== family(part.material)) return;
    const slots = [...new Set([...inUse, i + 1])].filter((s) => filaments[s - 1]);
    if (kindClash(slots.map((s) => filaments[s - 1]!), slots.map((s) => filaments[s - 1]!.extruder), single)) return;
    const d = colourDistance(f.colourHex, part.colourHex);
    if (!best || d < best.d) best = { slot: i + 1, d };
  });
  const found = (best as { slot: number } | null)?.slot;
  if (found) return { filaments: [...filaments], slot: found };
  if (filaments.length < MAX_SLOTS) {
    const boxes = inUse.map((s) => filaments[s - 1]).filter((f): f is PlateFilament => Boolean(f));
    const extruder = looseExtruder(boxes, part.material, part.colourHex, spoolsOf(printer), single);
    return { filaments: [...filaments, { ...looseFilament(part.material, part.colourName, part.colourHex, profile), extruder }], slot: filaments.length + 1 };
  }
  return { filaments: [...filaments], slot: filaments.findIndex((f) => !isEmptyBox(f) && family(f.material) === family(part.material)) + 1 || 1 };
}

/**
 * Why a box cannot be painted with or given to a part, or null when it can: it has nothing chosen yet, or
 * its kind would share a nozzle with another kind among the boxes in use (`used`: slots from 1).
 * `nozzleName` says where, in words.
 */
export function boxBlock(filaments: readonly PlateFilament[], used: readonly number[], slot: number, singleNozzle: boolean, nozzleName: (index: number) => string = (i) => `nozzle ${i + 1}`): string | null {
  const box = filaments[slot - 1];
  if (!box || isEmptyBox(box)) return "Pick a filament for this box first.";
  const slots = [...new Set([...used, slot])].filter((s) => filaments[s - 1]);
  const clash = kindClash(slots.map((s) => filaments[s - 1]!), nozzlesOfBoxes(slots.map((s) => filaments[s - 1]!)), singleNozzle);
  return clash ? clashWords(clash, singleNozzle ? "the nozzle" : nozzleName(clash.extruder)) : null;
}

/**
 * The boxes of a saved plate on opening it: its own first, then the loaded places no saved box prints from,
 * up to as many as the printer has places (or the saved count when that is more), at most 10.
 */
export function reopenPalette(saved: readonly PlateFilament[], printer: Printer, view?: PrinterView): PlateFilament[] {
  // A saved box tied to no tray (an older plate's) stands for the loaded spool of its kind and colour, once.
  const claimed = new Set<number>();
  const loose = (p: Place) => {
    if (p.tray === null || isEmptyBox(p.box)) return false;
    const i = saved.findIndex((f, k) => !claimed.has(k) && f.tray === null && !isEmptyBox(f) && family(f.material) === family(p.box.material) && colourDistance(f.colourHex, p.box.colourHex) <= NEAR && (f.extruder == null || f.extruder === p.box.extruder));
    if (i >= 0) claimed.add(i);
    return i >= 0;
  };
  const referenced = (p: Place) => (p.tray !== null ? saved.some((f) => f.tray === p.tray) || loose(p) : p.toolhead !== null && saved.some((f) => f.tray === null && f.extruder === p.toolhead));
  const places = placesOf(printer, view);
  const rest = places.filter((p) => !referenced(p)).map((p) => p.box);
  return [...saved, ...rest].slice(0, Math.min(MAX_SLOTS, Math.max(places.length, saved.length)));
}

/**
 * The one filament a plate starts with on a one-nozzle printer: the loaded spool nearest its colour, if one is
 * near enough to pass for it; else its own colour, tied to no spool (Send picks the nearest then).
 */
export function startOneFilament(printer: Printer, material: string, colourName: string, colourHex: string, profile: string): PlateFilament {
  const spool = nearestSpool(spoolsOf(printer), material, colourHex);
  if (spool?.colourHex && colourDistance(spool.colourHex, colourHex) <= NEAR) return { ...spoolFilament(printer, spool, material), profile };
  return looseFilament(material, colourName, colourHex, profile);
}

/** How far apart two colours may be and still pass for each other (as tray-match's warning has it). */
export const NEAR = 180;

/**
 * The same filaments on another printer: each moves to the loaded spool there nearest its colour, or stays
 * its colour, tied to no spool.
 */
export function rebind(filaments: readonly PlateFilament[], printer: Printer): PlateFilament[] {
  const spools = spoolsOf(printer);
  return filaments.map((f) => {
    const spool = nearestSpool(spools, f.material, f.colourHex);
    return spool ? { ...spoolFilament(printer, spool, f.material), colourName: f.colourName } : { ...f, tray: null, extruder: null, hotend: null, profile: bestFilament(printer, f.material, colourOf(f.material, f.colourName)?.id ?? null) || f.profile };
  });
}

/**
 * Where a colour sorts in a row of boxes: colours by hue (red first), then dark to light; black, greys and
 * white after every colour, dark to light.
 */
export function colourOrder(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})/i.exec(hex);
  if (!m) return [2, 0, 0];
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const l = (max + min) / 2;
  const fam = familyOf(hex);
  if (fam === "black" || fam === "grey" || fam === "white") return [1, l, 0];
  const d = max - min;
  let h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  if (h < 0) h += 360;
  // Reds either side of 0° sort together, first.
  return [0, h >= 345 ? h - 360 : h, l];
}

/**
 * The boxes in the printer's order: the ones tied to a place where it sits (AMS 1 slots 1–4, AMS 2…, the AMS
 * HT units, then the outside spools, left before right; or T1–T4 on a toolchanger), then the ones tied to none,
 * by material (in the order they first come) and then colour. An empty box keeps its place, so a fresh
 * plate's row still reads like the AMS. `slotMap` takes each old slot (from 1) to its new one.
 */
export function orderPalette(filaments: readonly PlateFilament[], printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView): { filaments: PlateFilament[]; slotMap: Map<number, number>; moved: boolean } {
  const toolchanger = isToolchanger(lookOf(printer, view), liveOf(printer, view));
  const placeOf = (f: PlateFilament) => f.tray ?? (toolchanger ? f.extruder : null) ?? null;
  const full = filaments.map((f, i) => ({ f, i })).filter(({ f }) => !isEmptyBox(f));
  const kindOf = (f: PlateFilament) => family(f.material) ?? f.material;
  const kinds = [...new Set(full.filter(({ f }) => placeOf(f) === null).map(({ f }) => kindOf(f)))];
  const keyOf = (f: PlateFilament): number[] => {
    const place = placeOf(f);
    return place !== null ? [0, place] : [1, kinds.indexOf(kindOf(f)), ...colourOrder(f.colourHex)];
  };
  const keys = new Map(full.map(({ f, i }) => [i, keyOf(f)]));
  const sorted = [...full].sort((a, b) => {
    const [x, y] = [keys.get(a.i)!, keys.get(b.i)!];
    for (let k = 0; k < Math.max(x.length, y.length); k++) if ((x[k] ?? 0) !== (y[k] ?? 0)) return (x[k] ?? 0) - (y[k] ?? 0);
    return a.i - b.i;
  });
  const out = [...filaments];
  const slotMap = new Map<number, number>();
  let next = 0;
  filaments.forEach((f, i) => {
    if (isEmptyBox(f)) return void slotMap.set(i + 1, i + 1);
    const from = sorted[next++]!;
    out[i] = from.f;
    slotMap.set(from.i + 1, i + 1);
  });
  const moved = [...slotMap].some(([a, b]) => a !== b);
  return { filaments: moved ? out : [...filaments], slotMap, moved };
}

/**
 * The boxes without box `slot`: the ones after it move up one, and whatever printed in it prints in box `into`
 * instead. `slotMap` takes each old slot (from 1) to its new one, the removed one to `into`'s, for renumberPaint
 * and renumberFeatures.
 */
export function removeBox(filaments: readonly PlateFilament[], slot: number, into: number): { filaments: PlateFilament[]; slotMap: Map<number, number> } {
  const after = (s: number) => (s > slot ? s - 1 : s);
  const slotMap = new Map(filaments.map((_, i) => [i + 1, i + 1 === slot ? after(into) : after(i + 1)]));
  return { filaments: filaments.filter((_, i) => i !== slot - 1), slotMap };
}

/**
 * The box to print in instead of box `slot` when it is removed: the nearest in colour of its material that
 * keeps one kind per nozzle with the other boxes in use (`used`: slots from 1); else box 1 (box 2 when box 1
 * is the one going). 0 when no other box has a filament.
 */
export function removeInto(filaments: readonly PlateFilament[], used: readonly number[], slot: number, singleNozzle: boolean): number {
  const box = filaments[slot - 1];
  const rest = used.filter((s) => s !== slot);
  let best: { slot: number; d: number } | null = null;
  filaments.forEach((f, i) => {
    if (i === slot - 1 || !box || isEmptyBox(box) || isEmptyBox(f) || family(f.material) !== family(box.material)) return;
    if (boxBlock(filaments, rest, i + 1, singleNozzle)) return;
    const d = colourDistance(f.colourHex, box.colourHex);
    if (!best || d < best.d) best = { slot: i + 1, d };
  });
  const found = (best as { slot: number } | null)?.slot;
  if (found) return found;
  const first = slot === 1 ? 2 : 1;
  if (filaments[first - 1] && !isEmptyBox(filaments[first - 1]!)) return first;
  return filaments.findIndex((f, i) => i !== slot - 1 && !isEmptyBox(f)) + 1;
}

/** A part's paint with its colour slots renumbered through `to` (old slot to new, every slot in it). No colour of its own is slot 1's. */
export function renumberPaint(paint: PartPaint, to: ReadonlyMap<number, number>): PartPaint {
  if (!paint.colour && (to.get(1) ?? 1) === 1) return paint;
  return { ...paint, colour: renumber(paint.colour ?? { base: 1, slots: {} }, to) };
}

/** Which slot prints walls, supports and the like, renumbered through `to`; 0 (each object's own) stays. */
export function renumberFeatures<T extends Partial<Record<string, number>>>(features: T | undefined, to: ReadonlyMap<number, number>): T | undefined {
  if (!features) return features;
  return Object.fromEntries(Object.entries(features).map(([k, n]) => [k, n ? (to.get(n) ?? n) : n])) as T;
}

/** A part's colour paint with every slot renumbered through `to`; slots it does not know are dropped. */
function renumber(colour: ColourPaint, to: ReadonlyMap<number, number>): ColourPaint {
  const base = to.get(colour.base) ?? 1;
  const slots: Record<string, number[]> = {};
  for (const [slot, tris] of Object.entries(colour.slots)) {
    const now = to.get(Number(slot));
    if (!now || now === base || tris.length === 0) continue;
    slots[String(now)] = [...(slots[String(now)] ?? []), ...tris].sort((a, b) => a - b);
  }
  return { base, slots };
}

/**
 * What is saved: only the filaments some part really uses, numbered from 1 with no gaps, and each part's
 * colour renumbered to match. Without colour (a one-nozzle printer), the plate's first filament alone, and no
 * colour paint.
 */
export function packFilaments(
  filaments: readonly PlateFilament[],
  paints: Readonly<Record<string, PartPaint>>,
  colour: boolean,
  /** Slots used other than by parts (walls or supports printed in one): kept too. */
  alsoUsed: readonly number[] = [],
): { filaments: PlateFilament[]; paints: Record<string, PartPaint>; slotMap: ReadonlyMap<number, number> } {
  const plain = (p: PartPaint): PartPaint => ({ enforce: p.enforce, block: p.block });
  if (!colour || filaments.length === 0) return { filaments: [filaments.find((f) => !isEmptyBox(f)) ?? filaments[0]].filter((f): f is PlateFilament => Boolean(f)), paints: Object.fromEntries(Object.entries(paints).map(([id, p]) => [id, plain(p)])), slotMap: new Map([[1, 1]]) };
  const used = [...new Set([...plateSlotsUsed(Object.values(paints)), ...alsoUsed])].sort((a, b) => a - b).filter((s) => s >= 1 && s <= filaments.length && !isEmptyBox(filaments[s - 1]!));
  const kept = used.length ? used : [1];
  const to = new Map(kept.map((slot, i) => [slot, i + 1]));
  return {
    slotMap: to,
    filaments: kept.map((slot) => filaments[slot - 1]!),
    paints: Object.fromEntries(Object.entries(paints).map(([id, p]) => [id, { ...plain(p), colour: renumber(p.colour ?? { base: 1, slots: {} }, to) }])),
  };
}

/** A part's paint with its base colour set to `slot` (what was painted in that slot becomes plain base). */
export function withBase(paint: PartPaint, slot: number): PartPaint {
  const colour = paint.colour ?? { base: 1, slots: {} };
  const slots = Object.fromEntries(Object.entries(colour.slots).filter(([s, tris]) => Number(s) !== slot && tris.length > 0));
  return { ...paint, colour: { base: slot, slots } };
}

/** The colour (hex) each slot is drawn in, slot 1 first. */
export const slotColours = (filaments: readonly PlateFilament[]) => filaments.map((f) => f.colourHex);

/** The tab key of a plate that mixes materials. */
export const MIXED = "Mixed";

/**
 * Parts sorted into plates: one per material and colour; or on a printer that holds several filaments (an AMS,
 * or several nozzles or toolheads) every part on one plate, as long as each kind of filament can have a nozzle
 * of its own (`kinds`: how many nozzles or toolheads), else one plate per material, keyed by the material alone.
 */
export function groupForPlates<P extends { material: string; colourName: string }>(parts: readonly P[], merged: boolean, kinds = 1) {
  if (!merged) return groupByFilament(parts);
  const materials = [...new Set(parts.map((p) => p.material))];
  if (materials.length > 1 && materials.length <= kinds) return [{ key: MIXED, material: parts[0]!.material, colourName: parts[0]!.colourName, parts: [...parts] }];
  const groups = new Map<string, { key: string; material: string; colourName: string; parts: P[] }>();
  for (const part of parts) {
    let group = groups.get(part.material);
    if (!group) groups.set(part.material, (group = { key: part.material, material: part.material, colourName: part.colourName, parts: [] }));
    group.parts.push(part);
  }
  return [...groups.values()];
}
