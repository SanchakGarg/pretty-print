import fs from "node:fs";

import { asc, eq, inArray } from "drizzle-orm";

import { jobParts, jobs, plates } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError } from "@server/http";
import { partCode } from "@server/ids";
import { inTransaction, insertPlate, namesFor, refusal, runSlice, waitingCopies, writeContents, type PlateRow } from "@server/plates";
import { dataPath, removeStored, savePicture } from "@server/storage";
import type { LeftOut, NewPlateInput, PartPaint } from "@shared/api";
import type { JobState } from "@shared/status";

/*
 * "Print again": a new plate just like a printed one, on the same printer
 * with the same settings, every copy where it sat. Its copies are the job's
 * own while it still has some waiting (a print of 50 whose first plate held
 * 25: the next 25 count towards it); past that they are extra ones, and the
 * usual rules for extra copies apply: only parts of prints in the queue or
 * done, and never a rejected file. Anything else is left out. With nothing left out the
 * slice is reused and the plate is ready at once; otherwise it is sliced again.
 */

/** One part of the printed plate, as it stands now. */
export type AgainPart = {
  partId: string;
  /** "J-XXXXX-1" */
  code: string;
  jobCode: string;
  title: string;
  state: JobState;
  rejected: boolean;
  /** Split into pieces since: it is not a part of its print any more. */
  retired?: boolean;
  paint: PartPaint;
  /** Where each of its copies sat. */
  matrices: number[][];
  /** How many of the job's own copies are still waiting: these count towards the print first. */
  free?: number;
};

/** Why a part was left out, in a few words. Only parts the extras rules turn away get here. */
function leftWhy(part: Pick<AgainPart, "state" | "rejected" | "retired">): string {
  if (part.retired) return "it was split into pieces";
  switch (part.state) {
    case "review":
      return "its print is in review";
    case "sent_back":
    case "rejected":
      return "its print was rejected";
    case "withdrawn":
      return "its print was cancelled";
    default:
      return part.rejected ? "the file was rejected" : "it cannot go on a plate";
  }
}

/**
 * Which parts come along, each copy an extra one, and which are left out
 * and why. The same rules as extra copies anywhere (refusal in plates.ts).
 * A part with no copies on the plate is skipped.
 */
export function againPlan(parts: readonly AgainPart[]): { kept: NewPlateInput["parts"]; left: LeftOut[] } {
  const kept: NewPlateInput["parts"] = [];
  const left: LeftOut[] = [];
  for (const part of parts) {
    if (part.matrices.length === 0) continue;
    const free = part.free ?? 0;
    const copies = part.state === "active" && !part.rejected ? Math.min(free, part.matrices.length) : 0;
    const extras = part.matrices.length - copies;
    const refused = refusal({ code: part.code, jobCode: part.jobCode, state: part.state, rejected: part.rejected, retired: part.retired, free }, { copies, extras });
    if (refused) left.push({ partCode: part.code, jobCode: part.jobCode, title: part.title, why: leftWhy(part) });
    else kept.push({ partId: part.partId, paint: part.paint, matrices: part.matrices, extras });
  }
  return { kept, left };
}

/** The 409 when nothing on the plate may be printed again. */
export function nothingLeft(left: readonly LeftOut[]): string {
  if (left.length === 0) return "There is nothing on this plate to print again.";
  if (left.length === 1) return `${left[0]!.partCode} cannot be printed again: ${left[0]!.why}.`;
  return `None of it can be printed again: ${left.map((l) => `${l.partCode} (${l.why})`).join(", ")}.`;
}

/**
 * Copied slices go in a folder this server makes. The slicer writes its own
 * under plates/, which may belong to another user on a shared volume.
 */
const COPIES_DIR = "reprints";

type Slice = { outputPath: string; thumbPath: string | null; printPicturePath: string | null; printPictureSmallPath: string | null };

/**
 * Copy a plate's sliced file and its pictures for the plate `code`, noting
 * each new file in `copied`. Null if the file could not be copied (gone,
 * or no room): then the new plate is sliced instead. A picture that will
 * not copy is left out; the browser draws a new one.
 */
function copySlice(plate: PlateRow, code: string, copied: string[]): Slice | null {
  if (!plate.outputPath) return null;
  const outputPath = `${COPIES_DIR}/${code}-r1.3mf`;
  try {
    fs.mkdirSync(dataPath(COPIES_DIR), { recursive: true });
    fs.copyFileSync(dataPath(plate.outputPath), dataPath(outputPath), fs.constants.COPYFILE_EXCL);
    copied.push(outputPath);
  } catch (error) {
    console.warn(`[plates] could not copy the slice of ${plate.code}, slicing its copy again:`, (error as Error).message);
    return null;
  }
  const picture = (from: string | null, name: string) => {
    if (!from) return null;
    try {
      const path = savePicture(name, fs.readFileSync(dataPath(from)));
      copied.push(path);
      return path;
    } catch (error) {
      console.warn(`[plates] could not copy a picture of ${plate.code}:`, (error as Error).message);
      return null;
    }
  };
  const large = picture(plate.printPicturePath, `printer-${code}`);
  const small = picture(plate.printPictureSmallPath, `printer-${code}-small`);
  // The printer needs both or neither.
  const pair = Boolean(large && small);
  if (!pair) for (const path of [large, small]) if (path) removeStored(path);
  return { outputPath, thumbPath: picture(plate.thumbPath, `plate-${code}`), printPicturePath: pair ? large : null, printPictureSmallPath: pair ? small : null };
}

/**
 * Make the new plate from a printed one. Answers its id, what was left out,
 * and whether it is being sliced again. 409 when it is not printed, or when
 * nothing on it may be printed again.
 */
export async function printAgain(plate: PlateRow, adminId: string): Promise<{ id: string; left: LeftOut[]; resliced: boolean }> {
  if (plate.status !== "printed") throw new HttpError(409, "Only a printed plate can be printed again.");
  const ids = [...new Set(plate.items.map((i) => i.part.id))].sort();
  if (ids.length === 0) throw new HttpError(409, nothingLeft([]));
  const copied: string[] = [];
  try {
    const made = await inTransaction(async (tx) => {
      // Each part's row, held: its print cannot be rejected or cancelled while this plate is made.
      const rows = await tx
        .select({ id: jobParts.id, rejectedAt: jobParts.rejectedAt, retiredAt: jobParts.retiredAt, state: jobs.state })
        .from(jobParts)
        .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
        .where(inArray(jobParts.id, ids))
        .orderBy(asc(jobParts.id))
        .for("update", { of: jobParts });
      const now = new Map(rows.map((r) => [r.id, r]));
      const waiting = await waitingCopies(tx, ids);
      const { kept, left } = againPlan(
        plate.items.map(({ part, job, paint }) => ({
          partId: part.id,
          code: partCode(job.code, part.n),
          jobCode: job.code,
          title: job.title,
          state: now.get(part.id)?.state ?? "withdrawn",
          rejected: Boolean(now.get(part.id)?.rejectedAt),
          retired: Boolean(now.get(part.id)?.retiredAt),
          paint,
          matrices: plate.objects.filter((o) => o.partId === part.id).map((o) => o.matrix),
          free: waiting.get(part.id) ?? 0,
        })),
      );
      if (kept.length === 0) throw new HttpError(409, nothingLeft(left));

      const [name] = await namesFor(tx, [plate.name]);
      const row = await insertPlate(tx, {
        status: "slicing",
        name: name!,
        printerId: plate.printerId,
        createdBy: adminId,
        processPreset: plate.processPreset,
        filamentPreset: plate.filamentPreset,
        spoolColourId: plate.spoolColourId,
        extruder: plate.extruder,
        nozzle: plate.nozzle,
        material: plate.material,
        colourName: plate.colourName,
        colourHex: plate.colourHex,
        // Every colour comes along; the part paint goes with the parts (writeContents).
        filaments: plate.filaments,
        bedType: plate.bedType,
        settings: plate.settings,
        notes: plate.notes,
      });
      await writeContents(tx, row.id, kept);

      // Everything came along: the same plate, so the same slice.
      const slice = left.length === 0 ? copySlice(plate, row.code, copied) : null;
      if (slice) {
        await tx
          .update(plates)
          .set({
            status: "ready",
            ...slice,
            outputBytes: plate.outputBytes,
            grams: plate.grams,
            seconds: plate.seconds,
            plateCount: plate.plateCount,
            supportUsed: plate.supportUsed,
            warnings: plate.warnings,
            slicedAt: plate.slicedAt ?? new Date(),
          })
          .where(eq(plates.id, row.id));
      }
      return { id: row.id, left, resliced: !slice };
    });
    if (made.resliced) void runSlice(made.id);
    announce("plates", "jobs", "queue");
    return made;
  } catch (error) {
    copied.forEach(removeStored);
    throw error;
  }
}
