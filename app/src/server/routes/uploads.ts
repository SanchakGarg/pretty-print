import fs from "node:fs";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import { Hono } from "hono";
import { z } from "zod";

import { HttpError, body, notFound, sendFile, signedIn, uuidParam } from "@server/http";
import { SlicerError, estimate } from "@server/slicer";
import { MODELS_PREFIX, dataPath, saveUpload } from "@server/storage";
import type { Upload, WeighInput, Weighed } from "@shared/api";
import { filamentById, isFilamentId } from "@shared/filaments";

const Weigh = z.object({ material: z.string().refine(isFilamentId).optional() }) satisfies z.ZodType<WeighInput, unknown>;

/** An upload's stored path, whichever kind of file it is. Null if there is none. */
function pathOf(id: string): string | null {
  for (const format of ["stl", "3mf"]) {
    const rel = `${MODELS_PREFIX}${id}.${format}`;
    if (fs.existsSync(dataPath(rel))) return rel;
  }
  return null;
}

export const uploadRoutes = new Hono()
  .use(signedIn)

  /**
   * A model as the raw request body, streamed straight onto the models volume
   * so a 200 MB file never sits in memory. The name comes in the x-file-name
   * header. The file is not anyone's job until a job names it.
   */
  .post("/", async (c) => {
    const rawName = c.req.header("x-file-name");
    if (!rawName || !c.req.raw.body) throw new HttpError(400, "No file arrived. Try again.");
    const name = decodeURIComponent(rawName).slice(0, 200);
    const saved = await saveUpload(c.req.raw.body as unknown as WebReadableStream<Uint8Array>, name);
    return c.json({ id: saved.id, path: saved.relPath, name, bytes: saved.bytes, format: saved.format, source: saved.source } satisfies Upload, 201);
  })

  /** How heavy one copy will be. No time in the answer: members are not told any. */
  .post("/:id/weigh", async (c) => {
    const rel = pathOf(uuidParam(c));
    if (!rel) throw notFound();
    const { material } = await body(c, Weigh);
    try {
      const result = await estimate(rel, { filament: filamentById(material)?.weighWith });
      return c.json({ grams: result.grams, size: result.objects[0]?.size ?? null } satisfies Weighed);
    } catch (error) {
      throw new HttpError(422, error instanceof SlicerError ? error.message : "Could not weigh it.");
    }
  })

  /** A fresh upload, to draw before it is sent. Ids are random, so they cannot be guessed. */
  .get("/:id", (c) => {
    const rel = pathOf(uuidParam(c));
    if (!rel) throw notFound();
    return sendFile(dataPath(rel), { "content-type": "application/octet-stream", "cache-control": "private, max-age=3600" });
  });
