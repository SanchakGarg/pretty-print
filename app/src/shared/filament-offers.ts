/**
 * The filaments on offer, worked out from the printers' filament profiles.
 * Pure: the server reads the profiles and refills the live list with this
 * (server/filament-choices.ts).
 */
import { STOCK_FILAMENTS, type Colour, type Filament } from "./filaments";
import { PALETTE, colourLabel, hexOfColourId } from "./profile-colours";

export type ProfileOffer = { filamentType: string | null; colours: Array<{ colourId: string; name: string | null; stops: string[] | null }> };

const PLA = STOCK_FILAMENTS[0]!;

/** The list from the profiles: stock materials in their usual order first, then the rest A to Z; palette colours first, then custom ones by name. Pure. */
export function filamentsFrom(profiles: readonly ProfileOffer[]): Filament[] {
  const byType = new Map<string, Map<string, Colour>>();
  for (const p of profiles) {
    const type = p.filamentType?.trim().toUpperCase();
    if (!type || p.colours.length === 0) continue;
    const colours = byType.get(type) ?? new Map<string, Colour>();
    for (const c of p.colours) {
      if (colours.has(c.colourId)) continue;
      const hex = hexOfColourId(c.colourId) ?? c.stops?.[0] ?? null;
      if (hex) colours.set(c.colourId, { id: c.colourId, name: colourLabel(c.colourId, c.name, c.stops), hex, given: c.name, stops: c.stops });
    }
    if (colours.size) byType.set(type, colours);
  }
  const rank = (id: string) => {
    const i = STOCK_FILAMENTS.findIndex((f) => f.id === id);
    return i < 0 ? STOCK_FILAMENTS.length : i;
  };
  const paletteAt = (id: string) => {
    const i = PALETTE.findIndex((c) => c.id === id);
    return i < 0 ? PALETTE.length : i;
  };
  return [...byType.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([id, colours]): Filament => {
      const stock = STOCK_FILAMENTS.find((f) => f.id === id);
      return {
        id,
        label: stock?.label ?? id,
        hint: stock?.hint ?? "",
        colours: [...colours.values()].sort((a, b) => paletteAt(a.id) - paletteAt(b.id) || a.name.localeCompare(b.name)),
        // Weighing needs a stock preset; a material Bambu has none for is weighed as PLA (close enough for an estimate).
        weighWith: stock?.weighWith ?? PLA.weighWith,
      };
    });
}
