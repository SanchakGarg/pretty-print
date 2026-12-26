import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { db } from "@server/db";
import { jobParts, printers } from "@server/db/schema";
import { HttpError } from "@server/http";
import { SlicerError, arrangeObjects, orientObjects } from "@server/slicer";
import type { ArrangeInput, ArrangeResult, OrientInput, OrientResult } from "@shared/api";
import { PrintSettingsSchema, bedTypeOf, toBambuOverrides } from "@shared/print-settings";

const MAX_OBJECTS = 200;

/** POST /plates/arrange. */
export const ArrangeBody = z.object({
  printerCode: z.string().min(1, "Pick a printer."),
  rotate: z.boolean(),
  spacing: z.number().finite().min(0).max(50).optional(),
  settings: PrintSettingsSchema.optional(),
  objects: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        partId: z.uuid(),
        matrix: z.array(z.number().finite()).length(16),
      }),
    )
    .min(1, "Put at least one print on the plate.")
    .max(MAX_OBJECTS, `${MAX_OBJECTS} objects at most on one plate.`),
}) satisfies z.ZodType<ArrangeInput, unknown>;

/**
 * Lay the objects out on the printer's bed with its own slicer's arranger
 * (Bambu Studio or OrcaSlicer, through the slicer service). Nothing is saved. Objects that did not fit
 * are named in `left` and have no placement; every other object gets a new
 * matrix that keeps its tilt.
 */
export async function arrangeOnBed(input: ArrangeInput): Promise<ArrangeResult> {
  const keys = new Set<string>();
  for (const { key } of input.objects) {
    if (keys.has(key)) throw new HttpError(400, "Two objects share a key.");
    keys.add(key);
  }
  const [printer] = await db.select().from(printers).where(eq(printers.code, input.printerCode)).limit(1);
  if (!printer) throw new HttpError(400, "That printer no longer exists.", { printerCode: "Pick a printer." });

  const partIds = [...new Set(input.objects.map((o) => o.partId))];
  const parts = await db.select({ id: jobParts.id, modelPath: jobParts.modelPath }).from(jobParts).where(inArray(jobParts.id, partIds));
  const files = new Map(parts.map((p) => [p.id, p.modelPath]));
  if (files.size !== partIds.length) throw new HttpError(400, "One of those parts no longer exists.");

  try {
    const answer = await arrangeObjects({
      machine: printer.machinePreset,
      engine: printer.engine as "bambu" | "orca",
      process: printer.defaultProcess,
      bedType: bedTypeOf(printer.bedType),
      rotate: input.rotate,
      ...(input.spacing !== undefined ? { spacing: input.spacing } : {}),
      // Supports and brim as the plate will be sliced: the arranger is told them, and they need room.
      ...(input.settings ? { overrides: toBambuOverrides(input.settings) } : {}),
      objects: input.objects.map((o) => ({ file: files.get(o.partId)!, matrix: o.matrix })),
    });
    return {
      placements: answer.placements.map((p) => ({ key: input.objects[p.index]!.key, matrix: p.matrix })),
      left: answer.left.map((i) => input.objects[i]!.key),
      ...(answer.spacing !== undefined ? { spacing: answer.spacing } : {}),
    };
  } catch (error) {
    if (!(error instanceof SlicerError)) throw error;
    console.error("[arrange] the slicer could not arrange:", error.message, error.detail ?? "");
    // No status: it never answered. 4xx: it did not like what it was sent.
    if (error.status === undefined) throw new HttpError(502, "The slicer is not reachable, so it cannot arrange.");
    throw new HttpError(error.status >= 400 && error.status < 500 ? 400 : 502, error.message);
  }
}

/** POST /plates/orient. */
export const OrientBody = z.object({
  printerCode: z.string().min(1, "Pick a printer."),
  objects: z
    .array(z.object({ key: z.string().min(1).max(100), partId: z.uuid(), matrix: z.array(z.number().finite()).length(16) }))
    .min(1, "Pick something to orient.")
    .max(MAX_OBJECTS, `${MAX_OBJECTS} objects at most on one plate.`),
}) satisfies z.ZodType<OrientInput, unknown>;

/** Turn objects the way the printer's own slicer (Bambu Studio or OrcaSlicer) thinks they print best. Nothing is saved. */
export async function orientOnBed(input: OrientInput): Promise<OrientResult> {
  const [printer] = await db.select().from(printers).where(eq(printers.code, input.printerCode)).limit(1);
  if (!printer) throw new HttpError(400, "That printer no longer exists.", { printerCode: "Pick a printer." });
  const partIds = [...new Set(input.objects.map((o) => o.partId))];
  const parts = await db.select({ id: jobParts.id, modelPath: jobParts.modelPath }).from(jobParts).where(inArray(jobParts.id, partIds));
  const files = new Map(parts.map((p) => [p.id, p.modelPath]));
  if (files.size !== partIds.length) throw new HttpError(400, "One of those parts no longer exists.");
  try {
    const answer = await orientObjects({
      machine: printer.machinePreset,
      engine: printer.engine as "bambu" | "orca",
      process: printer.defaultProcess,
      bedType: bedTypeOf(printer.bedType),
      objects: input.objects.map((o) => ({ file: files.get(o.partId)!, matrix: o.matrix })),
    });
    return { placements: answer.placements.map((p) => ({ key: input.objects[p.index]!.key, matrix: p.matrix })) };
  } catch (error) {
    if (!(error instanceof SlicerError)) throw error;
    console.error("[orient] the slicer could not orient:", error.message, error.detail ?? "");
    if (error.status === undefined) throw new HttpError(502, "The slicer is not reachable, so it cannot orient.");
    throw new HttpError(error.status >= 400 && error.status < 500 ? 400 : 502, error.message);
  }
}
