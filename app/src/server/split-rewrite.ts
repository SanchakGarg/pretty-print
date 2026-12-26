import type { PartPaint } from "@shared/api";

/*
 * What Split to objects and its undo do to a saved plate: swap each copy of a
 * whole for one object per piece, or the other way round. Pure: the database
 * side (split.ts) reads a plate into these shapes and writes the answer back.
 */

export type PlateObj = { partId: string; n: number; matrix: number[]; extra: boolean };
export type PlateItem = { partId: string; paint: PartPaint; position: number };
export type PlateContents = { objects: PlateObj[]; items: PlateItem[] };

/** How far apart two matrices' numbers may be, in the same unit as the matrix (mm for the move), to count as in the same place. */
export const SAME_SPOT = 0.01;

/** Only the colour base survives: painted triangles belonged to the whole's mesh. */
function colourBaseOnly(paint: PartPaint | undefined): PartPaint {
  return { enforce: [], block: [], ...(paint?.colour ? { colour: { base: paint.colour.base, slots: {} } } : {}) };
}

/** Renumber a list's positions 0, 1, 2… in the order given. */
const inOrder = (items: PlateItem[]): PlateItem[] => items.map((item, position) => ({ ...item, position }));

const byN = (a: PlateObj, b: PlateObj) => a.n - b.n;
const maxN = (objects: readonly PlateObj[]) => objects.reduce((m, o) => Math.max(m, o.n), 0);

/**
 * Each copy of `whole` becomes one object per piece, with the same matrix and extra flag, numbered on
 * from the plate's highest. The whole's entry becomes the pieces' entries in the same place, paint
 * reduced to the colour base. Null when the plate does not hold the whole.
 */
export function splitContents(plate: PlateContents, whole: string, pieces: readonly string[]): PlateContents | null {
  const copies = plate.objects.filter((o) => o.partId === whole).sort(byN);
  const entry = plate.items.find((i) => i.partId === whole);
  if (copies.length === 0 && !entry) return null;
  let n = maxN(plate.objects);
  const made = copies.flatMap((copy) => pieces.map((partId) => ({ partId, n: (n += 1), matrix: copy.matrix, extra: copy.extra })));
  const items: PlateItem[] = [];
  for (const item of [...plate.items].sort((a, b) => a.position - b.position)) {
    if (item.partId !== whole) items.push(item);
    else for (const partId of pieces) if (!plate.items.some((i) => i.partId === partId)) items.push({ partId, paint: colourBaseOnly(item.paint), position: 0 });
  }
  return { objects: [...plate.objects.filter((o) => o.partId !== whole), ...made].sort(byN), items: inOrder(items) };
}

const sameSpot = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= SAME_SPOT);

/** A complete set of piece objects sitting together: one of each piece, matrices matching. */
export type JoinSet = { objects: PlateObj[] };

/**
 * Group the piece objects of a plate into complete sets, one object of each piece, all in the same
 * place (and all extra or none). Null when they cannot be: a piece missing, moved apart or left over.
 */
export function groupSets(objects: readonly PlateObj[], pieces: readonly string[]): JoinSet[] | null {
  const lists = pieces.map((partId) => objects.filter((o) => o.partId === partId).sort(byN));
  const [first, ...rest] = lists;
  if (!first) return null;
  if (lists.some((list) => list.length !== first.length)) return null;
  const free = rest.map((list) => [...list]);
  const sets: JoinSet[] = [];
  for (const anchor of first) {
    const set = [anchor];
    for (const list of free) {
      const at = list.findIndex((o) => o.extra === anchor.extra && sameSpot(o.matrix, anchor.matrix));
      if (at < 0) return null;
      set.push(list.splice(at, 1)[0]!);
    }
    sets.push({ objects: set });
  }
  return sets;
}

/**
 * The reverse of splitContents: every set of piece objects becomes one object of `whole` (the first piece's
 * matrix and extra flag), numbered on from the plate's highest. Null when the plate holds none of the pieces,
 * or they do not make up complete sets (see groupSets): `moved` says so.
 */
export function joinContents(plate: PlateContents, whole: string, pieces: readonly string[]): { contents: PlateContents } | { moved: true } | null {
  const mine = plate.objects.filter((o) => pieces.includes(o.partId));
  if (mine.length === 0 && !plate.items.some((i) => pieces.includes(i.partId))) return null;
  const sets = groupSets(mine, pieces);
  if (!sets) return { moved: true };
  let n = maxN(plate.objects);
  const made = sets.map((set) => ({ partId: whole, n: (n += 1), matrix: set.objects[0]!.matrix, extra: set.objects[0]!.extra }));
  const firstEntry = [...plate.items].sort((a, b) => a.position - b.position).find((i) => pieces.includes(i.partId));
  const items: PlateItem[] = [];
  let placed = false;
  for (const item of [...plate.items].sort((a, b) => a.position - b.position)) {
    if (!pieces.includes(item.partId)) items.push(item);
    else if (!placed) {
      placed = true;
      items.push({ partId: whole, paint: colourBaseOnly(firstEntry?.paint), position: 0 });
    }
  }
  return { contents: { objects: [...plate.objects.filter((o) => !pieces.includes(o.partId)), ...made].sort(byN), items: inOrder(items) } };
}
