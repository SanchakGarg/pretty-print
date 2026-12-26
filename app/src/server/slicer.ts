/**
 * The client for the slicing worker (slicer/), which wraps the Bambu Studio
 * CLI. Paths are relative to the shared data volume.
 */
import type { PartPaint } from "@shared/api";
import type { PrinterBed } from "@shared/geometry/printers";

const SLICER_URL = process.env.SLICER_URL ?? "http://localhost:4400";

export type SlicerHealth = { ok: boolean; version: string | null; queued: number };

export type Estimate = {
  presets: { machine: string; process: string; filament: string };
  grams: number | null;
  seconds: number | null;
  objects: Array<{ name: string; size: { x: number; y: number; z: number } | null }>;
  supportUsed: boolean;
  sliceMs: number;
};

export type PresetSummary = {
  name: string;
  origin: "system" | "user";
  type: "machine" | "process" | "filament";
  printerModel?: string;
  nozzle?: string;
  compatiblePrinters: string[];
  filamentType?: string;
  filamentColour?: string;
  layerHeight?: string;
};

export class SlicerError extends Error {
  constructor(
    message: string,
    public detail?: string,
    /** What the slicer answered, when it answered at all. */
    public status?: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit, timeoutMs = 15 * 60_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${SLICER_URL}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new SlicerError("The slicer is not reachable.", (error as Error).message);
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; detail?: string };
  if (!res.ok) throw new SlicerError(body.error ?? `Slicer answered ${res.status}`, body.detail, res.status);
  return body;
}

export function slicerHealth() {
  return call<SlicerHealth>("/health", undefined, 60_000);
}

export function listPresets() {
  return call<{ machines: PresetSummary[]; processes: PresetSummary[]; filaments: PresetSummary[] }>(
    "/presets",
    undefined,
    60_000,
  );
}

/** One model in the slicer's printer catalogue. */
export type CatalogueEntry = {
  engine: "bambu" | "orca";
  vendor: string;
  brand: string;
  model: string;
  profileModel: string;
  nozzles: Array<{
    nozzle: string;
    machine: string;
    extruders: number;
    defaultProcess: string;
    bed: PrinterBed;
    flavor?: string;
    hostType?: string;
  }>;
};

let catalogueCache: Promise<CatalogueEntry[]> | null = null;

/** Every printer the slicer has profiles for. Asked for once; it only changes with a rebuild. */
export function catalogue(): Promise<CatalogueEntry[]> {
  catalogueCache ??= call<CatalogueEntry[]>("/catalogue", undefined, 60_000).catch((error) => {
    catalogueCache = null;
    throw error;
  });
  return catalogueCache;
}

export type PresetsFor = {
  machine: string;
  engine: "bambu" | "orca";
  defaultProcess: string;
  defaultFilament: string;
  processes: Array<{ name: string; origin: "system" | "user"; layerHeight?: string; /** The process keys behind the plain print settings, as the preset says them. */ values?: Record<string, string> }>;
  filaments: Array<{ name: string; origin: "system" | "user"; filamentType?: string; filamentColour?: string }>;
};

/** The process and filament profiles that fit one machine preset. */
export function presetsFor(machine: string, engine: "bambu" | "orca") {
  return call<PresetsFor>(`/presets?machine=${encodeURIComponent(machine)}&engine=${engine}`, undefined, 60_000);
}

/** One stock preset with its inheritance resolved: every key it sets. */
export function resolveStock(name: string, engine: "bambu" | "orca", vendor?: string) {
  const q = new URLSearchParams({ name, engine });
  if (vendor) q.set("vendor", vendor);
  return call<{ base: string; values: Record<string, string | string[]> }>(`/preset?${q}`, undefined, 60_000);
}

export function estimate(file: string, presets?: Partial<Estimate["presets"]>) {
  return call<Estimate>("/estimate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file, ...presets }),
  });
}

/**
 * A model's canonical mesh as binary STL. Support paint is indexed by the
 * triangle order of this file, so the plate viewer paints on exactly this.
 */
export async function canonicalMesh(file: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${SLICER_URL}/mesh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file }),
      signal: AbortSignal.timeout(5 * 60_000),
    });
  } catch (error) {
    throw new SlicerError("The slicer is not reachable.", (error as Error).message);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
    throw new SlicerError(body.error ?? `Slicer answered ${res.status}`, body.detail);
  }
  return res;
}

export type SliceRequest = {
  objects: Array<{
    file: string;
    name: string;
    /** One matrix per copy, when each copy has its own spot. */
    transforms?: number[][];
    /** Older plates: one matrix for every copy. */
    transform?: number[];
    paint?: PartPaint;
    copies?: number;
    filament?: number;
  }>;
  machine: string;
  /** Which slicer; the default is bambu. */
  engine?: "bambu" | "orca";
  process: string;
  filaments: string[];
  /** Keys changed on each of `filaments` (same order): the printer's filament profile and colour. */
  filamentOverrides?: Array<Record<string, string | string[]>>;
  /** The nozzle or toolhead it prints with (the printer's own index from 0); null for the default. */
  extruder?: number | null;
  /**
   * Several filaments: per slot (counted from 1), the printer's own nozzle or toolhead index it prints with
   * (H2: 0 right, 1 left; U1: toolhead index). Used instead of `extruder`.
   */
  filamentMap?: number[];
  /**
   * Each nozzle's size as the printer reports it, by its own index ("0.4" right, "0.6" left on an H2C), when
   * they differ: Bambu Studio is given them all (nozzle_diameter), as it is once synced with the printer.
   */
  nozzles?: string[];
  bedType: string;
  overrides: Record<string, string | string[]>;
  arrange: boolean;
  output: string;
  /** Names the slice for GET /progress: "<plate id>:<revision>". */
  job?: string;
};

export type SliceResult = {
  output: string;
  bytes: number;
  plates: number;
  grams: number;
  seconds: number;
  filaments: Array<{ id: number; type: string; colour: string; usedGrams: number; usedMetres: number }>;
  supportUsed: boolean;
  warnings: Array<Record<string, string>>;
  objects: Array<{
    name: string;
    plate: number;
    size: { x: number; y: number; z: number } | null;
    /** Where it landed: the box's corner and size, in slicer mm. */
    bbox?: { x: number; y: number; z: number; width: number; depth: number; height: number } | null;
  }>;
  sliceMs: number;
};

/** Slice a whole plate and write the printable 3MF to `output` on the data volume. */
export function slicePlate(request: SliceRequest) {
  return call<SliceResult>(
    "/slice",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) },
    45 * 60_000,
  );
}

export type ArrangeRequest = {
  machine: string;
  engine?: "bambu" | "orca";
  process: string;
  bedType: string;
  rotate: boolean;
  /** The space between objects, in mm. */
  spacing?: number;
  /** Process settings the plate is sliced with (supports, brim). */
  overrides?: Record<string, string>;
  objects: Array<{ file: string; matrix: number[] }>;
};

/** By position in `objects`; `left` did not fit the bed. */
export type ArrangeAnswer = { placements: Array<{ index: number; matrix: number[] }>; left: number[]; spacing?: number };

/** Lay objects out with the slicer's own arranger. Takes a second or two. */
export function arrangeObjects(request: ArrangeRequest) {
  return call<ArrangeAnswer>(
    "/arrange",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) },
    2 * 60_000,
  );
}

export type OrientRequest = { machine: string; engine?: "bambu" | "orca"; process: string; bedType: string; objects: Array<{ file: string; matrix: number[] }> };
/** By position in `objects`: each one's matrix once the slicer turned it the way it prints best. */
export type OrientAnswer = { placements: Array<{ index: number; matrix: number[] }> };

/** Turn objects with the slicer's own Auto orient. Takes a second or two. */
export function orientObjects(request: OrientRequest) {
  return call<OrientAnswer>("/orient", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) }, 2 * 60_000);
}

/** What the slicer says about one job. "unknown": it has not been sent yet, or was forgotten. */
export type SliceProgress = {
  state: "waiting" | "slicing" | "done" | "failed" | "unknown";
  /** Slices and estimates in front of it, the running one included. */
  ahead: number | null;
  percent: number | null;
  stage: string | null;
  /** True when the CLI reported the percent, false when it is estimated from time. */
  real?: boolean | null;
  queuedAt: string | null;
  startedAt: string | null;
};

export function sliceProgress(job: string) {
  return call<SliceProgress>(`/progress?job=${encodeURIComponent(job)}`, undefined, 2_500);
}
