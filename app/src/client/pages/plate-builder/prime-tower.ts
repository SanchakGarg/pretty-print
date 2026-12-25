import type { PrinterBed } from "@shared/geometry/printers";
import { SEAM_AND_COLOUR_DEFAULTS, type PrintSettings } from "@shared/print-settings";

/*
 * The prime tower of a plate of several colours: where it stands and about how big it is, for its shadow on
 * the bed. The slicer works the real size out as it slices; this follows Bambu Studio's own guess (the volume
 * it primes at each change, spread over a layer of the tower's width).
 */

/** What the slicers prime at each filament change, mm³ (prime_volume's default). */
const PRIME_VOLUME = 45;
/** The tower's brim when the slicer picks it, mm. */
const AUTO_BRIM = 3;
/** Never drawn thinner than this, mm. */
const MIN_DEPTH = 10;

export type TowerBox = {
  /** Front-left corner of the tower itself (its brim reaches past it), mm on the bed. */
  x: number;
  y: number;
  width: number;
  depth: number;
  brim: number;
  /** Placed by hand (false: where the builder puts it until it is moved). */
  placed: boolean;
};

/** "0.20mm Standard @BBL H2C" → 0.2. */
export const layerHeightOf = (process: string) => {
  const n = Number(/^(\d+(?:\.\d+)?)\s*mm/i.exec(process)?.[1]);
  return Number.isFinite(n) && n > 0 ? n : 0.2;
};

/** The tower's box on this bed for a plate of `colours` filaments; null with one filament or the tower off. */
export function towerBox(settings: PrintSettings, bed: PrinterBed, colours: number, process: string): TowerBox | null {
  if (colours < 2 || (settings.primeTower ?? SEAM_AND_COLOUR_DEFAULTS.primeTower) === false) return null;
  const width = settings.primeTowerWidth ?? SEAM_AND_COLOUR_DEFAULTS.primeTowerWidth;
  const depth = Math.max(MIN_DEPTH, Math.round((PRIME_VOLUME * (colours - 1)) / (layerHeightOf(process) * width)));
  const asked = settings.primeTowerBrim ?? SEAM_AND_COLOUR_DEFAULTS.primeTowerBrim;
  const brim = asked < 0 ? AUTO_BRIM : asked;
  const placed = settings.primeTowerX !== undefined && settings.primeTowerY !== undefined;
  const at = placed ? { x: settings.primeTowerX!, y: settings.primeTowerY! } : homeOf(bed, width, depth, brim);
  return { ...keepTowerOnBed(at, bed, { width, depth, brim }), width, depth, brim, placed };
}

/** Where a tower starts: the back right, clear of the bed's edge, its no-go areas and its keep-clear strips. */
function homeOf(bed: PrinterBed, width: number, depth: number, brim: number) {
  const margin = 15 + brim;
  const x = bed.width - width - margin;
  let y = bed.depth - depth - margin;
  // Step forwards until it is clear of every keep-clear and excluded area.
  const blocked = [...(bed.keepClearAreas ?? []), ...(bed.excludeAreas ?? [])];
  const hits = (yy: number) => blocked.some(([x0, y0, x1, y1]) => x < x1! + brim && x + width > x0! - brim && yy < y1! + brim && yy + depth > y0! - brim);
  while (y > margin && hits(y)) y -= 5;
  return { x, y };
}

/** The tower's corner kept so the tower and its brim stay on the bed. */
export function keepTowerOnBed(at: { x: number; y: number }, bed: PrinterBed, size: { width: number; depth: number; brim: number }) {
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(Math.max(v, lo), Math.max(lo, hi)));
  return {
    x: clamp(at.x, size.brim, bed.width - size.width - size.brim),
    y: clamp(at.y, size.brim, bed.depth - size.depth - size.brim),
  };
}

/** The tower overlaps an object's footprint (its brim counted): the slicer would print one through the other. */
export function towerHits(box: TowerBox, footprints: ReadonlyArray<{ min: readonly number[]; max: readonly number[] }>) {
  const x0 = box.x - box.brim;
  const y0 = box.y - box.brim;
  const x1 = box.x + box.width + box.brim;
  const y1 = box.y + box.depth + box.brim;
  return footprints.some((f) => f.min[0]! < x1 && f.max[0]! > x0 && f.min[1]! < y1 && f.max[1]! > y0);
}
