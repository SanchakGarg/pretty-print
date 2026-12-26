import type { PrinterView } from "./api";
import type { AmsTray, PrinterState } from "./printer-state";
import { colourDistance, family, sameFamily } from "./tray-match";

/*
 * Which nozzles or toolheads a printer has, what each reports (its size and
 * the filament that feeds it), for every kind of printer in one shape. The
 * numbering is the printer's own, from 0: an H2 nozzle 0 is the right one and
 * 1 the left (as Bambu's MQTT says); a toolchanger's toolhead 0 is shown to
 * people as T1.
 */

/** One filament a plate could print with: an AMS tray, an outside spool, or a toolhead's loaded filament. */
export type FilamentSource = {
  /** Stable key for lists. */
  key: string;
  /** The AMS tray (an ams_mapping index) for Bambu printers; null on a toolchanger, where the toolhead is the source. */
  tray: number | null;
  type: string | null;
  /** "#RRGGBB", or null when empty. */
  colour: string | null;
  name: string | null;
  /** Percent left, when the printer knows. */
  remain: number | null;
  /** Where it sits, in words: "AMS 1 · slot 3", "External spool". Empty for a toolhead. */
  place: string;
  /** Something is in it. */
  loaded: boolean;
};

export type NozzleChoice = {
  /** The printer's own index: H2 0 right, 1 left; toolhead 0 is T1. */
  index: number;
  /** "Right nozzle", "Left nozzle", "T1", "Nozzle". */
  label: string;
  /** Nozzle size in mm as the printer reports it, or null when it has not said. */
  diameter: number | null;
  /** The one in use now. */
  active: boolean;
  /** What can feed it. */
  sources: FilamentSource[];
};

type Look = Pick<PrinterView, "look" | "link">;

/** How many nozzles or toolheads people can choose between on this printer. */
export function nozzleCount(printer: Look, live: PrinterState | null | undefined): number {
  const heads = live?.toolheads?.length ?? 0;
  if (heads > 0) return heads;
  if (printer.link === "bambu") return Math.max(live?.nozzles?.length ?? 0, printer.look.extruders);
  // Klipper and the rest: a Snapmaker U1 has four toolheads even while it is off.
  if (printer.look.base === "snapmaker" && printer.look.spools === 4) return 4;
  return printer.look.extruders;
}

/** True when there is a choice to make. */
export const hasNozzleChoice = (printer: Look, live: PrinterState | null | undefined) => nozzleCount(printer, live) >= 2;

/** "Nozzle" on a Bambu, "Toolhead" on a toolchanger: what the picker is called. */
export const nozzleNoun = (printer: Pick<PrinterView, "link">) => (printer.link === "bambu" ? "Nozzle" : "Toolhead");

/** The H2 convention in one place: 0 is the right nozzle, 1 the left. */
export const H2_NOZZLE_NAMES = ["Right nozzle", "Left nozzle"] as const;

export function nozzleLabel(printer: Pick<PrinterView, "link">, index: number, count: number): string {
  if (count < 2) return "Nozzle";
  if (printer.link === "bambu") return H2_NOZZLE_NAMES[index] ?? `Nozzle ${index + 1}`;
  return `T${index + 1}`;
}

/** "AMS 1 · slot 3", "AMS HT 1", "External spool", "Left external spool". */
export function placeOf(tray: AmsTray, trays: AmsTray[]): string {
  if (tray.unit < 0) {
    if (trays.filter((t) => t.unit < 0).length < 2) return "External spool";
    return tray.index === 254 ? "Left external spool" : "Right external spool";
  }
  if (tray.unit >= 128) return `AMS HT ${tray.unit - 127}`;
  return `AMS ${tray.unit + 1} · slot ${tray.slot + 1}`;
}

/**
 * Every nozzle or toolhead of a printer with what it reports. Offline, or
 * with nothing reported, the nozzles still list (sizes and sources empty).
 */
export function nozzleChoices(printer: Look, live: PrinterState | null | undefined): NozzleChoice[] {
  const count = Math.max(1, nozzleCount(printer, live));
  const out: NozzleChoice[] = [];
  const heads = live?.toolheads ?? [];
  const trays = live?.trays ?? [];
  for (let index = 0; index < count; index++) {
    const label = nozzleLabel(printer, index, count);
    if (printer.link !== "bambu") {
      const head = heads.find((h) => h.index === index);
      const nozzle = live?.nozzles?.find((n) => n.id === index);
      const sources: FilamentSource[] = head
        ? [
            {
              key: `head-${index}`,
              tray: null,
              type: head.filament?.type ?? null,
              colour: head.filament?.colour ?? null,
              name: head.filament?.name ?? null,
              remain: null,
              place: "",
              // A toolhead with no filament in it is empty, whatever it remembers.
              loaded: Boolean(head.filament?.type) && head.loaded !== false,
            },
          ]
        : [];
      out.push({ index, label, diameter: head?.nozzle ?? nozzle?.diameter ?? null, active: head ? head.active : false, sources });
      continue;
    }
    // One nozzle: every tray feeds it, whatever extruder number it carries.
    const mine = count >= 2 ? trays.filter((t) => t.extruder === index) : trays;
    out.push({
      index,
      label,
      diameter: live?.nozzles?.find((n) => n.id === index)?.diameter ?? null,
      active: count >= 2 && live?.activeNozzle === index,
      sources: mine.map((t) => ({
        key: `tray-${t.index}`,
        tray: t.index,
        type: t.type,
        colour: t.colour,
        name: t.name,
        remain: t.remain,
        place: placeOf(t, trays),
        loaded: Boolean(t.type),
      })),
    });
  }
  return out;
}

/** True when the size the printer reports is not the size the printer is set up (and plates are sliced) for. */
export function sizeDiffers(diameter: number | null | undefined, configured: string | number): boolean {
  const want = Number(configured);
  return diameter != null && Number.isFinite(want) && Math.abs(diameter - want) > 0.005;
}

/** The same size, whatever the spelling: 0.4, "0.40". */
export const sameNozzleSize = (a: number | string, b: number | string) => Math.abs(Number(a) - Number(b)) < 0.005;

/** "0.4" → "0.4 mm". */
export const mm = (n: number | string) => `${Number(n)} mm`;

/** Why a nozzle cannot be used for a plate for `size` mm, or null when it can. */
export function sizeProblem(choice: Pick<NozzleChoice, "diameter">, size: string): string | null {
  if (!sizeDiffers(choice.diameter, size)) return null;
  return `${mm(choice.diameter!)} nozzle; this plate is for ${mm(size)}.`;
}

/** The size a plate is for: its own, else the printer's. */
export const plateSize = (printer: Pick<PrinterView, "nozzle">, plate: { nozzle?: string | null }) => plate.nozzle ?? printer.nozzle;

/**
 * The sizes loaded on a printer that reports them per nozzle or toolhead,
 * smallest first ("0.4", "0.6"): what a plate can be made for. Empty when it
 * reports none.
 */
export function loadedSizes(choices: readonly Pick<NozzleChoice, "diameter">[]): string[] {
  const sizes = new Set<number>();
  for (const c of choices) if (c.diameter != null && c.diameter > 0) sizes.add(Math.round(c.diameter * 100) / 100);
  return [...sizes].sort((a, b) => a - b).map(String);
}

/** What a plate asks of a nozzle: its size, and which nozzles reach every part of it (plateReach; null: any). */
export type PlateNeeds = { size: string; reach?: readonly number[] | null };

/** "the left nozzle", "T3". */
const called = (choice: Pick<NozzleChoice, "label">) => (/^T\d+$/.test(choice.label) ? choice.label : `the ${choice.label.toLowerCase()}`);

/** Why a nozzle cannot reach every part of the plate, or null when it can (or nothing is known). */
export function reachProblem(choice: Pick<NozzleChoice, "index">, choices: readonly Pick<NozzleChoice, "index" | "label">[], reach: readonly number[] | null | undefined): string | null {
  if (reach == null || reach.includes(choice.index)) return null;
  const can = choices.filter((c) => reach.includes(c.index));
  if (can.length === 0) return "No one nozzle reaches every part of this plate. Move the parts toward the middle.";
  return `Part of the plate is where only ${can.map(called).join(" or ")} reaches.`;
}

/**
 * Why a nozzle or toolhead cannot print this plate, in words, or null when it
 * can: another size than the plate is for, or a part where it cannot reach.
 * A size the printer has not reported never blocks.
 */
export function nozzleBlock(choice: Pick<NozzleChoice, "index" | "diameter">, choices: readonly Pick<NozzleChoice, "index" | "label">[], needs: PlateNeeds): string | null {
  return sizeProblem(choice, needs.size) ?? reachProblem(choice, choices, needs.reach);
}

/**
 * The nozzle to start with for a plate of this material and colour: the one
 * whose loaded filament matches best (same material family, then nearest
 * colour), skipping nozzles whose size does not fit; else the one in use,
 * else the first.
 */
export function bestNozzle(choices: NozzleChoice[], material: string, colourHex: string, configured: string, reach: readonly number[] | null = null): number {
  const want = family(material);
  const usable = choices.filter((c) => !sizeDiffers(c.diameter, configured) && (reach == null || reach.includes(c.index)));
  const pool = usable.length ? usable : choices;
  let best: { index: number; d: number } | null = null;
  for (const c of pool) {
    for (const s of c.sources) {
      if (!s.loaded || family(s.type) !== want) continue;
      const d = s.colour ? colourDistance(s.colour, colourHex) : 999;
      if (!best || d < best.d) best = { index: c.index, d };
    }
  }
  if (best) return best.index;
  return pool.find((c) => c.active)?.index ?? pool[0]?.index ?? 0;
}

/**
 * Why a ready plate cannot go to its printer with this choice, in plain
 * words, or null when it can. A size or filament the printer has not
 * reported never blocks.
 *   tray  the ams_mapping index chosen (Bambu), or null for none / not Bambu.
 */
export function sendProblem(
  printer: Pick<PrinterView, "look" | "link" | "name" | "nozzle">,
  plate: {
    extruder: number | null;
    /** The plate's material, e.g. "PLA": when given, a source holding another family is refused. */
    material?: string | null;
    /** The size it is sliced for, when not the printer's own. */
    nozzle?: string | null;
    /** The nozzles that reach every part of it (null: any). */
    reach?: readonly number[] | null;
  },
  tray: number | null,
  live: PrinterState | null | undefined,
): string | null {
  const choices = nozzleChoices(printer, live);
  const many = choices.length >= 2;
  const mine = choices.find((c) => c.index === (plate.extruder ?? 0)) ?? choices[0];
  const name = `The ${printer.name}`;
  if (many && plate.extruder != null && !mine) return `${name} has no nozzle ${plate.extruder + 1}.`;
  if (many && plate.extruder != null && plate.reach && !plate.reach.includes(plate.extruder)) {
    const can = choices.filter((c) => plate.reach!.includes(c.index));
    return can.length
      ? `Part of this plate is where only ${can.map(called).join(" or ")} reaches, so it can't print with ${called(mine!)}.`
      : "No one nozzle reaches every part of this plate. Move the parts toward the middle and slice it again.";
  }
  // A two-nozzle plate with no nozzle chosen was left to the slicer: nothing to hold it to.
  const sliced = !many || plate.extruder != null ? mine : undefined;
  if (printer.link === "bambu" && many && plate.extruder != null && tray != null) {
    const spool = live?.trays.find((t) => t.index === tray);
    if (spool && spool.extruder !== plate.extruder) {
      return `That spool feeds the ${choices[spool.extruder]?.label.toLowerCase() ?? "other nozzle"}, but this plate was sliced for the ${mine!.label.toLowerCase()}.`;
    }
  }
  // The material the printer says is in the chosen tray; a type it has not reported never blocks.
  if (printer.link === "bambu" && tray != null && plate.material) {
    const held = live?.trays.find((t) => t.index === tray)?.type ?? null;
    if (held && !sameFamily(held, plate.material)) return `That spool holds ${held}. This plate is ${plate.material}.`;
  }
  const size = plateSize(printer, plate);
  if (sliced && sizeDiffers(sliced.diameter, size)) {
    if (!many) return `${name} has a ${mm(sliced.diameter!)} nozzle on; this plate was sliced for ${mm(size)}.`;
    const which = /^T\d+$/.test(sliced.label) ? `${sliced.label}'s nozzle` : `The ${sliced.label.toLowerCase()}`;
    return `${which} is ${mm(sliced.diameter!)}; this plate was sliced for ${mm(size)}.`;
  }
  if (printer.link !== "bambu" && many && plate.extruder != null && live?.toolheads?.length) {
    if (mine && !mine.sources.some((s) => s.loaded)) return `${mine.label} has no filament loaded.`;
    const held = mine?.sources.find((s) => s.loaded)?.type ?? null;
    if (mine && plate.material && held && !sameFamily(held, plate.material)) return `${mine.label} holds ${held}. This plate is ${plate.material}.`;
  }
  return null;
}

/**
 * What a send means for a plate's nozzle: with an extruder chosen in the
 * dialog on a printer with several, the plate is sliced again for it unless
 * it already is. On a Bambu the chosen tray decides (the nozzle that spool
 * feeds). Without a choice (an older client) the plate is held to the nozzle
 * it was sliced for.
 */
export function sendTarget(
  printer: Look,
  plate: { extruder: number | null },
  options: { amsTray: number | null; extruder?: number | null },
  live: PrinterState | null | undefined,
): { extruder: number | null; reslice: boolean } {
  if (options.extruder == null || nozzleCount(printer, live) < 2) return { extruder: plate.extruder, reslice: false };
  const spool = printer.link === "bambu" && options.amsTray != null ? live?.trays.find((t) => t.index === options.amsTray) : undefined;
  const extruder = spool ? spool.extruder : options.extruder;
  return { extruder, reslice: extruder !== plate.extruder };
}

/** The most filament boxes (slicer slots) a plate may hold. */
export const MAX_SLOTS = 10;

/** A toolchanger (a U1, or a Klipper printer that reports toolheads): its toolheads are its filament slots. */
export const isToolchanger = (printer: Look, live: PrinterState | null | undefined) =>
  printer.link !== "bambu" && ((live?.toolheads?.length ?? 0) > 0 || (printer.look.base === "snapmaker" && printer.look.spools === 4));

/**
 * A plate can hold several filaments on this printer: it has several nozzles or toolheads, or it is a Bambu with
 * an AMS (live trays with a unit of 0 or more; while nothing is reported, what the printer is known to have).
 */
export function multiFilament(printer: Look, live: PrinterState | null | undefined): boolean {
  if (nozzleCount(printer, live) >= 2) return true;
  if (printer.link !== "bambu") return false;
  const trays = live?.trays ?? [];
  return trays.length > 0 ? trays.some((t) => t.unit >= 0) : printer.look.ams;
}

/**
 * How many filaments the printer can hold at once, one box each: a toolchanger's toolheads; a Bambu's AMS slots
 * (empty ones too, an AMS HT counting one) plus outside spools with filament in them; anything else 1.
 */
export function filamentCapacity(printer: Look, live: PrinterState | null | undefined): number {
  if (isToolchanger(printer, live)) return nozzleCount(printer, live);
  if (printer.link !== "bambu") return 1;
  const trays = live?.trays ?? [];
  const held = trays.filter((t) => t.unit >= 0 || t.type).length;
  if (held > 0) return held;
  return printer.look.ams ? 4 : Math.max(1, nozzleCount(printer, live));
}

/** "the left nozzle", "T3", "the nozzle": where a clash is, in words. */
export const nozzleWhere = (printer: Look, index: number, count: number) => called({ label: nozzleLabel(printer, index, count) });

export const COLOUR_PAINT_OFF = "Needs a printer with an AMS or several toolheads.";
