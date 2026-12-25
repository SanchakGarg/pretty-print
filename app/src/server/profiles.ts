/**
 * A printer's own filament and process profiles: reading them, what the
 * options and slicing take from them, and syncing groups of printers. The
 * routes are in routes/profiles.ts; the pure parts in profile-match.ts and
 * profile-resolve.ts.
 */
import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";

import { getLink } from "@server/bambu/monitor";
import { db } from "@server/db";
import {
  plates,
  printerProfiles,
  printerTrayPicks,
  printers,
  profileColours,
  type Printer,
} from "@server/db/schema";
import { HttpError } from "@server/http";
import { reportsFilamentOf } from "@server/filament-sense";
import { matchTray, trayLabel, type MatchProfile } from "@server/profile-match";
import { resolveSlice, type SliceChoice } from "@server/profile-resolve";
import { colourOf } from "@shared/filaments";
import { filamentsOf } from "@shared/plate-filaments";
import { settingsColourId } from "@shared/profile-colours";
import { toBambuOverrides, type PrintSettings } from "@shared/print-settings";
import type { PlateFilament } from "@shared/api";
import type { AmsTray } from "@shared/printer-state";
import type {
  PrinterProfiles,
  ProfileColourView,
  ProfileGroupView,
  ProfileKind,
  ProfileView,
  TrayView,
} from "@shared/profiles";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Q = typeof db | Tx;

export type ColourRow = typeof profileColours.$inferSelect;
export type ProfileRow = typeof printerProfiles.$inferSelect & { colours: ColourRow[] };

/** The printers column that holds the group of one kind. */
export const groupColumn = (kind: ProfileKind) => (kind === "filament" ? ("filamentGroup" as const) : ("processGroup" as const));
export const groupOf = (printer: Printer, kind: ProfileKind): string => printer[groupColumn(kind)];

/** A group's profiles of one kind, oldest first. */
export async function profilesOf(groupId: string, kind: ProfileKind, q: Q = db): Promise<ProfileRow[]> {
  const rows = await q
    .select()
    .from(printerProfiles)
    .where(and(eq(printerProfiles.groupId, groupId), eq(printerProfiles.kind, kind)))
    .orderBy(asc(printerProfiles.id));
  if (rows.length === 0) return [];
  const colours = await q
    .select()
    .from(profileColours)
    .where(inArray(profileColours.profileId, rows.map((r) => r.id)))
    .orderBy(asc(profileColours.id));
  return rows.map((r) => ({ ...r, colours: colours.filter((c) => c.profileId === r.id) }));
}

export const colourView = (c: ColourRow): ProfileColourView => ({ id: c.id, colourId: c.colourId, name: c.name ?? null, stops: c.stops ?? null, overrides: c.overrides });

export const profileView = (p: ProfileRow): ProfileView => ({
  id: p.id,
  kind: p.kind,
  name: p.name,
  base: p.base,
  overrides: p.overrides,
  filamentType: p.kind === "filament" ? p.filamentType : null,
  isDefault: p.kind === "process" && p.isDefault,
  hidden: p.hidden,
  colours: p.kind === "filament" ? p.colours.map(colourView) : [],
});

export async function groupView(groupId: string, kind: ProfileKind): Promise<ProfileGroupView> {
  const rows = await db
    .select({ code: printers.code, name: printers.name })
    .from(printers)
    .where(and(eq(printers[groupColumn(kind)], groupId), isNull(printers.archivedAt)))
    .orderBy(asc(printers.position), asc(printers.name));
  return { id: groupId, printers: rows };
}

/**
 * What a printer says is loaded now: a Bambu's AMS trays and spools, or a Klipper toolchanger's toolheads
 * (a Snapmaker U1's filament set on the printer). None when it is offline.
 */
export function liveTrays(printer: Printer, { empty = false }: { empty?: boolean } = {}): Array<AmsTray & { label?: string }> {
  const link = getLink(printer.id);
  if (!link || link.state.connection !== "online") return [];
  // `empty`: an AMS's empty slots too (never an empty outside spool), so they can be shown in their places.
  if (link.kind === "bambu") return link.state.trays.filter((t) => t.type || (empty && t.unit >= 0));
  return (link.state.toolheads ?? [])
    .filter((h) => h.filament?.type)
    .map((h) => ({ index: h.index, unit: -2, slot: h.index, extruder: h.index, type: h.filament!.type, colour: h.filament!.colour, infoIdx: null, label: `Toolhead ${h.index + 1}` }) as unknown as AmsTray & { label?: string });
}

export async function trayViewsFor(printer: Printer, filaments?: ProfileRow[], options: { empty?: boolean } = {}): Promise<TrayView[]> {
  const trays = liveTrays(printer, options);
  if (trays.length === 0) return [];
  const profiles = filaments ?? (await profilesOf(printer.filamentGroup, "filament"));
  const picks = await db.select().from(printerTrayPicks).where(eq(printerTrayPicks.printerId, printer.id));
  // Hidden filament profiles are never matched to a tray.
  const forMatch: MatchProfile[] = profiles.filter((p) => !p.hidden).map((p) => ({ id: p.id, name: p.name, filamentType: p.filamentType, filamentId: p.filamentId, colours: p.colours }));
  return trays.map((t) => {
    const pick = picks.find((x) => x.tray === t.index);
    return {
      tray: t.index,
      label: t.label ?? trayLabel(t),
      type: t.type,
      colourHex: t.colour,
      colourStops: t.colours && t.colours.length > 1 ? t.colours : null,
      extruder: typeof t.extruder === "number" ? t.extruder : null,
      infoIdx: t.infoIdx,
      match: matchTray({ type: t.type, colour: t.colour, infoIdx: t.infoIdx }, forMatch, pick ? { profileId: pick.profileId, colourId: pick.colourId } : null),
    };
  });
}

export async function printerProfilesView(printer: Printer): Promise<PrinterProfiles> {
  const [filaments, processes, filamentGroup, processGroup] = await Promise.all([
    profilesOf(printer.filamentGroup, "filament"),
    profilesOf(printer.processGroup, "process"),
    groupView(printer.filamentGroup, "filament"),
    groupView(printer.processGroup, "process"),
  ]);
  return {
    printerCode: printer.code,
    reportsFilament: reportsFilamentOf(printer),
    filamentGroup,
    processGroup,
    filaments: filaments.map(profileView),
    processes: processes.map(profileView),
    trays: await trayViewsFor(printer, filaments),
  };
}

/** What a plate is sliced with: the printer's profiles by the plate's preset names, else the stock names. */
export async function sliceChoiceFor(plate: {
  printer: Printer;
  processPreset: string;
  filamentPreset: string;
  spoolColourId: string | null;
  /** The nozzle or toolhead it prints with: following the spool means the one that feeds it. */
  extruder?: number | null;
  material: string;
  colourName: string;
  colourHex: string;
  settings: PrintSettings;
  /** Every filament, slot 1 first. Missing: the one the fields above name. */
  filaments?: PlateFilament[] | null;
}): Promise<SliceChoice> {
  const [processes, filaments] = await Promise.all([profilesOf(plate.printer.processGroup, "process"), profilesOf(plate.printer.filamentGroup, "filament")]);
  // The colour settings of the filament it really prints with: the loaded spool, unless the plate says otherwise.
  const list = filamentsOf(plate);
  const trays = list.every((f) => f.spoolColourId) ? [] : (await trayViewsFor(plate.printer, filaments)).map((t) => ({ profileName: t.match?.profileName ?? null, colourId: t.match?.colourId ?? null, extruder: t.extruder }));
  // Each slot's colour settings: its own choice, else the spool loaded where it prints, else the colour asked for.
  const colourOfSlot = (f: PlateFilament) => settingsColourId(f.spoolColourId, f.spoolColourId ? [] : trays, f.profile, colourOf(f.material, f.colourName)?.id ?? null, f.extruder ?? null);
  const [first, ...rest] = list;
  return resolveSlice({
    processName: plate.processPreset,
    filamentName: first!.profile,
    colourId: colourOfSlot(first!),
    more: rest.map((f) => ({ filamentName: f.profile, colourId: colourOfSlot(f) })),
    processes,
    filaments,
    plateOverrides: toBambuOverrides(plate.settings),
  });
}

/** The tray a send chose, as its profile and colour match. Null without a live tray or a match. */
export async function trayMatchFor(printer: Printer, tray: number | null) {
  if (tray === null) return null;
  const view = (await trayViewsFor(printer)).find((t) => t.tray === tray);
  return view?.match ?? null;
}

/** Exactly one default process in a group that has any. */
export async function ensureDefault(groupId: string, q: Q = db) {
  const rows = await profilesOf(groupId, "process", q);
  if (rows.length === 0 || rows.some((r) => r.isDefault)) return;
  // A shown one if there is any; a hidden one only when all are, and then it is shown again.
  const next = rows.find((r) => !r.hidden) ?? rows[0]!;
  await q.update(printerProfiles).set({ isDefault: true, hidden: false }).where(eq(printerProfiles.id, next.id));
}

/** Plates not yet sent follow a renamed profile. */
export async function renameInPlates(kind: ProfileKind, groupId: string, from: string, to: string) {
  const members = await db.select({ id: printers.id }).from(printers).where(eq(printers[groupColumn(kind)], groupId));
  if (members.length === 0) return;
  const column = kind === "filament" ? plates.filamentPreset : plates.processPreset;
  await db
    .update(plates)
    .set(kind === "filament" ? { filamentPreset: to } : { processPreset: to })
    .where(
      and(
        inArray(plates.printerId, members.map((m) => m.id)),
        inArray(plates.status, ["draft", "slicing", "ready"]),
        eq(column, from),
      ),
    );
}

/** Copy a profile and its colours into a group under `name`; answers the new id. */
export async function copyProfile(tx: Tx, from: ProfileRow, groupId: string, name: string, isDefault = false): Promise<string> {
  const [row] = await tx
    .insert(printerProfiles)
    .values({ groupId, kind: from.kind, name, base: from.base, overrides: from.overrides, filamentType: from.filamentType, filamentId: from.filamentId, isDefault, hidden: isDefault ? false : from.hidden })
    .returning({ id: printerProfiles.id });
  if (from.colours.length) {
    await tx.insert(profileColours).values(from.colours.map((c) => ({ profileId: row!.id, colourId: c.colourId, name: c.name, stops: c.stops, overrides: c.overrides })));
  }
  return row!.id;
}

/**
 * Make `printer` and exactly `others` share one group of `kind`. A printer
 * that joins brings its old group's profiles, except names already here; one
 * that is left out gets a group of its own with a copy of the profiles.
 * Tray picks follow the profiles they pointed at.
 */
export async function syncGroup(printer: Printer, kind: ProfileKind, others: Printer[]) {
  const col = groupColumn(kind);
  const groupId = printer[col];
  await db.transaction(async (tx) => {
    const members = await tx
      .select()
      .from(printers)
      .where(and(eq(printers[col], groupId), ne(printers.id, printer.id)));
    const wanted = new Set(others.map((o) => o.id));

    // Left out: a new group holding copies.
    const here = await profilesOf(groupId, kind, tx);
    for (const leaving of members.filter((m) => !wanted.has(m.id))) {
      const fresh = randomUUID();
      const ids = new Map<string, string>();
      for (const p of here) ids.set(p.id, await copyProfile(tx, p, fresh, p.name, p.isDefault));
      await tx.update(printers).set({ [col]: fresh }).where(eq(printers.id, leaving.id));
      if (kind === "filament") await remapPicks(tx, leaving.id, ids);
    }

    // Joining: bring the old group's profiles, skipping names that exist here.
    for (const joining of others.filter((o) => o[col] !== groupId)) {
      const old = joining[col];
      const current = await profilesOf(groupId, kind, tx);
      const byName = new Map(current.map((p) => [p.name, p.id]));
      const ids = new Map<string, string>();
      for (const p of await profilesOf(old, kind, tx)) {
        const existing = byName.get(p.name);
        if (existing) ids.set(p.id, existing);
        else {
          const made = await copyProfile(tx, p, groupId, p.name, false);
          byName.set(p.name, made);
          ids.set(p.id, made);
        }
      }
      await tx.update(printers).set({ [col]: groupId }).where(eq(printers.id, joining.id));
      if (kind === "filament") await remapPicks(tx, joining.id, ids);
      // Nobody left on the old group: its profiles go.
      const left = await tx.select({ id: printers.id }).from(printers).where(eq(printers[col], old)).limit(1);
      if (left.length === 0) await tx.delete(printerProfiles).where(and(eq(printerProfiles.groupId, old), eq(printerProfiles.kind, kind)));
    }
    if (kind === "process") await ensureDefault(groupId, tx);
  });
}

async function remapPicks(tx: Tx, printerId: string, ids: Map<string, string>) {
  const picks = await tx.select().from(printerTrayPicks).where(eq(printerTrayPicks.printerId, printerId));
  for (const pick of picks) {
    const to = ids.get(pick.profileId);
    if (to && to !== pick.profileId) await tx.update(printerTrayPicks).set({ profileId: to }).where(and(eq(printerTrayPicks.printerId, printerId), eq(printerTrayPicks.tray, pick.tray)));
  }
}

export function checkSyncable(printer: Printer, other: Printer) {
  if (other.machinePreset !== printer.machinePreset || other.engine !== printer.engine) {
    throw new HttpError(400, `${other.name} is a different printer or nozzle, so it cannot share profiles with ${printer.name}.`);
  }
}
