/**
 * A filament profile's colours: a palette colour from shared/filaments
 * ("black", "red"…) or a custom one, whose id is its hex ("#1A2B3C"). Plates
 * always print in a palette colour; a custom colour is used for one when it
 * is the nearest within reach. Pure: shared by the server and the pages.
 */
import { STOCK_COLOURS, type Colour } from "./filaments";

/** Every palette colour, once each. */
export const PALETTE: Colour[] = [...STOCK_COLOURS];

const BY_ID = new Map(PALETTE.map((c) => [c.id, c]));

/** A custom colour's id: upper-case "#RRGGBB". */
export const isHexId = (id: string) => /^#[0-9A-F]{6}$/.test(id);

/** "#1a2b3c", "1A2B3C", " #1a2b3c " → "#1A2B3C"; anything else → null. */
export function normaliseHex(text: string): string | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(text.trim());
  return m ? `#${m[1]!.toUpperCase()}` : null;
}

export const paletteColour = (id: string | null | undefined): Colour | null => (id ? (BY_ID.get(id) ?? null) : null);

/** A palette id or a custom hex id. */
export const isProfileColourId = (id: string) => BY_ID.has(id) || isHexId(id);

/** A colour id's hex: the palette's, or the id itself when it is a hex. Null when unknown. */
export const hexOfColourId = (id: string | null | undefined): string | null => (!id ? null : (BY_ID.get(id)?.hex ?? (isHexId(id) ? id : null)));

/** A gradient colour has 2 to 4 stops, drawn left to right. */
export const MIN_STOPS = 2;
export const MAX_STOPS = 4;

/**
 * A gradient's stops as they are stored: 2 to 4 hex codes, each "#RRGGBB".
 * Anything else (too few, too many, one bad code) → null.
 */
export function normaliseStops(list: unknown): string[] | null {
  if (!Array.isArray(list) || list.length < MIN_STOPS || list.length > MAX_STOPS) return null;
  const out: string[] = [];
  for (const item of list) {
    const hex = typeof item === "string" ? normaliseHex(item) : null;
    if (!hex) return null;
    out.push(hex);
  }
  return out;
}

/** The CSS for a gradient's stops, left to right. One colour is just that colour. */
export const gradientCss = (stops: readonly string[]): string => (stops.length === 1 ? stops[0]! : `linear-gradient(90deg, ${stops.join(", ")})`);

/**
 * The words for a colour: its own name, else "Gradient" and its stops for a
 * gradient, else the palette's name, else the hex.
 */
export const colourLabel = (id: string, name?: string | null, stops?: readonly string[] | null): string =>
  name?.trim() || (stops && stops.length >= MIN_STOPS ? `Gradient ${stops.join(" → ")}` : BY_ID.get(id)?.name || id);

/** Past this RGB distance (of 441 at most) two colours are not "the same colour". */
export const COLOUR_REACH = 110;

function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function colourDistance(a: string, b: string): number | null {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return null;
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** The colour of `colourIds` nearest to `hex`, or null when none is within reach. */
export function nearestColour(hex: string | null, colourIds: string[]): { colourId: string; distance: number } | null {
  if (!hex) return null;
  let best: { colourId: string; distance: number } | null = null;
  for (const id of colourIds) {
    const own = hexOfColourId(id);
    const d = own ? colourDistance(hex, own) : null;
    if (d !== null && (!best || d < best.distance)) best = { colourId: id, distance: d };
  }
  return best && best.distance <= COLOUR_REACH ? best : null;
}

/**
 * Which of a profile's colours a plate in `plateColourId` uses: that very
 * colour when the profile has it, else its nearest custom colour within
 * reach. Another palette colour never stands in: "Red" settings are not for an
 * orange plate. Null: the profile's own values.
 */
export function profileColourFor(plateColourId: string | null | undefined, colourIds: string[]): string | null {
  if (!plateColourId) return null;
  if (colourIds.includes(plateColourId)) return plateColourId;
  return nearestColour(hexOfColourId(plateColourId), colourIds.filter(isHexId))?.colourId ?? null;
}

/**
 * The loaded spool a plate prints from, for its colour settings: a tray of
 * the plate's filament profile, in the plate's colour when one is loaded,
 * else the nearest colour, else the first. Null: none of that profile is loaded.
 */
export function loadedSpool<T extends { profileName: string | null; colourId: string | null }>(trays: readonly T[], filamentPreset: string, plateColourId: string | null): T | null {
  const ofProfile = trays.filter((t) => t.profileName === filamentPreset && t.colourId);
  if (ofProfile.length === 0) return null;
  const exact = ofProfile.find((t) => t.colourId === plateColourId);
  if (exact) return exact;
  const hex = hexOfColourId(plateColourId);
  let best: { tray: T; d: number } | null = null;
  for (const tray of ofProfile) {
    const own = hexOfColourId(tray.colourId);
    const d = hex && own ? colourDistance(hex, own) : null;
    if (d !== null && (!best || d < best.d)) best = { tray, d };
  }
  return best?.tray ?? ofProfile[0]!;
}

/**
 * The spool a plate following the loaded spool prints from, on a printer with several nozzles or toolheads:
 * only what feeds the one picked (`extruder`, the printer's own index) counts. Among those, the plate's profile
 * as loadedSpool picks it; a toolhead holding a single spool is that spool whatever profile it matched. With no
 * nozzle picked, or trays that do not say what they feed, every tray counts.
 */
export function followedSpool<T extends { profileName: string | null; colourId: string | null; extruder?: number | null }>(trays: readonly T[], extruder: number | null | undefined, filamentPreset: string, plateColourId: string | null): T | null {
  const known = extruder != null && trays.some((t) => t.extruder != null);
  const here = known ? trays.filter((t) => t.extruder === extruder) : trays;
  return (filamentPreset ? loadedSpool(here, filamentPreset, plateColourId) : null) ?? (known && here.length === 1 ? here[0]! : null);
}

/** A plate's choice of colour settings: follow the loaded spool (null), a colour id, or none at all. */
export const NO_COLOUR_SETTINGS = "none";

/**
 * Whose colour settings a plate is sliced with. `choice` null follows the
 * spool loaded on the printer (the filament it really prints with), falling
 * back to the plate's colour when none of its profile is loaded. Null: none.
 */
export function settingsColourId(choice: string | null | undefined, trays: readonly { profileName: string | null; colourId: string | null; extruder?: number | null }[], filamentPreset: string, plateColourId: string | null, extruder: number | null = null): string | null {
  if (choice === NO_COLOUR_SETTINGS) return null;
  if (choice) return choice;
  return followedSpool(trays, extruder, filamentPreset, plateColourId)?.colourId ?? plateColourId;
}
