import fs from "node:fs";
import path from "node:path";

import { and, eq, isNotNull } from "drizzle-orm";

import { getLink } from "@server/bambu/monitor";
import { uploadAndPrint } from "@server/bambu/send";
import { db } from "@server/db";
import { plates } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError } from "@server/http";
import { linkConfigured, linkKindOf } from "@server/links/config";
import { extractGcode } from "@server/links/gcode-file";
import { addPlateThumbnails } from "@server/links/gcode-thumbnails";
import type { OtherLink } from "@server/links/monitor";
import { getPlateById, runSlice, type PlateRow } from "@server/plates";
import { trayMatchFor } from "@server/profiles";
import { traySlicedWarning } from "@server/profile-resolve";
import { appWorkDir, dataPath, removeStored } from "@server/storage";
import type { SendInput } from "@shared/api";
import { colourOf } from "@shared/filaments";
import { NO_COLOUR_SETTINGS, colourLabel } from "@shared/profile-colours";
import { sendProblem, sendTarget } from "@shared/nozzles";
import { lookOf } from "@shared/printer-look";

/** What a printer reports while it has nothing on: free to start a print. */
/** The printer states a new print can start from. */
export const IDLE = new Set(["IDLE", "FINISH", "FAILED"]);

/**
 * Upload a ready plate's file to its printer and start it. The plate is
 * "sending" until the printer reports it running; the tracker takes over
 * from there. It is claimed before the upload, so a double click (or the
 * automatic send and a person at once) cannot send it twice, and it goes
 * back to ready if the upload or the start fails. Answers the HTTP error
 * to show when it cannot.
 */
export async function sendPlate(plate: PlateRow, options: SendInput): Promise<"sent" | "slicing"> {
  if (plate.status !== "ready") throw new HttpError(409, "Only a ready plate can be sent.");
  // A demo plate may have been sliced for a preview; it still belongs to nobody real.
  if (plate.demo) throw new HttpError(409, plate.outputPath ? "This is a demo plate: it was sliced for a preview only, so it is not sent to a printer." : "This is a demo plate: it was never really sliced, so there is nothing to send.");
  if (!plate.outputPath) throw new HttpError(409, "It has no sliced file yet.");
  const { printer } = plate;
  if (printer.maintenance) throw new HttpError(409, `${printer.name} is under maintenance.`);
  if (printer.archivedAt) throw new HttpError(409, `${printer.name} was removed.`);
  if (printer.link === "none" || !["bambu", "moonraker", "prusalink"].includes(printer.link)) {
    throw new HttpError(409, `${printer.name} is not connected. Download the G-code from the plate page and print it from a card.`);
  }
  if (printer.link === "bambu" && !linkConfigured(printer)) throw new HttpError(409, `The ${printer.name} is not set up yet. Add its details on the Printers page.`);
  if (printer.link !== "bambu" && (!printer.host || (printer.link === "prusalink" && !printer.apiKey))) throw new HttpError(409, `The ${printer.name} is not set up yet. Add its details on the Printers page.`);
  const link = getLink(printer.id);
  if (!link || link.state.connection !== "online") throw new HttpError(409, `The ${printer.name} is not answering right now.`);
  if (!IDLE.has(link.state.gcodeState ?? "IDLE")) throw new HttpError(409, `The ${printer.name} is busy with another print.`);

  const view = { ...printer, look: printer.look ?? lookOf(printer.brand, printer.model), link: linkKindOf(printer) };
  const target = sendTarget(view, plate, options, link.state);
  const trouble = sendProblem(
    view,
    { extruder: target.extruder, material: plate.material, nozzle: plate.nozzle, reach: plate.reach },
    printer.link === "bambu" ? options.amsTray : null,
    link.state,
  );
  if (trouble) throw new HttpError(409, trouble);
  // Sliced for another nozzle than the one chosen: slice it again for that one, and send once it is ready.
  if (target.reslice) {
    await resliceForSend(plate, { ...options, extruder: target.extruder });
    return "slicing";
  }
  const { extruder: _chosen, ...sendOpts } = options;

  const claimed = await db
    .update(plates)
    .set({ status: "sending", taskName: plate.code, amsTray: options.amsTray, printError: null, sendOptions: null, sendError: null, sentAt: new Date(), progress: null })
    .where(and(eq(plates.id, plate.id), eq(plates.status, "ready")))
    .returning({ id: plates.id });
  if (claimed.length === 0) throw new HttpError(409, "Someone else is already sending this plate.");
  announce("plates", "queue");
  try {
    if (link.kind !== "bambu") {
      await sendGcode(link, plate.outputPath, plate.code, plate.printPicturePath ?? (plate.thumbPath?.toLowerCase().endsWith(".png") ? plate.thumbPath : null));
      return "sent";
    }
    await uploadAndPrint(link, {
      host: printer.host ?? "",
      accessCode: printer.accessCode ?? "",
      localFile: dataPath(plate.outputPath),
      taskName: plate.code,
      bedType: plate.bedType,
      // The pictures the printer shows on its screen, when the plate builder drew them.
      pictures: plate.printPicturePath && plate.printPictureSmallPath ? { large: dataPath(plate.printPicturePath), small: dataPath(plate.printPictureSmallPath) } : null,
      ...sendOpts,
    });
    return "sent";
  } catch (error) {
    await db
      .update(plates)
      .set({ status: "ready", taskName: null, sentAt: null })
      .where(and(eq(plates.id, plate.id), eq(plates.status, "sending")));
    announce("plates", "queue");
    throw new HttpError(502, (error as Error).message || "Sending failed.");
  }
}

/**
 * A soft problem with a send, never blocking: the chosen AMS tray matches a
 * different filament profile or colour than the plate was sliced with. Null
 * when they agree, or when the printer cannot say what is in the tray.
 */
export async function sendWarning(plate: PlateRow, options: SendInput): Promise<string | null> {
  if (plate.printer.link !== "bambu" || options.amsTray == null) return null;
  const match = await trayMatchFor(plate.printer, options.amsTray);
  if (!match) return null;
  const plateColour = colourOf(plate.material, plate.colourName)?.id ?? null;
  // A plate following the loaded spool, or using no colour settings, was not sliced for one colour.
  if (!plate.spoolColourId || plate.spoolColourId === NO_COLOUR_SETTINGS) {
    return traySlicedWarning({ profileName: match.profileName, colourId: null }, { filamentPreset: plate.filamentPreset, colourId: plateColour, colourName: plate.colourName });
  }
  return traySlicedWarning({ profileName: match.profileName, colourId: match.colourId }, { filamentPreset: plate.filamentPreset, colourId: plate.spoolColourId, colourName: colourLabel(plate.spoolColourId) });
}

/**
 * The plate was sliced for another nozzle than the one chosen in the send
 * dialog: change its nozzle, make a new revision and slice it again, the way
 * an edit does, keeping the ask in `sendOptions` so `sendQueued` sends it
 * once it is ready. Answers the HTTP error when the plate changed meanwhile.
 */
async function resliceForSend(plate: PlateRow, options: SendInput) {
  const moved = await db
    .update(plates)
    .set({
      status: "slicing",
      extruder: options.extruder ?? null,
      revision: plate.revision + 1,
      sendOptions: options,
      sendError: null,
      error: null,
      errorDetail: null,
      printError: null,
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
      taskName: null,
      progress: null,
      slicedAt: null,
      sentAt: null,
      finishedAt: null,
    })
    .where(and(eq(plates.id, plate.id), eq(plates.status, "ready"), eq(plates.revision, plate.revision)))
    .returning({ id: plates.id });
  if (moved.length === 0) throw new HttpError(409, "Someone else changed this plate a moment ago. Try again.");
  // The old pictures and file show the plate as it was.
  for (const p of [plate.thumbPath, plate.printPicturePath, plate.printPictureSmallPath, plate.outputPath]) if (p) removeStored(p);
  void runSlice(plate.id);
  announce("plates", "jobs", "queue");
}

/**
 * Klipper and Prusa printers take plain G-code: pull plate 1's out of the
 * sliced 3MF into a file named for the task, hand it over, and tidy up. The
 * file name is what the printer later reports as its job, which is how the
 * tracker finds the plate again. The Bambu-only choices (AMS tray, levelling
 * and so on) do not apply here.
 */
async function sendGcode(link: OtherLink, outputPath: string, taskName: string, picturePath: string | null) {
  const work = appWorkDir();
  // Its own folder, so two sends never share a file name.
  const dir = fs.mkdtempSync(path.join(work, "send-"));
  const file = path.join(dir, `${taskName}.gcode`);
  try {
    extractGcode(dataPath(outputPath), file, 1);
    // The slicer's command line leaves the picture out; Moonraker wants a small and a large one when the profile says nothing.
    await addPlateThumbnails(file, picturePath ? dataPath(picturePath) : null, link.kind === "moonraker" ? [{ width: 32, height: 32, format: "PNG" }, { width: 300, height: 300, format: "PNG" }] : []);
    await link.printFile(file, `${taskName}.gcode`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * "Send to print": a plate that was sliced with send options goes to its
 * printer as soon as it is ready. Tried once: the options are cleared
 * first, whatever happens. If it cannot go, the plate stays ready and
 * `sendError` says why, for the plate's page. Never throws.
 */
export async function sendQueued(plateId: string): Promise<void> {
  try {
    const plate = await getPlateById(plateId);
    if (!plate?.sendOptions) return;
    const options = plate.sendOptions;
    // Whoever clears the ask sends it; anyone else (an edit a moment ago) leaves it be.
    const took = await db
      .update(plates)
      .set({ sendOptions: null })
      .where(and(eq(plates.id, plate.id), eq(plates.revision, plate.revision), isNotNull(plates.sendOptions)))
      .returning({ id: plates.id });
    if (took.length === 0) return;
    if (plate.status !== "ready") {
      announce("plates");
      return;
    }
    try {
      await sendPlate(plate, options);
      console.log(`[plates] ${plate.code} sliced and sent to the ${plate.printer.name}`);
    } catch (error) {
      const message = error instanceof HttpError ? error.message : "Sending failed.";
      console.warn(`[plates] ${plate.code} was sliced but not sent:`, message);
      await db
        .update(plates)
        .set({ sendError: message })
        .where(and(eq(plates.id, plate.id), eq(plates.revision, plate.revision), eq(plates.status, "ready")));
      announce("plates");
    }
  } catch (error) {
    console.error("[plates] sending a sliced plate stopped unexpectedly:", error);
  }
}
