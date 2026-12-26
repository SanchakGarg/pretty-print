import { boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, real, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";

// Relative, not "@shared/": drizzle-kit loads this file without the app's aliases.
import type { PartPaint, PartPieces, PlateFilament, SendInput } from "../../shared/api";
import type { PrinterBed } from "../../shared/geometry/printers";
import type { RunFilament, RunStatus } from "../../shared/history";
import type { PrinterLook } from "../../shared/printer-look";
import type { PrintSettings } from "../../shared/print-settings";
import { JOB_STATES, PLATE_STATUSES } from "../../shared/status";
import { uuidv7 } from "../ids";
import { secret } from "../security/secret-column";

/*
 * Every table is keyed by a UUIDv7. Things people name out loud also carry a
 * short unique code (see server/ids.ts): users U-, printers M-, jobs J-,
 * plates P-. Part and object codes are made from their job's or plate's.
 *
 * `demo` marks the seeded sample data, so `npm run seed:clear` can take it away.
 */

const id = () => uuid("id").primaryKey().$defaultFn(uuidv7);
const created = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updated = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const userRole = pgEnum("user_role", ["admin", "member", "maker"]);

export const users = pgTable("users", {
  id: id(),
  code: text("code").notNull().unique("users_code"),
  name: text("name").notNull(),
  email: text("email").notNull().unique("users_email"),
  /** Their Zitadel user id, once they have signed in through Zitadel. */
  zitadelId: text("zitadel_id").unique("users_zitadel_id"),
  role: userRole("role").notNull().default("member"),
  /** Whether their pixel creature walks around the page. */
  buddyOn: boolean("buddy_on").notNull().default(true),
  /** The seed of their chosen creature; null until they redo it (then it is the user id). Set once. */
  avatarSeed: text("avatar_seed"),
  demo: boolean("demo").notNull().default(false),
  createdAt: created(),
});

/** A signed-in browser. The id is sha256 of the cookie's value, never the value. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: created(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("sessions_user").on(t.userId)],
);

/**
 * The makerspace's printers. Connection details (host, serial, access code)
 * are filled in on the Printers page; until then plates are sliced and
 * downloadable but not sent.
 */
export const printers = pgTable("printers", {
  id: id(),
  code: text("code").notNull().unique("printers_code"),
  name: text("name").notNull(),
  /** Bambu printer model, as the presets name it: "Bambu Lab H2C". */
  model: text("model").notNull(),
  machinePreset: text("machine_preset").notNull(),
  defaultProcess: text("default_process").notNull(),
  bedType: text("bed_type").notNull().default("Textured PEI Plate"),
  host: text("host"),
  serial: text("serial"),
  /** Sealed in the database (security/keyring.ts); plain text only inside the server. */
  accessCode: secret("access_code"),
  /** The brand as the slicer's catalogue gives it: "Bambu Lab", "Voron", "Custom". */
  brand: text("brand").notNull().default("Bambu Lab"),
  /** The slicer's vendor folder for the profiles. */
  vendor: text("vendor").notNull().default("BBL"),
  engine: text("engine").notNull().default("bambu"),
  /** How the app talks to it: bambu | moonraker | prusalink | none. */
  link: text("link").notNull().default("bambu"),
  nozzle: text("nozzle").notNull().default("0.4"),
  /**
   * The nozzle sizes plates can be sliced for, for a printer that cannot report its own (always includes `nozzle`,
   * the default). A printer that reports its nozzle keeps just the one it is set to.
   */
  nozzles: jsonb("nozzles").$type<string[]>().notNull().default(["0.4"]),
  /** Whether it says what nozzle is on (a Bambu, a U1's toolheads). Worked out once after set-up, then kept. Null: not known yet. */
  reportsNozzle: boolean("reports_nozzle"),
  accent: text("accent").notNull().default("orange"),
  /** Only stored for custom printers; null means lookOf(brand, model). */
  look: jsonb("look").$type<PrinterLook>(),
  bed: jsonb("bed").$type<PrinterBed>(),
  maintenance: boolean("maintenance").notNull().default(false),
  maintenanceNote: text("maintenance_note"),
  maintenanceSince: timestamp("maintenance_since", { withTimezone: true }),
  /** Write-only: PrusaLink password or API key, or a Moonraker key. */
  apiKey: secret("api_key"),
  port: integer("port"),
  /** May carry a login in the address, so sealed like the others. */
  cameraUrl: secret("camera_url"),
  /** Where it comes on the Printers page, the same for everyone (0 first). Null: after the arranged ones, by name. */
  position: integer("position"),
  /**
   * Whether it says what filament is loaded (Bambu AMS, a U1's configured toolheads). Worked out once, from its
   * first full report after it is set up, then kept. Null: not known yet.
   */
  reportsFilament: boolean("reports_filament"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  /** Printers with the same group share one list of filament (or process) profiles; see printer_profiles. */
  filamentGroup: uuid("filament_group").notNull().defaultRandom(),
  processGroup: uuid("process_group").notNull().defaultRandom(),
  createdAt: created(),
});

export const jobState = pgEnum("job_state", JOB_STATES);

/** One request: a name, a note, and one or more parts. */
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    code: text("code").notNull().unique("jobs_code"),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    title: text("title").notNull(),
    note: text("note").notNull().default(""),
    /**
     * What the admins decided. Progress is worked out from plates (shared/progress.ts).
     * New jobs are written as "review"; the column default stays "active" because
     * Postgres cannot use a new enum value in the migration that adds it.
     */
    state: jobState("state").notNull().default("active"),
    /** Why an admin rejected the whole print, for the owner to read, if they said. */
    remarks: text("remarks"),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }),
    demo: boolean("demo").notNull().default(false),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("jobs_owner").on(t.ownerId), index("jobs_created").on(t.createdAt)],
);

export type Size3 = { x: number; y: number; z: number };

export const weighState = pgEnum("weigh_state", ["pending", "done", "failed"]);

/** One model file in a job, with how many copies and in what. */
export const jobParts = pgTable(
  "job_parts",
  {
    id: id(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    /** 1, 2, 3… within the job: the part's code is the job's code and this. */
    n: integer("n").notNull(),

    /** "models/<uuid>.stl": under MODELS_DIR, on its own volume. */
    modelPath: text("model_path").notNull(),
    modelName: text("model_name").notNull(),
    modelBytes: integer("model_bytes").notNull(),
    modelFormat: text("model_format", { enum: ["stl", "3mf"] }).notNull(),
    /** The STEP file it was converted from ("models/<uuid>.step"), kept to download. Null when the model was uploaded as it is. */
    sourcePath: text("source_path"),
    /** The model's separate pieces, worked out once. Null until then. */
    pieces: jsonb("pieces").$type<PartPieces>(),
    /** Set while the part is not in use: a whole split into pieces, or pieces joined back. Hidden everywhere but its own files. */
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    /** A piece: the whole part it was split from. */
    splitFrom: uuid("split_from").references((): AnyPgColumn => jobParts.id),
    size: jsonb("size").$type<Size3>(),
    /** Weight of one copy. */
    grams: real("grams"),
    weighState: weighState("weigh_state").notNull().default("pending"),
    weighError: text("weigh_error"),
    /** A small PNG drawn by a browser, in the part's colour. Relative to DATA_DIR. */
    thumbPath: text("thumb_path"),

    quantity: integer("quantity").notNull().default(1),
    /** Copies an admin printed outside the portal. They count as printed, with no plate. */
    printedByHand: integer("printed_by_hand").notNull().default(0),
    material: text("material").notNull(),
    colourName: text("colour_name").notNull(),
    colourHex: text("colour_hex").notNull(),
    /** An admin would not print this file: none of its copies count. Null while it is fine. */
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    /** Why, for the owner to read. */
    rejectReason: text("reject_reason"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("job_parts_job_n").on(t.jobId, t.n), index("job_parts_split_from").on(t.splitFrom)],
);

export const plateStatus = pgEnum("plate_status", PLATE_STATUSES);

export type PlateProgress = { percent: number | null; layer: number | null; totalLayers: number | null; remainingMinutes: number | null };

/** One bed's worth of copies, the settings they are sliced with, and the result. */
export const plates = pgTable(
  "plates",
  {
    id: id(),
    code: text("code").notNull().unique("plates_code"),
    printerId: uuid("printer_id")
      .notNull()
      .references(() => printers.id),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    status: plateStatus("status").notNull().default("slicing"),
    /** What admins call it. New plates start "Untitled"; a name already taken gets " (1)", " (2)"… */
    name: text("name").notNull().default("Untitled"),
    /** Goes up on every edit, so a slice of an older version is thrown away. */
    revision: integer("revision").notNull().default(1),

    processPreset: text("process_preset").notNull(),
    filamentPreset: text("filament_preset").notNull(),
    /** Whose colour settings it is sliced with: null follows the loaded spool, "none" uses none, else a colour id. */
    spoolColourId: text("spool_colour_id"),
    /** Who last asked for it to be sent to its printer. */
    sentBy: uuid("sent_by").references(() => users.id, { onDelete: "set null" }),
    /** Which nozzle or toolhead prints it, as the printer counts them from 0 (H2: 0 right, 1 left; U1: T1 is 0). Null: the printer's default. */
    extruder: integer("extruder"),
    /** The nozzle size in mm it is sliced for ("0.6"), when it is not the printer's own. Null: the printer's own. */
    nozzle: text("nozzle"),
    material: text("material").notNull(),
    colourName: text("colour_name").notNull(),
    colourHex: text("colour_hex").notNull(),
    bedType: text("bed_type").notNull(),
    settings: jsonb("settings").$type<PrintSettings>().notNull(),
    notes: text("notes").notNull().default(""),

    /** A small PNG of the plate with everything on it. Relative to DATA_DIR. */
    thumbPath: text("thumb_path"),
    /** The pictures the printer shows on its screen (Metadata/plate_1.png, 512 px, and plate_1_small.png, 128 px). */
    printPicturePath: text("print_picture_path"),
    printPictureSmallPath: text("print_picture_small_path"),

    // What the slicer made of it.
    outputPath: text("output_path"),
    outputBytes: integer("output_bytes"),
    grams: real("grams"),
    seconds: integer("seconds"),
    plateCount: integer("plate_count"),
    supportUsed: boolean("support_used"),
    warnings: jsonb("warnings").$type<Array<Record<string, string>>>(),
    /**
     * The nozzles that reach every part of it, by the printer's index, worked out from where the slicer put
     * each object and the printer's per-nozzle areas (an H2C's left-only strip). Null: any nozzle can.
     */
    reach: jsonb("reach").$type<number[]>(),
    /** Every filament it prints with, slot 1 first (several on H2C and U1 plates). Null on plates from before: one, from the columns above. */
    filaments: jsonb("filaments").$type<PlateFilament[]>(),
    error: text("error"),
    errorDetail: text("error_detail"),

    // Sending and printing. The task name is what the printer reports back as
    // subtask_name, which is how its reports are matched to this plate.
    taskName: text("task_name"),
    amsTray: integer("ams_tray"),
    /** "Send to print" from the builder: send it with these as soon as it is sliced. Cleared once tried. */
    sendOptions: jsonb("send_options").$type<SendInput>(),
    /** Why that send did not happen; the plate stays ready. */
    sendError: text("send_error"),
    printError: text("print_error"),
    progress: jsonb("progress").$type<PlateProgress>(),

    demo: boolean("demo").notNull().default(false),
    createdAt: created(),
    updatedAt: updated(),
    slicedAt: timestamp("sliced_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("plates_status").on(t.status)],
);

/** A part on a plate: the support paint every copy of it shares. */
export const plateParts = pgTable(
  "plate_parts",
  {
    id: id(),
    plateId: uuid("plate_id")
      .notNull()
      .references(() => plates.id, { onDelete: "cascade" }),
    partId: uuid("part_id")
      .notNull()
      .references(() => jobParts.id),
    paint: jsonb("paint").$type<PartPaint>().notNull(),
    position: integer("position").notNull().default(0),
  },
  (t) => [uniqueIndex("plate_parts_plate_part").on(t.plateId, t.partId), index("plate_parts_part").on(t.partId)],
);

/** One physical copy on a plate, and exactly where it sits. */
export const plateObjects = pgTable(
  "plate_objects",
  {
    id: id(),
    plateId: uuid("plate_id")
      .notNull()
      .references(() => plates.id, { onDelete: "cascade" }),
    partId: uuid("part_id")
      .notNull()
      .references(() => jobParts.id),
    /** 1, 2, 3… within the plate: the object's code is the plate's code and this. */
    n: integer("n").notNull(),
    /** Column-major 4×4: canonical mesh (mm, Z up) → bed (mm, front-left origin). */
    matrix: jsonb("matrix").$type<number[]>().notNull(),
    /** A copy beyond what the job asked for (a reprint): it does not count towards the job's progress. */
    extra: boolean("extra").notNull().default(false),
  },
  (t) => [uniqueIndex("plate_objects_plate_n").on(t.plateId, t.n), index("plate_objects_part").on(t.partId)],
);

/**
 * One print on a printer, sent from the portal or started on the printer
 * itself (the admin-only history). reported.subtask is the printer's name for
 * the job, which is how its reports find the open run again.
 */
export const printRuns = pgTable(
  "print_runs",
  {
    id: id(),
    printerId: uuid("printer_id")
      .notNull()
      .references(() => printers.id),
    plateId: uuid("plate_id").references(() => plates.id, { onDelete: "set null" }),
    source: text("source").$type<"portal" | "printer">().notNull(),
    /** Portal runs: who sent the plate. */
    sentBy: uuid("sent_by").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    file: text("file"),
    status: text("status").$type<RunStatus>().notNull(),
    percent: integer("percent"),
    layer: integer("layer"),
    totalLayers: integer("total_layers"),
    remainingMinutes: integer("remaining_minutes"),
    filaments: jsonb("filaments").$type<RunFilament[]>().notNull().default([]),
    gramsEstimated: real("grams_estimated"),
    gramsUsed: real("grams_used"),
    error: text("error"),
    reported: jsonb("reported").$type<Record<string, unknown>>().notNull().default({}),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    updatedAt: updated(),
  },
  (t) => [index("print_runs_started").on(t.startedAt.desc()), index("print_runs_printer_ended").on(t.printerId, t.endedAt)],
);

export type User = typeof users.$inferSelect;
export type PrintRun = typeof printRuns.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Printer = typeof printers.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type JobPart = typeof jobParts.$inferSelect;
export type Plate = typeof plates.$inferSelect;
export type PlatePart = typeof plateParts.$inferSelect;
export type PlateObject = typeof plateObjects.$inferSelect;

/**
 * A printer's own filament or process profile: a stock slicer preset (`base`)
 * and the keys changed on it. Shared by every printer whose filament_group
 * (or process_group) is `groupId`. Plates keep the profile's name.
 */
export const printerProfiles = pgTable(
  "printer_profiles",
  {
    id: id(),
    groupId: uuid("group_id").notNull(),
    kind: text("kind").$type<"filament" | "process">().notNull(),
    name: text("name").notNull(),
    base: text("base").notNull(),
    overrides: jsonb("overrides").$type<Record<string, string | string[]>>().notNull().default({}),
    filamentType: text("filament_type"),
    /** The stock preset's filament_id ("GFA00"), cached to match AMS trays. */
    filamentId: text("filament_id"),
    isDefault: boolean("is_default").notNull().default(false),
    /** Left out of the plate builder's lists; still on the printer page, and plates saved with it still slice with it. */
    hidden: boolean("hidden").notNull().default(false),
    createdAt: created(),
  },
  (t) => [unique("printer_profiles_name").on(t.groupId, t.kind, t.name)],
);

/** A colour of a filament profile, with the settings that replace the profile's for it. */
export const profileColours = pgTable(
  "profile_colours",
  {
    id: id(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => printerProfiles.id, { onDelete: "cascade" }),
    /** A palette id ("red") or a custom colour's "#RRGGBB". */
    colourId: text("colour_id").notNull(),
    /** A custom colour's own words ("Galaxy Black"); null for palette colours or when not named. */
    name: text("name"),
    /** A gradient colour's stops, 2 to 4 "#RRGGBB", left to right; colourId is the first. Null for a solid colour. */
    stops: jsonb("stops").$type<string[]>(),
    overrides: jsonb("overrides").$type<Record<string, string | string[]>>().notNull().default({}),
  },
  (t) => [unique("profile_colours_colour").on(t.profileId, t.colourId)],
);

/** What an admin said is loaded in a printer's tray, over the automatic match. */
export const printerTrayPicks = pgTable(
  "printer_tray_picks",
  {
    printerId: uuid("printer_id")
      .notNull()
      .references(() => printers.id, { onDelete: "cascade" }),
    tray: integer("tray").notNull(),
    profileId: uuid("profile_id")
      .notNull()
      .references(() => printerProfiles.id, { onDelete: "cascade" }),
    colourId: text("colour_id"),
  },
  (t) => [primaryKey({ columns: [t.printerId, t.tray] })],
);

/**
 * A Bambu Cloud account an admin signed in with, kept for the whole makerspace so every Bambu printer
 * can use it. Only tokens are kept, sealed like printer secrets; never the password.
 */
export const bambuAccounts = pgTable("bambu_accounts", {
  id: uuid("id").primaryKey().$defaultFn(uuidv7),
  email: text("email").notNull().unique(),
  region: text("region").$type<"global" | "china">().notNull(),
  token: secret("token").notNull(),
  refreshToken: secret("refresh_token"),
  /** When the token stops working; refreshed with the refresh token before then. */
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  /** The token ran out and could not be refreshed: an admin has to sign in again. */
  stale: boolean("stale").notNull().default(false),
  addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
});
