import fs from "node:fs";

import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import { db } from "@server/db";
import { jobParts, jobs, plateObjects, plateParts, plates, type JobPart, type User } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError, notFound } from "@server/http";
import { loadJobs, toJobView, toPartView, queuePlaceMap, weighPart } from "@server/jobs";
import { cutModelPieces } from "@server/models";
import { inTransaction, type Tx } from "@server/plates";
import { splitContents, joinContents, type PlateContents } from "@server/split-rewrite";
import { dataPath, removeStored, writeModel } from "@server/storage";
import type { JoinResult, PartView, SplitResult } from "@shared/api";
import { MAX_PIECES } from "@shared/geometry/pieces";
import { HOLDING_PLATE_STATUSES, PLATE_COUNTS_AS } from "@shared/progress";
import { canSlice } from "@shared/roles";
import type { PlateStatus } from "@shared/status";

/*
 * Split to objects, and its undo. A whole part P is retired and its pieces
 * (parts of their own, split_from = P) stand in for it, on the job and on every
 * saved plate that held it. Joining retires the pieces and brings P back.
 * Nothing is deleted: a piece that was retired comes back with the same id when
 * the whole is split again, so undo and redo keep the same part codes.
 */

/** Plates that can be rewritten: not sliced yet, or sliced and waiting. */
const REWRITABLE: readonly PlateStatus[] = ["draft", "ready"];
/** Plates whose copies are on a printer or done: they stop a split. */
const printedOrPrinting = (status: PlateStatus) => PLATE_COUNTS_AS[status] === "printing" || PLATE_COUNTS_AS[status] === "printed";

type Row = { part: JobPart; jobCode: string; jobState: string; ownerId: string };

/** The part and its job, if this person may split it: an admin, or a maker who owns the job. Not found otherwise. */
async function mayWork(who: User, partId: string): Promise<Row> {
  if (!canSlice(who.role)) throw notFound();
  const [row] = await db
    .select({ part: jobParts, jobCode: jobs.code, jobState: jobs.state, ownerId: jobs.ownerId })
    .from(jobParts)
    .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(eq(jobParts.id, partId))
    .limit(1);
  if (!row || (who.role !== "admin" && row.ownerId !== who.id)) throw notFound();
  return row;
}

/** Why parts cannot be split or joined right now, in words; null when they can. */
export function whyNotNow(
  parts: ReadonlyArray<{ code: string; printedByHand: number; rejected: boolean }>,
  objects: ReadonlyArray<{ plateCode: string; status: PlateStatus }>,
  verb: "split" | "joined" = "split",
): string | null {
  const rejected = parts.find((p) => p.rejected);
  if (rejected) return `${rejected.code} was rejected, so it cannot be ${verb}.`;
  if (parts.some((p) => p.printedByHand > 0)) return `Some copies were marked as printed by hand, so it cannot be ${verb} any more.`;
  const done = objects.find((o) => printedOrPrinting(o.status));
  if (done) return `A copy is ${PLATE_COUNTS_AS[done.status] === "printed" ? "already printed" : "printing"} on ${done.plateCode}, so it cannot be ${verb}.`;
  const slicing = objects.find((o) => o.status === "slicing");
  if (slicing) return `${slicing.plateCode} is being sliced, so it cannot be ${verb} yet. Try again in a moment.`;
  return null;
}

/** Every object of these parts on a plate, with the plate it is on. */
async function objectsOn(tx: Tx | typeof db, partIds: string[]) {
  if (partIds.length === 0) return [];
  return tx
    .select({ partId: plateObjects.partId, plateId: plates.id, plateCode: plates.code, status: plates.status })
    .from(plateObjects)
    .innerJoin(plates, eq(plates.id, plateObjects.plateId))
    .where(inArray(plateObjects.partId, partIds));
}

/** Lock the plates these parts are on, in id order (the way a plate save does), and return the rewritable ones. */
async function lockPlates(tx: Tx, partIds: string[]) {
  const held = await objectsOn(tx, partIds);
  const ids = [...new Set(held.map((o) => o.plateId))].sort();
  if (ids.length) await tx.select({ id: plates.id }).from(plates).where(inArray(plates.id, ids)).orderBy(asc(plates.id)).for("update");
  return ids;
}

/** A plate's objects and parts as the rewrite helpers see them. */
async function contentsOf(tx: Tx, plateId: string): Promise<PlateContents> {
  const [objects, items] = await Promise.all([
    tx.select({ partId: plateObjects.partId, n: plateObjects.n, matrix: plateObjects.matrix, extra: plateObjects.extra }).from(plateObjects).where(eq(plateObjects.plateId, plateId)),
    tx.select({ partId: plateParts.partId, paint: plateParts.paint, position: plateParts.position }).from(plateParts).where(eq(plateParts.plateId, plateId)),
  ]);
  return { objects, items };
}

/** Write a plate's new contents, touching only what changed, and send it back to "not sliced". Returns the files it no longer has. */
async function rewritePlate(tx: Tx, plateId: string, before: PlateContents, after: PlateContents): Promise<string[]> {
  const had = new Set(before.objects.map((o) => o.n));
  const keep = new Set(after.objects.filter((o) => had.has(o.n)).map((o) => o.n));
  const gone = before.objects.filter((o) => !keep.has(o.n)).map((o) => o.n);
  if (gone.length) await tx.delete(plateObjects).where(and(eq(plateObjects.plateId, plateId), inArray(plateObjects.n, gone)));
  const added = after.objects.filter((o) => !had.has(o.n)).map((o) => ({ plateId, ...o }));
  for (let i = 0; i < added.length; i += 500) await tx.insert(plateObjects).values(added.slice(i, i + 500));

  const nowItems = new Set(after.items.map((i) => i.partId));
  const goneItems = before.items.filter((i) => !nowItems.has(i.partId)).map((i) => i.partId);
  if (goneItems.length) await tx.delete(plateParts).where(and(eq(plateParts.plateId, plateId), inArray(plateParts.partId, goneItems)));
  const beforeItems = new Set(before.items.map((i) => i.partId));
  const newItems = after.items.filter((i) => !beforeItems.has(i.partId));
  if (newItems.length) await tx.insert(plateParts).values(newItems.map((i) => ({ plateId, ...i })));
  for (const item of after.items.filter((i) => beforeItems.has(i.partId))) {
    await tx.update(plateParts).set({ position: item.position }).where(and(eq(plateParts.plateId, plateId), eq(plateParts.partId, item.partId)));
  }

  // Like a save from the builder: another revision, not sliced, the old slice and pictures gone.
  const [plate] = await tx.select().from(plates).where(eq(plates.id, plateId));
  await tx
    .update(plates)
    .set({
      status: "draft",
      sendOptions: null,
      sendError: null,
      revision: (plate?.revision ?? 0) + 1,
      thumbPath: null,
      printPicturePath: null,
      printPictureSmallPath: null,
      outputPath: null,
      outputBytes: null,
      grams: null,
      seconds: null,
      plateCount: null,
      supportUsed: null,
      warnings: null,
      reach: null,
      error: null,
      errorDetail: null,
      printError: null,
      taskName: null,
      progress: null,
      slicedAt: null,
      sentAt: null,
      finishedAt: null,
    })
    .where(eq(plates.id, plateId));
  return [plate?.thumbPath, plate?.printPicturePath, plate?.printPictureSmallPath, plate?.outputPath].filter((p): p is string => Boolean(p));
}

const stripExtension = (name: string) => name.replace(/\.[^./\\]{1,6}$/, "");

/** The views an answer carries: the job as its owner sees it (no retired parts), and parts by id (retired ones too). */
async function answer(jobId: string, jobCode: string, ids: string[]) {
  const [everything] = await loadJobs(eq(jobs.id, jobId), { retired: true });
  const [visible] = await loadJobs(eq(jobs.id, jobId));
  if (!everything || !visible) throw notFound();
  const views = new Map<string, PartView>(everything.parts.filter((p) => ids.includes(p.id)).map((p) => [p.id, toPartView(jobCode, p)]));
  return { job: toJobView(visible, await queuePlaceMap()), view: (id: string) => views.get(id)! };
}

/**
 * Split a whole part into its pieces. Everything checked again inside the transaction, with the rows locked.
 */
export async function splitPart(who: User, partId: string): Promise<SplitResult> {
  const { part: first, jobCode, jobState } = await mayWork(who, partId);
  if (jobState !== "active") throw new HttpError(409, `${jobCode} is not in the queue, so its files cannot be split.`);
  if (first.retiredAt) throw new HttpError(409, "It was split already.");
  const code = `${jobCode}-${first.n}`;
  const earlier = await db.select().from(jobParts).where(and(eq(jobParts.splitFrom, first.id), isNotNull(jobParts.retiredAt))).orderBy(asc(jobParts.n));
  const before = whyNotNow([{ code, printedByHand: first.printedByHand, rejected: Boolean(first.rejectedAt) }], await objectsOn(db, [first.id]));
  if (before) throw new HttpError(409, before);

  // Cut the pieces out (or find the ones cut before). Files are written ahead and removed if the database says no.
  const written: string[] = [];
  let cut: Awaited<ReturnType<typeof cutModelPieces>> | null = null;
  if (earlier.length === 0) {
    try {
      cut = await cutModelPieces(new Uint8Array(fs.readFileSync(dataPath(first.modelPath))), first.modelFormat);
    } catch (error) {
      throw new HttpError(422, `That file could not be taken apart: ${(error as Error).message}`);
    }
    if (cut.pieces.length < 2) throw new HttpError(409, "It is one piece, so there is nothing to split.");
    if (cut.more > 0) throw new HttpError(409, `It has more than ${MAX_PIECES} pieces, which is too many to split.`);
  }
  const files = cut ? cut.pieces.map((p) => ({ piece: p, stored: writeModel(p.stl, "stl") })) : [];
  for (const f of files) written.push(f.stored.relPath);

  let removed: string[] = [];
  let weigh: string[] = [];
  let result: { pieceIds: string[]; plateCodes: string[] };
  try {
    result = await inTransaction(async (tx) => {
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, first.jobId)).for("update");
      const platesHeld = await lockPlates(tx, [first.id]);
      const locked = await tx
        .select({ part: jobParts, state: jobs.state })
        .from(jobParts)
        .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
        .where(inArray(jobParts.id, [first.id, ...earlier.map((e) => e.id)]))
        .orderBy(asc(jobParts.id))
        .for("update", { of: jobParts });
      const whole = locked.find((l) => l.part.id === first.id);
      if (!whole || whole.state !== "active" || whole.part.retiredAt) throw new HttpError(409, "It changed a moment ago. Try again.");
      const held = await objectsOn(tx, [first.id]);
      if (new Set(held.map((o) => o.plateId)).size !== platesHeld.length) throw new HttpError(409, "Someone else changed this at the same moment. Try again.");
      const why = whyNotNow([{ code, printedByHand: whole.part.printedByHand, rejected: Boolean(whole.part.rejectedAt) }], held);
      if (why) throw new HttpError(409, why);
      const P = whole.part;

      // The pieces: new parts, or the ones retired before, made like the whole is now.
      let pieceIds: string[];
      if (earlier.length > 0) {
        const mine = locked.filter((l) => l.part.id !== P.id).map((l) => l.part).sort((a, b) => a.n - b.n);
        pieceIds = mine.map((p) => p.id);
        for (const p of mine) {
          const reweigh = p.material !== P.material;
          await tx
            .update(jobParts)
            .set({ retiredAt: null, quantity: P.quantity, material: P.material, colourName: P.colourName, colourHex: P.colourHex, ...(reweigh ? { weighState: "pending" as const, thumbPath: null } : {}) })
            .where(eq(jobParts.id, p.id));
          if (reweigh) weigh.push(p.id);
          if (p.colourHex !== P.colourHex && p.thumbPath) {
            await tx.update(jobParts).set({ thumbPath: null }).where(eq(jobParts.id, p.id));
            removed.push(p.thumbPath);
          }
        }
      } else {
        const [last] = await tx.select({ n: sql<number>`coalesce(max(${jobParts.n}), 0)`.mapWith(Number) }).from(jobParts).where(eq(jobParts.jobId, P.jobId));
        const base = stripExtension(P.modelName);
        const rows = await tx
          .insert(jobParts)
          .values(
            files.map(({ piece, stored }, i) => ({
              jobId: P.jobId,
              n: (last?.n ?? 0) + i + 1,
              modelPath: stored.relPath,
              modelName: `${base} - ${piece.name}.stl`,
              modelBytes: stored.bytes,
              modelFormat: "stl" as const,
              pieces: { pieces: [{ name: piece.name, size: piece.size, triangles: piece.triangles }], more: 0 },
              size: piece.size,
              weighState: "pending" as const,
              quantity: P.quantity,
              material: P.material,
              colourName: P.colourName,
              colourHex: P.colourHex,
              splitFrom: P.id,
            })),
          )
          .returning({ id: jobParts.id });
        pieceIds = rows.map((r) => r.id);
        weigh = pieceIds;
      }

      // Every saved plate that held the whole holds the pieces instead.
      const codes: string[] = [];
      const touched = platesHeld.length ? await tx.select({ id: plates.id, code: plates.code, status: plates.status }).from(plates).where(inArray(plates.id, platesHeld)) : [];
      for (const plate of touched.filter((t) => REWRITABLE.includes(t.status))) {
        const before = await contentsOf(tx, plate.id);
        const after = splitContents(before, P.id, pieceIds);
        if (!after) continue;
        removed.push(...(await rewritePlate(tx, plate.id, before, after)));
        codes.push(plate.code);
      }
      await tx.update(jobParts).set({ retiredAt: new Date() }).where(eq(jobParts.id, P.id));
      await tx.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, P.jobId));
      return { pieceIds, plateCodes: codes };
    });
  } catch (error) {
    written.forEach(removeStored);
    throw error;
  }
  removed.forEach(removeStored);
  for (const id of weigh) void weighPart(id);
  announce("jobs", "plates", "queue");

  const { job, view } = await answer(first.jobId, jobCode, [first.id, ...result.pieceIds]);
  return { job, whole: view(first.id), pieces: result.pieceIds.map(view), plates: result.plateCodes };
}

/**
 * Undo a split: the pieces are retired and the whole is back, on the job and on the saved plates that held the pieces.
 * `partId` is the whole.
 */
export async function joinPart(who: User, partId: string): Promise<JoinResult> {
  const { part: first, jobCode, jobState } = await mayWork(who, partId);
  if (jobState !== "active") throw new HttpError(409, `${jobCode} is not in the queue, so its files cannot be joined.`);
  const code = `${jobCode}-${first.n}`;
  if (!first.retiredAt) throw new HttpError(409, "It is not split, so there is nothing to join.");
  const live = async (tx: Tx | typeof db) => tx.select().from(jobParts).where(and(eq(jobParts.splitFrom, first.id), isNull(jobParts.retiredAt))).orderBy(asc(jobParts.n));
  const pieces = await live(db);
  if (pieces.length === 0) throw new HttpError(409, "Its pieces are gone, so it cannot be joined.");
  const check = (list: JobPart[], held: Awaited<ReturnType<typeof objectsOn>>) => whyNotNow(list.map((p) => ({ code: `${jobCode}-${p.n}`, printedByHand: p.printedByHand, rejected: Boolean(p.rejectedAt) })), held, "joined");
  const early = check(pieces, await objectsOn(db, pieces.map((p) => p.id)));
  if (early) throw new HttpError(409, early);

  const removed: string[] = [];
  const result = await inTransaction(async (tx) => {
    await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, first.jobId)).for("update");
    const ids = pieces.map((p) => p.id);
    const platesHeld = await lockPlates(tx, ids);
    const locked = await tx
      .select({ part: jobParts, state: jobs.state })
      .from(jobParts)
      .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
      .where(inArray(jobParts.id, [first.id, ...ids]))
      .orderBy(asc(jobParts.id))
      .for("update", { of: jobParts });
    const whole = locked.find((l) => l.part.id === first.id);
    const now = locked.filter((l) => l.part.id !== first.id).map((l) => l.part);
    if (!whole || whole.state !== "active" || !whole.part.retiredAt || now.some((p) => p.retiredAt)) throw new HttpError(409, "It changed a moment ago. Try again.");
    const held = await objectsOn(tx, ids);
    if (new Set(held.map((o) => o.plateId)).size !== platesHeld.length) throw new HttpError(409, "Someone else changed this at the same moment. Try again.");
    const why = check(now, held);
    if (why) throw new HttpError(409, why);

    // Every saved plate with pieces on it must still have them together, or the join stops there.
    const touched = platesHeld.length ? await tx.select({ id: plates.id, code: plates.code, status: plates.status }).from(plates).where(inArray(plates.id, platesHeld)) : [];
    const planned: Array<{ id: string; code: string; before: PlateContents; after: PlateContents }> = [];
    for (const plate of touched.filter((t) => REWRITABLE.includes(t.status))) {
      const before = await contentsOf(tx, plate.id);
      const joined = joinContents(before, first.id, ids);
      if (!joined) continue;
      if ("moved" in joined) throw new HttpError(409, `The pieces were moved apart on ${plate.code}, so they can't be joined there.`);
      planned.push({ id: plate.id, code: plate.code, before, after: joined.contents });
    }
    for (const p of planned) removed.push(...(await rewritePlate(tx, p.id, p.before, p.after)));

    // The whole takes the pieces' quantity, material and colour when they all agree, never fewer than its copies on plates.
    const P = whole.part;
    const same = now.every((p) => p.quantity === now[0]!.quantity && p.material === now[0]!.material && p.colourName === now[0]!.colourName);
    const [onPlates] = await tx
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(plateObjects)
      .innerJoin(plates, eq(plates.id, plateObjects.plateId))
      .where(and(eq(plateObjects.partId, P.id), eq(plateObjects.extra, false), inArray(plates.status, HOLDING_PLATE_STATUSES)));
    const adopt = same ? { quantity: Math.max(now[0]!.quantity, onPlates?.n ?? 0), material: now[0]!.material, colourName: now[0]!.colourName, colourHex: now[0]!.colourHex } : null;
    const weighAgain = adopt ? adopt.material !== P.material : false;
    await tx
      .update(jobParts)
      .set({ retiredAt: null, ...(adopt ?? {}), ...(weighAgain ? { weighState: "pending" as const, thumbPath: null } : {}) })
      .where(eq(jobParts.id, P.id));
    if (weighAgain && P.thumbPath) removed.push(P.thumbPath);
    await tx.update(jobParts).set({ retiredAt: new Date() }).where(inArray(jobParts.id, ids));
    await tx.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, P.jobId));
    return { plateCodes: planned.map((p) => p.code), weighAgain };
  });
  removed.forEach(removeStored);
  if (result.weighAgain) void weighPart(first.id);
  announce("jobs", "plates", "queue");

  const { job, view } = await answer(first.jobId, jobCode, [first.id, ...pieces.map((p) => p.id)]);
  return { job, whole: view(first.id), pieces: pieces.map((p) => view(p.id)), plates: result.plateCodes };
}
