import type { PlateFilament, PrinterView, SendInput } from "@shared/api";
import { mm, nozzleBlock, nozzleChoices, nozzleLabel, placeOf, plateSize, reachProblem, sizeProblem, type FilamentSource, type NozzleChoice, type PlateNeeds } from "@shared/nozzles";
import type { AmsTray, HotendReading, PrinterState } from "@shared/printer-state";
import { clashWords, kindClash } from "@shared/plate-filaments";
import { bestTray, colourDistance, family, sameFamily, trayWarning } from "@shared/tray-match";

/*
 * What the send dialog lists: a printer's loaded filaments, grouped by the
 * nozzle or toolhead they feed, each either usable for this plate or not,
 * with the reason in words. Pure, so it can be tested without a printer.
 */

type Printer = Pick<PrinterView, "look" | "link" | "name" | "nozzle">;

export type SendRow = {
  source: FilamentSource;
  /** The nozzle or toolhead it feeds (the printer's own index). */
  nozzle: number;
  /** Why it cannot be used for this plate; null when it can. */
  reason: string | null;
  /** A quiet word on a usable row: it will be sliced again, or the printer does not say what is loaded. */
  note: string | null;
  /** Picking it means slicing the plate again for its nozzle first. */
  reslice: boolean;
  /** The printer does not say what filament it holds (but does not say it is empty either). */
  unknown: boolean;
};

export type SendGroup = {
  choice: NozzleChoice;
  /** "Left nozzle · 0.4 mm"; null on a one-nozzle printer. */
  header: string | null;
  /** Why this nozzle or toolhead cannot print the plate (another size, or out of reach); null when it can. */
  blocked: string | null;
  rows: SendRow[];
};

/** What the send dialog knows about the plate. */
export type SendPlate = {
  filament: string;
  /** The plate's own (null: none chosen; undefined: not saved yet). */
  extruder: number | null | undefined;
  /** The size it is for, when not the printer's own. */
  nozzle?: string | null;
  /** The nozzles that reach every part of it (null or missing: any). */
  reach?: readonly number[] | null;
};

/**
 * The nozzle a plate was sliced for on this printer: its own choice; on a
 * toolchanger the first toolhead when it has none (that is the one it
 * prints with). Null when not known: an H2 plate left to the slicer, or a
 * plate not saved yet (`undefined`).
 */
export function slicedNozzle(printer: Pick<PrinterView, "link">, extruder: number | null | undefined, count: number): number | null {
  if (extruder === undefined || count < 2) return null;
  if (printer.link === "bambu") return extruder;
  return extruder ?? 0;
}

/** "Left nozzle · 0.4 mm", "T3 · 0.4 mm", "Right nozzle". */
export const groupHeader = (choice: Pick<NozzleChoice, "label" | "diameter">) => (choice.diameter != null ? `${choice.label} · ${mm(choice.diameter)}` : choice.label);

/** "the left nozzle", "T3". */
export const nozzleName = (choice: Pick<NozzleChoice, "label">) => (/^T\d+$/.test(choice.label) ? choice.label : `the ${choice.label.toLowerCase()}`);

/** The words for a material: "PLA" for any PLA, as the family goes. */
const familyWords = (type: string) => family(type) ?? type;

/**
 * Every filament the printer reports, by nozzle or toolhead, and whether
 * this plate can print with it:
 *   - empty slots, other materials and nozzles of another size cannot;
 *   - one the printer says nothing about can, with a note;
 *   - one on another nozzle can: the plate is sliced again for it first.
 * A printer that knows nothing of its filament gives no groups.
 *   extruder  the plate's own (null: none chosen; undefined: not saved yet).
 */
export function sendGroups(printer: Printer, live: PrinterState | null | undefined, plate: SendPlate): SendGroup[] {
  const choices = nozzleChoices(printer, live);
  const many = choices.length >= 2;
  const known = plate.extruder !== undefined;
  const target = slicedNozzle(printer, plate.extruder, choices.length);
  const needs = { size: plateSize(printer, plate), reach: many ? plate.reach : null };
  return choices
    .filter((c) => c.sources.length > 0)
    .map((choice) => ({
      choice,
      header: many ? groupHeader(choice) : null,
      blocked: nozzleBlock(choice, choices, needs),
      rows: choice.sources.map((source): SendRow => {
        const head = live?.toolheads?.find((h) => h.index === choice.index);
        // A toolhead that has not said it is empty, with no type, may hold anything.
        const unknown = !source.type && source.tray == null && head?.loaded !== false;
        const row = { source, nozzle: choice.index, note: null, reslice: false, unknown };
        if (!source.loaded && !unknown) return { ...row, reason: printer.link === "bambu" ? "Empty." : "No filament loaded." };
        if (source.type && !sameFamily(source.type, plate.filament)) return { ...row, reason: `Holds ${familyWords(source.type)}. This plate is ${familyWords(plate.filament)}.` };
        const blocked = nozzleBlock(choice, choices, needs);
        if (blocked) return { ...row, reason: blocked };
        // An H2 plate left to the slicer is sliced again for the nozzle its spool feeds, to be sure.
        const reslice = many && known && (target == null || choice.index !== target);
        const note = reslice ? `It will be sliced again for ${nozzleName(choice)} first.` : unknown ? "The printer doesn't say what's loaded here." : null;
        return { ...row, reason: null, note, reslice };
      }),
    }));
}

/**
 * The usable row to start on: nearest colour, a little in favour of the
 * nozzle the plate was sliced for (slicing again takes time); ones the
 * printer says nothing about last.
 */
export function bestRow(groups: SendGroup[], colourHex: string): SendRow | null {
  let best: { row: SendRow; d: number } | null = null;
  for (const row of groups.flatMap((g) => g.rows)) {
    if (row.reason) continue;
    const d = (row.source.colour && row.source.type ? colourDistance(row.source.colour, colourHex) : 900) + (row.reslice ? 60 : 0);
    if (!best || d < best.d) best = { row, d };
  }
  return best?.row ?? null;
}

/** The heads-up for a picked row whose colour is not the plate's. */
export function rowWarning(row: SendRow | null, material: string, colourHex: string): string | null {
  if (!row || !row.source.type) return null;
  const words = trayWarning(row.source as Pick<AmsTray, "type" | "colour"> as AmsTray, material, colourHex);
  return row.source.tray == null ? (words?.replace(/^That tray/, "That toolhead").replace(/tray's/, "toolhead's") ?? null) : words;
}

/** The words of one row: "PLA Basic · AMS 1 · slot 3 · 80% left". */
export function rowWords(source: FilamentSource, unknown = false): { title: string; detail: string } {
  // Bambu names carry the type already ("PLA Basic"); a U1's do not ("Generic").
  const named = source.name && source.type && source.name.toUpperCase().includes(source.type.toUpperCase());
  const title = unknown
    ? "Filament not reported"
    : !source.loaded
      ? source.tray == null
        ? "No filament"
        : "Empty slot"
      : named
        ? source.name!
        : [source.type, source.name].filter(Boolean).join(" ");
  const detail = [source.place, source.remain != null && source.loaded ? `${source.remain}% left` : null].filter(Boolean).join(" · ");
  return { title, detail };
}

/**
 * The send options for a row: a Bambu tray goes as ams_mapping (a toolhead
 * is no tray), and the nozzle: the plate's own when the row is on it, else
 * the row's (it is sliced again for it). One-nozzle printers say none.
 */
export function sendOptionsFor(row: SendRow | null, checks: Omit<SendInput, "amsTray" | "extruder">, plateExtruder: number | null | undefined, many: boolean): SendInput {
  const options: SendInput = { amsTray: row?.source.tray ?? null, ...checks };
  if (!many || !row) return plateExtruder === undefined ? options : { ...options, extruder: plateExtruder };
  return { ...options, extruder: !row.reslice && plateExtruder !== undefined ? plateExtruder : row.nozzle };
}

/** "Part of the plate is where only the left nozzle reaches, so it prints with the left nozzle." */
export function zoneWords(reach: readonly number[], choices: readonly Pick<NozzleChoice, "index" | "label">[]): string | null {
  const can = choices.filter((c) => reach.includes(c.index));
  if (can.length === choices.length) return null;
  if (can.length === 0) return "No one nozzle reaches every part of this plate. Move the parts toward the middle, then slice it again.";
  const names = can.map((c) => (/^T\d+$/.test(c.label) ? c.label : `the ${c.label.toLowerCase()}`)).join(" or ");
  return `Part of the plate is where only ${names} reaches, so it prints with ${can.length === 1 ? names : "one of those"}.`;
}

/* ---------- the plate's filaments, as decided in the builder ---------- */

/** One filament of the plate, as the send dialog shows it: where it prints from now, and what is wrong there. */
export type FilamentLine = {
  /** Its slot, from 1. */
  slot: number;
  filament: PlateFilament;
  /** The AMS tray it prints from (its own; for one tied to no tray, the nearest loaded). Null: none, or not a Bambu. */
  tray: number | null;
  /** The nozzle that tray or toolhead feeds (H2: 0 right, 1 left); null when not known. */
  feeds: number | null;
  /** Where, in words: "AMS 1 · slot 3", "T2", "External spool". Empty when the printer does not say. */
  place: string;
  /** The tray was not picked on the plate: the nearest loaded one stands in. */
  nearest: boolean;
  /** Why it cannot print like this, ending in what to do; null when it can. */
  problem: string | null;
  /** A heads-up that does not stop it (another colour loaded there now). */
  warning: string | null;
};

const CHANGE = "Change it on the plate.";

/** How far apart two colours may be and still pass for each other. */
const FAR = 180;

/**
 * Every filament of a plate on its printer, as the builder decided: each from its own AMS tray or toolhead,
 * and whether that still holds what the plate was made with. A filament tied to no tray (an older plate, or
 * nothing near its colour was loaded) prints from the nearest loaded spool of its material. A printer that
 * reports nothing (offline, or never) has no problems to show.
 */
export function filamentLines(printer: Pick<PrinterView, "look" | "link">, live: PrinterState | null | undefined, filaments: readonly PlateFilament[]): FilamentLine[] {
  const trays = live?.trays ?? [];
  const heads = live?.toolheads ?? [];
  const toolchanger = printer.link !== "bambu" && heads.length > 0;
  return filaments.map((filament, i): FilamentLine => {
    const slot = i + 1;
    const line: FilamentLine = { slot, filament, tray: null, feeds: filament.extruder, place: "", nearest: false, problem: null, warning: null };
    const fam = familyWords(filament.material);
    const far = (hex: string | null | undefined) => Boolean(hex && colourDistance(hex, filament.colourHex) > FAR);
    if (toolchanger) {
      const index = filament.extruder ?? i;
      const head = heads.find((h) => h.index === index);
      const place = `T${index + 1}`;
      const held = head?.filament?.type ?? null;
      const problem = !head ? `The printer has no ${place}.` : head.loaded === false || !held ? `${place} has no filament loaded now. ${CHANGE}` : !sameFamily(held, filament.material) ? `${place} holds ${familyWords(held)} now; this is ${fam}. ${CHANGE}` : null;
      return { ...line, feeds: index, place, problem, warning: !problem && far(head?.filament?.colour) ? `${place} holds another colour now than the plate shows.` : null };
    }
    if (printer.link !== "bambu" || !live) return { ...line, tray: filament.tray };
    if (filament.tray == null) {
      const best = bestTray(trays.filter((t) => t.type), filament.material, filament.colourHex);
      if (!best) return { ...line, problem: trays.some((t) => t.type) ? `No ${fam} is loaded. Load some, then try again.` : null };
      return { ...line, tray: best.index, feeds: best.extruder ?? filament.extruder, place: placeOf(best, trays), nearest: true, warning: far(best.colour) ? `The nearest ${fam} loaded is another colour than the plate shows.` : null };
    }
    const tray = trays.find((t) => t.index === filament.tray);
    const place = tray ? placeOf(tray, trays) : "Its AMS slot";
    const base = { ...line, tray: filament.tray, feeds: tray?.extruder ?? filament.extruder, place };
    if (!tray || !tray.type) return { ...base, problem: `${place} is empty now. ${CHANGE}` };
    if (!sameFamily(tray.type, filament.material)) return { ...base, problem: `${place} holds ${familyWords(tray.type)} now; this is ${fam}. ${CHANGE}` };
    return { ...base, warning: far(tray.colour) ? `${place} holds another colour now than the plate shows.` : null };
  });
}

/** One hotend a filament could print with on an H2C: on a carriage, or waiting in the rack. */
export type HotendOption = {
  /** The printer's own id for it. */
  id: number;
  /** The side it prints on: 0 right, 1 left (the rack's swap onto the right: the left hotend is fixed). */
  side: number;
  /** "Right · 0.4 mm HS", "Rack 2 · 0.6 mm HH01". */
  label: string;
  /** "Right", "Left", "Rack 2". */
  name: string;
  diameter: number | null;
  /** The printer's word for its kind ("HS"), when said. */
  kind: string | null;
  rack: boolean;
  /** Why this filament cannot print with it; null when it can. */
  blocked: string | null;
};

const SIDE = ["Right", "Left"] as const;

/** The H2C's rack swaps hotends onto the right nozzle (id 0); the left one is fixed. */
const RACK_SIDE = 0;

/** Every hotend an H2C reports, right and left first, then the rack's. Without a report of them, its two nozzles. */
export function hotendsOf(live: PrinterState | null | undefined): HotendReading[] {
  const list = live?.hotends?.length ? live.hotends : (live?.nozzles ?? []).filter((n) => n.id === 0 || n.id === 1).map((n): HotendReading => ({ id: n.id, diameter: n.diameter ?? null, type: null, mounted: n.id as 0 | 1 }));
  const order = (h: HotendReading) => (h.mounted === 0 ? 0 : h.mounted === 1 ? 1 : 2);
  return [...list].sort((a, b) => order(a) - order(b) || a.id - b.id);
}

/** "0.4 mm HS": a hotend's size and kind. */
const hotendWords = (h: Pick<HotendReading, "diameter" | "type">) => [h.diameter != null ? mm(h.diameter) : "Size not reported", h.type].filter(Boolean).join(" ");

/**
 * The hotends one filament could print with, each greyed with the reason when it cannot: another size than
 * the plate is sliced for, on the other side from the spool (an AMS feeds one side only), or where part of the
 * plate is out of its reach.
 */
export function hotendOptions(live: PrinterState | null | undefined, needs: PlateNeeds, feeds: number | null, choices: readonly Pick<NozzleChoice, "index" | "label">[]): HotendOption[] {
  let rack = 0;
  return hotendsOf(live).map((h) => {
    const side = h.mounted ?? RACK_SIDE;
    const name = h.mounted == null ? `Rack ${(rack += 1)}` : SIDE[h.mounted];
    const label = `${name} · ${hotendWords(h)}`;
    const blocked =
      sizeProblem(h, needs.size) ??
      (feeds != null && side !== feeds ? `Its spool feeds the ${SIDE[feeds]!.toLowerCase()} nozzle.` : null) ??
      reachProblem({ index: side }, choices, needs.reach);
    return { id: h.id, side, label, name, diameter: h.diameter, kind: h.type, rack: h.mounted == null, blocked };
  });
}

/** The hotend to start on: the one picked before, else the one on the side its spool feeds, else the first that can. */
export function startHotend(options: readonly HotendOption[], line: Pick<FilamentLine, "filament" | "feeds">): number | null {
  const free = options.filter((o) => !o.blocked);
  const before = line.filament.hotend != null ? free.find((o) => o.id === line.filament.hotend) : undefined;
  const mounted = free.find((o) => !o.rack && (line.feeds == null || o.side === line.feeds));
  return (before ?? mounted ?? free[0])?.id ?? null;
}

/** The filament moves to the other side from the one it was sliced for: the plate is sliced again first. */
export const movesSide = (line: Pick<FilamentLine, "filament">, option: Pick<HotendOption, "side"> | undefined) => Boolean(option && line.filament.extruder != null && option.side !== line.filament.extruder);

/* ---------- what a box can be sent to ---------- */

/** One loaded spool or toolhead a plate's filament can be mapped to in the send dialog. */
export type SendSource = {
  /** Stable key: "tray-3", "head-1". */
  key: string;
  /** The AMS tray (ams_mapping index); null on a toolchanger. */
  tray: number | null;
  /** The toolhead it is loaded on (0 is T1); null on a Bambu. */
  toolhead: number | null;
  /** The nozzle it feeds (H2: 0 right, 1 left); null on a one-nozzle printer. */
  feeds: number | null;
  type: string | null;
  colour: string | null;
  /** "AMS 1 · slot 3", "External spool"; empty for a toolhead. */
  place: string;
  name: string | null;
};

/** Every loaded spool or toolhead of a printer that a box can be mapped to, in nozzle order (empty ones left out). */
export function sourcesFor(printer: Pick<PrinterView, "look" | "link">, live: PrinterState | null | undefined): SendSource[] {
  const choices = nozzleChoices(printer, live);
  const many = choices.length >= 2;
  return choices.flatMap((c) =>
    c.sources
      .filter((s) => s.loaded)
      .map((s): SendSource => ({ key: s.key, tray: s.tray, toolhead: printer.link === "bambu" ? null : c.index, feeds: many || printer.link !== "bambu" ? c.index : null, type: s.type, colour: s.colour, place: s.place, name: s.name })),
  );
}

/** The source a line prints from by default: its tray, else the toolhead it feeds. */
export function defaultSource(line: Pick<FilamentLine, "tray" | "feeds">, sources: readonly SendSource[]): SendSource | undefined {
  if (line.tray != null) return sources.find((s) => s.tray === line.tray);
  return line.feeds != null ? sources.find((s) => s.tray == null && s.toolhead === line.feeds) : undefined;
}

/**
 * Why a box cannot be mapped to this source, or null when it can: it holds another kind than the box, or it
 * would put two kinds on one nozzle with the other boxes' choices. `chosen` is by slot (from 1).
 */
export function sourceBlock(line: Pick<FilamentLine, "slot" | "filament">, source: SendSource, chosen: Record<number, SendSource | undefined>, lines: readonly Pick<FilamentLine, "slot" | "filament">[], singleNozzle: boolean): string | null {
  const material = line.filament.material;
  if (source.type && !sameFamily(source.type, material)) return `Holds ${familyWords(source.type)}; this colour is ${familyWords(material)}.`;
  const others = lines.filter((l) => l.slot !== line.slot && chosen[l.slot]);
  const list = [...others.map((l) => l.filament), line.filament];
  const clash = kindClash(list, [...others.map((l) => chosen[l.slot]!.toolhead ?? chosen[l.slot]!.feeds), source.toolhead ?? source.feeds], singleNozzle);
  if (!clash) return null;
  const where = singleNozzle ? "the nozzle" : source.toolhead != null ? `T${clash.extruder + 1}` : `the ${nozzleLabel({ link: "bambu" }, clash.extruder, 2).toLowerCase()}`;
  return clashWords(clash, where);
}

/** The groups of boxes (two or more, by slot) mapped to one and the same source. */
export function linkedSlots(chosen: Record<number, SendSource | undefined>): number[][] {
  const groups = new Map<string, number[]>();
  for (const [slot, source] of Object.entries(chosen)) if (source) groups.set(source.key, [...(groups.get(source.key) ?? []), Number(slot)]);
  return [...groups.values()].filter((g) => g.length >= 2).map((g) => g.sort((a, b) => a - b)).sort((a, b) => a[0]! - b[0]!);
}

/**
 * What goes to the server for a send: always one entry per filament in `filaments`, in slot order, and slot 1's
 * tray as `amsTray`.
 *   H2C (hotends given)    {tray, extruder: the side, hotend}
 *   U1 (a toolhead)        {tray: null, extruder: the toolhead, hotend: null}
 *   AMS, one nozzle        {tray, extruder: the nozzle it feeds (0), hotend: null}
 * `chosen`: the source picked for each slot (by slot, from 1); a line without one prints from its own tray
 * or toolhead. The plate's own nozzle goes as `extruder` (the first filament's side on an H2C).
 */
export function sendInputFor(
  lines: readonly FilamentLine[],
  checks: Omit<SendInput, "amsTray" | "extruder" | "filaments">,
  plateExtruder: number | null | undefined,
  hotends?: ReadonlyArray<{ side: number; hotend: number | null } | null>,
  chosen: Record<number, SendSource | undefined> = {},
): SendInput {
  const picks = hotends && hotends.length === lines.length && hotends.every(Boolean) ? (hotends as Array<{ side: number; hotend: number | null }>) : null;
  const filaments = lines.map((l, i) => {
    const source = chosen[l.slot];
    const tray = source ? source.tray : l.tray;
    const pick = picks?.[i];
    const extruder = pick ? pick.side : (source?.toolhead ?? source?.feeds ?? l.feeds ?? l.filament.extruder ?? (tray != null ? 0 : null));
    return { tray, extruder, hotend: pick ? pick.hotend : tray != null ? (l.filament.hotend ?? null) : null };
  });
  const out: SendInput = { amsTray: filaments[0]?.tray ?? null, ...checks, filaments };
  if (picks) return { ...out, extruder: picks[0]!.side };
  return plateExtruder === undefined ? out : { ...out, extruder: plateExtruder };
}
