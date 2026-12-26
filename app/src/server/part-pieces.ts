import fs from "node:fs";

import { eq } from "drizzle-orm";

import { db } from "@server/db";
import { jobParts, type JobPart } from "@server/db/schema";
import { findModelPieces } from "@server/models";
import { dataPath } from "@server/storage";
import type { PartPieces } from "@shared/api";

/**
 * A part's pieces: from the cache, or worked out once by the model worker and kept.
 * A file that will not read has none (and nothing is kept, so the next ask tries again).
 */
export async function piecesOf(part: Pick<JobPart, "id" | "modelPath" | "modelFormat" | "pieces">): Promise<PartPieces> {
  if (part.pieces) return part.pieces;
  try {
    const found = await findModelPieces(new Uint8Array(fs.readFileSync(dataPath(part.modelPath))), part.modelFormat);
    await db.update(jobParts).set({ pieces: found }).where(eq(jobParts.id, part.id));
    return found;
  } catch (error) {
    console.warn(`[parts] could not find the pieces of ${part.id}:`, (error as Error).message);
    return { pieces: [], more: 0 };
  }
}

/** Work the pieces out behind the scenes, so the plate builder finds them ready. */
export async function warmPieces(partId: string) {
  try {
    const [part] = await db.select().from(jobParts).where(eq(jobParts.id, partId)).limit(1);
    if (part && !part.pieces) await piecesOf(part);
  } catch (error) {
    console.warn(`[parts] could not warm the pieces of ${partId}:`, (error as Error).message);
  }
}
