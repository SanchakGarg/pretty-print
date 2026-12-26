import { and, eq, inArray } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { getLink } from "@server/bambu/monitor";
import { PRINTER_PICTURE, pngSize, printerPictureProblem } from "@server/bambu/printer-picture";
import { sendCommand } from "@server/bambu/send";
import { db } from "@server/db";
import { jobParts, jobs, plateObjects, plateParts, plates, type User } from "@server/db/schema";
import { ArrangeBody, OrientBody, arrangeOnBed, orientOnBed } from "@server/arrange";
import { announce } from "@server/events";
import { HttpError, body, notFound, sendFile, slicerOnly, viewer } from "@server/http";
import { normaliseCode } from "@server/ids";
import {
  DEMO_NEVER_SENT,
  claimCopies,
  doneAsExtras,
  getPlate,
  getPlateById,
  heldBy,
  MAX_FILAMENTS,
  inTransaction,
  insertPlate,
  listPlates,
  namesFor,
  nozzleOf,
  resolvePlateInput,
  runSlice,
  sliceDemo,
  startSlicing,
  slicingOf,
  toPlateDetail,
  wanted,
  writeContents,
  type PlateRow,
  type Tx,
} from "@server/plates";
import { printAgain } from "@server/print-again";
import { cameraFeed } from "@server/routes/printers";
import { IDLE, sendPlate, sendWarning } from "@server/send-plate";
import { dataPath, removeStored, savePicture } from "@server/storage";
import type { AfterSave, ColourPaint, ControlInput, NewPlateInput, NewPlatesInput, PlateFilament, PlateRename, PlateStatusInput, PrintAgainResult, SendInput, SendResult, SliceInput } from "@shared/api";
import { isFilamentId } from "@shared/filaments";
import { BED_TYPES, DEFAULT_BED_TYPE, PrintSettingsSchema } from "@shared/print-settings";
import { PLATE_COUNTS_AS } from "@shared/progress";
import { EDITABLE_PLATE_STATUSES, PLATE_STATUSES, SETTABLE_PLATE_STATUSES, type PlateStatus } from "@shared/status";

const Triangles = z.array(z.number().int().nonnegative()).max(2_000_000);
const MAX_OBJECTS = 200;
const SLOT = z.number().int().min(1).max(MAX_FILAMENTS);
const Tray = z.number().int().min(0).max(255).nullable();

/** One filament of a plate; the plate's slots are counted from 1. */
const Filament = z.object({
  material: z.string().refine(isFilamentId, "Pick a material."),
  colourName: z.string().min(1, "Pick a colour.").max(80),
  colourHex: z.string().max(9),
  profile: z.string().min(1).max(200),
  spoolColourId: z.string().trim().max(40).nullish(),
  tray: Tray,
  extruder: z.number().int().min(0).max(7).nullable(),
  hotend: z.number().int().min(0).max(1000).nullish(),
}) satisfies z.ZodType<PlateFilament, unknown>;

/** Colour painted on a part: its base slot and the triangles painted in other slots ("2": [...]). */
const ColourPaintInput = z.object({
  base: SLOT,
  slots: z.record(z.string().regex(/^[1-9]\d?$/, "A colour slot is a whole number from 1."), Triangles).refine((slots) => Object.keys(slots).every((k) => Number(k) <= MAX_FILAMENTS), "That is more colours than a plate can have."),
}) satisfies z.ZodType<ColourPaint, unknown>;

const Send = z.object({
  /** ams_mapping index (unit × 4 + slot, 254 external), or null for no AMS: the first filament's, and what older clients send. */
  amsTray: Tray.default(null),
  bedLevelling: z.boolean(),
  flowCali: z.boolean(),
  timelapse: z.boolean(),
  extruder: z.number().int().min(0).max(7).nullish(),
  /** One per plate filament, in slot order: the tray, nozzle and hotend each one is sent with. */
  filaments: z.array(z.object({ tray: Tray, extruder: z.number().int().min(0).max(7).nullable(), hotend: z.number().int().min(0).max(1000).nullish() })).max(MAX_FILAMENTS).optional(),
}) satisfies z.ZodType<SendInput, unknown>;

const PlateInput = z
  .object({
    printerCode: z.string().min(1, "Pick a printer."),
    processPreset: z.string().min(1).max(200),
    filamentPreset: z.string().min(1).max(200),
    spoolColourId: z.string().trim().max(40).nullish(),
    extruder: z.number().int().min(0).max(7).nullish(),
    nozzle: z
      .string()
      .regex(/^\d(\.\d{1,2})?$/, "A nozzle size like 0.4.")
      .nullish(),
    filament: z.string().refine(isFilamentId, "Pick a material."),
    colourName: z.string().min(1, "Pick a colour."),
    /** Every filament, slot 1 first (several only for a printer with several nozzles or toolheads). */
    filaments: z.array(Filament).min(1).max(MAX_FILAMENTS).optional(),
    bedType: z.enum(BED_TYPES).catch(DEFAULT_BED_TYPE),
    settings: PrintSettingsSchema,
    notes: z.string().trim().max(1000).default(""),
    parts: z
      .array(
        z.object({
          partId: z.uuid(),
          paint: z.object({ enforce: Triangles, block: Triangles, colour: ColourPaintInput.optional() }),
          matrices: z.array(z.array(z.number().finite()).length(16)).min(1, "Every part needs at least one copy.").max(MAX_OBJECTS),
          /** The last this many of `matrices` are extra copies (reprints). */
          extras: z.number().int().nonnegative().optional(),
        }),
      )
      .min(1, "Put at least one print on the plate.")
      .max(60, "That is more than one plate can hold."),
    /** Blank or missing: "Untitled" (on an edit, missing keeps the name it has). */
    name: z.string().max(200, "Keep the name shorter.").optional(),
    after: z.enum(["save", "slice", "send"]).optional(),
    send: Send.optional(),
  })
  .refine((p) => p.parts.reduce((n, part) => n + part.matrices.length, 0) <= MAX_OBJECTS, {
    message: `${MAX_OBJECTS} objects at most on one plate.`,
  })
  .refine((p) => p.after !== "send" || p.send, { message: "Say how to start the print: which spool, and the checks before it starts.", path: ["send"] }) satisfies z.ZodType<NewPlateInput, unknown>;

const NewPlates = z.object({ plates: z.array(PlateInput).min(1, "Make at least one plate.").max(12, "12 plates at most at once.") }) satisfies z.ZodType<NewPlatesInput, unknown>;
const NewStatus = z.object({
  status: z.enum(SETTABLE_PLATE_STATUSES),
  /** Why a plate failed, for the printer's last-print line. Only read when the status is "failed". */
  reason: z.string().trim().max(300, "Keep the reason shorter: 300 characters at most.").optional(),
}) satisfies z.ZodType<PlateStatusInput, unknown>;
const Rename = z.object({ name: z.string().max(200, "Keep the name shorter.") }) satisfies z.ZodType<PlateRename, unknown>;
/** Slicing a plate that is not sliced; with `send`, it goes to its printer once sliced. The body may be empty. */
const Slice = z.object({ send: Send.optional() }).nullish() satisfies z.ZodType<SliceInput | null | undefined, unknown>;
const Control = z.object({ action: z.enum(["pause", "resume", "stop"]) }) satisfies z.ZodType<ControlInput, unknown>;

const editable = (status: PlateStatus) => (EDITABLE_PLATE_STATUSES as readonly PlateStatus[]).includes(status);
const holds = (status: PlateStatus) => PLATE_COUNTS_AS[status] != null;

/** Jobs marked done because this plate printed go back in the queue. */
async function reopenJobs(tx: Tx, plateId: string) {
  const done = await tx
    .selectDistinct({ id: jobs.id })
    .from(plateObjects)
    .innerJoin(jobParts, eq(jobParts.id, plateObjects.partId))
    .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(and(eq(plateObjects.plateId, plateId), eq(plateObjects.extra, false), eq(jobs.state, "done")));
  if (done.length > 0)
    await tx
      .update(jobs)
      .set({ state: "active", stateChangedAt: new Date() })
      .where(inArray(jobs.id, done.map((j) => j.id)));
}

/**
 * Why a plate's page may not show its printer's camera, or null when it may: only while the plate,
 * sent from here, is printing (paused included) and the printer is not known to be running something
 * else. This is how a maker sees the camera of their own print without the printer pages.
 */
export function plateCameraRefusal(plate: Pick<PlateRow, "status" | "taskName">, subtask: string | null | undefined): string | null {
  if (plate.status !== "printing") return "This plate is not printing, so there is nothing to watch.";
  if (!plate.taskName) return "It was marked as printing by hand, so the printer may be printing something else.";
  if (subtask && subtask !== plate.taskName) return "The printer is printing something else now.";
  return null;
}

/** A plate this person may work on: any for an admin, only their own for a maker. */
async function need(c: Context): Promise<PlateRow> {
  const plate = await getPlate(normaliseCode(c.req.param("code") ?? ""));
  if (!plate) throw notFound();
  const who = await viewer(c);
  if (who.role !== "admin" && plate.createdBy !== who.id) throw notFound();
  return plate;
}

/**
 * A maker only puts their own prints on plates, and only ones in the queue: they cannot approve
 * or print anyone else's. Admins may use any part (claimCopies still checks it can be printed).
 */
async function ownPartsOnly(tx: Pick<Tx, "select"> | typeof db, who: User, partIds: readonly string[]) {
  if (who.role === "admin" || partIds.length === 0) return;
  const ids = [...new Set(partIds)];
  const rows = await tx
    .select({ id: jobParts.id, ownerId: jobs.ownerId, state: jobs.state })
    .from(jobParts)
    .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(inArray(jobParts.id, ids));
  const fine = rows.filter((r) => r.ownerId === who.id && (r.state === "active" || r.state === "done"));
  if (fine.length !== ids.length) throw new HttpError(404, "Some of those parts are not yours to print.");
}

const detail = async (id: string) => toPlateDetail((await getPlateById(id))!);

/** Lock a plate's row for the rest of the transaction, and read its status as it is now. */
async function lock(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string) {
  const [row] = await tx.select({ status: plates.status, revision: plates.revision }).from(plates).where(eq(plates.id, id)).for("update");
  if (!row) throw notFound();
  return row;
}

/** Statuses a sliced plate can be sent again from, without editing it first. */
const SEND_AGAIN = new Set<PlateStatus>(["failed", "printed", "printing", "sending"]);

/**
 * "Send to print" on a plate that is not ready (it failed, was printed, or
 * still says printing though the printer has moved on): make it ready again,
 * the way Make it ready again does, then send. The printer is checked first,
 * so a plate is not changed when it could not go anyway.
 */
async function readyToSendAgain(plate: PlateRow): Promise<PlateRow> {
  if (plate.status === "cancelled") throw new HttpError(409, "This plate was taken apart. Make a new one.");
  if (plate.status === "draft" || plate.status === "slicing") throw new HttpError(409, "It is not sliced yet.");
  if (!SEND_AGAIN.has(plate.status)) throw new HttpError(409, "Only a ready plate can be sent.");
  if (plate.demo) throw new HttpError(409, "This is a demo plate: it is never sent to a printer.");
  if (!plate.outputPath) throw new HttpError(409, "It has no sliced file yet. Slice it again first.");
  const link = getLink(plate.printerId);
  if (!link || link.state.connection !== "online") throw new HttpError(409, `The ${plate.printer.name} is not answering right now.`);
  if (!IDLE.has(link.state.gcodeState ?? "IDLE")) {
    const ours = plate.taskName && link.state.subtask === plate.taskName;
    throw new HttpError(409, ours ? `It is still printing on the ${plate.printer.name}. Stop it first.` : `The ${plate.printer.name} is busy with another print.`);
  }
  await inTransaction(async (tx) => {
    const locked = await lock(tx, plate.id);
    if (locked.status !== plate.status) throw new HttpError(409, "Someone else changed this plate a moment ago. Try again.");
    // Copies a failed plate let go of may have gone on another plate since.
    if (!holds(locked.status)) await claimCopies(tx, heldBy(plate), plate.id);
    await tx
      .update(plates)
      .set({ status: "ready", printError: null, taskName: null, sentAt: null, finishedAt: null, progress: null, sendOptions: null, sendError: null })
      .where(eq(plates.id, plate.id));
  });
  announce("plates", "jobs", "queue");
  return (await getPlateById(plate.id))!;
}

/** Take a plate apart: it is deleted, and its copies go back to waiting. Not while it prints, and not once printed. */
async function takeApart(plate: PlateRow) {
  if (["sending", "printing"].includes(plate.status)) throw new HttpError(409, "It is on the printer. Stop the print first.");
  if (plate.status === "printed") throw new HttpError(409, "It has been printed, so it stays as a record.");
  const files = await inTransaction(async (tx) => {
    const locked = await lock(tx, plate.id);
    if (locked.status === "sending" || locked.status === "printing") throw new HttpError(409, "It is on the printer. Stop the print first.");
    if (locked.status === "printed") throw new HttpError(409, "It has been printed, so it stays as a record.");
    // Objects and parts go with it; runs it had keep their history.
    const [row] = await tx.delete(plates).where(eq(plates.id, plate.id)).returning();
    return [row?.thumbPath, row?.printPicturePath, row?.printPictureSmallPath, row?.outputPath];
  });
  for (const path of files) if (path) removeStored(path);
}

/**
 * What a save leaves the plate as: not sliced ("save"), slicing (the
 * default), or slicing and then off to its printer ("send"). Every save
 * forgets an earlier failed send.
 */
const afterSave = (input: { after?: AfterSave; send?: SendInput }) => {
  const after = input.after ?? "slice";
  return { status: after === "save" ? ("draft" as const) : ("slicing" as const), sendOptions: after === "send" ? (input.send ?? null) : null, sendError: null };
};

export const plateRoutes = new Hono()
  .use(slicerOnly)

  /** Every plate for an admin (only their own with ?mine=1); a maker's own plates for a maker. */
  .get("/", async (c) => {
    const who = await viewer(c);
    const status = c.req.query("status");
    if (status && !(PLATE_STATUSES as readonly string[]).includes(status)) throw new HttpError(400, "No such plate status.");
    const mine = who.role !== "admin" || c.req.query("mine") === "1";
    return c.json(await listPlates({ status: status as PlateStatus | undefined, includeCancelled: c.req.query("include") === "cancelled", createdBy: mine ? who.id : undefined }));
  })

  /**
   * One or more plates at once (one per material and colour). Each is kept
   * unsliced, sliced in the background, or sliced and sent, as `after` says.
   */
  .post("/", async (c) => {
    const data = await body(c, NewPlates);
    const admin = await viewer(c);
    const resolved = await Promise.all(data.plates.map(resolvePlateInput));
    // A plate on a printer with several nozzles may hold several colours: it is one plate, never split here.
    for (const [i, plate] of data.plates.entries()) plate.parts = resolved[i]!.parts;
    const ids = await inTransaction(async (tx) => {
      await ownPartsOnly(tx, admin, data.plates.flatMap((p) => p.parts.map((part) => part.partId)));
      for (const plate of data.plates) plate.parts = await doneAsExtras(tx, plate.parts);
      await claimCopies(tx, wanted(data.plates));
      const names = await namesFor(tx, data.plates.map((p) => p.name));
      const made: string[] = [];
      for (const [i, input] of data.plates.entries()) {
        const { printer, colour, filaments } = resolved[i]!;
        const row = await insertPlate(tx, {
          ...afterSave(input),
          ...(input.after === "send" ? { sentBy: admin.id } : {}),
          name: names[i]!,
          printerId: printer.id,
          createdBy: admin.id,
          processPreset: input.processPreset,
          filamentPreset: input.filamentPreset,
          spoolColourId: input.spoolColourId || filaments?.[0]?.spoolColourId || null,
          extruder: input.extruder ?? filaments?.[0]?.extruder ?? null,
          nozzle: nozzleOf(printer, input.nozzle),
          material: input.filament,
          colourName: colour.name,
          colourHex: colour.hex,
          filaments,
          bedType: input.bedType,
          settings: input.settings,
          notes: input.notes,
        });
        await writeContents(tx, row.id, input.parts);
        made.push(row.id);
      }
      return made;
    });
    // Drafts stay as they are: runSlice only takes plates that are slicing.
    for (const id of ids) void runSlice(id);
    announce("plates", "jobs", "queue");
    return c.json(await Promise.all(ids.map(detail)), 201);
  })

  /** Lay objects out with the printer's slicer's arranger (Bambu Studio or OrcaSlicer). Nothing is saved. */
  .post("/arrange", async (c) => c.json(await arrangeOnBed(await body(c, ArrangeBody))))
  /** Turn objects with the printer's slicer's Auto orient. Nothing is saved. */
  .post("/orient", async (c) => c.json(await orientOnBed(await body(c, OrientBody))))

  .get("/:code", async (c) => c.json(toPlateDetail(await need(c))))

  /**
   * Change a plate: everything on it, its settings and its name. A plate that is
   * printing or printed may be changed too; it lets go of that print (which goes
   * on, and stays in the history) and becomes a plate to print again. It is sliced again, unless `after` is "save"
   * (it is kept unsliced) or "send" (sliced, then sent).
   */
  .put("/:code", async (c) => {
    const plate = await need(c);
    if (!editable(plate.status)) throw new HttpError(409, "It was taken apart, so it cannot be changed.");
    const me = await viewer(c);
    const input = await body(c, PlateInput);
    if (input.after === "send" && plate.demo) throw new HttpError(409, DEMO_NEVER_SENT);
    const { printer, colour, filaments, parts } = await resolvePlateInput(input);
    input.parts = parts;
    await inTransaction(async (tx) => {
      const locked = await lock(tx, plate.id);
      if (!editable(locked.status)) throw new HttpError(409, "It was taken apart a moment ago, so it cannot be changed.");
      await ownPartsOnly(tx, me, input.parts.map((part) => part.partId));
      // Printed: its jobs were marked done. They are not any more, as it will be printed again.
      if (locked.status === "printed") await reopenJobs(tx, plate.id);
      input.parts = await doneAsExtras(tx, input.parts);
      await claimCopies(tx, wanted([input]), plate.id);
      // No name keeps the one it has.
      const name = input.name === undefined ? plate.name : (await namesFor(tx, [input.name], plate.id))[0]!;
      await tx.delete(plateObjects).where(eq(plateObjects.plateId, plate.id));
      await tx.delete(plateParts).where(eq(plateParts.plateId, plate.id));
      await writeContents(tx, plate.id, input.parts);
      await tx
        .update(plates)
        .set({
          ...afterSave(input),
          ...(input.after === "send" ? { sentBy: me.id } : {}),
          name,
          printerId: printer.id,
          processPreset: input.processPreset,
          filamentPreset: input.filamentPreset,
          spoolColourId: input.spoolColourId || filaments?.[0]?.spoolColourId || null,
          extruder: input.extruder ?? filaments?.[0]?.extruder ?? null,
          nozzle: nozzleOf(printer, input.nozzle),
          material: input.filament,
          colourName: colour.name,
          colourHex: colour.hex,
          filaments,
          bedType: input.bedType,
          settings: input.settings,
          notes: input.notes,
          revision: locked.revision + 1,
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
        .where(eq(plates.id, plate.id));
    });
    // The old pictures and file show the plate as it was.
    for (const path of [plate.thumbPath, plate.printPicturePath, plate.printPictureSmallPath, plate.outputPath]) if (path) removeStored(path);
    void runSlice(plate.id);
    announce("plates", "jobs", "queue");
    return c.json(await detail(plate.id));
  })

  /** Rename a plate. A name another plate has gets " (1)", " (2)"…; blank is "Untitled". */
  .patch("/:code", async (c) => {
    const plate = await need(c);
    const { name } = await body(c, Rename);
    await inTransaction(async (tx) => {
      const [unique] = await namesFor(tx, [name], plate.id);
      await tx.update(plates).set({ name: unique! }).where(eq(plates.id, plate.id));
    });
    announce("plates");
    return c.json(await detail(plate.id));
  })

  /** An admin sets a plate's status directly; its copies follow. No printer starts or stops. */
  .patch("/:code/status", async (c) => {
    const plate = await need(c);
    const { status, reason } = await body(c, NewStatus);
    if (plate.status === "cancelled") throw new HttpError(409, "This plate was taken apart. Make a new one.");
    if (status === plate.status) return c.json(toPlateDetail(plate));
    {
      if (status === "ready" && !plate.outputPath && !plate.demo) throw new HttpError(409, "It has not been sliced yet, so it cannot be ready.");
      await inTransaction(async (tx) => {
        const locked = await lock(tx, plate.id);
        // Copies a failed plate let go of may have gone on another plate since.
        if (!holds(locked.status) && holds(status)) await claimCopies(tx, heldBy(plate), plate.id);
        await tx
          .update(plates)
          .set({
            status,
            // Set by hand: a "Send to print" still waiting for the slicer no longer applies.
            sendOptions: null,
            ...(status === "ready" ? { printError: null, taskName: null, sentAt: null, finishedAt: null, progress: null } : {}),
            // Printed by hand, perhaps: an old slicing error no longer says anything.
            ...(status === "printing" ? { sentAt: plate.sentAt ?? new Date(), finishedAt: null, error: null, errorDetail: null } : {}),
            ...(status === "printed" ? { finishedAt: new Date(), progress: null, error: null, errorDetail: null } : {}),
            ...(status === "failed"
              ? {
                  finishedAt: new Date(),
                  progress: null,
                  // A reason that is given replaces an older one.
                  ...(reason ? { printError: reason } : plate.outputPath && !plate.printError ? { printError: "Marked as failed by an admin." } : {}),
                }
              : {}),
          })
          .where(eq(plates.id, plate.id));
        // A print the printer reported as finished was marked done; it failed, so it is back in the queue.
        if (status === "failed" && (locked.status === "printed" || locked.status === "printing")) await reopenJobs(tx, plate.id);
      });
    }
    announce("plates", "jobs", "queue");
    return c.json(await detail(plate.id));
  })

  /** Take it apart: its copies are waiting again. */
  .delete("/:code", async (c) => {
    const plate = await need(c);
    // Old plates taken apart before plates were deleted are gone on the next start; one still here is deleted the same way.
    await takeApart(plate);
    announce("plates", "jobs", "queue");
    return c.json({ ok: true, deleted: true });
  })

  /** Where its slice is up to: waiting in the slicer, how far through, or done. Asked every second while it slices. */
  .get("/:code/slicing", async (c) => {
    c.header("cache-control", "no-store");
    return c.json(await slicingOf(await need(c)));
  })

  /** Slice a demo plate for real, to preview it. It stays a demo plate, so the printer still turns it away. */
  .post("/:code/slice-demo", async (c) => {
    if ((await viewer(c)).role !== "admin") throw notFound();
    const plate = await need(c);
    await sliceDemo(plate);
    return c.json(await detail(plate.id), 202);
  })

  /** A failed plate, again: slice it if slicing failed, or make it ready to print if the print did. */
  .post("/:code/retry", async (c) => {
    const plate = await need(c);
    if (plate.status !== "failed") throw new HttpError(409, "Only a failed plate can be tried again.");
    // A demo plate was never really sliced: it only pretends to be ready again.
    if (!plate.outputPath && !plate.demo) {
      await startSlicing(plate);
      return c.json(await detail(plate.id));
    }
    await inTransaction(async (tx) => {
      const locked = await lock(tx, plate.id);
      if (locked.status !== "failed") throw new HttpError(409, "Someone else already tried it again.");
      await claimCopies(tx, heldBy(plate), plate.id);
      await tx
        .update(plates)
        .set({ status: "ready", printError: null, taskName: null, sentAt: null, finishedAt: null, progress: null })
        .where(eq(plates.id, plate.id));
    });
    announce("plates", "jobs", "queue");
    return c.json(await detail(plate.id));
  })

  /**
   * Slice a plate that is not sliced yet (a draft), or whose slicing failed.
   * With `send`, it goes to its printer as soon as it is sliced.
   */
  .post("/:code/slice", async (c) => {
    const plate = await need(c);
    const input = await body(c, Slice);
    if (input?.send) await db.update(plates).set({ sentBy: (await viewer(c)).id }).where(eq(plates.id, plate.id));
    await startSlicing(plate, input?.send ?? null);
    return c.json(await detail(plate.id), 202);
  })

  /**
   * A printed plate, again: a new plate just like it, its copies extra ones.
   * Parts that may no longer be printed are left out (and listed). With
   * none left out it reuses the slice and is ready; otherwise it is sliced again.
   */
  .post("/:code/again", async (c) => {
    const plate = await need(c);
    const admin = await viewer(c);
    await ownPartsOnly(db, admin, plate.items.map((i) => i.partId));
    const made = await printAgain(plate, admin.id);
    return c.json({ plate: await detail(made.id), left: made.left, resliced: made.resliced } satisfies PrintAgainResult, 201);
  })

  /**
   * Upload a ready plate's file to its printer and start it. The plate is
   * "sending" until the printer reports it running; the tracker takes over.
   */
  .post("/:code/send", async (c) => {
    let plate = await need(c);
    const options = await body(c, Send);
    await db.update(plates).set({ sentBy: (await viewer(c)).id }).where(eq(plates.id, plate.id));
    // Sendable from any status that has a sliced file: it is made ready again first.
    if (plate.status !== "ready") plate = await readyToSendAgain(plate);
    // A plate sliced for another nozzle comes back as "slicing" and goes on its own once sliced.
    const warning = await sendWarning(plate, options).catch(() => null);
    await sendPlate(plate, options);
    return c.json({ ...(await detail(plate.id)), warning } satisfies SendResult);
  })

  /** Pause, resume or stop the plate that is on the printer now. */
  .post("/:code/control", async (c) => {
    const plate = await need(c);
    const { action } = await body(c, Control);
    if (!["sending", "printing"].includes(plate.status)) throw new HttpError(409, "This plate is not printing.");
    const link = getLink(plate.printerId);
    if (!link || link.state.connection !== "online") throw new HttpError(409, "The printer is not answering right now.");
    if (link.state.subtask !== plate.taskName) throw new HttpError(409, "The printer is running something else. Use its own screen.");
    try {
      if (link.kind === "bambu") await sendCommand(link, action);
      else await link.control(action);
    } catch (error) {
      throw new HttpError(502, (error as Error).message);
    }
    // Some printers say little after a command: ask for the whole picture once it has settled.
    setTimeout(() => link.sync(), 3000);
    if (action === "stop") {
      // The printer reports FAILED after a stop; say so now, so the page agrees at once.
      await db.update(plates).set({ status: "failed", printError: "Stopped from here.", finishedAt: new Date(), progress: null }).where(eq(plates.id, plate.id));
      announce("plates", "jobs", "queue");
    }
    return c.json(await detail(plate.id));
  })

  /** The printer's camera, live, while this plate is printing on it. Same stream (and ?check) as the printer page's. */
  .get("/:code/camera", async (c) => {
    const plate = await need(c);
    const refusal = plateCameraRefusal(plate, getLink(plate.printerId)?.state.subtask);
    if (refusal) throw new HttpError(409, refusal);
    return cameraFeed(c, plate.printer);
  })

  /** The sliced plate, to download. */
  .get("/:code/file", async (c) => {
    const plate = await need(c);
    if (!plate.outputPath) throw notFound();
    return sendFile(dataPath(plate.outputPath), {
      "content-type": "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
      "content-disposition": `attachment; filename="${plate.code}-${plate.printer.name}.gcode.3mf"`,
      "cache-control": "private, no-store",
    });
  })

  .get("/:code/picture", async (c) => {
    const plate = await need(c);
    if (!plate.thumbPath) throw notFound();
    return sendFile(dataPath(plate.thumbPath), { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable" });
  })

  /** The objects alone, 512 px, on a clear background: what a printer's card shows. */
  .get("/:code/printer-picture", async (c) => {
    const plate = await need(c);
    if (!plate.printPicturePath) throw notFound();
    return sendFile(dataPath(plate.printPicturePath), { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable" });
  })

  .put("/:code/picture", async (c) => {
    const plate = await need(c);
    const path = savePicture(`plate-${plate.code}`, new Uint8Array(await c.req.arrayBuffer()));
    await db.update(plates).set({ thumbPath: path }).where(eq(plates.id, plate.id));
    if (plate.thumbPath) removeStored(plate.thumbPath);
    announce("plates");
    return c.json({ ok: true });
  })

  /** The pictures the printer shows on its screen: multipart "large" (512 px) and "small" (128 px) PNGs. */
  .put("/:code/printer-picture", async (c) => {
    const plate = await need(c);
    if (Number(c.req.header("content-length") ?? 0) > 5 * 1024 * 1024) throw new HttpError(413, "Those pictures are too big.");
    const form = await c.req.formData().catch(() => null);
    const read = async (field: keyof typeof PRINTER_PICTURE) => {
      const file = form?.get(field);
      if (!(file instanceof Blob)) throw new HttpError(400, "Send both printer pictures, large and small.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const problem = printerPictureProblem(bytes, PRINTER_PICTURE[field]);
      if (problem) throw new HttpError(pngSize(bytes) ? 422 : 415, problem);
      return bytes;
    };
    const large = await read("large");
    const small = await read("small");
    const saved = [savePicture(`printer-${plate.code}`, large), savePicture(`printer-${plate.code}-small`, small)] as const;
    try {
      await db.update(plates).set({ printPicturePath: saved[0], printPictureSmallPath: saved[1] }).where(eq(plates.id, plate.id));
    } catch (error) {
      saved.forEach(removeStored);
      throw error;
    }
    if (plate.printPicturePath) removeStored(plate.printPicturePath);
    if (plate.printPictureSmallPath) removeStored(plate.printPictureSmallPath);
    return c.json({ ok: true });
  });
