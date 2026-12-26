import type { RunFilament } from "./history";
import type { PrinterBed } from "./geometry/printers";
import type { ModelFormat } from "./geometry/types";
import type { PrinterState } from "./printer-state";
import type { Accent, PrinterLook } from "./printer-look";
import type { PrintSettings } from "./print-settings";
import type { CopyState, Counts, JobFilter, JobStatus } from "./progress";
import type { JobState, PlateStatus, SettableJobState, SettablePlateStatus } from "./status";

/*
 * Everything the server sends the screens and takes from them, in one place.
 * Dates are ISO strings. `id`s are UUIDs; `code`s are the short names people
 * read (U-XXXX, M-XXXX, J-XXXXX, J-XXXXX-2, P-XXXXX, P-XXXXX-07). URLs use codes,
 * except for parts, which use their id.
 */

export type Role = "admin" | "maker" | "member";
export type Size3 = { x: number; y: number; z: number };

/* ---------- people ---------- */

export type Me = { id: string; code: string; name: string; email: string; role: Role; buddyOn: boolean; avatar: string; avatarLocked: boolean };

/** A test account on the sign-in screen. */
export type Account = { id: string; code: string; name: string; role: Role; demo: boolean };

export type SignInInput = { user: string /* id or code */ };

/** "pick": the test accounts list. "zitadel": the sign-in is on Zitadel's own page. */
export type SignInMode = { mode: "pick" | "zitadel" };
export type MeInput = { buddyOn: boolean };

/** Who someone is, wherever a person is shown. Their creature grows from `avatar`. */
export type Person = { id: string; code: string; name: string; avatar: string };

export type AvatarInput = { seed: string };

/* ---------- roles (Settings, admins only) ---------- */

/** Where roles are kept: Zitadel (with a service token), this database, or Zitadel without a token (look only). */
export type RoleSource = "zitadel" | "local" | "readonly";
export type RoleRow = {
  /** What PUT /api/roles/:key takes: the local user id, or `z:<zitadelUserId>` for someone with a grant who never signed in here. */
  key: string;
  /** The local user id; null if they never signed in. */
  userId: string | null;
  name: string;
  email: string;
  code: string | null;
  /** Creature seed. */
  avatar: string;
  role: "admin" | "maker";
  signedIn: boolean;
};
export type RolesView = { source: RoleSource; admins: RoleRow[]; makers: RoleRow[]; consoleUrl: string | null };
export type RolePerson = { id: string; code: string; name: string; email: string; avatar: string; role: Role };
export type RoleInput = { role: Role };

/* ---------- uploads ---------- */

/** A file on the models volume, not yet part of a job. */
export type Upload = {
  id: string;
  /** The model to draw and slice: "models/<uuid>.stl" or ".3mf". A STEP file is stored converted to a 3MF here. */
  path: string;
  name: string;
  bytes: number;
  format: ModelFormat;
  /** The STEP file as uploaded ("models/<uuid>.step", same uuid as `path`), when `path` was made from one. */
  source?: string | null;
};
/** One separate body of a model file (a STEP solid, a 3MF object, a loose shell of an STL). */
export type Piece = { name: string; size: Size3; triangles: number };
/** A part's pieces, in file order. `more`: pieces past the ones listed (too many to split). */
export type PartPieces = { pieces: Piece[]; more: number };
/**
 * Split to objects: the whole part is retired and each piece becomes a part of the same print.
 * `whole` is the retired part (for undo); `plates` the saved plates that held it and now hold the pieces.
 */
export type SplitResult = { job: JobView; whole: PartView; pieces: PartView[]; plates: string[] };
/** Undoing a split: the pieces are retired and the whole is back. */
export type JoinResult = { job: JobView; whole: PartView; pieces: PartView[]; plates: string[] };
export type WeighInput = { material?: string };
export type Weighed = { grams: number | null; size: Size3 | null };

/* ---------- jobs ---------- */

export type PlateRef = { code: string; status: PlateStatus };

/** Where one copy of a part is. */
export type CopyView = {
  state: CopyState;
  /** The plate it is on, or null while it waits. */
  plate: PlateRef | null;
  /** "P-XXXXX-07", or null while it waits. */
  objectCode: string | null;
  /** Printed outside the portal by an admin: a printed copy with no plate. */
  byHand?: boolean;
};

export type PartView = {
  id: string;
  /** "J-7K3QX-2" */
  code: string;
  n: number;
  jobCode: string;
  modelName: string;
  modelFormat: ModelFormat;
  modelBytes: number;
  size: Size3 | null;
  /** One copy. Null while it is being weighed, or if that failed. */
  grams: number | null;
  weighing: boolean;
  quantity: number;
  /** Copies an admin printed outside the portal. Already counted in counts.printed. */
  printedByHand: number;
  material: string;
  colourName: string;
  colourHex: string;
  /** Null until a browser has drawn it (in the part's colour). */
  pictureUrl: string | null;
  /** The file as uploaded. */
  modelUrl: string;
  /** Binary STL in the triangle order plates paint by. Needs the slicer. */
  meshUrl: string;
  /** The STEP file it was uploaded as, to download; null when the model itself was uploaded. */
  sourceUrl: string | null;
  counts: Counts;
  /** One entry per copy: printed first, then printing, planned, waiting. */
  copies: CopyView[];
  /** The plates it is on, failed and taken-apart ones included, with how many copies. */
  plates: Array<PlateRef & { copies: number }>;
  /** An admin would not print this file, and why. Its copies count for nothing. */
  rejected: { reason: string; at: string } | null;
};

export type JobView = {
  id: string;
  /** "J-7K3QX" */
  code: string;
  title: string;
  note: string;
  state: JobState;
  status: JobStatus;
  /** Why an admin rejected the whole print, if they said (files rejected one by one carry their own reasons). */
  remarks: string | null;
  owner: Person;
  parts: PartView[];
  /** All parts together. */
  counts: Counts;
  /** 1 for next up; null unless it is in the queue (approved, with copies not yet on a printer). */
  place: number | null;
  /** Every plate any part is on (not taken-apart ones), oldest first. */
  plates: PlateRef[];
  grams: number | null;
  demo: boolean;
  createdAt: string;
  updatedAt: string;
  /** When the last copy was printed, or an admin marked it done. */
  doneAt: string | null;
};

export type JobSort = "newest" | "oldest" | "title" | "owner" | "status";

export type JobQuery = {
  /** "mine" for everyone; "all" for admins only. */
  scope?: "mine" | "all";
  status?: JobFilter;
  /** Title, owner name, model name, job or part code. */
  q?: string;
  /** Owner's user code. */
  owner?: string;
  material?: string;
  colour?: string;
  sort?: JobSort;
  /** From 1. */
  page?: number;
};

export type JobPage = {
  items: JobView[];
  total: number;
  page: number;
  pageSize: number;
  /** How many jobs each filter holds, with the search and other filters applied. */
  counts: Record<JobFilter, number>;
};

export type NewPartInput = {
  upload: Upload;
  quantity: number;
  material: string;
  colourName: string;
  size?: Size3 | null;
  grams?: number | null;
};

/** `direct`: from the Slicer, by a maker or admin. It skips review and is in the queue at once. Ignored for members. */
export type NewJobInput = { title: string; note: string; parts: NewPartInput[]; direct?: boolean };
/** More files for one of your own Slicer prints. */
export type AddPartsInput = { parts: NewPartInput[] };

/**
 * Admins: approve ("active" from review), back to "review", reject (needs
 * remarks), mark done, or cancel ("withdrawn"). Owners: only cancel
 * ("withdrawn"), while nothing is on a plate.
 */
export type JobUpdate = { state: SettableJobState; remarks?: string };

/** Admins: reject one file of a job, with words for its owner if they like. */
export type PartRejection = { reason?: string };

export type PartUpdate = { quantity?: number; material?: string; colourName?: string };

/* ---------- the queue (everyone sees it; no names, no times) ---------- */

export type QueueRow = {
  code: string;
  title: string;
  /** Your own. */
  mine: boolean;
  /** Copies of it in this section. */
  copies: number;
};

export type QueueView = {
  stats: {
    /** Jobs in the queue: approved, with copies not yet on a printer. */
    inQueue: number;
    /** Their copies not yet on a printer, across all of them. */
    partsWaiting: number;
    /** New prints an admin has not checked yet. */
    inReview: number;
    /** Plates on a printer right now. */
    printingNow: number;
    /** Jobs finished in the last 7 days. */
    doneThisWeek: number;
  };
  printing: QueueRow[];
  /** In the queue, front first. */
  waiting: Array<QueueRow & { place: number }>;
  /** Waiting for an admin to check them, oldest first. */
  review: QueueRow[];
  /**
   * Done, rejected or cancelled in the last 7 days, newest first. After a
   * week a print drops off the queue (it stays in My prints and All prints).
   */
  completed: Array<QueueRow & { status: FinishedStatus }>;
};

/** How a print left the queue. */
export type FinishedStatus = "done" | "rejected" | "withdrawn";

/* ---------- plates (admins) ---------- */

export type PrinterRef = { id: string; code: string; name: string; bed: PrinterBed; connected: boolean; accent: Accent; look: PrinterLook; maintenance: boolean };

export type PlateItemView = {
  partId: string;
  partCode: string;
  jobCode: string;
  jobTitle: string;
  modelName: string;
  owner: Person;
  /** Copies of it on this plate, extra ones included. */
  copies: number;
  /** Of those, extra copies beyond what its job asked for (reprints). */
  extras: number;
  quantity: number;
  colourHex: string;
  pictureUrl: string | null;
};

export type PlateProgressView = { percent: number | null; layer: number | null; totalLayers: number | null; remainingMinutes: number | null };

export type PlateView = {
  id: string;
  /** "P-4HD2Q" */
  code: string;
  /** "Untitled", "Untitled (1)"…: unique among plates. Shown above the code. */
  name: string;
  status: PlateStatus;
  revision: number;
  printer: PrinterRef;
  filament: string;
  colourName: string;
  colourHex: string;
  processPreset: string;
  filamentPreset: string;
  /** Whose colour settings it is sliced with: null follows the loaded spool, "none" uses none, else a colour id. */
  spoolColourId: string | null;
  /** Which nozzle or toolhead prints it (H2: 0 right, 1 left; toolchanger: 0 is T1). Null: the printer's default. */
  extruder: number | null;
  /** The nozzle size in mm it is sliced for, when not the printer's own. Null: the printer's own. */
  nozzle: string | null;
  /** The nozzles that reach every part of it, from its last slice (an H2C's left-only strip). Null: any. */
  reach: number[] | null;
  /** Every filament it prints with, slot 1 first. One entry on a one-colour plate. */
  filaments: PlateFilament[];
  bedType: string;
  settings: PrintSettings;
  notes: string;
  grams: number | null;
  seconds: number | null;
  supportUsed: boolean | null;
  hasFile: boolean;
  /** The pictures the printer shows on its screen are kept (drawn by the browser; see ensurePrinterPicture). */
  hasPrinterPicture: boolean;
  /** Objects can still be moved, added or removed. */
  editable: boolean;
  demo: boolean;
  taskName: string | null;
  /** Why slicing failed, and the slicer's own words. */
  error: string | null;
  errorDetail: string | null;
  /** Why the printer stopped. */
  printError: string | null;
  /** "Send to print" was asked for: it goes to the printer as soon as it is sliced. */
  sendQueued: boolean;
  /** Why that automatic send did not happen (the plate stays ready). */
  sendError: string | null;
  progress: PlateProgressView | null;
  pictureUrl: string | null;
  items: PlateItemView[];
  objectCount: number;
  createdBy: Person;
  createdAt: string;
  slicedAt: string | null;
  sentAt: string | null;
  finishedAt: string | null;
};

/**
 * One filament a plate prints with: filament slot n (counted from 1) in the
 * slicer is `filaments[n - 1]`. A one-colour plate has exactly one, the same
 * as its `filament`, `colourName`, `colourHex` and `filamentPreset`.
 */
export type PlateFilament = {
  material: string;
  colourName: string;
  colourHex: string;
  /** The filament profile it is sliced with. */
  profile: string;
  /** Whose colour settings: null follows the loaded spool, "none" uses none, else a colour id. */
  spoolColourId?: string | null;
  /** Bambu: the AMS tray it feeds from (an ams_mapping index). Null: not tied to a tray (picked at send, or no AMS). */
  tray: number | null;
  /** The nozzle (H2: 0 right, 1 left) or toolhead (U1: 0 is T1) it prints with. Null: the slicer's choice. */
  extruder: number | null;
  /** H2C: the hotend picked for it (a rack id from the printer's report), when one was. */
  hotend?: number | null;
};

/**
 * Colour painted on a part (H2C and U1 plates only): the slot the whole part
 * prints in, and the triangles painted in other slots, keyed by slot number
 * ("2": [...]). Same canonical triangle order as support paint.
 */
export type ColourPaint = { base: number; slots: Record<string, number[]> };

/** Everything painted on one part on a plate, shared by every copy of it. */
export type PartPaint = { enforce: number[]; block: number[]; colour?: ColourPaint };

/** `extra`: a copy beyond what its job asked for (a reprint). */
export type PlateObjectView = { id: string; code: string; n: number; partId: string; matrix: number[]; extra: boolean };

/** One plate, with every object and where it sits. */
export type PlateDetail = PlateView & {
  parts: Array<{
    partId: string;
    partCode: string;
    jobCode: string;
    title: string;
    modelFormat: ModelFormat;
    meshUrl: string;
    colourHex: string;
    paint: PartPaint;
    objects: PlateObjectView[];
  }>;
};

/**
 * Where a plate's slice is up to (GET /api/plates/:code/slicing).
 *   waiting  queued in the slicer (or about to be), `ahead` in front of it
 *   slicing  the slicer is on it: `percent` and `stage`
 *   done     sliced: there is a file to preview
 *   failed   slicing failed: `stage` says why
 *   idle     not slicing, and never sliced
 *   demo     a demo plate that only pretends to be slicing
 */
export type SlicingState = "waiting" | "slicing" | "done" | "failed" | "idle" | "demo";

export type SlicingView = {
  state: SlicingState;
  /** Slices in front of it in the slicer, the running one included. Null when not known. */
  ahead: number | null;
  percent: number | null;
  stage: string | null;
  /** When it joined the slicer's queue. */
  queuedAt: string | null;
  /** When the slicer started on it. Null while it waits. */
  startedAt: string | null;
  /** The slicer reported the percent itself (true) or it is estimated from time (false). */
  real: boolean | null;
};

/**
 * One part on a plate. The last `extras` of its matrices are extra copies,
 * beyond what its job asked for (a reprint): they need no waiting copies and
 * do not count towards the job. Only for jobs in the queue or done.
 */
export type PlatePartInput = { partId: string; paint: PartPaint; matrices: number[][]; extras?: number };

/** What happens once a plate is saved: keep it unsliced, slice it (the default), or slice it and send it to its printer. */
export type AfterSave = "save" | "slice" | "send";

export type NewPlateInput = {
  printerCode: string;
  processPreset: string;
  filamentPreset: string;
  /** Whose colour settings to slice with: missing or null follows the loaded spool, "none" uses none, else a colour id. */
  spoolColourId?: string | null;
  /** Which nozzle or toolhead: the printer's own index from 0. Missing or null: its default; ignored by one-nozzle printers. */
  extruder?: number | null;
  /** The nozzle size in mm, one of the printer's `nozzles`. Missing or null: the printer's own. */
  nozzle?: string | null;
  filament: string;
  colourName: string;
  /**
   * Several colours (H2C and U1 plates): every filament, slot 1 first. Slot 1 must agree with `filament`,
   * `colourName` and `filamentPreset`. Missing: one filament, made from those.
   */
  filaments?: PlateFilament[];
  bedType: string;
  settings: PrintSettings;
  notes: string;
  parts: PlatePartInput[];
  /** Blank or missing: "Untitled". A name in use gets " (1)", " (2)"… */
  name?: string;
  after?: AfterSave;
  /** With after "send": how to start the print. */
  send?: SendInput;
};

/** Several plates at once: one per material and colour. */
export type NewPlatesInput = { plates: NewPlateInput[] };

/** Edit: the whole plate as it should be now. It is sliced again, unless `after` is "save". */
export type PlateUpdate = NewPlateInput;

export type PlateStatusInput = {
  status: SettablePlateStatus;
  /** Why it failed (300 characters at most). Only used with "failed". */
  reason?: string;
};
export type SendInput = {
  amsTray: number | null;
  bedLevelling: boolean;
  flowCali: boolean;
  timelapse: boolean;
  /**
   * The nozzle or toolhead to print with, the printer's own index from 0
   * (H2: 0 right, 1 left; toolchanger: 0 is T1). When it is not the one the
   * plate was sliced for, it is sliced again for it first, then sent.
   * Missing: the plate's own.
   */
  extruder?: number | null;
  /**
   * H2C: the nozzle each filament prints with, one per plate filament in slot order (tray and hotend may be
   * changed too). A filament moved to the other side (left/right) means slicing it again first.
   */
  filaments?: Array<{ tray: number | null; extruder: number | null; hotend?: number | null }>;
};
/**
 * POST /plates/:code/send answers the plate as before, plus `warning`: set when
 * the chosen AMS tray holds a different filament profile or colour than the plate
 * was sliced with ("That spool looks like X in Red, but this plate was sliced with
 * Y in Black. Slice it again to match?"). The send is not blocked; offer to re-slice.
 */
export type SendResult = PlateDetail & { warning: string | null };
/** PATCH /plates/:code. Blank is "Untitled"; a name in use gets " (1)", " (2)"… */
export type PlateRename = { name: string };
/**
 * POST /plates/arrange (admin): lay objects out on a printer's bed with its
 * slicer's own arranger (Bambu Studio or OrcaSlicer), run through its command
 * line. Nothing is saved.
 */
export type ArrangeInput = {
  printerCode: string;
  /** May the arranger turn objects round the vertical to fit them better? Tilts are always kept. */
  rotate: boolean;
  /** The space left between objects, in mm. Missing: the slicer service's own (8 mm). */
  spacing?: number;
  /** The plate's print settings: supports and brim need more room, and the arranger is told them. */
  settings?: PrintSettings;
  /** Every object on the plate: a key of the caller's own, its part, and where it is now (raw mesh → plate, as in PlatePartInput.matrices). */
  objects: Array<{ key: string; partId: string; matrix: number[] }>;
};
/** Where each object goes (raw mesh → plate, same convention as the input). `left` names the keys that did not fit on the bed. */
export type ArrangeResult = { placements: Array<{ key: string; matrix: number[] }>; left: string[]; /** The space really left, in mm: more than asked when supports or a brim need it. */ spacing?: number };
/** POST /plates/orient: objects to turn the way the printer's slicer thinks they print best (raw mesh → plate, as in ArrangeInput). */
export type OrientInput = { printerCode: string; objects: Array<{ key: string; partId: string; matrix: number[] }> };
/** Each object's matrix once turned. Only the turn is meant to be kept: the plate builder leaves objects where they stand. */
export type OrientResult = { placements: Array<{ key: string; matrix: number[] }> };
/** POST /plates/:code/slice, for a plate not sliced yet: with `send`, it goes to its printer once sliced. */
export type SliceInput = { send?: SendInput };
/** A part of a printed plate that could not come along when it was printed again, and why. */
export type LeftOut = { partCode: string; jobCode: string; title: string; why: string };
/**
 * POST /plates/:code/again: a new plate of extra copies of a printed one.
 * With every part kept it reuses the slice and is ready; with any `left`
 * out it is sliced again (`resliced`).
 */
export type PrintAgainResult = { plate: PlateDetail; left: LeftOut[]; resliced: boolean };
export type ControlInput = { action: "pause" | "resume" | "stop" };

/* ---------- printers (admins) ---------- */

export type PrinterView = {
  id: string;
  /** "M-7K3Q" */
  code: string;
  name: string;
  model: string;
  brand: string;
  engine: PrinterEngine;
  link: PrinterLinkKind;
  nozzle: string;
  /** The sizes plates can be sliced for (always has `nozzle`). Only more than one on a printer that cannot report its nozzle. */
  nozzles: string[];
  /** It says what nozzle is on (a Bambu, a U1's toolheads), so the size follows what it reports and is not chosen. */
  reportsNozzle: boolean;
  machinePreset: string;
  accent: Accent;
  look: PrinterLook;
  bed: PrinterBed;
  bedType: string;
  host: string;
  serial: string;
  hasAccessCode: boolean;
  /** A PrusaLink or Moonraker key is saved. Never the key itself. */
  hasApiKey: boolean;
  port: number | null;
  cameraUrl: string | null;
  maintenance: { on: boolean; note: string | null; since: string | null };
  /** Has everything its link needs to be reached. */
  configured: boolean;
  /** Configured, and not under maintenance: a plate can be sent to it. */
  canSend: boolean;
  live: PrinterState | null;
  /** The plate on it now, or else the last one it printed. Null when it has printed nothing. */
  job: PrinterJobView | null;
  /** The last print started on the printer itself (not sent from here) that has ended, from the history. */
  lastOutside: OutsideRunView | null;
};

/** A print started on the printer (Bambu Studio, its screen, a USB stick), as its page shows it once it ends. */
export type OutsideRunView = {
  /** The history run, to open it there. */
  id: string;
  name: string;
  file: string | null;
  ended: PrintEnd;
  filaments: RunFilament[];
  gramsEstimated: number | null;
  gramsUsed: number | null;
  /** Where it stopped, when it did not finish. */
  percent: number | null;
  layer: number | null;
  totalLayers: number | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  /** The print's picture: the file's thumbnail, the cloud's cover, or a photo of the bed. Null when none can be had. */
  pictureUrl: string | null;
};

/** How a print ended: the Printers page says Printed, Failed or Cancelled. */
export type PrintEnd = "printed" | "failed" | "cancelled";

/** A plate as a printer's card shows it: the one on it now, or the last one it printed. */
export type PrinterJobView = {
  code: string;
  name: string;
  status: PlateStatus;
  /** How it ended. Null while it is still on the printer (sending or printing). */
  ended: PrintEnd | null;
  revision: number;
  /** The plate with its bed. A fallback for when there is no printer picture yet. */
  pictureUrl: string | null;
  /** The objects alone, filling the picture: what the card shows. */
  printerPictureUrl: string | null;
  hasPrinterPicture: boolean;
  objectCount: number;
  filament: string;
  colourName: string;
  colourHex: string;
  /** Every filament it prints with, slot 1 first: one on a one-colour plate, several when filaments are combined. */
  filaments: Array<Pick<PlateFilament, "material" | "colourName" | "colourHex">>;
  grams: number | null;
  /** How long the slicer thinks it takes. */
  seconds: number | null;
  /** What the printer is told the print is called; its reports say it back. */
  taskName: string | null;
  /** The last progress saved from the printer's reports, while it prints. */
  progress: PlateProgressView | null;
  printError: string | null;
  sentAt: string | null;
  finishedAt: string | null;
};

/** Which slicer makes the G-code for a printer. */
export type PrinterEngine = "bambu" | "orca";

/** The slicer's name, as people know it. */
export const slicerName = (engine: PrinterEngine) => (engine === "orca" ? "OrcaSlicer" : "Bambu Studio");

/** How the app talks to a printer. */
export type PrinterLinkKind = "bambu" | "moonraker" | "prusalink" | "none";

/** What the Printers page saves. Which fields count depends on the printer's link. */
export type PrinterInput = {
  host: string;
  serial?: string;
  /** Empty keeps the saved one. */
  accessCode?: string;
  /** Empty keeps the saved one. */
  apiKey?: string;
  port?: number | null;
  /** An http(s) or rtsp(s) address, or empty for none. */
  cameraUrl?: string;
  /** Bambu printers only. */
  bedType?: string;
  /** Printers that cannot report their nozzle: the sizes to offer, at least one. Others ignore it. */
  nozzles?: string[];
};

/** One model in the admin's list of printers to add. */
export type CatalogueModel = {
  engine: PrinterEngine;
  vendor: string;
  brand: string;
  model: string;
  profileModel: string;
  look: PrinterLook;
  link: PrinterLinkKind;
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

/** Adding a printer from the catalogue. `look` and `bed` only count for a Custom printer. */
export type NewPrinterInput = {
  machine: string;
  engine: PrinterEngine;
  name?: string;
  accent?: Accent;
  look?: PrinterLook;
  bed?: { width: number; depth: number; height: number };
};

export type PrinterPatch = {
  name?: string;
  accent?: Accent;
  maintenance?: { on: boolean; note?: string };
  /** Switch to the profile for this nozzle size, e.g. "0.6": the machine preset, process and bed follow. */
  nozzle?: string;
  /** The sizes on hand, for a printer that cannot say its own nozzle. */
  nozzles?: string[];
};

/** What a plate can be made with, per printer. */
export type PrintOptions = Array<{
  id: string;
  code: string;
  name: string;
  engine: PrinterEngine;
  accent: Accent;
  look: PrinterLook;
  maintenance: boolean;
  canSend: boolean;
  bed: PrinterBed;
  bedType: string;
  defaultProcess: string;
  /** The printer's own nozzle size in mm ("0.4"). */
  nozzle: string;
  /**
   * The other sizes a plate can pick, for a printer that cannot report its nozzle and has more than one size:
   * each with the profiles of the printer that do not fit that size's machine preset. Empty otherwise.
   */
  nozzleSizes: Array<{ nozzle: string; badProcesses: string[]; badFilaments: string[] }>;
  /**
   * It says what nozzle is on (a Bambu, a U1's toolheads): then `nozzleSizes` lists every size the slicer has a
   * preset for, and a plate picks among the sizes really loaded (from the live report).
   */
  reportsNozzle?: boolean;
  processes: string[];
  /** What each of those processes really sets, in plain settings (resolved through the preset's inheritance). */
  processSettings: Record<string, PrintSettings>;
  /**
   * Filament profiles: the printer's own (shared/profiles.ts) when it has any, else every stock one.
   * `mine` marks the makerspace's own; `colours` are the colour ids with their own settings: palette ids, or custom "#RRGGBB" (see profileColourFor).
   */
  filaments: Array<{ name: string; type: string; mine: boolean; colours?: string[] }>;
  /** False when the printer cannot say what is loaded: the builder must have a filament profile and colour picked. */
  reportsFilament: boolean;
  /** What each loaded tray matched (Bambu only), so the builder picks it and Send can warn when it changed. */
  trays: Array<{ tray: number; label: string; type: string | null; profileName: string | null; colourId: string | null; colourHex?: string | null; colourStops?: string[] | null; extruder?: number | null }>;
}>;

/* ---------- live updates and errors ---------- */

/** What the live-updates stream (GET /api/events) announces. */
export type Topic = "jobs" | "plates" | "printers" | "queue" | "history" | "profiles" | "users" | "filaments";

export type ApiError = {
  error: string;
  fields?: Record<string, string>;
  detail?: string;
  /** Set on 401: the browser should go to /sign-in. */
  signIn?: boolean;
  /** Set with signIn when the person had a session and it ran out. */
  ranOut?: boolean;
};
