import { and, eq, inArray } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { printerProfiles, printerTrayPicks, printers, profileColours, type Printer } from "@server/db/schema";
import { announce } from "@server/events";
import { resyncFilamentChoices } from "@server/filament-choices";
import { HttpError, body, notFound } from "@server/http";
import { normaliseCode } from "@server/ids";
import { clearOptions } from "@server/options-cache";
import { isKnownColour } from "@server/profile-match";
import { MAX_STOPS, MIN_STOPS, isHexId, normaliseHex, normaliseStops } from "@shared/profile-colours";
import { copyName, uniqueName } from "@server/profile-resolve";
import {
  checkSyncable,
  colourView,
  copyProfile,
  ensureDefault,
  groupColumn,
  printerProfilesView,
  profileView,
  profilesOf,
  renameInPlates,
  syncGroup,
  type ProfileRow,
} from "@server/profiles";
import { SlicerError, presetsFor, resolveStock, type PresetsFor } from "@server/slicer";
import type { Overrides, ProfileKind, ResolvedPreset, StockPresets, SyncInput } from "@shared/profiles";

const Kind = z.enum(["filament", "process"]);
const Name = z.string().trim().min(1).max(100);
const OverridesInput = z
  .record(z.string().min(1).max(100), z.union([z.string().max(1000), z.array(z.string().max(1000)).max(64)]))
  .refine((o) => Object.keys(o).length <= 600, "Too many settings.");
/** A palette id ("red"), or a custom colour as a hex ("#1a2b3c" or "1A2B3C", stored as "#1A2B3C"). */
const ColourId = z
  .string()
  .trim()
  .max(40)
  .transform((s) => normaliseHex(s) ?? s)
  .refine(isKnownColour, "That is not a colour we know, nor a hex code like #1A2B3C.");
const ColourName = z.string().trim().max(60).nullable().optional();
/** A gradient's stops: 2 to 4 hex codes, stored as "#RRGGBB". */
const Stops = z
  .array(z.string().max(10))
  .min(MIN_STOPS)
  .max(MAX_STOPS)
  .transform((list, ctx) => {
    const stops = normaliseStops(list);
    if (!stops) {
      ctx.addIssue({ code: "custom", message: "Every gradient stop must be a hex code like #1A2B3C." });
      return z.NEVER;
    }
    return stops;
  });

const AddInput = z.object({ kind: Kind, base: z.string().min(1).max(200), name: Name.optional() });
const DuplicateInput = z.object({ name: Name.optional() });
const PatchInput = z.object({ name: Name.optional(), overrides: OverridesInput.optional(), isDefault: z.boolean().optional(), hidden: z.boolean().optional() });
/** With stops the colour is a gradient, and its colourId is the first stop whatever was sent. */
const AddColour = z
  .object({ colourId: ColourId.optional(), name: ColourName, stops: Stops.nullable().optional(), overrides: OverridesInput.optional() })
  .transform((v) => ({ ...v, colourId: v.stops ? v.stops[0]! : v.colourId }))
  .refine((v): v is typeof v & { colourId: string } => Boolean(v.colourId), "Give a colour, or a gradient's stops.");
const PatchColour = z
  .object({ colourId: ColourId.optional(), name: ColourName, stops: Stops.nullable().optional(), overrides: OverridesInput.optional() })
  .transform((v) => ({ ...v, colourId: v.stops ? v.stops[0]! : v.colourId }));
/** Only a custom colour keeps a name of its own; a blank one is none. */
const nameFor = (colourId: string, name: string | null | undefined) => (isHexId(colourId) && name ? name : null);
const Sync = z.object({ kind: Kind, printers: z.array(z.string().min(1).max(40)).max(200) }) satisfies z.ZodType<SyncInput, unknown>;
const Tray = z.union([
  z.object({ clear: z.literal(true) }),
  z.object({ profileId: z.string().uuid(), colourId: ColourId.nullable().optional() }),
]);

const engineOf = (p: Printer) => (p.engine === "orca" ? ("orca" as const) : ("bambu" as const));

async function printerOf(c: Context): Promise<Printer> {
  const [printer] = await db.select().from(printers).where(eq(printers.code, normaliseCode(c.req.param("code") ?? ""))).limit(1);
  if (!printer) throw notFound();
  return printer;
}

async function stockOf(printer: Printer): Promise<PresetsFor> {
  try {
    return await presetsFor(printer.machinePreset, engineOf(printer));
  } catch (error) {
    throw new HttpError(502, error instanceof SlicerError ? error.message : "Could not load the stock profiles.");
  }
}

/**
 * The stock filaments a printer offers: every one that fits it, whatever the
 * material (ASA, PA, PC, support and so on), not only the ones jobs can ask for.
 */
const stockFilaments = (s: PresetsFor) => s.filaments;

/** A profile of this printer's groups, with its colours. */
async function profileOf(printer: Printer, id: string): Promise<ProfileRow> {
  const [row] = await db.select().from(printerProfiles).where(eq(printerProfiles.id, id)).limit(1);
  if (!row) throw notFound();
  const group = row.kind === "filament" ? printer.filamentGroup : printer.processGroup;
  if (row.groupId !== group) throw notFound();
  return (await profilesOf(group, row.kind)).find((p) => p.id === id) ?? (() => { throw notFound(); })();
}

/** A colour row, if it belongs to one of this printer's filament profiles. */
async function colourRowOf(printer: Printer, id: string) {
  const [row] = await db.select().from(profileColours).where(eq(profileColours.id, id)).limit(1);
  if (!row) throw notFound();
  const profile = await profileOf(printer, row.profileId);
  return { row, profile };
}

const done = async () => {
  clearOptions();
  // What new prints can be made in follows the filament profiles and their colours.
  await resyncFilamentChoices();
  announce("profiles");
};

const firstOf = (v: unknown) => (Array.isArray(v) ? v[0] : v);

export const profileRoutes = new Hono()
  .get("/", async (c) => c.json(await printerProfilesView(await printerOf(c))))

  .get("/stock", async (c) => {
    const stock = await stockOf(await printerOf(c));
    return c.json({
      filaments: stockFilaments(stock).map((x) => ({ name: x.name, filamentType: x.filamentType ?? null, mine: x.origin === "user" })),
      processes: stock.processes.map((x) => ({ name: x.name, layerHeight: x.layerHeight ?? null, mine: x.origin === "user" })),
    } satisfies StockPresets);
  })

  .get("/resolve", async (c) => {
    const printer = await printerOf(c);
    const kind = Kind.safeParse(c.req.query("kind"));
    const base = c.req.query("base") ?? "";
    if (!kind.success || !base) throw new HttpError(400, "Say which kind and which preset.");
    const stock = await stockOf(printer);
    const known = kind.data === "filament" ? stockFilaments(stock) : stock.processes;
    if (!known.some((x) => x.name === base)) throw new HttpError(400, "That is not a stock profile for this printer.");
    try {
      const { values } = await resolveStock(base, engineOf(printer), printer.vendor);
      return c.json({ base, values } satisfies ResolvedPreset);
    } catch (error) {
      throw new HttpError(502, error instanceof SlicerError ? error.message : "Could not read that profile.");
    }
  })

  // Add from stock.
  .post("/", async (c) => {
    const printer = await printerOf(c);
    const input = await body(c, AddInput);
    const stock = await stockOf(printer);
    const known = input.kind === "filament" ? stockFilaments(stock) : stock.processes;
    if (!known.some((x) => x.name === input.base)) throw new HttpError(400, "That is not a stock profile for this printer.");
    let values: Record<string, string | string[]>;
    try {
      values = (await resolveStock(input.base, engineOf(printer), printer.vendor)).values;
    } catch (error) {
      throw new HttpError(502, error instanceof SlicerError ? error.message : "Could not read that profile.");
    }
    const groupId = printer[groupColumn(input.kind)];
    const made = await db.transaction(async (tx) => {
      const existing = await profilesOf(groupId, input.kind, tx);
      const name = uniqueName(input.name ?? input.base, existing.map((p) => p.name));
      const [row] = await tx
        .insert(printerProfiles)
        .values({
          groupId,
          kind: input.kind,
          name,
          base: input.base,
          overrides: {},
          filamentType: input.kind === "filament" ? ((firstOf(values.filament_type) as string | undefined) ?? null) : null,
          filamentId: input.kind === "filament" ? ((firstOf(values.filament_id) as string | undefined) ?? null) : null,
          isDefault: input.kind === "process" && existing.length === 0,
        })
        .returning({ id: printerProfiles.id });
      return row!.id;
    });
    await done();
    return c.json(profileView(await profileOf(printer, made)), 201);
  })

  .post("/:id/duplicate", async (c) => {
    const printer = await printerOf(c);
    const source = await profileOf(printer, c.req.param("id"));
    const input = await body(c, DuplicateInput);
    const groupId = source.groupId;
    const made = await db.transaction(async (tx) => {
      const taken = (await profilesOf(groupId, source.kind, tx)).map((p) => p.name);
      const name = input.name ? uniqueName(input.name, taken) : copyName(source.name, taken);
      return copyProfile(tx, source, groupId, name, false);
    });
    await done();
    return c.json(profileView(await profileOf(printer, made)), 201);
  })

  .patch("/colours/:colourRowId", async (c) => {
    const printer = await printerOf(c);
    const { row, profile } = await colourRowOf(printer, c.req.param("colourRowId") ?? "");
    const input = await body(c, PatchColour);
    if (input.colourId && input.colourId !== row.colourId && profile.colours.some((x) => x.colourId === input.colourId)) {
      throw new HttpError(409, "This profile has that colour already.");
    }
    const set: Partial<typeof profileColours.$inferInsert> = {};
    if (input.colourId) set.colourId = input.colourId;
    // Stops sent: a gradient (or null, solid). A new colour without stops is solid, unless it is the gradient's own first stop.
    if (input.stops !== undefined) set.stops = input.stops;
    else if (input.colourId && input.colourId !== row.stops?.[0]) set.stops = null;
    if (input.colourId || input.name !== undefined) set.name = nameFor(input.colourId ?? row.colourId, input.name === undefined ? row.name : input.name);
    if (input.overrides) set.overrides = input.overrides;
    const [updated] = Object.keys(set).length
      ? await db.update(profileColours).set(set).where(eq(profileColours.id, row.id)).returning()
      : [row];
    await done();
    return c.json(colourView(updated!));
  })

  .delete("/colours/:colourRowId", async (c) => {
    const printer = await printerOf(c);
    const { row } = await colourRowOf(printer, c.req.param("colourRowId") ?? "");
    await db.delete(profileColours).where(eq(profileColours.id, row.id));
    await done();
    return c.json({ ok: true });
  })

  .post("/:id/colours", async (c) => {
    const printer = await printerOf(c);
    const profile = await profileOf(printer, c.req.param("id"));
    if (profile.kind !== "filament") throw new HttpError(400, "Only filament profiles have colours.");
    const input = await body(c, AddColour);
    if (profile.colours.some((x) => x.colourId === input.colourId)) throw new HttpError(409, "This profile has that colour already.");
    const [row] = await db.insert(profileColours).values({ profileId: profile.id, colourId: input.colourId, name: nameFor(input.colourId, input.name), stops: input.stops ?? null, overrides: (input.overrides ?? {}) as Overrides }).returning();
    await done();
    return c.json(colourView(row!), 201);
  })

  .patch("/:id", async (c) => {
    const printer = await printerOf(c);
    const profile = await profileOf(printer, c.req.param("id"));
    const input = await body(c, PatchInput);
    const taken = (await profilesOf(profile.groupId, profile.kind)).filter((p) => p.id !== profile.id).map((p) => p.name);
    if (input.name !== undefined && input.name !== profile.name && taken.includes(input.name)) {
      throw new HttpError(409, "There is a profile with that name already.");
    }
    const willDefault = profile.kind === "process" && (input.isDefault || (profile.isDefault && input.isDefault !== false));
    if (willDefault && (input.hidden ?? profile.hidden)) {
      throw new HttpError(409, "The default process can't be hidden: new plates start on it. Make another one the default first.");
    }
    await db.transaction(async (tx) => {
      const set: Partial<typeof printerProfiles.$inferInsert> = {};
      if (input.name !== undefined) set.name = input.name;
      if (input.hidden !== undefined) set.hidden = input.hidden;
      if (input.overrides) set.overrides = input.overrides;
      if (Object.keys(set).length) await tx.update(printerProfiles).set(set).where(eq(printerProfiles.id, profile.id));
      if (input.isDefault && profile.kind === "process") {
        await tx.update(printerProfiles).set({ isDefault: false }).where(and(eq(printerProfiles.groupId, profile.groupId), eq(printerProfiles.kind, "process")));
        await tx.update(printerProfiles).set({ isDefault: true }).where(eq(printerProfiles.id, profile.id));
      }
    });
    if (input.name !== undefined && input.name !== profile.name) await renameInPlates(profile.kind, profile.groupId, profile.name, input.name);
    await done();
    return c.json(profileView(await profileOf(printer, profile.id)));
  })

  .delete("/:id", async (c) => {
    const printer = await printerOf(c);
    const profile = await profileOf(printer, c.req.param("id"));
    await db.transaction(async (tx) => {
      await tx.delete(printerProfiles).where(eq(printerProfiles.id, profile.id));
      if (profile.kind === "process" && profile.isDefault) await ensureDefault(profile.groupId, tx);
    });
    await done();
    return c.json({ ok: true });
  })

  .put("/sync", async (c) => {
    const printer = await printerOf(c);
    const input = await body(c, Sync);
    const codes = [...new Set(input.printers.map(normaliseCode))].filter((code) => code !== printer.code);
    const others = codes.length ? await db.select().from(printers).where(inArray(printers.code, codes)) : [];
    for (const code of codes) if (!others.some((o) => o.code === code)) throw new HttpError(400, `There is no printer ${code}.`);
    const col = groupColumn(input.kind);
    // A printer already in this group but not listed leaves it: that needs no check. Joining ones must match.
    for (const other of others) if (other[col] !== printer[col]) checkSyncable(printer, other);
    await syncGroup(printer, input.kind, others);
    await done();
    const fresh = await printerOf(c);
    return c.json(await printerProfilesView(fresh));
  })

  .put("/trays/:tray", async (c) => {
    const printer = await printerOf(c);
    const tray = Number(c.req.param("tray"));
    if (!Number.isInteger(tray) || tray < 0 || tray > 255) throw new HttpError(400, "That is not a tray.");
    const input = await body(c, Tray);
    if ("clear" in input) {
      await db.delete(printerTrayPicks).where(and(eq(printerTrayPicks.printerId, printer.id), eq(printerTrayPicks.tray, tray)));
    } else {
      const profile = await profileOf(printer, input.profileId);
      if (profile.kind !== "filament") throw new HttpError(400, "A tray holds a filament profile.");
      const colourId = input.colourId ?? null;
      await db
        .insert(printerTrayPicks)
        .values({ printerId: printer.id, tray, profileId: profile.id, colourId })
        .onConflictDoUpdate({ target: [printerTrayPicks.printerId, printerTrayPicks.tray], set: { profileId: profile.id, colourId } });
    }
    await done();
    return c.json(await printerProfilesView(printer));
  });

export type { ProfileKind };
