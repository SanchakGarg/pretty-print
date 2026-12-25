import type { ColourPaint, PartPaint, PlateFilament, PrinterView } from "@shared/api";
import { FILAMENT_IDS, colourOf, filamentById } from "@shared/filaments";
import { colourPaintAllowed, oneKindOnly } from "@shared/nozzles";
import { mixupWords, nozzleMixup, nozzlesOf, plateSlotsUsed } from "@shared/plate-filaments";
import { groupByFilament } from "@shared/progress";
import { colourDistance, family } from "@shared/tray-match";

import { bestFilament, profilesOf, type Printer } from "./choices";

/*
 * A plate's filaments in the builder: the spools loaded on its printer, the
 * list of filament slots the plate prints with (slot 1 first), and each
 * part's base slot. Pure, so it can be tested without a printer.
 *
 * A printer with one nozzle and no AMS prints one filament per plate: the
 * spool picked is the plate's one filament. One with an AMS (a P2S) prints
 * several colours of one kind of filament on a plate; one with several
 * nozzles or toolheads (an H2C, a U1) several kinds, one per nozzle. Either
 * way each part starts in the loaded spool nearest the colour it asked for,
 * and colour can be painted on it.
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
      profileName: t.profileName,
      colourId: t.colourId,
    };
  });
}

/** How the app reaches a printer, from what the builder knows: its live view when there is one, else its slicer. */
export const lookOf = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) => ({
  look: printer.look,
  link: view?.code === printer.code ? view.link : printer.engine === "bambu" ? ("bambu" as const) : ("moonraker" as const),
});

/** Colour can be painted on a plate for this printer: it has an AMS, or several nozzles or toolheads. */
export const canPaintColour = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) =>
  colourPaintAllowed(lookOf(printer, view), view?.code === printer.code ? view.live : null);

/** This printer has one nozzle: every colour on a plate is the same kind of filament. */
export const oneNozzle = (printer: Pick<Printer, "code" | "look" | "engine">, view?: PrinterView) =>
  oneKindOnly(lookOf(printer, view), view?.code === printer.code ? view.live : null);

/** A spool of this material (any PLA for PLA). */
export const sameMaterial = (spool: Pick<Spool, "type">, material: string) => Boolean(spool.type) && family(spool.type) === family(material);

/** The material people ask for ("PETG") that a spool holds ("PETG-CF" is PETG), or null when it is none of them. */
export function materialOfSpool(spool: Pick<Spool, "type">): string | null {
  const kind = family(spool.type);
  return kind && FILAMENT_IDS.includes(kind) ? kind : null;
}

/**
 * Why a spool can't join the plate's filaments: it would put two kinds of filament on one nozzle or toolhead.
 * Null when it can (or it is already one of them). `one`: the printer has one nozzle, which every spool feeds.
 */
export function spoolClash(filaments: readonly PlateFilament[], spool: Spool, nozzleName: (index: number) => string, one = false): string | null {
  if (slotOfSpool(filaments, spool) || (spool.extruder === null && !one)) return null;
  const material = materialOfSpool(spool) ?? spool.type ?? "";
  const list = [...filaments, { material }];
  const mixup = nozzleMixup(list, [...nozzlesOf(filaments, one), one ? 0 : spool.extruder]);
  return mixup ? (one ? `Holds ${spool.type}. One nozzle prints one kind of filament, and this plate is ${mixup.materials[0]}.` : mixupWords(mixup, `the ${nozzleName(mixup.extruder)}`)) : null;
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

/**
 * The filaments a plate starts with on a printer that paints colour, and each part's base slot: the loaded
 * spool nearest the colour it asked for, else slot 1. With nothing of the material loaded, slot 1 is the
 * first part's own colour, tied to no spool.
 */
export function startFilaments(printer: Printer, material: string, parts: readonly Asked[], profile: string, one = false): { filaments: PlateFilament[]; base: Record<string, number> } {
  const spools = spoolsOf(printer);
  let filaments: PlateFilament[] = [];
  const base: Record<string, number> = {};
  const all = parts.map((p) => ({ ...p, material: p.material ?? material }));
  // The material with the fewest spools loaded picks first, so it gets a nozzle; the plate's own wins a tie.
  const loadedOf = (m: string) => spools.filter((sp) => sameMaterial(sp, m)).length;
  const ordered = [...all].sort((a, b) => loadedOf(a.material) - loadedOf(b.material) || Number(b.material === material) - Number(a.material === material));
  for (const part of ordered) {
    // Never two kinds of filament on one nozzle.
    const spool = nearestSpool(spools, part.material, part.colourHex, (sp) => !spoolClash(filaments, sp, String, one));
    if (!spool) continue;
    const next = withSpool(filaments, printer, spool, part.material);
    filaments = next.filaments;
    base[part.id] = next.slot;
  }
  // A part with no spool it can use: its own colour, tied to no spool (Send finds one), never another material's slot.
  for (const part of ordered) {
    if (base[part.id]) continue;
    if (filaments.length > 0 && filaments.some((f) => f.material === part.material) === false) {
      filaments = [...filaments, looseFilament(part.material, part.colourName, part.colourHex, bestFilament(printer, part.material, colourOf(part.material, part.colourName)?.id ?? null))];
      base[part.id] = filaments.length;
      continue;
    }
    if (filaments.length === 0) filaments.push(looseFilament(part.material, part.colourName, part.colourHex, profile));
    base[part.id] = filaments.findIndex((f) => f.material === part.material) + 1 || 1;
  }
  if (filaments.length === 0) filaments.push(looseFilament(material, "Black", "#2b2b2b", profile));
  return { filaments, base: Object.fromEntries(parts.map((p) => [p.id, base[p.id] ?? 1])) };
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
const NEAR = 180;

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
  if (!colour || filaments.length === 0) return { filaments: filaments.slice(0, 1), paints: Object.fromEntries(Object.entries(paints).map(([id, p]) => [id, plain(p)])), slotMap: new Map([[1, 1]]) };
  const used = [...new Set([...plateSlotsUsed(Object.values(paints)), ...alsoUsed])].sort((a, b) => a - b).filter((s) => s >= 1 && s <= filaments.length);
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
 * Parts sorted into plates: one per material and colour; or on a printer that paints colour (several nozzles
 * or toolheads) every part on one plate, as long as each kind of filament can have a nozzle of its own
 * (`kinds`: how many nozzles or toolheads), else one plate per material, keyed by the material alone.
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
