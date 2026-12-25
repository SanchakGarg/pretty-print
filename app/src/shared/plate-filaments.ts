import type { ColourPaint, PartPaint, PlateFilament } from "./api";
import { family } from "./tray-match";

/*
 * A plate's filaments, one per slicer slot (slot 1 is filaments[0]), and the
 * colour painted on its parts. Plates from before several colours have no
 * list: theirs is the one filament their own columns name.
 */

type OneColourPlate = {
  filaments?: PlateFilament[] | null;
  /** The plate's material ("PLA"); `filament` on the API's plate view. */
  material: string;
  colourName: string;
  colourHex: string;
  filamentPreset: string;
  spoolColourId?: string | null;
  amsTray?: number | null;
  extruder?: number | null;
};

/** Every filament of a plate, slot 1 first: its list, or the one its columns name. */
export function filamentsOf(plate: OneColourPlate): PlateFilament[] {
  if (plate.filaments && plate.filaments.length > 0) return plate.filaments;
  return [
    {
      material: plate.material,
      colourName: plate.colourName,
      colourHex: plate.colourHex,
      profile: plate.filamentPreset,
      spoolColourId: plate.spoolColourId ?? null,
      tray: plate.amsTray ?? null,
      extruder: plate.extruder ?? null,
    },
  ];
}

/** The slots a part really uses: its base and every slot with painted triangles. */
export function slotsUsed(colour: ColourPaint | undefined): number[] {
  if (!colour) return [1];
  const painted = Object.entries(colour.slots)
    .filter(([, tris]) => tris.length > 0)
    .map(([slot]) => Number(slot));
  return [...new Set([colour.base, ...painted])].sort((a, b) => a - b);
}

/** The slots any part on the plate uses. */
export function plateSlotsUsed(paints: ReadonlyArray<PartPaint>): number[] {
  return [...new Set(paints.flatMap((p) => slotsUsed(p.colour)))].sort((a, b) => a - b);
}

/** A part's colour paint with slots outside 1..count dropped and the base kept in range. */
export function clampColour(colour: ColourPaint | undefined, count: number): ColourPaint | undefined {
  if (!colour) return undefined;
  const base = colour.base >= 1 && colour.base <= count ? colour.base : 1;
  const slots = Object.fromEntries(Object.entries(colour.slots).filter(([slot, tris]) => Number(slot) >= 1 && Number(slot) <= count && Number(slot) !== base && tris.length > 0));
  return { base, slots };
}

/**
 * The first nozzle or toolhead that would print two kinds of filament (PLA and PETG), or null when none
 * would: one nozzle prints one kind. `extruders[i]` is filament i's nozzle (null: not tied to one yet).
 */
export function nozzleMixup(filaments: ReadonlyArray<Pick<PlateFilament, "material">>, extruders: ReadonlyArray<number | null | undefined>): { extruder: number; materials: string[] } | null {
  const kinds = new Map<number, string[]>();
  filaments.forEach((f, i) => {
    const e = extruders[i];
    if (e == null) return;
    const kind = family(f.material) ?? f.material;
    const list = kinds.get(e) ?? [];
    if (!list.includes(kind)) list.push(kind);
    kinds.set(e, list);
  });
  for (const [extruder, materials] of kinds) if (materials.length > 1) return { extruder, materials };
  return null;
}

/** Each filament's nozzle for `nozzleMixup`: on a one-nozzle printer every filament shares nozzle 0. */
export const nozzlesOf = (filaments: ReadonlyArray<Pick<PlateFilament, "extruder">>, oneNozzle: boolean) => filaments.map((f) => (oneNozzle ? 0 : f.extruder));

/** "PLA and PETG can't share the left nozzle: one nozzle prints one kind of filament." */
export const mixupWords = (m: { materials: string[] }, where: string) => `${m.materials.join(" and ")} can't share ${where}: one nozzle prints one kind of filament.`;
