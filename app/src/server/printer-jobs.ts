import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";

import { db } from "@server/db";
import { plateObjects, plates, printRuns, type Plate } from "@server/db/schema";
import { mayHavePicture } from "@server/history/pictures";
import { versionOf } from "@server/jobs";
import type { OutsideRunView, PrintEnd, PrinterJobView } from "@shared/api";
import type { PlateStatus } from "@shared/status";

/*
 * What each printer's card says about its job: the plate on it now, or else
 * the last one it printed, and how that one ended.
 */

/** On the printer now. */
const ON_PRINTER: PlateStatus[] = ["sending", "printing"];
/** Done with, one way or another. Only those that went to a printer (or were marked done by hand) count. */
const OVER: PlateStatus[] = ["printed", "failed", "cancelled"];

/**
 * A print someone stopped: Cancel on our pages ("Stopped from here."), Stop
 * on the printer's own screen (no error code), or the printer's own
 * "the task was cancelled" code, 0300400C.
 */
const STOPPED = /^Stopped from here\.$|stopped on the printer|\b0300400C\b/i;

/** How a plate's print ended, or null while it is still on the printer. */
export function endedOf(status: PlateStatus, printError: string | null): PrintEnd | null {
  if (ON_PRINTER.includes(status)) return null;
  if (status === "printed") return "printed";
  // Failed, or taken apart after it failed: the printer's word says which.
  return printError && STOPPED.test(printError) ? "cancelled" : "failed";
}

export type JobRow = Pick<
  Plate,
  | "printerId"
  | "code"
  | "name"
  | "status"
  | "revision"
  | "thumbPath"
  | "printPicturePath"
  | "material"
  | "colourName"
  | "colourHex"
  | "filaments"
  | "grams"
  | "seconds"
  | "taskName"
  | "progress"
  | "printError"
  | "sentAt"
  | "finishedAt"
> & { objectCount: number };

export function toJobView(row: JobRow): PrinterJobView {
  return {
    code: row.code,
    name: row.name,
    status: row.status,
    ended: endedOf(row.status, row.printError),
    revision: row.revision,
    // The plate with its bed: only a fallback until the objects-only picture below exists.
    // The same picture the plates pages show (toPlateView).
    pictureUrl: row.thumbPath ? `/api/plates/${row.code}/picture?v=${versionOf(row.thumbPath)}` : null,
    printerPictureUrl: row.printPicturePath ? `/api/plates/${row.code}/printer-picture?v=${versionOf(row.printPicturePath)}` : null,
    hasPrinterPicture: Boolean(row.printPicturePath),
    objectCount: row.objectCount,
    filament: row.material,
    colourName: row.colourName,
    colourHex: row.colourHex,
    // Every filament it prints with (several on H2C and U1 plates); plates from before name one, in the columns above.
    filaments: (row.filaments?.length ? row.filaments : [{ material: row.material, colourName: row.colourName, colourHex: row.colourHex }]).map((f) => ({ material: f.material, colourName: f.colourName, colourHex: f.colourHex })),
    grams: row.grams,
    seconds: row.seconds,
    taskName: row.taskName,
    progress: row.progress ?? null,
    printError: row.printError,
    sentAt: row.sentAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/**
 * Each printer's job, by printer id, in one query: a plate on it now wins
 * (the newest sent, if there are two); otherwise the one that ended last.
 * Printers that have printed nothing are left out.
 */
export async function printerJobs(printerIds?: string[]): Promise<Map<string, PrinterJobView>> {
  if (printerIds?.length === 0) return new Map();
  const rows: JobRow[] = await db
    .selectDistinctOn([plates.printerId], {
      printerId: plates.printerId,
      code: plates.code,
      name: plates.name,
      status: plates.status,
      revision: plates.revision,
      thumbPath: plates.thumbPath,
      printPicturePath: plates.printPicturePath,
      material: plates.material,
      colourName: plates.colourName,
      colourHex: plates.colourHex,
      filaments: plates.filaments,
      grams: plates.grams,
      seconds: plates.seconds,
      taskName: plates.taskName,
      progress: plates.progress,
      printError: plates.printError,
      sentAt: plates.sentAt,
      finishedAt: plates.finishedAt,
      objectCount: sql<number>`(select count(*)::int from ${plateObjects} where ${plateObjects.plateId} = ${sql.raw('"plates"."id"')})`,
    })
    .from(plates)
    .where(
      and(
        printerIds ? inArray(plates.printerId, printerIds) : undefined,
        or(inArray(plates.status, ON_PRINTER), and(inArray(plates.status, OVER), or(isNotNull(plates.sentAt), isNotNull(plates.finishedAt)))),
      ),
    )
    .orderBy(plates.printerId, desc(inArray(plates.status, ON_PRINTER)), sql`coalesce(${plates.finishedAt}, ${plates.sentAt}) desc nulls last`);
  return new Map(rows.map((row) => [row.printerId, toJobView(row)]));
}

/**
 * Each printer's last ended print that was started on the printer itself (not sent from here),
 * by printer id, from the history. Its page shows it as the last print when it is newer than the last plate.
 */
export async function lastOutsideRuns(printerIds?: string[]): Promise<Map<string, OutsideRunView>> {
  if (printerIds?.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([printRuns.printerId])
    .from(printRuns)
    .where(and(printerIds ? inArray(printRuns.printerId, printerIds) : undefined, eq(printRuns.source, "printer"), isNotNull(printRuns.endedAt)))
    .orderBy(printRuns.printerId, desc(printRuns.startedAt));
  return new Map(
    rows.map((r) => [
      r.printerId,
      {
        id: r.id,
        name: r.name,
        file: r.file,
        ended: r.status === "printed" || r.status === "failed" || r.status === "cancelled" ? r.status : "cancelled",
        filaments: r.filaments,
        gramsEstimated: r.gramsEstimated,
        gramsUsed: r.gramsUsed,
        percent: r.percent,
        layer: r.layer,
        totalLayers: r.totalLayers,
        error: r.error,
        startedAt: r.startedAt.toISOString(),
        endedAt: r.endedAt?.toISOString() ?? null,
        pictureUrl: mayHavePicture(r) ? `/api/history/${r.id}/picture${typeof r.reported.picture === "string" ? "?v=1" : ""}` : null,
      } satisfies OutsideRunView,
    ]),
  );
}
