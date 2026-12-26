/**
 * The materials and colours people can pick for a new print, kept in step
 * with the printers' filament profiles: rebuilt once when the server starts
 * and again after every profile, colour or printer change. A material is on
 * offer once one of its shown profiles, on a printer still in use, has a
 * colour; its colours are every colour those profiles have. With none at all
 * the stock list stands in (see shared/filaments).
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { db } from "@server/db";
import { printerProfiles, printers, profileColours } from "@server/db/schema";
import { announce } from "@server/events";
import { filamentsFrom } from "@shared/filament-offers";
import { FILAMENTS, setFilaments } from "@shared/filaments";

/** Read the profiles, refill the live list, and tell the pages when it changed. */
export async function syncFilamentChoices(): Promise<void> {
  const rows = await db
    .selectDistinct({ id: printerProfiles.id, name: printerProfiles.name, filamentType: printerProfiles.filamentType })
    .from(printerProfiles)
    .innerJoin(printers, eq(printers.filamentGroup, printerProfiles.groupId))
    .where(and(eq(printerProfiles.kind, "filament"), eq(printerProfiles.hidden, false), isNull(printers.archivedAt)))
    .orderBy(asc(printerProfiles.name));
  const colours = rows.length
    ? await db
        .select()
        .from(profileColours)
        .where(inArray(profileColours.profileId, rows.map((r) => r.id)))
        .orderBy(asc(profileColours.id))
    : [];
  const offers = rows.map((r) => ({ filamentType: r.filamentType, colours: colours.filter((c) => c.profileId === r.id).map((c) => ({ colourId: c.colourId, name: c.name ?? null, stops: c.stops ?? null })) }));
  const before = JSON.stringify(FILAMENTS);
  setFilaments(filamentsFrom(offers));
  if (JSON.stringify(FILAMENTS) !== before) announce("filaments");
}

/** The same, never throwing: a failed rebuild keeps the list it had. */
export const resyncFilamentChoices = () => syncFilamentChoices().catch((error: unknown) => console.error("[filaments] could not rebuild the list:", error));
