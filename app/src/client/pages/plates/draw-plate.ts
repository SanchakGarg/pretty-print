import { request } from "@client/lib/api";
import { drawPlate, drawPrinterPicture } from "@client/three/picture";
import type { ColourPaint, PlateDetail } from "@shared/api";
import { loadModel } from "@shared/geometry/load";
import type { LoadedModel } from "@shared/geometry/types";

/**
 * One copy on the bed: its model, its colour, and where it sits (column-major 4×4, slicer space). On a plate
 * of several colours, `colour` is its base filament's and `painted` has every slot's colour and its paint.
 */
export type Thing = { key: string; partId: string; model: LoadedModel; colour: string; matrix: number[]; painted?: { slots: readonly string[]; colour: ColourPaint } };

/** A plate's filament colours, slot 1 first, when it has several (else none: it is drawn in one colour). */
export const plateSlots = (plate: Partial<Pick<PlateDetail, "filaments">>) => ((plate.filaments?.length ?? 0) > 1 ? plate.filaments!.map((f) => f.colourHex) : []);

/** Every copy on a plate and where it goes. Each part's mesh is fetched once, however many copies it has. */
export async function thingsOn(plate: Pick<PlateDetail, "parts"> & Partial<Pick<PlateDetail, "filaments">>): Promise<Thing[]> {
  const slots = plateSlots(plate);
  const groups = await Promise.all(plate.parts.map(async (part) => ({ part, model: await loadModel(part.meshUrl, "stl") })));
  return groups.flatMap(({ part, model }) => {
    const colour = slots.length ? part.paint.colour : undefined;
    const base = colour ? slots[colour.base - 1] : undefined;
    return part.objects.map((o) => ({ key: o.id, partId: part.partId, model, colour: base ?? part.colourHex, matrix: o.matrix, ...(colour ? { painted: { slots, colour } } : {}) }));
  });
}

/** Draw a plate from its real models. Heavy (three.js): import it only when a picture is missing. */
export async function drawPlateOf(code: string): Promise<Blob> {
  const plate = await request<PlateDetail>(`/plates/${encodeURIComponent(code)}`);
  return drawPlate(plate.printer.bed, await thingsOn(plate));
}

/**
 * The pictures the printer shows on its screen for a plate, from its real
 * models: every copy where it sits, in the plate's colour, as the plate
 * builder draws them. Heavy (three.js), like drawPlateOf.
 */
export async function drawPrinterPictureOf(plate: Pick<PlateDetail, "parts" | "colourHex"> & Partial<Pick<PlateDetail, "filaments">>) {
  const things = await thingsOn(plate);
  return drawPrinterPicture(things.map((t) => ({ model: t.model, colour: t.painted ? t.colour : plate.colourHex, matrix: t.matrix, painted: t.painted })));
}
