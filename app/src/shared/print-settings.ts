import { z } from "zod";

/**
 * The print settings the admin chooses per plate, in plain words, and how
 * each maps onto a Bambu Studio process key. Everything not listed here
 * comes from the process preset (layer height family, speeds, temperatures).
 *
 * Kept free of "@/" imports: the database schema imports its types and
 * drizzle-kit loads that without the app's path aliases.
 */

export const SUPPORT_MODES = [
  { value: "off", label: "Off", hint: "No supports, even where painted." },
  { value: "auto", label: "Auto", hint: "Normal supports under every overhang, minus blocked areas." },
  { value: "tree", label: "Tree", hint: "Branching supports: less plastic, easier to remove." },
  { value: "painted", label: "Painted only", hint: "Only where you painted enforcers." },
  { value: "painted-tree", label: "Painted trees", hint: "Tree supports only where you painted enforcers." },
] as const;

/** How supports are built. `tree`: goes with tree supports (Tree, Painted trees); false: with normal ones. "default" fits both. */
export const SUPPORT_STYLES = [
  { value: "default", label: "Default", hint: "The slicer's pick for the support type.", tree: null },
  { value: "grid", label: "Grid", hint: "Normal supports: sturdy criss-cross walls.", tree: false },
  { value: "snug", label: "Snug", hint: "Normal supports: hugs the model closely, uses less plastic.", tree: false },
  { value: "tree_slim", label: "Tree, slim", hint: "Tree supports: thin branches, the least plastic.", tree: true },
  { value: "tree_strong", label: "Tree, strong", hint: "Tree supports: thicker branches that hold up better.", tree: true },
  { value: "tree_hybrid", label: "Tree, hybrid", hint: "Tree supports: trees on overhangs, a grid under flat areas.", tree: true },
  { value: "organic", label: "Organic", hint: "Tree supports: curvy branches that touch the model in few places.", tree: true },
] as const;

export const IRONING_MODES = [
  { value: "off", label: "Off", hint: "No ironing.", slicer: "no ironing" },
  { value: "top", label: "Top surfaces", hint: "Smooths every top surface.", slicer: "top" },
  { value: "topmost", label: "Topmost only", hint: "Smooths only the highest surface.", slicer: "topmost" },
  { value: "all", label: "All solid layers", hint: "Smooths every solid layer. Slow.", slicer: "solid" },
] as const;

export const INFILL_PATTERNS = [
  { value: "grid", label: "Grid" },
  { value: "gyroid", label: "Gyroid" },
  { value: "cubic", label: "Cubic" },
  { value: "honeycomb", label: "Honeycomb" },
  { value: "triangles", label: "Triangles" },
  { value: "zig-zag", label: "Rectilinear" },
  { value: "adaptivecubic", label: "Adaptive cubic" },
  { value: "lightning", label: "Lightning" },
] as const;

export const BRIM_MODES = [
  { value: "auto_brim", label: "Auto" },
  { value: "no_brim", label: "None" },
  { value: "outer_only", label: "Outer" },
  { value: "brim_ears", label: "Ears" },
] as const;

export const SCARF_MODES = [
  { value: "none", label: "Off", hint: "Standard seam at each wall start." },
  { value: "external", label: "Outer walls", hint: "Ramps the outer-wall seam to make it less visible." },
  { value: "all", label: "All walls", hint: "Ramps the seam on every wall." },
] as const;

/** What each part of a print can be printed in, on a plate of several colours: its key in the slicer. */
export const FEATURE_FILAMENTS = [
  { key: "walls", slicer: "wall_filament", label: "Walls" },
  { key: "infill", slicer: "sparse_infill_filament", label: "Infill" },
  { key: "solidInfill", slicer: "solid_infill_filament", label: "Solid infill" },
  { key: "support", slicer: "support_filament", label: "Supports" },
  { key: "supportInterface", slicer: "support_interface_filament", label: "Support interface" },
  { key: "primeTower", slicer: "wipe_tower_filament", label: "Prime tower" },
] as const;
export type FeatureFilament = (typeof FEATURE_FILAMENTS)[number]["key"];

export const BED_TYPES = ["Textured PEI Plate", "Cool Plate", "Engineering Plate", "High Temp Plate"] as const;

export type BedType = (typeof BED_TYPES)[number];
/** The sheet a printer is assumed to have unless told otherwise. */
export const DEFAULT_BED_TYPE: BedType = "Textured PEI Plate";
/** A known bed type, or the default for blank or unknown ones. */
export const bedTypeOf = (v: string | null | undefined): BedType => BED_TYPES.find((b) => b === v) ?? DEFAULT_BED_TYPE;

const values = <T extends readonly { value: string }[]>(list: T) =>
  list.map((o) => o.value) as unknown as [T[number]["value"], ...T[number]["value"][]];

export const PrintSettingsSchema = z.object({
  wallLoops: z.number().int().min(1).max(12),
  topShells: z.number().int().min(0).max(20),
  bottomShells: z.number().int().min(0).max(20),
  infillDensity: z.number().int().min(0).max(100),
  infillPattern: z.enum(values(INFILL_PATTERNS)),
  support: z.enum(values(SUPPORT_MODES)),
  supportAngle: z.number().int().min(0).max(90),
  supportBuildPlateOnly: z.boolean(),
  brim: z.enum(values(BRIM_MODES)),
  brimWidth: z.number().min(0).max(30),
  raftLayers: z.number().int().min(0).max(10),
  /*
   * Seams and several colours. Missing (plates from before them): the process preset's own value.
   */
  /** Scarf seam: where the seam ramps in instead of starting in one spot. */
  scarf: z.enum(values(SCARF_MODES)).optional(),
  /** Only where the seam would show (on smooth, steep walls), not in corners. */
  scarfConditional: z.boolean().optional(),
  /** Conditional: corners sharper than this angle hide the seam, so they get no scarf. */
  scarfAngle: z.number().int().min(0).max(180).optional(),
  /** How long the ramp is, mm. */
  scarfLength: z.number().min(0).max(100).optional(),
  /** How many steps the ramp climbs in. */
  scarfSteps: z.number().int().min(1).max(100).optional(),
  scarfInnerWalls: z.boolean().optional(),
  /*
   * Supports and finish. Missing: the process preset's own value.
   */
  supportStyle: z.enum(values(SUPPORT_STYLES)).optional(),
  /** Gap between a support's top and the model, mm (support_top_z_distance). */
  supportTopGap: z.number().min(0).max(1).optional(),
  /** Dense layers at the top of the support (support_interface_top_layers). */
  supportInterfaceLayers: z.number().int().min(0).max(10).optional(),
  /** Gap between supports and the model's sides, mm (support_object_xy_distance). */
  supportObjectGap: z.number().min(0).max(5).optional(),
  /** Layer height, mm. The first layer has its own setting and is left alone. */
  layerHeight: z.number().min(0.04).max(0.6).optional(),
  ironing: z.enum(values(IRONING_MODES)).optional(),
  /** Several colours: a tower beside the print that cleans the nozzle at each change. */
  primeTower: z.boolean().optional(),
  primeTowerWidth: z.number().min(5).max(100).optional(),
  /** -1: the slicer picks. */
  primeTowerBrim: z.number().min(-1).max(20).optional(),
  /** The tower's front-left corner on the bed, mm. Missing: the slicer's spot. */
  primeTowerX: z.number().min(-50).max(1000).optional(),
  primeTowerY: z.number().min(-50).max(1000).optional(),
  /** Where two filaments meet inside a part, beams of each reach into the other so they hold together. */
  interlocking: z.boolean().optional(),
  interlockingWidth: z.number().min(0.1).max(5).optional(),
  interlockingDepth: z.number().int().min(1).max(20).optional(),
  interlockingLayers: z.number().int().min(1).max(20).optional(),
  /** The plate's colour slot (from 1) each part of the print is printed in; 0 or missing: each object's own. */
  featureFilaments: z.partialRecord(z.enum(FEATURE_FILAMENTS.map((f) => f.key) as [FeatureFilament, ...FeatureFilament[]]), z.number().int().min(0).max(16)).optional(),
});

export type PrintSettings = z.infer<typeof PrintSettingsSchema>;

/** Matches the stock 0.20 mm Standard profile, so "no changes" means no changes. */
export const DEFAULT_SETTINGS: PrintSettings = {
  wallLoops: 2,
  topShells: 5,
  bottomShells: 3,
  infillDensity: 15,
  infillPattern: "grid",
  support: "off",
  supportAngle: 30,
  supportBuildPlateOnly: false,
  brim: "auto_brim",
  brimWidth: 5,
  raftLayers: 0,
};

/** Plain settings → Bambu process keys, as strings the way presets store them. */
export function toBambuOverrides(s: PrintSettings): Record<string, string> {
  const support: Record<PrintSettings["support"], Record<string, string>> = {
    off: { enable_support: "0" },
    auto: { enable_support: "1", support_type: "normal(auto)" },
    tree: { enable_support: "1", support_type: "tree(auto)" },
    painted: { enable_support: "1", support_type: "normal(manual)" },
    "painted-tree": { enable_support: "1", support_type: "tree(manual)" },
  };
  return {
    wall_loops: String(s.wallLoops),
    top_shell_layers: String(s.topShells),
    bottom_shell_layers: String(s.bottomShells),
    sparse_infill_density: `${s.infillDensity}%`,
    sparse_infill_pattern: s.infillPattern,
    ...support[s.support],
    support_threshold_angle: String(s.supportAngle),
    support_on_build_plate_only: s.supportBuildPlateOnly ? "1" : "0",
    brim_type: s.brim,
    brim_width: String(s.brimWidth),
    raft_layers: String(s.raftLayers),
    ...extraOverrides(s),
  };
}

/** The seam and several-colour settings a plate sets; what it leaves out stays the preset's. */
function extraOverrides(s: PrintSettings): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (key: string, value: string | number | boolean | undefined) => {
    if (value !== undefined) out[key] = typeof value === "boolean" ? (value ? "1" : "0") : String(value);
  };
  put("seam_slope_type", s.scarf);
  put("seam_slope_conditional", s.scarfConditional);
  put("scarf_angle_threshold", s.scarfAngle);
  put("seam_slope_min_length", s.scarfLength);
  put("seam_slope_steps", s.scarfSteps);
  put("seam_slope_inner_walls", s.scarfInnerWalls);
  put("support_style", s.supportStyle);
  put("support_top_z_distance", s.supportTopGap === undefined ? undefined : round(s.supportTopGap));
  put("support_interface_top_layers", s.supportInterfaceLayers);
  put("support_object_xy_distance", s.supportObjectGap === undefined ? undefined : round(s.supportObjectGap));
  put("layer_height", s.layerHeight === undefined ? undefined : round(s.layerHeight));
  put("ironing_type", IRONING_MODES.find((m) => m.value === s.ironing)?.slicer);
  put("enable_prime_tower", s.primeTower);
  put("prime_tower_width", s.primeTowerWidth);
  put("prime_tower_brim_width", s.primeTowerBrim);
  put("wipe_tower_x", s.primeTowerX === undefined ? undefined : round(s.primeTowerX));
  put("wipe_tower_y", s.primeTowerY === undefined ? undefined : round(s.primeTowerY));
  put("interlocking_beam", s.interlocking);
  put("interlocking_beam_width", s.interlockingWidth);
  put("interlocking_depth", s.interlockingDepth);
  put("interlocking_beam_layer_count", s.interlockingLayers);
  for (const f of FEATURE_FILAMENTS) put(f.slicer, s.featureFilaments?.[f.key]);
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** The process keys a plate's feature filaments go in: the slicer renumbers them with the colour slots. */
export const FEATURE_FILAMENT_KEYS: readonly string[] = FEATURE_FILAMENTS.map((f) => f.slicer);

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const toNumber = (v: unknown) => {
  const raw = first(v);
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const n = Number.parseFloat(String(raw));
  return Number.isFinite(n) ? n : null;
};
const toInt = (v: unknown, min: number, max: number) => {
  const n = toNumber(v);
  return n === null ? null : Math.min(max, Math.max(min, Math.round(n)));
};

/** Other slicers' infill names → the closest of ours. */
const PATTERN_ALIASES: Record<string, PrintSettings["infillPattern"]> = {
  rectilinear: "zig-zag",
  line: "zig-zag",
  alignedrectilinear: "zig-zag",
  "zig-zag": "zig-zag",
  crosshatch: "grid",
  concentric: "grid",
  "3dhoneycomb": "honeycomb",
  tpmsd: "gyroid",
  tpmsfk: "gyroid",
  supportcubic: "cubic",
  quartercubic: "cubic",
};

/**
 * The reverse of toBambuOverrides: what a process preset (its keys resolved
 * through its inherits chain, as strings or one-item lists) says, in the plain
 * settings. Anything missing or unreadable keeps `base` (the stock defaults).
 */
export function settingsFromPreset(raw: Record<string, unknown>, base: PrintSettings = DEFAULT_SETTINGS): PrintSettings {
  const out: PrintSettings = { ...base };
  out.wallLoops = toInt(raw.wall_loops, 1, 12) ?? out.wallLoops;
  out.topShells = toInt(raw.top_shell_layers, 0, 20) ?? out.topShells;
  out.bottomShells = toInt(raw.bottom_shell_layers, 0, 20) ?? out.bottomShells;
  out.infillDensity = toInt(raw.sparse_infill_density, 0, 100) ?? out.infillDensity;
  const pattern = String(first(raw.sparse_infill_pattern) ?? "").toLowerCase();
  const known = INFILL_PATTERNS.find((p) => p.value === pattern)?.value;
  out.infillPattern = known ?? PATTERN_ALIASES[pattern] ?? out.infillPattern;

  const enable = String(first(raw.enable_support) ?? "");
  if (enable === "0" || enable === "false") out.support = "off";
  else if (enable === "1" || enable === "true") {
    const type = String(first(raw.support_type) ?? "normal(auto)").toLowerCase();
    // Hand-painted only: painted (normal) or painted trees; otherwise tree or normal.
    out.support = type.includes("manual") ? (type.startsWith("tree") ? "painted-tree" : "painted") : type.startsWith("tree") ? "tree" : "auto";
  }
  out.supportAngle = toInt(raw.support_threshold_angle, 0, 90) ?? out.supportAngle;
  const plateOnly = String(first(raw.support_on_build_plate_only) ?? "");
  if (plateOnly === "1" || plateOnly === "true") out.supportBuildPlateOnly = true;
  else if (plateOnly === "0" || plateOnly === "false") out.supportBuildPlateOnly = false;
  const brim = String(first(raw.brim_type) ?? "");
  out.brim = BRIM_MODES.find((b) => b.value === brim)?.value ?? (brim === "inner_only" || brim === "outer_and_inner" ? "outer_only" : out.brim);
  const width = toNumber(raw.brim_width);
  if (width !== null) out.brimWidth = Math.min(30, Math.max(0, width));
  out.raftLayers = toInt(raw.raft_layers, 0, 10) ?? out.raftLayers;
  // Seams and several colours: only what the preset says, so a plate starts from its process.
  const flag = (v: unknown) => {
    const t = String(first(v) ?? "");
    return t === "1" || t === "true" ? true : t === "0" || t === "false" ? false : undefined;
  };
  const scarf = String(first(raw.seam_slope_type) ?? "");
  if (SCARF_MODES.some((m) => m.value === scarf)) out.scarf = scarf as PrintSettings["scarf"];
  out.scarfConditional = flag(raw.seam_slope_conditional) ?? out.scarfConditional;
  out.scarfAngle = toInt(raw.scarf_angle_threshold, 0, 180) ?? out.scarfAngle;
  const length = toNumber(raw.seam_slope_min_length);
  if (length !== null) out.scarfLength = Math.min(100, Math.max(0, length));
  out.scarfSteps = toInt(raw.seam_slope_steps, 1, 100) ?? out.scarfSteps;
  out.scarfInnerWalls = flag(raw.seam_slope_inner_walls) ?? out.scarfInnerWalls;
  const style = String(first(raw.support_style) ?? "");
  if (SUPPORT_STYLES.some((m) => m.value === style)) out.supportStyle = style as PrintSettings["supportStyle"];
  const topGap = toNumber(raw.support_top_z_distance);
  if (topGap !== null) out.supportTopGap = Math.min(1, Math.max(0, topGap));
  out.supportInterfaceLayers = toInt(raw.support_interface_top_layers, 0, 10) ?? out.supportInterfaceLayers;
  const sideGap = toNumber(raw.support_object_xy_distance);
  if (sideGap !== null) out.supportObjectGap = Math.min(5, Math.max(0, sideGap));
  const height = toNumber(raw.layer_height);
  if (height !== null && height >= 0.04) out.layerHeight = Math.min(0.6, height);
  const ironing = IRONING_MODES.find((m) => m.slicer === String(first(raw.ironing_type) ?? ""));
  if (ironing) out.ironing = ironing.value;
  out.primeTower = flag(raw.enable_prime_tower) ?? out.primeTower;
  const tower = toNumber(raw.prime_tower_width);
  if (tower !== null && tower >= 5) out.primeTowerWidth = Math.min(100, tower);
  const towerBrim = toNumber(raw.prime_tower_brim_width);
  if (towerBrim !== null) out.primeTowerBrim = Math.min(20, Math.max(-1, towerBrim));
  out.interlocking = flag(raw.interlocking_beam) ?? out.interlocking;
  const beam = toNumber(raw.interlocking_beam_width);
  if (beam !== null && beam >= 0.1) out.interlockingWidth = Math.min(5, beam);
  out.interlockingDepth = toInt(raw.interlocking_depth, 1, 20) ?? out.interlockingDepth;
  out.interlockingLayers = toInt(raw.interlocking_beam_layer_count, 1, 20) ?? out.interlockingLayers;
  return out;
}

/** The slicers' own values where a process preset does not say (Bambu Studio 2 and Orca agree). */
export const SEAM_AND_COLOUR_DEFAULTS = {
  scarf: "none",
  scarfConditional: false,
  scarfAngle: 155,
  scarfLength: 10,
  scarfSteps: 10,
  scarfInnerWalls: false,
  primeTower: true,
  primeTowerWidth: 35,
  primeTowerBrim: -1,
  interlocking: false,
  interlockingWidth: 0.8,
  interlockingDepth: 2,
  interlockingLayers: 2,
} as const satisfies Partial<PrintSettings>;

/** One line for lists: "2 walls · 15% grid · tree supports · auto brim". */
export function describeSettings(s: PrintSettings) {
  const parts = [`${s.wallLoops} walls`, `${s.infillDensity}% ${INFILL_PATTERNS.find((p) => p.value === s.infillPattern)?.label.toLowerCase() ?? s.infillPattern}`];
  parts.push(s.support === "off" ? "no supports" : `${SUPPORT_MODES.find((m) => m.value === s.support)?.label.toLowerCase()} supports`);
  if (s.raftLayers > 0) parts.push(`${s.raftLayers}-layer raft`);
  else parts.push(`${BRIM_MODES.find((b) => b.value === s.brim)?.label.toLowerCase()} brim`);
  return parts.join(" · ");
}

/**
 * Where a job's copies sit on the plate. Every copy shares the orientation
 * and the support paint; each has its own matrix, so its own spot.
 *
 * A matrix is a column-major 4×4: canonical mesh (mm, Z up) → bed (mm, Z up,
 * front-left origin).
 */
export type PlateObjectPlacement = {
  /** One per copy. Missing on plates made before copies had their own spots. */
  matrices?: number[][];
  /** Older plates: one matrix for the job; the slicer spread the copies out. */
  matrix?: number[];
  paint: { enforce: number[]; block: number[] };
};

/** One matrix per copy the plate knows the spot of (just one for older plates). */
export function copyMatrices(placement: PlateObjectPlacement): number[][] {
  if (placement.matrices?.length) return placement.matrices;
  return placement.matrix ? [placement.matrix] : [];
}
