import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { Client } from "basic-ftp";

import { appWorkDir } from "@server/storage";

import { DEV_MODE_HELP, ackError, ackSucceeded } from "./ack";
import type { PrinterLink } from "./link";
import { addPrinterPictures } from "./printer-picture";

/**
 * Starting a print over the LAN, as Bambu Studio does it:
 *   1. FTPS the .gcode.3mf to the printer's root (implicit TLS, port 990,
 *      user bblp). On the P2S and H2 series that root is the USB drive.
 *   2. MQTT "project_file" pointing at it, and wait for the printer's reply.
 * Commands need Developer Mode (inside LAN Only Mode) on current firmware;
 * without it the printer rejects them as unsigned.
 *
 * Spec and sources: research notes in the M5 commit; Bambu Studio
 * SelectMachine.cpp and DeviceManager.cpp, ha-bambulab, open-bamboo-networking.
 */

export type PrintOptions = {
  host: string;
  accessCode: string;
  /** The sliced .gcode.3mf on the data volume. */
  localFile: string;
  /** Shown on the printer and reported back as subtask_name. */
  taskName: string;
  /** ams_mapping index (unit × 4 + slot, HT unit id, 254/255 external), or null for the external spool. */
  amsTray: number | null;
  /**
   * A plate of several filaments: the tray of each, in slot order (null: the external spool). Used instead of
   * `amsTray`. The hotend a filament was given is not sent: the print command's field for it is not known yet.
   */
  trays?: Array<number | null>;
  bedType: string;
  bedLevelling: boolean;
  flowCali: boolean;
  timelapse: boolean;
  /**
   * The pictures for the printer's screen (absolute paths to the 512 px and
   * 128 px PNGs). Sent inside a copy of the file; the plate's own file is
   * left as it is. Left out, or unreadable: the print goes without them.
   */
  pictures?: { large: string; small: string } | null;
};

/** Copy the file to the printer's storage root. One connection at a time; the printer limits them. */
export async function uploadToPrinter(host: string, accessCode: string, localFile: string, remoteName: string) {
  const client = new Client(90_000);
  try {
    await client.access({
      host,
      port: 990,
      user: "bblp",
      password: accessCode,
      secure: "implicit",
      // `host` keeps the data connection's TLS session tied to the control one; the printer insists.
      secureOptions: { rejectUnauthorized: false, host },
    });
    await client.uploadFrom(localFile, `/${remoteName}`);
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    if (/^553|\b553\b/.test(message)) {
      throw new Error("The printer has nowhere to store the file. Put a USB drive in it: LAN prints go through the USB drive.");
    }
    if (/\b530\b|login/i.test(message)) throw new Error("The printer refused the access code for file upload.");
    if (/\b421\b/.test(message)) throw new Error("The printer is busy with another file connection. Try again in a moment.");
    if (/\b522\b/.test(message)) throw new Error("The printer refused the upload's encryption session (522).");
    if (/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/.test(message)) throw new Error("Could not reach the printer's file server on port 990.");
    throw new Error(`Upload failed: ${message}`);
  } finally {
    client.close();
  }
}

const BED: Record<string, string> = {
  "Textured PEI Plate": "textured_plate",
  "Cool Plate": "cool_plate",
  "Engineering Plate": "eng_plate",
  "High Temp Plate": "hot_plate",
};

/** One filament → ams_mapping (index or -1) and ams_mapping2 ({ams_id, slot_id}). */
function mappingOne(tray: number | null) {
  if (tray == null || tray === 254 || tray === 255) {
    const ext = tray ?? 255;
    return { useAms: false, ams: -1, ams2: { ams_id: ext, slot_id: 0 } };
  }
  if (tray >= 128) return { useAms: true, ams: tray, ams2: { ams_id: tray, slot_id: 0 } };
  return { useAms: true, ams: tray, ams2: { ams_id: Math.floor(tray / 4), slot_id: tray % 4 } };
}

/** Every filament, in slot order → ams_mapping and ams_mapping2 with one entry each. */
export function mapping(trays: ReadonlyArray<number | null>) {
  const each = (trays.length > 0 ? trays : [null]).map(mappingOne);
  return { useAms: each.some((m) => m.useAms), ams: each.map((m) => m.ams), ams2: each.map((m) => m.ams2) };
}

/**
 * A copy of the plate with the printer's pictures in it, in the app's own scratch folder,
 * or null when they could not be added (the print still goes, without them).
 * The caller deletes the copy.
 */
function withPictures(localFile: string, pictures: { large: string; small: string }, copy: string): string | null {
  try {
    const bytes = addPrinterPictures(fs.readFileSync(localFile), { large: fs.readFileSync(pictures.large), small: fs.readFileSync(pictures.small) });
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, bytes, { flag: "wx" });
    return copy;
  } catch (error) {
    console.warn(`[send] sending ${path.basename(localFile)} without its printer picture:`, (error as Error).message);
    fs.rmSync(copy, { force: true });
    return null;
  }
}

/** Upload the plate, then tell the printer to print plate 1 of it. */
export async function uploadAndPrint(link: PrinterLink, options: PrintOptions) {
  if (link.state.commandsAllowed === false) throw new Error(DEV_MODE_HELP);
  const remoteName = `${options.taskName}.gcode.3mf`;
  const copy = path.join(appWorkDir(), `send-${crypto.randomUUID()}.gcode.3mf`);
  try {
    const file = (options.pictures && withPictures(options.localFile, options.pictures, copy)) || options.localFile;
    // A made-up printer (test machines) has nowhere to put the file: it only hears the start command.
    if (!link.pretend) await uploadToPrinter(options.host, options.accessCode, file, remoteName);
  } finally {
    fs.rmSync(copy, { force: true });
  }
  const map = mapping(options.trays ?? [options.amsTray]);
  const ack = await link.command(
    "project_file",
    {
      param: "Metadata/plate_1.gcode",
      url: `ftp://${remoteName}`,
      file: remoteName,
      md5: "from_sd_card",
      subtask_name: options.taskName,
      project_id: "0",
      profile_id: "0",
      task_id: "0",
      subtask_id: "0",
      bed_type: BED[options.bedType] ?? "auto",
      bed_leveling: options.bedLevelling,
      auto_bed_leveling: options.bedLevelling ? 1 : 0,
      flow_cali: options.flowCali,
      extrude_cali_flag: options.flowCali ? 1 : 0,
      extrude_cali_manual_mode: 0,
      nozzle_offset_cali: 2,
      vibration_cali: false,
      layer_inspect: true,
      timelapse: options.timelapse,
      use_ams: map.useAms,
      ams_mapping: map.ams,
      ams_mapping2: map.ams2,
      cfg: "0",
    },
    15_000,
  );
  // No answer is not proof of failure (some firmware stays quiet); the tracker sees the job start.
  if (ack && !ackSucceeded(ack)) throw ackError(ack, "start the print");
}

/** Pause, resume or stop whatever is printing. */
export async function sendCommand(link: PrinterLink, action: "pause" | "resume" | "stop") {
  if (link.state.commandsAllowed === false) throw new Error(DEV_MODE_HELP);
  const ack = await link.command(action, { param: "" });
  if (ack && !ackSucceeded(ack)) throw ackError(ack, action);
}

/**
 * Bambu printers have no emergency stop over the LAN, so the nearest: stop
 * whatever is printing, then every heater and the motors off.
 */
export async function emergencyStop(link: PrinterLink) {
  if (link.state.commandsAllowed === false) throw new Error(DEV_MODE_HELP);
  const state = link.state.gcodeState ?? "IDLE";
  if (["RUNNING", "PREPARE", "PAUSE", "SLICING"].includes(state)) {
    const ack = await link.command("stop", { param: "" });
    if (ack && !ackSucceeded(ack)) throw ackError(ack, "stop");
  }
  const heads = (link.state.nozzles ?? []).length >= 2 ? "M104 S0 T0\nM104 S0 T1\n" : "M104 S0\n";
  const ack = await link.command("gcode_line", { param: `${heads}M140 S0\nM18\n` });
  if (ack && !ackSucceeded(ack)) throw ackError(ack, "turn the heaters off");
}
