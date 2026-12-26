import crypto from "node:crypto";
import fs from "node:fs";

import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";

import { db } from "@server/db";
import { jobParts, jobs, type JobPart } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError, notFound, sendFile, signedIn, uuidParam, viewer } from "@server/http";
import { piecesOf } from "@server/part-pieces";
import { SlicerError, canonicalMesh } from "@server/slicer";
import { joinPart, splitPart } from "@server/split";
import { MODELS_DIR, MODELS_PREFIX, dataPath, removeStored, savePicture } from "@server/storage";
import type { Upload } from "@shared/api";

/** A part, if this person may see it: one of their own jobs', or any for an admin. Retired parts too: their files stay for undo and history. */
async function partFor(c: Context): Promise<JobPart> {
  const who = await viewer(c);
  const [row] = await db
    .select({ part: jobParts, ownerId: jobs.ownerId })
    .from(jobParts)
    .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(eq(jobParts.id, uuidParam(c)))
    .limit(1);
  if (!row || (who.role !== "admin" && row.ownerId !== who.id)) throw notFound();
  return row.part;
}

export const partRoutes = new Hono()
  .use(signedIn)

  /**
   * Use a part again in a new print: its file (and the STEP it came from) is copied as a fresh upload,
   * so the new print never shares a file with the old one. Only your own parts; an admin, anyone's.
   */
  .post("/:id/reuse", async (c) => {
    const part = await partFor(c);
    if (part.retiredAt) throw new HttpError(409, `${part.modelName} was split into pieces. Use the pieces instead.`);
    if (!fs.existsSync(dataPath(part.modelPath))) throw new HttpError(409, `The file for ${part.modelName} is gone.`);
    fs.mkdirSync(MODELS_DIR, { recursive: true });
    const id = crypto.randomUUID();
    const path = `${MODELS_PREFIX}${id}.${part.modelFormat}`;
    const source = part.sourcePath && fs.existsSync(dataPath(part.sourcePath)) ? `${MODELS_PREFIX}${id}.step` : null;
    fs.copyFileSync(dataPath(part.modelPath), dataPath(path));
    if (source) fs.copyFileSync(dataPath(part.sourcePath!), dataPath(source));
    return c.json({ id, path, name: part.modelName, bytes: fs.statSync(dataPath(path)).size, format: part.modelFormat, source } satisfies Upload, 201);
  })

  /** The model as uploaded. */
  .get("/:id/model", async (c) => {
    const part = await partFor(c);
    // A STEP upload's model is the 3MF made from it, so it is not named .step.
    const name = part.sourcePath ? part.modelName.replace(/\.[^./\\]*$/, "") + ".3mf" : part.modelName;
    const filename = name.replace(/[^\w.\- ]+/g, "_");
    return sendFile(dataPath(part.modelPath), {
      "content-type": "application/octet-stream",
      "content-disposition": `${c.req.query("download") != null ? "attachment" : "inline"}; filename="${filename}"`,
      "cache-control": "private, max-age=3600",
    });
  })

  /** The STEP file the model was made from, as uploaded. */
  .get("/:id/source", async (c) => {
    const part = await partFor(c);
    if (!part.sourcePath) throw notFound();
    const filename = part.modelName.replace(/[^\w.\- ]+/g, "_");
    return sendFile(dataPath(part.sourcePath), {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "private, max-age=3600",
    });
  })

  /** The separate bodies in the model, worked out once and kept. None listed when the file will not read. */
  .get("/:id/pieces", async (c) => c.json(await piecesOf(await partFor(c))))

  /** Split to objects: the part becomes one part per piece, here and on the saved plates that held it. */
  .post("/:id/split", async (c) => {
    const who = await viewer(c);
    return c.json(await splitPart(who, uuidParam(c)));
  })

  /** Undo a split (id is the whole): the pieces are retired and the whole is back. */
  .post("/:id/join", async (c) => {
    const who = await viewer(c);
    return c.json(await joinPart(who, uuidParam(c)));
  })

  /**
   * The model as the slicer reads it: binary STL in canonical triangle order,
   * which is what plates place and paint.
   */
  .get("/:id/mesh", async (c) => {
    const part = await partFor(c);
    try {
      const res = await canonicalMesh(part.modelPath);
      const length = res.headers.get("content-length");
      return new Response(res.body, {
        headers: { "content-type": "model/stl", "cache-control": "private, max-age=3600", ...(length ? { "content-length": length } : {}) },
      });
    } catch (error) {
      throw new HttpError(502, error instanceof SlicerError ? error.message : "Could not read the model.");
    }
  })

  .get("/:id/picture", async (c) => {
    const part = await partFor(c);
    if (!part.thumbPath) throw notFound();
    return sendFile(dataPath(part.thumbPath), { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable" });
  })

  /** A browser drew it (in the part's colour): keep it, so lists show pictures. */
  .put("/:id/picture", async (c) => {
    const part = await partFor(c);
    const path = savePicture(`part-${part.id}`, new Uint8Array(await c.req.arrayBuffer()));
    await db.update(jobParts).set({ thumbPath: path }).where(eq(jobParts.id, part.id));
    if (part.thumbPath) removeStored(part.thumbPath);
    announce("jobs", "plates");
    return c.json({ ok: true });
  });
