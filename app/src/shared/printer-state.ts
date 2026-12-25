/** What a printer tells us over the LAN, as the server keeps it and the screens show it. */

export type AmsTray = {
  /**
   * Index for ams_mapping and tray_now: unit × 4 + slot for 4-slot units,
   * the unit id (128–135) for an AMS HT, 254/255 for the external spools.
   */
  index: number;
  /** AMS unit id, or -1 for an external spool. */
  unit: number;
  slot: number;
  /** Which extruder it feeds: 0 right/main, 1 left (H2 series). */
  extruder: number;
  type: string | null;
  /** "#RRGGBB", or null for an empty slot. */
  colour: string | null;
  /** A multicolour spool's colours, "#RRGGBB" each, when the AMS reports more than one. `colour` is the first. */
  colours?: string[] | null;
  /** Bambu filament id, e.g. "GFA00". */
  infoIdx: string | null;
  /** Percent left, when the AMS knows (Bambu spools). */
  remain: number | null;
  name: string | null;
};

export type NozzleReading = {
  /** 0 right (main), 1 left. */
  id: number;
  temp: number;
  /** 0 when its heater is off. */
  target: number;
  /** Nozzle diameter in mm, as the printer reports it. Null or missing when it has not said. */
  diameter?: number | null;
};

/**
 * One hotend an H2C knows about: the two on the carriages (`mounted` 0 right, 1 left) and the ones waiting in
 * its nozzle rack (`mounted` null). From device.nozzle.info[]; `id` is the printer's own.
 */
export type HotendReading = {
  id: number;
  diameter: number | null;
  /** The printer's word for it: "HS" hardened steel, "HH01" high flow… Null when not said. */
  type: string | null;
  /** Wear in percent, when reported. */
  wear?: number | null;
  mounted: 0 | 1 | null;
};

export type ToolheadReading = {
  index: number;
  temp: number | null;
  target: number | null;
  active: boolean;
  filament: { type: string | null; colour: string | null; name: string | null } | null;
  /** On a toolchanger: sitting in its dock (true) or on the carriage (false). Null when the printer does not say. */
  parked?: boolean | null;
  /** The printer's own word for where it is ("PARKED", and others when picked). */
  state?: string | null;
  /** Filament is in the toolhead, from its feed channel or motion sensor. */
  loaded?: boolean | null;
  /** The feed channel's state, e.g. "load_finish". */
  feed?: string | null;
  /** Nozzle diameter in mm. */
  nozzle?: number | null;
};

/** Something the printer itself says is wrong: a Bambu HMS message or print error, in Bambu's own words. */
export type PrinterAlert = {
  /** The printer's code, e.g. "03008003" or "0700_2000_0002_0001". */
  code: string;
  words: string;
  /** error: it stopped or will stop the print; warning: worth a look. */
  level: "error" | "warning";
};

export type PrinterState = {
  connection: "connecting" | "online" | "offline" | "error";
  error: string | null;
  lastReportAt: number | null;
  gcodeState: string | null;
  percent: number | null;
  /** Minutes left, as the printer reports it. */
  remainingMinutes: number | null;
  layer: number | null;
  totalLayers: number | null;
  subtask: string | null;
  printError: number | null;
  /** The nozzle in use, in °C. On a two-nozzle printer, the active one. */
  nozzleTemp: number | null;
  bedTemp: number | null;
  /*
   * The readings below came later, so they are optional: anything that
   * builds a state by hand (tests, older code) still type-checks. Missing
   * means the printer has not said.
   */
  /** What the nozzle in use is heating to; 0 when its heater is off. */
  nozzleTarget?: number | null;
  /** What the bed is heating to; 0 when it is off. */
  bedTarget?: number | null;
  /** Inside the enclosure, on printers that measure it (the H2 and P2 series, the X1). */
  chamberTemp?: number | null;
  chamberTarget?: number | null;
  /** Each nozzle, on printers that report them one by one (the H2 series): id 0 is the right nozzle, 1 the left. */
  nozzles?: NozzleReading[];
  /** The nozzle in use: 0 right, 1 left. Null while it is changing nozzles, or if it has not said. */
  activeNozzle?: number | null;
  /** Every hotend, mounted and in the rack (the H2C). Missing on printers without a rack. */
  hotends?: HotendReading[];
  /** The lowest and highest each heater may be set to, when the printer says (nozzle_temp_range, bed_temp_range). */
  tempRanges?: { nozzle: [number, number] | null; bed: [number, number] | null };
  /** Which axes know where they are since it was switched on (home_flag). Null if it has not said. */
  homed?: { x: boolean; y: boolean; z: boolean } | null;
  /** Each toolhead of a Klipper printer with several (the Snapmaker U1), with the filament loaded in it when known. */
  toolheads?: ToolheadReading[];
  /** Klipper has shut down (after an emergency stop, or an error) and needs a firmware restart. */
  firmwareDown?: boolean;
  trays: AmsTray[];
  /** Tray feeding now, as an ams_mapping index, or null. */
  trayNow: number | null;
  /** Bambu: the trays the print in hand uses (its ams_mapping, one per filament in the file; 65535 for none). */
  mapping?: number[] | null;
  /** What the printer says is wrong right now (Bambu HMS and print errors). Klipper and PrusaLink use `error`. */
  alerts?: PrinterAlert[];
  /**
   * False when the printer requires signed commands (Developer Mode off):
   * it can be watched but not told to print. Null until a full report.
   */
  commandsAllowed: boolean | null;
};

/**
 * What the printer itself says is wrong while it answers: Bambu's HMS and print errors,
 * and Klipper's or PrusaLink's error words. Not "can't connect", which has its own help.
 */
export function alertsOf(live: PrinterState | null | undefined): PrinterAlert[] {
  if (!live || live.connection !== "online") return [];
  const alerts = [...(live.alerts ?? [])];
  if (live.error && !alerts.some((a) => a.words === live.error)) alerts.unshift({ code: "", words: live.error, level: "error" });
  return alerts;
}
