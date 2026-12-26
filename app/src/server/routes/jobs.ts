import fs from "node:fs";

import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { jobParts, jobs, plateObjects, plateParts, plates } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError, body, notFound, signedIn, viewer } from "@server/http";
import { withCode } from "@server/ids";
import { warmPieces } from "@server/part-pieces";
import { findJob, listJobs, toJobView, viewJobByCode, weighPart } from "@server/jobs";
import { inTransaction } from "@server/plates";
import { MODEL_PATH_RE, STEP_PATH_RE, dataPath, removeStored } from "@server/storage";
import type { AddPartsInput, JobQuery, JobUpdate, NewJobInput, PartRejection, PartUpdate } from "@shared/api";
import { choosableColour, choosableFilament, colourOf } from "@shared/filaments";
import { canSlice } from "@shared/roles";
import { HOLDING_PLATE_STATUSES, JOB_FILTERS, PLATE_COUNTS_AS } from "@shared/progress";
import { SETTABLE_JOB_STATES, WITHDRAWABLE_JOB_STATES, type JobState } from "@shared/status";

const Size = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative(), z: z.number().nonnegative() });

const Quantity = z.number("How many do you need?").int("Whole numbers only.").min(1, "At least one.").max(50, "50 at most. Need more? Ask an admin.");

const NewPart = z.object({
  upload: z.object({
    id: z.uuid(),
    path: z.string().regex(MODEL_PATH_RE, "That file is not one of ours. Add it again."),
    name: z.string().min(1).max(200),
    bytes: z.number().int().positive(),
    format: z.enum(["stl", "3mf"]),
    /** The STEP file the model was made from, when it was. */
    source: z.string().regex(STEP_PATH_RE, "That file is not one of ours. Add it again.").nullish(),
  }),
  quantity: Quantity,
  material: z.string().refine((id) => choosableFilament(id) !== null, "Pick a material the printers have."),
  colourName: z.string().min(1, "Pick a colour."),
  size: Size.nullable().optional(),
  grams: z.number().nonnegative().nullable().optional(),
});

const NewJob = z.object({
  title: z.string().trim().min(1, "Give it a name.").max(120, "Keep the name under 120 letters."),
  note: z.string().trim().max(2000, "Keep the note under 2000 letters.").default(""),
  parts: z.array(NewPart).min(1, "Add at least one file.").max(20, "20 files at most in one print."),
  direct: z.boolean().optional(),
}) satisfies z.ZodType<NewJobInput, unknown>;

const AddParts = z.object({
  parts: z.array(NewPart).min(1, "Add at least one file.").max(20, "20 files at most at once."),
}) satisfies z.ZodType<AddPartsInput, unknown>;

/** Every part's colour and file, checked; the first problem per field, in words. */
function checkParts(list: z.infer<typeof NewPart>[]) {
  const fields: Record<string, string> = {};
  const parts = list.map((part, i) => {
    const colour = choosableColour(part.material, part.colourName);
    if (!colour) fields[`parts.${i}.colourName`] = "Pick a colour.";
    if (!part.upload.path.includes(part.upload.id) || !fs.existsSync(dataPath(part.upload.path))) fields[`parts.${i}.upload`] = "This file has gone missing. Add it again.";
    else if (part.upload.source && (!part.upload.source.includes(part.upload.id) || !fs.existsSync(dataPath(part.upload.source)))) fields[`parts.${i}.upload`] = "This file has gone missing. Add it again.";
    return { part, colour: colour! };
  });
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0]!, fields);
  return parts;
}

/** The rows for checked parts of a job, numbered on from `after`. */
const partRows = (jobId: string, parts: ReturnType<typeof checkParts>, after = 0) =>
  parts.map(({ part, colour }, i) => ({
    jobId,
    n: after + i + 1,
    modelPath: part.upload.path,
    modelName: part.upload.name,
    modelBytes: part.upload.bytes,
    modelFormat: part.upload.format,
    sourcePath: part.upload.source ?? null,
    size: part.size ?? null,
    grams: part.grams ?? null,
    weighState: part.grams != null ? ("done" as const) : ("pending" as const),
    quantity: part.quantity,
    material: part.material,
    colourName: colour.name,
    colourHex: colour.hex,
  }));

/** Remarks are only for rejecting, and even then saying why is up to the admin. */
const Update = z.object({
  state: z.enum(SETTABLE_JOB_STATES),
  remarks: z.string().trim().max(2000, "Keep the note under 2000 letters.").optional(),
}) satisfies z.ZodType<JobUpdate, unknown>;

/** Saying why is up to the admin: no body, {} and an empty reason all reject with none. */
const Rejection = z.preprocess(
  (v) => v ?? {},
  z.object({ reason: z.string().trim().max(500, "Keep it under 500 letters.").optional() }),
) satisfies z.ZodType<PartRejection, unknown>;

/** Jobs whose files can no longer change, as they are finished with, and what to call them in a message. */
const SETTLED: Partial<Record<JobState, string>> = { done: "done", withdrawn: "cancelled" };

/** Refuse a change to the files of a job that is finished with. */
function refuseIfSettled(job: { code: string; state: JobState }) {
  const word = SETTLED[job.state];
  if (word) throw new HttpError(409, `${job.code} is ${word}, so its files cannot change now.`);
}

const PartChange = z
  .object({ quantity: Quantity.optional(), material: z.string().refine((id) => choosableFilament(id) !== null, "Pick a material the printers have.").optional(), colourName: z.string().min(1).optional() })
  .refine((p) => p.quantity !== undefined || p.material !== undefined || p.colourName !== undefined, "Nothing to change.") satisfies z.ZodType<PartUpdate, unknown>;

const PrintedByHand = z.object({
  count: z.number("How many copies?").int("Whole numbers only.").min(0, "It cannot be less than none."),
});

const Query = z.object({
  scope: z.enum(["mine", "all"]).optional(),
  status: z.enum(JOB_FILTERS).optional(),
  q: z.string().max(200).optional(),
  owner: z.string().max(20).optional(),
  material: z.string().max(20).optional(),
  colour: z.string().max(40).optional(),
  sort: z.enum(["newest", "oldest", "title", "owner", "status"]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
}) satisfies z.ZodType<JobQuery, unknown>;

export const jobRoutes = new Hono()
  .use(signedIn)

  .get("/", async (c) => {
    const parsed = Query.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "That search did not look right.");
    return c.json(await listJobs(parsed.data, await viewer(c)));
  })

  .post("/", async (c) => {
    const data = await body(c, NewJob);
    const owner = await viewer(c);
    const parts = checkParts(data.parts);
    // From the Slicer, a maker's or admin's print is approved as it is made; everyone else's waits for review.
    const state = data.direct && canSlice(owner.role) ? ("active" as const) : ("review" as const);

    const job = await db.transaction((tx) =>
      withCode("job", (code) =>
        tx.transaction(async (sp) => {
          const [row] = await sp
            .insert(jobs)
            .values({ code, ownerId: owner.id, title: data.title, note: data.note, demo: owner.demo, state, stateChangedAt: state === "active" ? new Date() : null })
            .returning();
          const inserted = await sp
            .insert(jobParts)
            .values(partRows(row!.id, parts))
            .returning({ id: jobParts.id, weighState: jobParts.weighState });
          return { row: row!, inserted };
        }),
      ),
    );
    for (const p of job.inserted) {
      if (p.weighState === "pending") void weighPart(p.id);
      void warmPieces(p.id);
    }
    announce("jobs", "queue");
    return c.json(await viewJobByCode(job.row.code, owner), 201);
  })

  /**
   * More files for a print that is in the queue, from the Slicer: a maker adds to their own, an admin to any.
   * Members cannot: their prints go through review.
   */
  .post("/:code/parts", async (c) => {
    const who = await viewer(c);
    if (!canSlice(who.role)) throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    if (!loaded || (who.role !== "admin" && loaded.job.ownerId !== who.id)) throw notFound();
    if (loaded.job.state !== "active") throw new HttpError(409, `${loaded.job.code} is not in the queue, so files cannot be added to it.`);
    const data = await body(c, AddParts);
    const parts = checkParts(data.parts);
    const inserted = await db.transaction(async (tx) => {
      // Locked so two adds at once do not take the same numbers.
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, loaded.job.id)).for("update");
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${jobParts.n}), 0)`.mapWith(Number) }).from(jobParts).where(eq(jobParts.jobId, loaded.job.id));
      const rows = await tx
        .insert(jobParts)
        .values(partRows(loaded.job.id, parts, last?.n ?? 0))
        .returning({ id: jobParts.id, weighState: jobParts.weighState });
      await tx.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, loaded.job.id));
      return rows;
    });
    for (const p of inserted) {
      if (p.weighState === "pending") void weighPart(p.id);
      void warmPieces(p.id);
    }
    announce("jobs", "queue");
    return c.json(await viewJobByCode(loaded.job.code, who), 201);
  })

  .get("/:code", async (c) => {
    const view = await viewJobByCode(c.req.param("code"), await viewer(c));
    if (!view) throw notFound();
    return c.json(view);
  })

  /**
   * Change what a job is. Admins: approve it (into the queue), put it back in
   * review or in the queue, reject it (with words for the owner, if they
   * like), mark it done, or cancel it ("withdrawn"). Owners: cancel their own
   * while none of it is on a plate or printed.
   */
  .patch("/:code", async (c) => {
    const who = await viewer(c);
    const loaded = await findJob(c.req.param("code"), who);
    if (!loaded) throw notFound();
    const { state, remarks } = await body(c, Update);
    const view = toJobView(loaded, new Map());
    const onPlates = view.counts.planned + view.counts.printing;

    if (who.role !== "admin") {
      if (state !== "withdrawn") throw notFound();
      if (!(WITHDRAWABLE_JOB_STATES as readonly JobState[]).includes(loaded.job.state)) throw new HttpError(409, "It is already out of the queue, so there is nothing to cancel.");
      if (onPlates + view.counts.printed > 0) throw new HttpError(409, "Some of it is already on a plate, so ask an admin to cancel it.");
    } else if (state === "rejected" && loaded.job.state === "rejected") {
      throw new HttpError(409, "It is already rejected.");
    } else if ((state === "rejected" || state === "withdrawn" || state === "review") && onPlates > 0) {
      // Plates only hold copies of approved jobs.
      throw new HttpError(409, `${onPlates === 1 ? "A copy is" : `${onPlates} copies are`} on a plate. Take ${onPlates === 1 ? "it" : "them"} off first.`);
    } else if ((state === "review" || state === "active") && loaded.parts.every((p) => p.rejectedAt)) {
      throw new HttpError(409, "Every file in it was rejected, so there is nothing to print. Put one back first.");
    }

    await db
      .update(jobs)
      // Remarks say why it was rejected, so they go when it is anything else.
      .set({ state, remarks: state === "rejected" ? remarks || null : null, stateChangedAt: new Date() })
      .where(eq(jobs.id, loaded.job.id));
    announce("jobs", "queue");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /**
   * An admin rejects one file: it will not be printed, and its owner sees why
   * if the admin said. The rest of the job carries on. Rejecting the last
   * file still in play rejects the whole job. Not while any of its copies are
   * on a plate.
   */
  .put("/:code/parts/:n/rejection", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const part = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !part) throw notFound();
    const { reason } = await body(c, Rejection);
    refuseIfSettled(loaded.job);
    const held = part.objects.filter((o) => PLATE_COUNTS_AS[o.plateStatus]).length;
    if (held > 0) throw new HttpError(409, `${held === 1 ? "A copy of it is" : `${held} copies of it are`} on a plate. Take ${held === 1 ? "it" : "them"} off first.`);

    const everyFile = loaded.parts.every((p) => p.id === part.id || p.rejectedAt);
    await db.transaction(async (tx) => {
      await tx
        .update(jobParts)
        .set({ rejectedAt: part.rejectedAt ?? new Date(), rejectReason: reason || null })
        .where(eq(jobParts.id, part.id));
      if (everyFile && loaded.job.state !== "rejected") {
        await tx.update(jobs).set({ state: "rejected", remarks: null, stateChangedAt: new Date() }).where(eq(jobs.id, loaded.job.id));
      }
    });
    announce("jobs", "queue", "plates");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /**
   * An admin takes a rejection back. A rejected job goes back to review, its
   * remarks cleared: this file can be printed again.
   */
  .delete("/:code/parts/:n/rejection", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const part = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !part) throw notFound();
    refuseIfSettled(loaded.job);
    if (part.rejectedAt) {
      await db.transaction(async (tx) => {
        await tx.update(jobParts).set({ rejectedAt: null, rejectReason: null }).where(eq(jobParts.id, part.id));
        if (loaded.job.state === "rejected") await tx.update(jobs).set({ state: "review", remarks: null, stateChangedAt: new Date() }).where(eq(jobs.id, loaded.job.id));
      });
      announce("jobs", "queue", "plates");
    }
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /** An admin changes one part: how many, what material, what colour. */
  .patch("/:code/parts/:n", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const part = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !part) throw notFound();
    const change = await body(c, PartChange);

    const view = toJobView(loaded, new Map()).parts.find((p) => p.n === n)!;
    const held = view.counts.printed + view.counts.printing + view.counts.planned;
    if (change.quantity !== undefined && change.quantity < held) {
      throw new HttpError(409, `${held} ${held === 1 ? "copy is" : "copies are"} already on plates, so it cannot be fewer than that.`, { quantity: `At least ${held}.` });
    }
    const material = change.material ?? part.material;
    // A new material or colour must be one on offer now; a part kept as it was may be in an older one.
    const colour = change.material !== undefined || change.colourName !== undefined ? choosableColour(material, change.colourName ?? part.colourName) : colourOf(material, part.colourName);
    if (!colour) throw new HttpError(400, `Pick a colour that ${material} comes in.`, { colourName: "Pick a colour." });
    const recolour = colour.hex !== part.colourHex;
    const reweigh = material !== part.material;

    await db
      .update(jobParts)
      .set({
        quantity: change.quantity ?? part.quantity,
        material,
        colourName: colour.name,
        colourHex: colour.hex,
        // The picture is drawn in the part's colour: draw it again.
        ...(recolour ? { thumbPath: null } : {}),
        ...(reweigh ? { weighState: "pending" as const } : {}),
      })
      .where(eq(jobParts.id, part.id));
    if (recolour && part.thumbPath) removeStored(part.thumbPath);
    if (reweigh) void weighPart(part.id);
    announce("jobs", "queue", "plates");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })

  /**
   * An admin records copies printed outside the portal. Sets the number (not
   * adds). Those copies count as printed, so the job finishes when all of its
   * copies are; lowering the number puts it back. At most the copies that are
   * not on a plate yet.
   */
  .put("/:code/parts/:n/printed-by-hand", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    const n = Number(c.req.param("n"));
    const found = loaded?.parts.find((p) => p.n === n);
    if (!loaded || !found) throw notFound();
    const { count } = await body(c, PrintedByHand);

    await db.transaction(async (tx) => {
      // Locked like claimCopies does, so a plate cannot take the same copies meanwhile.
      const [part] = await tx.select().from(jobParts).where(eq(jobParts.id, found.id)).for("update");
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, loaded.job.id)).for("share");
      if (!part || !job) throw notFound();
      if (part.rejectedAt) throw new HttpError(409, "This file was rejected, so its copies don't count.");
      if (job.state === "review") throw new HttpError(409, `${job.code} has not been approved yet, so no copies can be marked as printed.`);
      if (job.state !== "active") throw new HttpError(409, `${job.code} is ${job.state === "done" ? "done" : job.state === "withdrawn" ? "cancelled" : "rejected"}, so no copies can be marked as printed.`);
      const [held] = await tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(plateObjects)
        .innerJoin(plates, eq(plates.id, plateObjects.plateId))
        .where(and(eq(plateObjects.partId, part.id), eq(plateObjects.extra, false), sql`${plates.status} in (${sql.join(HOLDING_PLATE_STATUSES.map((st) => sql`${st}`), sql`, `)})`));
      const free = Math.max(0, part.quantity - (held?.n ?? 0));
      if (count > free) {
        throw new HttpError(409, `Only ${free} ${free === 1 ? "copy is" : "copies are"} not on a plate yet, so at most ${free} can be marked as printed by hand.`, { count: `At most ${free}.` });
      }
      await tx.update(jobParts).set({ printedByHand: count }).where(eq(jobParts.id, part.id));
      // Done is worked out from the counts, so there is nothing more to store.
      await tx.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, job.id));
    });
    announce("jobs", "queue", "plates");
    return c.json(await viewJobByCode(loaded.job.code, who));
  })
  /**
   * An admin deletes a whole job for good: its files, and its copies on any plate. A plate left empty goes too;
   * one that holds other jobs' copies is changed (not yet printed ones go back to a draft). Not while a copy is on the printer.
   */
  .delete("/:code", async (c) => {
    const who = await viewer(c);
    if (who.role !== "admin") throw notFound();
    const loaded = await findJob(c.req.param("code"), who);
    if (!loaded) throw notFound();
    const { job } = loaded;
    const gone: string[] = [];
    const modelFiles = new Set<string>();
    await inTransaction(async (tx) => {
      // Locked, so a plate cannot take or send these copies meanwhile.
      const parts = await tx.select().from(jobParts).where(eq(jobParts.jobId, job.id)).for("update");
      const ids = parts.map((p) => p.id);
      if (ids.length) {
        const onPlates = await tx
          .selectDistinct({ id: plates.id, name: plates.name, status: plates.status })
          .from(plateObjects)
          .innerJoin(plates, eq(plates.id, plateObjects.plateId))
          .where(inArray(plateObjects.partId, ids));
        const busy = onPlates.find((p) => p.status === "sending" || p.status === "printing");
        if (busy) throw new HttpError(409, `${job.code} is printing on ${busy.name}. Stop it first.`);
        const touched = new Set<string>(onPlates.map((p) => p.id));
        for (const p of await tx.selectDistinct({ id: plateParts.plateId }).from(plateParts).where(inArray(plateParts.partId, ids))) touched.add(p.id);
        await tx.delete(plateObjects).where(inArray(plateObjects.partId, ids));
        await tx.delete(plateParts).where(inArray(plateParts.partId, ids));
        for (const plateId of touched) {
          const [plate] = await tx.select().from(plates).where(eq(plates.id, plateId)).for("update");
          if (!plate) continue;
          const [left] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(plateObjects).where(eq(plateObjects.plateId, plateId));
          const files = [plate.thumbPath, plate.printPicturePath, plate.printPictureSmallPath, plate.outputPath].filter((f): f is string => !!f);
          if (!left?.n) {
            await tx.delete(plates).where(eq(plates.id, plateId));
            gone.push(...files);
          } else if (plate.status === "draft" || plate.status === "slicing" || plate.status === "ready") {
            // What it was sliced from has changed: back to a draft with nothing left of the old slice, as editing it does.
            await tx
              .update(plates)
              .set({
                status: "draft",
                revision: plate.revision + 1,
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
                sendOptions: null,
                sendError: null,
              })
              .where(eq(plates.id, plateId));
            gone.push(...files);
          }
        }
        // Pieces and wholes point at each other: let go of that first so neither blocks the delete.
        await tx.update(jobParts).set({ splitFrom: null }).where(inArray(jobParts.id, ids));
        for (const p of parts) for (const f of [p.modelPath, p.sourcePath, p.thumbPath]) if (f) modelFiles.add(f);
      }
      await tx.delete(jobs).where(eq(jobs.id, job.id));
    });
    // Files go after the commit; a file another part still uses stays.
    const keep = new Set<string>();
    for (const r of await db.select({ a: jobParts.modelPath, b: jobParts.sourcePath, t: jobParts.thumbPath }).from(jobParts)) for (const f of [r.a, r.b, r.t]) if (f) keep.add(f);
    for (const f of [...gone, ...[...modelFiles].filter((f) => !keep.has(f))]) removeStored(f);
    announce("jobs", "plates", "queue");
    return c.json({ ok: true });
  });
