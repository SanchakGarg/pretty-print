import { clampColour, clashWords, filamentsOf, kindClash, plateSlotsUsed } from "@shared/plate-filaments";
import { TransactionRollbackError, and, asc, count, desc, eq, ilike, inArray, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";

import { getLink } from "@server/bambu/monitor";
import { linkKindOf } from "@server/links/config";
import { db, type Db } from "@server/db";
import { jobParts, jobs, plateObjects, plateParts, plates, printers, users, type Job, type JobPart, type Plate, type PlateObject, type PlatePart, type Printer } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError } from "@server/http";
import { objectCode, partCode, withCode } from "@server/ids";
import { partUrls, personOf, versionOf } from "@server/jobs";
import { sliceChoiceFor } from "@server/profiles";
import { extruderAreasFor, reachOfSlice } from "@server/reach";
import { SlicerError, catalogue, slicePlate, type SliceRequest, sliceProgress, slicerHealth } from "@server/slicer";
import type { NewPlateInput, Person, PlateDetail, PlateFilament, PlateView, SendInput, SlicingView } from "@shared/api";
import { colourOf } from "@shared/filaments";
import { MAX_SLOTS, isToolchanger, multiFilament, nozzleCount, nozzleWhere } from "@shared/nozzles";
import { machineFor, reportedSizes, reportsNozzleOf, sameSize, sizesOf } from "@shared/nozzle-sizes";
import { stemOf, tidyPlateName, uniqueNames } from "@shared/plate-name";
import type { PrinterBed } from "@shared/geometry/printers";
import { lookOf, isAccent } from "@shared/printer-look";
import { bedTypeOf } from "@shared/print-settings";
import { HOLDING_PLATE_STATUSES } from "@shared/progress";
import { EDITABLE_PLATE_STATUSES, type JobState, type PlateStatus } from "@shared/status";

const FALLBACK_BED: PrinterBed = { name: "Printer", width: 256, depth: 256, height: 256, origin: [0, 0], excludeAreas: [], keepClearAreas: [] };

/** The row's bed; every row has one, the fallback only covers a hand-edited database. */
export const bedOf = (printer: Pick<Printer, "bed">): PrinterBed => printer.bed ?? FALLBACK_BED;

/** The printers admins use: the ones not taken away. Plates still load theirs when it is archived. */
export function listPrinters(): Promise<Printer[]> {
  // In the order an admin arranged them; any not arranged yet come after, by name.
  return db.select().from(printers).where(isNull(printers.archivedAt)).orderBy(sql`${printers.position} asc nulls last`, asc(printers.name));
}

/* ---------- loading ---------- */

type Item = PlatePart & { part: JobPart; job: Job; owner: Person };
export type PlateRow = Plate & { printer: Printer; creator: Person; items: Item[]; objects: PlateObject[] };

async function withEverything(rows: Plate[]): Promise<PlateRow[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [allPrinters, creators, items, objects] = await Promise.all([
    db.select().from(printers),
    db
      .select({ id: users.id, code: users.code, name: users.name, avatarSeed: users.avatarSeed })
      .from(users)
      .where(inArray(users.id, [...new Set(rows.map((r) => r.createdBy))])),
    db
      .select({ item: plateParts, part: jobParts, job: jobs, owner: { id: users.id, code: users.code, name: users.name, avatarSeed: users.avatarSeed } })
      .from(plateParts)
      .innerJoin(jobParts, eq(jobParts.id, plateParts.partId))
      .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
      .innerJoin(users, eq(users.id, jobs.ownerId))
      .where(inArray(plateParts.plateId, ids))
      .orderBy(asc(plateParts.position)),
    db.select().from(plateObjects).where(inArray(plateObjects.plateId, ids)).orderBy(asc(plateObjects.n)),
  ]);
  return rows.map((plate) => ({
    ...plate,
    printer: allPrinters.find((p) => p.id === plate.printerId)!,
    creator: personOf(creators.find((u) => u.id === plate.createdBy) ?? { id: plate.createdBy, code: "U-????", name: "Unknown", avatarSeed: null }),
    items: items.filter((i) => i.item.plateId === plate.id).map((i) => ({ ...i.item, part: i.part, job: i.job, owner: personOf(i.owner) })),
    objects: objects.filter((o) => o.plateId === plate.id),
  }));
}

export async function getPlate(code: string): Promise<PlateRow | null> {
  const rows = await db.select().from(plates).where(eq(plates.code, code)).limit(1);
  return (await withEverything(rows))[0] ?? null;
}

export async function getPlateById(id: string): Promise<PlateRow | null> {
  const rows = await db.select().from(plates).where(eq(plates.id, id)).limit(1);
  return (await withEverything(rows))[0] ?? null;
}

/** Newest first. Taken-apart plates only when asked for. */
export async function listPlates(opts: { status?: PlateStatus; includeCancelled?: boolean; createdBy?: string } = {}): Promise<PlateView[]> {
  const byStatus: SQL | undefined = opts.status ? eq(plates.status, opts.status) : opts.includeCancelled ? undefined : notInArray(plates.status, ["cancelled"]);
  const where = opts.createdBy ? and(byStatus, eq(plates.createdBy, opts.createdBy)) : byStatus;
  const rows = await db.select().from(plates).where(where).orderBy(desc(plates.createdAt)).limit(300);
  return (await withEverything(rows)).map(toPlateView);
}

/* ---------- views ---------- */

export function toPlateView(plate: PlateRow): PlateView {
  const { printer } = plate;
  const copiesOf = (partId: string) => plate.objects.filter((o) => o.partId === partId).length;
  return {
    id: plate.id,
    code: plate.code,
    name: plate.name,
    status: plate.status,
    revision: plate.revision,
    printer: {
      id: printer.id,
      code: printer.code,
      name: printer.name,
      bed: bedOf(printer),
      connected: getLink(printer.id)?.state.connection === "online",
      accent: isAccent(printer.accent) ? printer.accent : "orange",
      look: printer.look ?? lookOf(printer.brand, printer.model),
      maintenance: printer.maintenance,
    },
    filament: plate.material,
    colourName: plate.colourName,
    colourHex: plate.colourHex,
    processPreset: plate.processPreset,
    filamentPreset: plate.filamentPreset,
    spoolColourId: plate.spoolColourId,
    extruder: plate.extruder,
    nozzle: plate.nozzle,
    reach: plate.reach ?? null,
    filaments: filamentsOf(plate),
    bedType: plate.bedType,
    settings: plate.settings,
    notes: plate.notes,
    grams: plate.grams,
    seconds: plate.seconds,
    supportUsed: plate.supportUsed,
    hasFile: Boolean(plate.outputPath),
    hasPrinterPicture: Boolean(plate.printPicturePath && plate.printPictureSmallPath),
    editable: (EDITABLE_PLATE_STATUSES as readonly PlateStatus[]).includes(plate.status),
    demo: plate.demo,
    taskName: plate.taskName,
    error: plate.error,
    errorDetail: plate.errorDetail,
    printError: plate.printError,
    sendQueued: Boolean(plate.sendOptions),
    sendError: plate.sendError,
    progress: plate.progress ?? null,
    pictureUrl: plate.thumbPath ? `/api/plates/${plate.code}/picture?v=${versionOf(plate.thumbPath)}` : null,
    items: plate.items.map(({ part, job, owner }) => ({
      partId: part.id,
      partCode: partCode(job.code, part.n),
      jobCode: job.code,
      jobTitle: job.title,
      modelName: part.modelName,
      owner,
      copies: copiesOf(part.id),
      extras: plate.objects.filter((o) => o.partId === part.id && o.extra).length,
      quantity: part.quantity,
      colourHex: part.colourHex,
      pictureUrl: partUrls(part).pictureUrl,
    })),
    objectCount: plate.objects.length,
    createdBy: plate.creator,
    createdAt: plate.createdAt.toISOString(),
    slicedAt: plate.slicedAt?.toISOString() ?? null,
    sentAt: plate.sentAt?.toISOString() ?? null,
    finishedAt: plate.finishedAt?.toISOString() ?? null,
  };
}

export function toPlateDetail(plate: PlateRow): PlateDetail {
  return {
    ...toPlateView(plate),
    parts: plate.items.map(({ part, job, paint }) => ({
      partId: part.id,
      partCode: partCode(job.code, part.n),
      jobCode: job.code,
      title: job.title,
      modelFormat: part.modelFormat,
      meshUrl: partUrls(part).meshUrl,
      colourHex: part.colourHex,
      paint,
      objects: plate.objects
        .filter((o) => o.partId === part.id)
        .map((o) => ({ id: o.id, code: objectCode(plate.code, o.n), n: o.n, partId: o.partId, matrix: o.matrix, extra: o.extra })),
    })),
  };
}

/* ---------- putting copies on plates ---------- */

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** "J-XXXXX is … so it cannot go on a plate." */
const STATE_WORDS: Record<JobState, string> = {
  review: "still in review (approve it first)",
  active: "in the queue",
  sent_back: "rejected",
  rejected: "rejected",
  done: "done",
  withdrawn: "cancelled",
};

/**
 * What plates ask of one part: `copies` are the job's own and need that many
 * waiting; `extras` are reprints beyond what the job asked for and need none.
 * A bare number is copies only.
 */
export type Want = { copies: number; extras: number };

const asWant = (want: number | Want): Want => (typeof want === "number" ? { copies: want, extras: 0 } : want);

/** Jobs whose parts may get extra copies: in the queue, or done. */
const REPRINTABLE: readonly JobState[] = ["active", "done"];

/**
 * Why a part cannot go on a plate as asked, or null if it can. `free` is how
 * many of its copies are waiting. Pure: claimCopies asks it once it holds the rows.
 */
export function refusal(part: { code: string; jobCode: string; state: JobState; rejected: boolean; free: number; retired?: boolean }, want: number | Want): string | null {
  const { copies, extras } = asWant(want);
  if (copies <= 0 && extras <= 0) return null;
  if (part.retired) return `${part.code} was split into pieces, so it cannot go on a plate.`;
  if (copies > 0 && part.state === "done") return `${part.jobCode} is done, so only extra copies of it can go on a plate.`;
  const allowed: readonly JobState[] = copies > 0 ? ["active"] : REPRINTABLE;
  if (!allowed.includes(part.state)) return `${part.jobCode} is ${STATE_WORDS[part.state]}, so it cannot go on a plate.`;
  if (part.rejected) return `${part.code} was rejected, so it cannot go on a plate.`;
  if (copies > part.free) {
    const { free, code } = part;
    return free <= 0 ? `Every copy of ${code} is already on a plate.` : `Only ${free} ${free === 1 ? "copy" : "copies"} of ${code} ${free === 1 ? "is" : "are"} waiting, not ${copies}.`;
  }
  return null;
}

/**
 * Make sure every part has enough copies waiting, holding each part's row so
 * two admins cannot plan the same copies at once. Copies on `exceptPlateId`
 * count as free (that plate is being changed); extra copies hold nothing.
 * Answers 409 with the reason.
 */
export async function claimCopies(tx: Tx, wants: ReadonlyMap<string, number | Want>, exceptPlateId?: string) {
  const ids = [...wants.keys()].sort();
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: jobParts.id, n: jobParts.n, quantity: jobParts.quantity, printedByHand: jobParts.printedByHand, rejectedAt: jobParts.rejectedAt, retiredAt: jobParts.retiredAt, jobCode: jobs.code, state: jobs.state })
    .from(jobParts)
    .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(inArray(jobParts.id, ids))
    .orderBy(asc(jobParts.id))
    .for("update", { of: jobParts });
  if (rows.length !== ids.length) throw new HttpError(409, "One of these parts is no longer there. Go back and pick again.");
  const held = await tx
    .select({ partId: plateObjects.partId, n: count() })
    .from(plateObjects)
    .innerJoin(plates, eq(plates.id, plateObjects.plateId))
    .where(
      and(
        inArray(plateObjects.partId, ids),
        eq(plateObjects.extra, false),
        inArray(plates.status, HOLDING_PLATE_STATUSES),
        exceptPlateId ? ne(plates.id, exceptPlateId) : undefined,
      ),
    )
    .groupBy(plateObjects.partId);
  const heldOf = new Map(held.map((h) => [h.partId, h.n]));
  for (const row of rows) {
    const why = refusal(
      { code: partCode(row.jobCode, row.n), jobCode: row.jobCode, state: row.state, rejected: Boolean(row.rejectedAt), retired: Boolean(row.retiredAt), free: row.quantity - row.printedByHand - (heldOf.get(row.id) ?? 0) },
      wants.get(row.id)!,
    );
    if (why) throw new HttpError(409, why);
  }
}

/**
 * How many copies of each part are still waiting: asked for, less those printed by hand and those on
 * plates that hold them (printed ones included). Read inside the transaction that holds the part rows.
 */
export async function waitingCopies(tx: Tx, ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.select({ id: jobParts.id, quantity: jobParts.quantity, printedByHand: jobParts.printedByHand }).from(jobParts).where(inArray(jobParts.id, [...ids]));
  const held = await tx
    .select({ partId: plateObjects.partId, n: count() })
    .from(plateObjects)
    .innerJoin(plates, eq(plates.id, plateObjects.plateId))
    .where(and(inArray(plateObjects.partId, [...ids]), eq(plateObjects.extra, false), inArray(plates.status, HOLDING_PLATE_STATUSES)))
    .groupBy(plateObjects.partId);
  const heldOf = new Map(held.map((h) => [h.partId, h.n]));
  return new Map(rows.map((r) => [r.id, Math.max(0, r.quantity - r.printedByHand - (heldOf.get(r.id) ?? 0))]));
}

/** A part's extra copies: the last `extras` of its matrices, never more than it has. */
export const extrasOf = (part: Pick<NewPlateInput["parts"][number], "matrices" | "extras">) => Math.max(0, Math.min(Math.floor(part.extras ?? 0), part.matrices.length));

/** How many copies of each part a set of plates asks for, the job's own and extra. */
export function wanted(list: ReadonlyArray<Pick<NewPlateInput, "parts">>): Map<string, Want> {
  const out = new Map<string, Want>();
  for (const plate of list) {
    for (const part of plate.parts) {
      const extras = extrasOf(part);
      const had = out.get(part.partId) ?? { copies: 0, extras: 0 };
      out.set(part.partId, { copies: had.copies + part.matrices.length - extras, extras: had.extras + extras });
    }
  }
  return out;
}

/**
 * Copies of a done print can only be extra ones: the builder may still count them as its own (a print
 * marked done by hand with copies left), so they become extras here instead of turning the save away.
 */
export async function doneAsExtras<P extends NewPlateInput["parts"][number]>(tx: Tx, parts: readonly P[]): Promise<P[]> {
  const ids = [...new Set(parts.map((p) => p.partId))];
  if (ids.length === 0) return [...parts];
  const done = await tx.select({ id: jobParts.id }).from(jobParts).innerJoin(jobs, eq(jobs.id, jobParts.jobId)).where(and(inArray(jobParts.id, ids), eq(jobs.state, "done")));
  const isDone = new Set(done.map((d) => d.id));
  return parts.map((p) => (isDone.has(p.partId) && extrasOf(p) < p.matrices.length ? { ...p, extras: p.matrices.length } : p));
}

/** The job's own copies a plate already holds, per part (to claim them back). Extra copies need no claim. */
export const heldBy = (plate: { objects: ReadonlyArray<Pick<PlateObject, "partId" | "extra">> }) => {
  const out = new Map<string, number>();
  for (const o of plate.objects) if (!o.extra) out.set(o.partId, (out.get(o.partId) ?? 0) + 1);
  return out;
};

/** The most filaments (boxes) one plate may use. */
export const MAX_FILAMENTS = MAX_SLOTS;

/** Why a plate with several colours cannot go to this printer. */
const ONE_COLOUR_ONLY = "This printer holds one filament at a time.";

/**
 * A plate's filaments as they are stored, or null when the plate names none: slot 1 must be the plate's own
 * material, profile and colour (they fill the plate's single-colour fields), every colour must be a real
 * one, and more than one needs a printer with several nozzles or toolheads.
 */
export function checkFilaments(printer: Printer, input: Pick<NewPlateInput, "filament" | "colourName" | "filamentPreset" | "filaments">): PlateFilament[] | null {
  const list = input.filaments;
  if (!list || list.length === 0) return null;
  if (list.length > MAX_FILAMENTS) throw new HttpError(400, `${MAX_FILAMENTS} colours at most on one plate.`);
  const first = list[0]!;
  if (first.material !== input.filament || first.colourName !== input.colourName || first.profile !== input.filamentPreset) {
    throw new HttpError(400, "The first colour of the plate does not match the plate's own filament. Pick it again.");
  }
  if (list.length > 1 && !canPaintColour(printer)) throw new HttpError(409, ONE_COLOUR_ONLY, { filaments: ONE_COLOUR_ONLY });
  // One kind of filament per nozzle (on a one-nozzle printer, per printer): PLA and PETG never share one.
  if (list.length > 1) {
    const view = { link: linkKindOf(printer), look: printer.look ?? lookOf(printer.brand, printer.model) };
    const live = getLink(printer.id)?.state;
    const count = nozzleCount(view, live);
    const single = !isToolchanger(view, live) && count < 2;
    const clash = kindClash(list, filamentMapOf({ printer }, list), single);
    if (clash) {
      const words = clashWords(clash, nozzleWhere(view, clash.extruder, count));
      throw new HttpError(409, words, { filaments: words });
    }
  }
  return list.map((f, i) => {
    // A colour from the list gives its own hex; any other keeps the one it came with (a spool's own colour).
    const known = colourOf(f.material, f.colourName);
    if (!known && !/^#[0-9a-f]{6}$/i.test(f.colourHex)) throw new HttpError(400, `Colour ${i + 1} is not a colour we know. Pick it again.`);
    return { ...f, colourName: known?.name ?? f.colourName, colourHex: known?.hex ?? f.colourHex };
  });
}

/** True when a plate can hold several filaments on this printer: several nozzles or toolheads, or an AMS. */
export function canPaintColour(printer: Printer): boolean {
  const live = getLink(printer.id)?.state;
  return multiFilament({ link: linkKindOf(printer), look: printer.look ?? lookOf(printer.brand, printer.model) }, live);
}

/**
 * The parts as they are stored: colour paint kept in the plate's slots (clamped to its filaments), and
 * refused when the printer cannot print several colours. A part with no painted slot and base 1 is the
 * plain one, so it keeps no colour at all.
 */
export function checkPaint(printer: Printer, parts: NewPlateInput["parts"], count: number): NewPlateInput["parts"] {
  const out = parts.map((part) => {
    const { colour, ...rest } = part.paint;
    const clamped = clampColour(colour, count);
    const plain = !clamped || (clamped.base === 1 && Object.keys(clamped.slots).length === 0);
    return { ...part, paint: plain ? rest : { ...rest, colour: clamped } };
  });
  if (plateSlotsUsed(out.map((p) => p.paint)).some((slot) => slot > 1) && !canPaintColour(printer)) throw new HttpError(409, ONE_COLOUR_ONLY);
  return out;
}

/** Check a plate's printer, filaments and paint before anything is written; answers them as they are to be stored. */
export async function resolvePlateInput(input: NewPlateInput) {
  const [printer] = await db.select().from(printers).where(eq(printers.code, input.printerCode)).limit(1);
  if (!printer) throw new HttpError(400, "That printer no longer exists.", { printerCode: "Pick a printer." });
  const colour = colourOf(input.filament, input.colourName);
  if (!colour) throw new HttpError(400, "Pick a colour.", { colourName: "Pick a colour." });
  const filaments = checkFilaments(printer, input);
  const parts = checkPaint(printer, input.parts, filaments?.length ?? 1);
  const seen = new Set<string>();
  for (const part of input.parts) {
    if (seen.has(part.partId)) throw new HttpError(400, "A part is on the plate twice. Put all its copies in one place.");
    seen.add(part.partId);
  }
  // A nozzle size the printer is not set up for would slice with a preset nobody chose. One that reports its
  // nozzles (an H2C with 0.4 and 0.6 mm on) may take any size the slicer has a preset for; the send checks what is on.
  if (input.nozzle != null && !sizesOf(printer).some((s) => sameSize(s, input.nozzle!))) {
    const offered = reportsNozzleOf(printer)
      ? ((await catalogue().catch(() => [])).find((e) => e.engine === printer.engine && e.model === printer.model)?.nozzles.map((n) => n.nozzle) ?? [])
      : [];
    if (!offered.some((s) => sameSize(s, input.nozzle!))) {
      throw new HttpError(400, `The ${printer.name} has no ${Number(input.nozzle)} mm nozzle set up.`, { nozzle: "Pick one of the printer's nozzles." });
    }
  }
  return { printer, colour, filaments, parts };
}

/** What to store as a plate's nozzle: nothing when it is the printer's own, so the plate follows the printer. */
export const nozzleOf = (printer: Pick<Printer, "nozzle">, wanted: string | null | undefined): string | null =>
  wanted == null || sameSize(wanted, printer.nozzle) ? null : String(Number(wanted));

/** A plate's objects, numbered 1, 2, 3… in order; the last `extras` of each part are extra copies. */
export function objectsOf(parts: NewPlateInput["parts"]): Array<{ partId: string; n: number; matrix: number[]; extra: boolean }> {
  let n = 0;
  return parts.flatMap((p) => {
    const regular = p.matrices.length - extrasOf(p);
    return p.matrices.map((matrix, i) => ({ partId: p.partId, n: (n += 1), matrix, extra: i >= regular }));
  });
}

/** Write a plate's parts and objects. */
export async function writeContents(tx: Tx, plateId: string, parts: NewPlateInput["parts"]) {
  await tx.insert(plateParts).values(parts.map((p, position) => ({ plateId, partId: p.partId, paint: p.paint, position })));
  const objects = objectsOf(parts).map((o) => ({ plateId, ...o }));
  for (let i = 0; i < objects.length; i += 500) await tx.insert(plateObjects).values(objects.slice(i, i + 500));
}

/** Insert a plate row with a fresh code, inside a transaction (a savepoint per try). */
export function insertPlate(tx: Tx, values: Omit<typeof plates.$inferInsert, "code">) {
  return withCode("plate", (code) =>
    tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(plates)
        .values({ ...values, code })
        .returning();
      return row!;
    }),
  );
}

/** Turn a rollback into the 409 that caused it. */
export async function inTransaction<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(run);
  } catch (error) {
    if (error instanceof TransactionRollbackError) throw new HttpError(409, "Someone else changed this at the same moment. Try again.");
    throw error;
  }
}

/* ---------- names ---------- */

/** Held while names are picked, until the transaction ends: two saves cannot both take "Untitled (3)". */
const NAMES_LOCK = 7_240_331;

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/**
 * The names plates about to be saved get: what was asked for (blank is
 * "Untitled"), made unique among every other plate, taken-apart ones too,
 * and among each other. `exceptId` is the plate being saved or renamed,
 * which may keep its own name. See shared/plate-name.ts for the rules.
 */
export async function namesFor(tx: Tx, wanted: ReadonlyArray<string | null | undefined>, exceptId?: string): Promise<string[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(${NAMES_LOCK}::bigint)`);
  const stems = [...new Set(wanted.map((name) => stemOf(tidyPlateName(name))))];
  const rows = await tx
    .select({ name: plates.name })
    .from(plates)
    .where(and(or(...stems.map((stem) => ilike(plates.name, `${escapeLike(stem)}%`))), exceptId ? ne(plates.id, exceptId) : undefined));
  return uniqueNames(wanted, rows.map((r) => r.name));
}

/* ---------- slicing ---------- */

/** The slicer's name for one version of a plate, so its progress can be asked for. */
export const jobOf = (plate: Pick<Plate, "id" | "revision">) => `${plate.id}:${plate.revision}`;

/**
 * Demo plates are made up: their weights and times are invented and they
 * have no file. One is sliced for real only when someone asks (an edit, or
 * "Slice it for a preview"), and every such ask is a new revision, so a demo
 * plate past revision 1 is a real slice and the seeded ones are not.
 */
export const slicedForReal = (plate: Pick<Plate, "demo" | "revision">) => !plate.demo || plate.revision > 1;

/** Plates being sliced for a preview only, keeping their status (printed demo plates). */
const previewing = new Set<string>();

/**
 * The nozzle or toolhead each filament prints with, in slot order, for a plate of several colours: the one
 * chosen for it; else the one that feeds its AMS tray (Bambu); else, on a toolchanger, the toolhead of the same number.
 */
export function filamentMapOf(plate: Pick<PlateRow, "printer">, list: readonly PlateFilament[]): number[] {
  const trays = plate.printer.link === "bambu" ? (getLink(plate.printer.id)?.state.trays ?? []) : [];
  return list.map((f, i) => f.extruder ?? (f.tray != null ? trays.find((t) => t.index === f.tray)?.extruder : undefined) ?? (plate.printer.link === "bambu" ? 0 : i));
}

/**
 * Slice a plate that is in the "slicing" state and record the outcome. Runs
 * in the background, so nothing here throws. If the plate was edited or
 * moved by hand meanwhile, the newer version stands. A plate that asked to
 * be sent ("Send to print") goes to its printer once it is ready.
 *
 * With `keepStatus` it slices whatever the status (a printed demo plate, to
 * preview it) and only adds the file and what the slicer predicted.
 */
export async function runSlice(plateId: string, { keepStatus = false }: { keepStatus?: boolean } = {}) {
  const plate = await getPlateById(plateId);
  if (!plate || (!keepStatus && plate.status !== "slicing")) return;
  const revision = plate.revision;
  const current = keepStatus
    ? and(eq(plates.id, plate.id), eq(plates.revision, revision))
    : and(eq(plates.id, plate.id), eq(plates.status, "slicing"), eq(plates.revision, revision));
  if (keepStatus) previewing.add(plate.id);
  let sendNext = false;
  try {
    // The printer's own profile and colour, when the plate names one; else the stock preset.
    const choice = await sliceChoiceFor(plate);
    const engine = plate.printer.engine as "bambu" | "orca";
    // A nozzle other than the printer's own: that size's machine preset from the catalogue.
    let machine = plate.printer.machinePreset;
    if (plate.nozzle != null && !sameSize(plate.nozzle, plate.printer.nozzle)) {
      const entry = (await catalogue()).find((e) => e.engine === engine && e.model === plate.printer.model);
      const other = machineFor(plate.printer, plate.nozzle, entry?.nozzles ?? []);
      if (!other) throw new SlicerError(`There is no profile for a ${Number(plate.nozzle)} mm nozzle on the ${plate.printer.name}.`);
      machine = other.machine;
    }
    // Mixed sizes on the printer (an H2C with 0.4 mm right and 0.6 mm left): the slicer is told each one.
    const nozzles = reportedSizes(plate.printer.link === "bambu" ? getLink(plate.printer.id)?.state.nozzles : undefined);
    const list = filamentsOf(plate);
    const request: SliceRequest = {
      objects: plate.items.map(({ part, job, paint }) => ({
        file: part.modelPath,
        name: `${partCode(job.code, part.n)} ${job.title}`,
        transforms: plate.objects.filter((o) => o.partId === part.id).map((o) => o.matrix),
        paint,
        // The slot the whole part prints in; colour painted on it rides along in `paint`.
        filament: paint.colour?.base ?? 1,
      })),
      machine,
      engine,
      process: choice.process,
      filaments: choice.filaments,
      // Each filament's own colour: without it Bambu Studio takes filaments of one profile for one filament, and a
      // plate of two colours fails to slice (or crashes it).
      filamentOverrides: choice.filaments.map((_, i) => ({ ...(choice.filamentOverrides[i] ?? {}), ...(list[i]?.colourHex ? { filament_colour: [list[i]!.colourHex.toUpperCase()] } : {}) })),
      // One filament: the nozzle it prints with. Several: each one's, as a map.
      ...(list.length > 1 ? { filamentMap: filamentMapOf(plate, list) } : { extruder: plate.extruder }),
      ...(nozzles ? { nozzles } : {}),
      bedType: bedTypeOf(plate.bedType),
      overrides: choice.overrides,
      arrange: false,
      output: `plates/${plate.code}-r${revision}.3mf`,
      job: jobOf(plate),
    };
    let result;
    try {
      result = await slicePlate(request);
    } catch (error) {
      // Bambu Studio refuses a part outside the chosen nozzle's reach (the H2C's strips only one nozzle reaches).
      if (error instanceof SlicerError && /cannot be mapped to correct extruders/i.test(error.message)) {
        throw new SlicerError("Part of the plate is where the chosen nozzle can't reach. Move it toward the middle, or print it with the other nozzle.", error.detail, error.status);
      }
      // Never swap someone's profile behind their back: say why, so they can pick one that fits.
      if (machine !== plate.printer.machinePreset && error instanceof SlicerError && error.status !== undefined) {
        throw new SlicerError(`${error.message} The quality or filament profile may be for a ${Number(plate.printer.nozzle)} mm nozzle, not ${Number(plate.nozzle)} mm: add one for ${Number(plate.nozzle)} mm on the printer's page.`, error.detail, error.status);
      }
      throw error;
    }
    const [done] = await db
      .update(plates)
      .set({
        ...(keepStatus ? {} : { status: "ready" as const, error: null, errorDetail: null }),
        outputPath: result.output,
        outputBytes: result.bytes,
        grams: result.grams,
        seconds: Math.round(result.seconds),
        plateCount: result.plates,
        supportUsed: result.supportUsed,
        warnings: result.warnings,
        reach: reachOfSlice(
          result.objects.map((o) => o.bbox),
          await extruderAreasFor(plate.printer, machine),
          bedOf(plate.printer).origin ?? [0, 0],
        ),
        slicedAt: new Date(),
      })
      .where(current)
      .returning({ sendOptions: plates.sendOptions });
    sendNext = !keepStatus && Boolean(done?.sendOptions);
  } catch (error) {
    const message = error instanceof SlicerError ? error.message : "Slicing stopped unexpectedly.";
    const detail = error instanceof SlicerError ? (error.detail ?? null) : String(error);
    console.error(`[plates] slicing ${plate.code} failed:`, message, detail ?? "");
    // Its copies go back to waiting by themselves: a failed plate holds none.
    // A preview that failed leaves the plate as it was. Nothing to send now either.
    if (!keepStatus) await db.update(plates).set({ status: "failed", error: message, errorDetail: detail, sendOptions: null }).where(current);
  } finally {
    previewing.delete(plate.id);
  }
  announce("plates", "jobs", "queue");
  if (sendNext) {
    // Loaded here, not at the top: send-plate.ts builds on this file.
    const { sendQueued } = await import("@server/send-plate");
    await sendQueued(plate.id);
  }
}

/**
 * Slice whatever was mid-slice when the server last stopped. Demo plates
 * stay as they are, unless someone asked for one to be sliced for real.
 */
export async function resumeSlicing() {
  const rows = await db
    .select({ id: plates.id, demo: plates.demo, revision: plates.revision })
    .from(plates)
    .where(eq(plates.status, "slicing"));
  for (const row of rows) if (slicedForReal(row)) await runSlice(row.id);
}

/** A demo plate that has not printed can go back to slicing; one that has keeps its story. */
const reslices = (plate: PlateRow) => plate.status === "ready" || plate.status === "slicing" || (plate.status === "failed" && !plate.printError);

/**
 * Slice a demo plate for real, to preview it. It stays a demo plate, so it
 * still cannot be sent. One that has not printed goes back to slicing (and
 * then ready); a printed one keeps its status and only gains the file.
 * Answers the HTTP error to show when it cannot.
 */
export async function sliceDemo(plate: PlateRow): Promise<void> {
  if (!plate.demo) throw new HttpError(409, "Only demo plates are sliced this way. Edit the plate to slice it again.");
  if (plate.status === "cancelled") throw new HttpError(409, "This plate was taken apart, so there is nothing to slice.");
  if (plate.outputPath) throw new HttpError(409, "It is sliced already.");
  if (previewing.has(plate.id) || (plate.status === "slicing" && slicedForReal(plate))) throw new HttpError(409, "It is being sliced right now.");
  const keepStatus = !reslices(plate);
  const claimed = await inTransaction(async (tx) => {
    const [row] = await tx.select({ status: plates.status, revision: plates.revision }).from(plates).where(eq(plates.id, plate.id)).for("update");
    if (!row || row.revision !== plate.revision || row.status !== plate.status) return false;
    // A failed plate let go of its copies; slicing it again takes them back.
    if (plate.status === "failed") await claimCopies(tx, heldBy(plate), plate.id);
    await tx
      .update(plates)
      .set({ revision: row.revision + 1, ...(keepStatus ? {} : { status: "slicing" as const, error: null, errorDetail: null, finishedAt: null }) })
      .where(eq(plates.id, plate.id));
    return true;
  });
  if (!claimed) throw new HttpError(409, "Someone else changed this plate a moment ago. Try again.");
  void runSlice(plate.id, { keepStatus });
  announce("plates", "jobs", "queue");
}

/** Said when a demo plate is asked to go to a printer before it is even sliced. */
export const DEMO_NEVER_SENT = "This is a demo plate, so it is never sent to a printer. Save it or slice it instead.";

/** Not sliced, and may be: a draft, or a plate whose slicing failed (not its print). */
export const sliceable = (plate: Pick<Plate, "status" | "outputPath" | "printError">) =>
  plate.status === "draft" || (plate.status === "failed" && !plate.outputPath && !plate.printError);

/**
 * Slice a plate that has not been sliced: a draft, or one whose slicing
 * failed. It is a new revision, so the slicer's work on an older one is
 * thrown away. With `send` it goes to its printer once it is sliced.
 * Answers the HTTP error to show when it cannot.
 */
export async function startSlicing(plate: PlateRow, send: SendInput | null = null): Promise<void> {
  if (!sliceable(plate)) {
    throw new HttpError(409, plate.status === "slicing" ? "It is being sliced right now." : plate.status === "cancelled" ? "This plate was taken apart, so there is nothing to slice." : "It is sliced already. Edit it to change what is on it.");
  }
  if (send && plate.demo) throw new HttpError(409, DEMO_NEVER_SENT);
  await inTransaction(async (tx) => {
    const [row] = await tx.select({ status: plates.status, revision: plates.revision }).from(plates).where(eq(plates.id, plate.id)).for("update");
    if (!row || row.status !== plate.status || row.revision !== plate.revision) throw new HttpError(409, "Someone else changed this plate a moment ago. Try again.");
    // A failed plate let go of its copies; slicing it takes them back.
    if (plate.status === "failed") await claimCopies(tx, heldBy(plate), plate.id);
    await tx
      .update(plates)
      .set({ status: "slicing", revision: row.revision + 1, error: null, errorDetail: null, finishedAt: null, sendOptions: send, sendError: null })
      .where(eq(plates.id, plate.id));
  });
  void runSlice(plate.id);
  announce("plates", "jobs", "queue");
}

/**
 * Where a plate's slice is up to, from the slicer itself. A plate waiting
 * for its turn in this server (after a restart) is not in the slicer yet:
 * that counts as waiting too.
 */
export async function slicingOf(plate: PlateRow): Promise<SlicingView> {
  const quiet: SlicingView = { state: "idle", ahead: null, percent: null, stage: null, queuedAt: null, startedAt: null, real: null };
  const live = plate.status === "slicing" || previewing.has(plate.id);
  if (!live) {
    if (plate.outputPath) return { ...quiet, state: "done", percent: 100 };
    if (plate.status === "failed" && !plate.printError) return { ...quiet, state: "failed", stage: plate.error };
    return quiet;
  }
  if (!slicedForReal(plate)) return { ...quiet, state: "demo" };
  const said = await sliceProgress(jobOf(plate)).catch(() => null);
  if (!said || said.state === "unknown") return { ...quiet, state: "waiting", percent: 0 };
  // Finished in the slicer, and being written down here: a moment from ready.
  if (said.state === "done" || said.state === "failed") return { ...quiet, state: "slicing", percent: said.state === "done" ? 100 : said.percent, stage: "Saving the file", queuedAt: said.queuedAt, startedAt: said.startedAt, real: said.real ?? null };
  return { state: said.state, ahead: said.ahead, percent: said.percent, stage: said.stage, queuedAt: said.queuedAt, startedAt: said.startedAt, real: said.real ?? null };
}

/** Wait until the slicer answers, for work queued as the stack starts. */
export async function slicerReady(timeoutMs = 5 * 60_000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const ok = await slicerHealth().then(
      (h) => h.ok,
      () => false,
    );
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

export type { Db };
