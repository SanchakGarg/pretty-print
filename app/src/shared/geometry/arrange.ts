import type { PlateRect, PrinterBed } from "./printers";
import type { Bounds, Vec2 } from "./types";

/*
 * Plate layout helpers. Pure: no three, safe anywhere.
 */

/** Space kept between models when arranging, in mm. */
export const ARRANGE_GAP = 10;

export type ArrangeInput = { id: string; /** Footprint [x, y] of the rotated bbox, mm. */ size: Vec2 };
export type ArrangeResult = {
  /** Plate position (centre of the footprint) per id. */
  positions: Record<string, Vec2>;
  /** Ids that did not fit; they are parked in a row past the right edge. */
  overflow: string[];
};

/**
 * Place footprints on the plate. With nothing else on it: shelf-pack them
 * (deepest first, left to right, rows front to back) and centre the block.
 * With `occupied` footprints already there: drop each one, biggest first, at
 * the first free spot scanning front to back, left to right. Whatever does not
 * fit is lined up beside the plate, so it shows as out of bounds.
 */
export function autoArrange(
  models: ArrangeInput[],
  bed: Pick<PrinterBed, "width" | "depth">,
  gap = ARRANGE_GAP,
  occupied: PlateRect[] = [],
): ArrangeResult {
  const result = occupied.length ? firstFit(models, bed, gap, occupied) : shelfPack(models, bed, gap);
  // Park the overflow to the right of the plate, front to back.
  let parkY = 0;
  for (const id of result.overflow) {
    const size = models.find((model) => model.id === id)?.size ?? [0, 0];
    result.positions[id] = [bed.width + gap * 2 + size[0] / 2, parkY + size[1] / 2];
    parkY += size[1] + gap;
  }
  return result;
}

function shelfPack(models: ArrangeInput[], bed: Pick<PrinterBed, "width" | "depth">, gap: number): ArrangeResult {
  const order = [...models].sort((a, b) => b.size[1] - a.size[1] || b.size[0] - a.size[0]);
  type Row = { y: number; depth: number; width: number; items: { id: string; x: number; size: Vec2 }[] };
  const rows: Row[] = [];
  const overflow: string[] = [];
  let y = 0;
  let row: Row | null = null;

  for (const model of order) {
    const [w, d] = model.size;
    if (w > bed.width || d > bed.depth) {
      overflow.push(model.id);
      continue;
    }
    if (row && row.width + gap + w <= bed.width) {
      row.items.push({ id: model.id, x: row.width + gap, size: model.size });
      row.width += gap + w;
      continue;
    }
    const nextY: number = row ? y + row.depth + gap : 0;
    if (nextY + d > bed.depth) {
      overflow.push(model.id);
      continue;
    }
    y = nextY;
    row = { y, depth: d, width: w, items: [{ id: model.id, x: 0, size: model.size }] };
    rows.push(row);
  }

  const positions: Record<string, Vec2> = {};
  const blockDepth = rows.length ? rows[rows.length - 1].y + rows[rows.length - 1].depth : 0;
  const offsetY = (bed.depth - blockDepth) / 2;
  for (const r of rows) {
    const offsetX = (bed.width - r.width) / 2;
    for (const item of r.items) {
      positions[item.id] = [offsetX + item.x + item.size[0] / 2, offsetY + r.y + r.depth / 2];
    }
  }
  return { positions, overflow };
}

const STEP = 2;

function firstFit(models: ArrangeInput[], bed: Pick<PrinterBed, "width" | "depth">, gap: number, occupied: PlateRect[]): ArrangeResult {
  const taken = [...occupied];
  const positions: Record<string, Vec2> = {};
  const overflow: string[] = [];
  const order = [...models].sort((a, b) => b.size[0] * b.size[1] - a.size[0] * a.size[1]);
  const clear = (x0: number, y0: number, x1: number, y1: number) =>
    taken.every((r) => x1 + gap <= r[0] || x0 - gap >= r[2] || y1 + gap <= r[1] || y0 - gap >= r[3]);

  /** Where to try a corner along one axis: the grid, and right up against each neighbour (plus the gap), so small gaps stay small. */
  const spots = (size: number, room: number, lo: 0 | 1, hi: 2 | 3) => {
    const out = new Set<number>();
    for (let v = 0; v + size <= room; v += STEP) out.add(v);
    for (const r of taken) {
      out.add(r[hi] + gap);
      out.add(r[lo] - gap - size);
    }
    out.add(room - size);
    return [...out].filter((v) => v >= 0 && v + size <= room + 1e-6).sort((a, b) => a - b);
  };

  for (const model of order) {
    const [w, d] = model.size;
    let spot: Vec2 | null = null;
    const xs = spots(w, bed.width, 0, 2);
    for (const y of spots(d, bed.depth, 1, 3)) {
      const x = xs.find((x) => clear(x, y, x + w, y + d));
      if (x !== undefined) {
        spot = [x, y];
        break;
      }
    }
    if (!spot) {
      overflow.push(model.id);
      continue;
    }
    taken.push([spot[0], spot[1], spot[0] + w, spot[1] + d]);
    positions[model.id] = [spot[0] + w / 2, spot[1] + d / 2];
  }
  return { positions, overflow };
}

export type BoundsProblem = "off-plate" | "too-tall" | "excluded" | null;

const overlaps = (b: Bounds, r: PlateRect) => b.min[0] < r[2] && b.max[0] > r[0] && b.min[1] < r[3] && b.max[1] > r[1];

/** What, if anything, is wrong with where a model sits. Keep-clear zones are not a problem (see printers.ts). */
export function boundsProblem(world: Bounds, bed: PrinterBed, tolerance = 0.01): BoundsProblem {
  if (
    world.min[0] < -tolerance ||
    world.min[1] < -tolerance ||
    world.max[0] > bed.width + tolerance ||
    world.max[1] > bed.depth + tolerance
  ) {
    return "off-plate";
  }
  if (world.max[2] > bed.height + tolerance) return "too-tall";
  if (bed.excludeAreas.some((area) => overlaps(world, area))) return "excluded";
  return null;
}

/** Does the model touch a keep-clear (wrapping detection) zone? */
export function inKeepClear(world: Bounds, bed: PrinterBed): boolean {
  return bed.keepClearAreas.some((area) => overlaps(world, area));
}
