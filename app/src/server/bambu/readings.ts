import type { HotendReading, NozzleReading, PrinterState } from "@shared/printer-state";

/*
 * Reading the parts of a printer's report that newer firmware moved or
 * packed: temperatures, which nozzle is in use, which axes are homed, and
 * which commands it takes. Pure, so it can be tested without a printer.
 *
 * Sources: ha-bambulab (pybambu models.py: Temperature.print_update,
 * ExtruderTool.print_update) and Bambu Studio (DevAxis.cpp/.h,
 * DeviceManager.cpp check_enable_np).
 */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const num = (v: unknown) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** print.device.<a>.<b>…, or undefined. */
function dig(print: Json, ...path: string[]): unknown {
  let at: unknown = print;
  for (const key of path) {
    if (!isObject(at)) return undefined;
    at = at[key];
  }
  return at;
}

/**
 * Newer firmware sends a temperature and its target as one number: the
 * current value in the low 16 bits, the target in the high 16. A plain
 * small number (the chamber's 43) reads as 43 with no target.
 */
export function unpackTemp(raw: unknown): { now: number; target: number } | null {
  const n = num(raw);
  if (n === null || n < 0) return null;
  const v = Math.trunc(n);
  return { now: v % 0x10000, target: Math.floor(v / 0x10000) % 0x10000 };
}

/**
 * device.extruder.state: the low 4 bits count the extruders, the next 4
 * say which is in use (0 right, 1 left). 15 means it is changing nozzles.
 */
export function activeNozzleOf(print: Json): number | null {
  const state = num(dig(print, "device", "extruder", "state"));
  if (state === null) return null;
  const index = (Math.trunc(state) >> 4) & 0xf;
  return index === 0 || index === 1 ? index : null;
}

/** A nozzle size in mm, or null: a sane number only (0.1 to 2). */
const sizeOf = (raw: unknown) => {
  const n = num(raw);
  return n !== null && n >= 0.1 && n <= 2 ? Math.round(n * 100) / 100 : null;
};

/**
 * Nozzle sizes by id. The H2 series list them in device.nozzle.info[]
 * ({ id, diameter, type, wear }); a size may also ride along in
 * device.extruder.info[]. Single-nozzle printers send print.nozzle_diameter
 * (a string like "0.4"), which counts as nozzle 0.
 */
export function nozzleDiametersOf(print: Json): Map<number, number> {
  const out = new Map<number, number>();
  for (const list of [dig(print, "device", "nozzle", "info"), dig(print, "device", "extruder", "info")]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isObject(entry)) continue;
      const id = num(entry.id);
      const size = sizeOf(entry.diameter);
      if ((id === 0 || id === 1) && size !== null && !out.has(id)) out.set(id, size);
    }
  }
  const single = sizeOf(print.nozzle_diameter);
  if (single !== null && out.size === 0) out.set(0, single);
  return out;
}

/**
 * Each nozzle from device.extruder.info[], right (0) first, with its size
 * when the report has one. A printer with one nozzle sends no such list: it
 * gets a single nozzle 0, built from the plain temperature fields, when it
 * has told us its size.
 */
export function nozzlesOf(print: Json): NozzleReading[] {
  const sizes = nozzleDiametersOf(print);
  const info = dig(print, "device", "extruder", "info");
  const out: NozzleReading[] = [];
  if (Array.isArray(info)) {
    for (const entry of info) {
      if (!isObject(entry)) continue;
      const id = num(entry.id);
      const temp = unpackTemp(entry.temp);
      if ((id === 0 || id === 1) && temp && !out.some((n) => n.id === id)) out.push({ id, temp: temp.now, target: temp.target, diameter: sizes.get(id) ?? null });
    }
  }
  if (out.length === 0 && sizes.has(0)) {
    out.push({ id: 0, temp: num(print.nozzle_temper) ?? 0, target: num(print.nozzle_target_temper) ?? 0, diameter: sizes.get(0)! });
  }
  return out.sort((a, b) => a.id - b.id);
}

/**
 * Every hotend in device.nozzle.info[], not only the two on the carriages: ids 0 (right) and 1 (left) are
 * mounted, any other id is one waiting in the H2C's nozzle rack. Entries without an id are skipped.
 */
export function hotendsOf(print: Json): HotendReading[] {
  const info = dig(print, "device", "nozzle", "info");
  if (!Array.isArray(info)) return [];
  const out: HotendReading[] = [];
  for (const entry of info) {
    if (!isObject(entry)) continue;
    const id = num(entry.id);
    if (id === null || !Number.isInteger(id) || id < 0 || out.some((h) => h.id === id)) continue;
    const type = typeof entry.type === "string" && entry.type.trim() !== "" ? entry.type.trim() : null;
    out.push({ id, diameter: sizeOf(entry.diameter), type, wear: num(entry.wear), mounted: id === 0 || id === 1 ? id : null });
  }
  return out.sort((a, b) => a.id - b.id);
}

export type Readings = Required<Pick<PrinterState, "nozzleTemp" | "nozzleTarget" | "bedTemp" | "bedTarget" | "chamberTemp" | "chamberTarget" | "nozzles" | "activeNozzle" | "hotends">>;

/**
 * Every temperature the report has, the packed new places first and the
 * plain old fields (nozzle_temper, bed_temper, chamber_temper and their
 * *_target_temper) when those are missing.
 */
export function readingsOf(print: Json): Readings {
  const nozzles = nozzlesOf(print);
  const activeNozzle = activeNozzleOf(print);
  // On a two-nozzle printer the old fields follow whichever nozzle is in use; the packed list says which is which.
  const active = activeNozzle !== null ? nozzles.find((n) => n.id === activeNozzle) : nozzles.length === 1 ? nozzles[0] : undefined;
  const bed = unpackTemp(dig(print, "device", "bed", "info", "temp"));
  const chamber = unpackTemp(dig(print, "device", "ctc", "info", "temp"));
  return {
    nozzleTemp: active?.temp ?? num(print.nozzle_temper),
    nozzleTarget: active?.target ?? num(print.nozzle_target_temper),
    bedTemp: bed?.now ?? num(print.bed_temper),
    bedTarget: bed?.target ?? num(print.bed_target_temper),
    chamberTemp: chamber?.now ?? num(print.chamber_temper),
    chamberTarget: chamber ? chamber.target : null,
    nozzles,
    activeNozzle,
    hotends: hotendsOf(print),
  };
}

/**
 * home_flag bits 0, 1 and 2: X, Y and Z know where they are. Bambu Studio
 * counts a flag of 0 as all homed (DevAxis.h IsAxisAtHomeX and friends).
 */
export function homedOf(print: Json): PrinterState["homed"] {
  const flag = num(print.home_flag);
  if (flag === null) return null;
  if (flag === 0) return { x: true, y: true, z: true };
  const bits = Math.trunc(flag);
  return { x: (bits & 1) !== 0, y: (bits & 2) !== 0, z: (bits & 4) !== 0 };
}

/** A [low, high] range of two whole numbers, or null. */
function rangeOf(raw: unknown): [number, number] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const [low, high] = [num(raw[0]), num(raw[1])];
  return low !== null && high !== null && high > low ? [Math.trunc(low), Math.trunc(high)] : null;
}

/** The heater limits the printer reports, which Bambu Studio clamps to (nozzle_temp_range, bed_temp_range). */
export function rangesOf(print: Json): NonNullable<PrinterState["tempRanges"]> {
  return { nozzle: rangeOf(print.nozzle_temp_range), bed: rangeOf(print.bed_temp_range) };
}

/** Bit `bit` of print.fun, a hex bit field. False when it has not said. */
export function funBit(print: Json, bit: number): boolean {
  if (typeof print.fun !== "string" || !/^[0-9a-f]+$/i.test(print.fun)) return false;
  return ((BigInt(`0x${print.fun}`) >> BigInt(bit)) & BigInt(1)) === BigInt(1);
}

/** Which form of each toolhead command the printer takes, decided as Bambu Studio decides it. */
export type ToolheadSupport = {
  /** fun bit 32: home with "back_to_center" rather than G28. */
  mqttHoming: boolean;
  /** fun bit 38: jog with "xyz_ctrl" rather than G-code. */
  mqttAxis: boolean;
  /** fun bit 39: set the bed with "set_bed_temp" rather than M140. */
  mqttBed: boolean;
  /** The report has cfg, fun, aux and stat ("new protocol"): extrude with "set_extrusion_length". */
  newProtocol: boolean;
  /** How many extruders: 2 on the H2C and H2D, which set nozzle temperatures with "set_nozzle_temp". */
  extruders: number;
};

export function supportOf(print: Json): ToolheadSupport {
  const state = num(dig(print, "device", "extruder", "state"));
  const counted = state === null ? 0 : Math.trunc(state) & 0xf;
  return {
    mqttHoming: funBit(print, 32),
    mqttAxis: funBit(print, 38),
    mqttBed: funBit(print, 39),
    newProtocol: ["cfg", "fun", "aux", "stat"].every((key) => key in print),
    extruders: counted || (Array.isArray(dig(print, "device", "extruder", "info")) ? nozzlesOf(print).length : 0) || 1,
  };
}

/**
 * Reports are partial and merging replaces arrays, so a report with one
 * nozzle in device.extruder.info would drop the other. Merge that list by
 * id instead, before the rest of the report is merged.
 */
export function keepBothNozzles(merged: Json, patch: Json) {
  for (const key of ["extruder", "nozzle"]) {
    const now = dig(patch, "device", key, "info");
    const before = dig(merged, "device", key, "info");
    if (!Array.isArray(now) || !Array.isArray(before)) continue;
    const byId = new Map<unknown, unknown>();
    for (const entry of before) if (isObject(entry)) byId.set(entry.id, entry);
    for (const entry of now) if (isObject(entry)) byId.set(entry.id, { ...(isObject(byId.get(entry.id)) ? (byId.get(entry.id) as Json) : {}), ...entry });
    ((patch.device as Json)[key] as Json).info = [...byId.values()];
  }
}
