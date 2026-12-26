import { useEffect, useState } from "react";

import type { Size3 } from "@shared/api";
import type { ModelFormat } from "@shared/geometry/types";

/** The colour a part is drawn in before it has one. */
export const UNPICKED = "#c9c6da";

/**
 * A small drawing of a file that is still on this computer, in `colour`.
 * Drawn off screen (one shared canvas, so many rows cost one WebGL context)
 * and redrawn when the colour changes. Reports the model's size once read.
 */
export function useLocalPicture(url: string, format: ModelFormat, colour: string, onSize?: (size: Size3) => void) {
  const [picture, setPicture] = useState<{ url: string; colour: string } | null>(null);
  const [broken, setBroken] = useState<string | null>(null);

  useEffect(() => {
    // Nothing to draw yet: a STEP file waits for the server's mesh.
    if (!url) return;
    let live = true;
    let made: string | null = null;
    (async () => {
      const [{ loadModel }, { drawModel }] = await Promise.all([import("@shared/geometry/load"), import("@client/three/picture")]);
      const model = await loadModel(url, format);
      if (!live) return;
      const [x, y, z] = model.bounds.size;
      onSize?.({ x, y, z });
      const png = await drawModel(model, colour);
      if (!live) return;
      made = URL.createObjectURL(png);
      setPicture({ url: made, colour });
      setBroken(null);
    })().catch((error: unknown) => {
      if (live) setBroken(error instanceof Error && error.message ? error.message : "We could not read this model.");
    });
    return () => {
      live = false;
      // The old drawing stays up until the new one is ready, then goes.
      if (made) setTimeout(() => URL.revokeObjectURL(made!), 2000);
    };
    // onSize is told once per model; a new function each render must not redraw.
  }, [url, format, colour]);

  return { picture: picture?.url ?? null, broken };
}

/** Draw a sent part in its colour and keep the drawing on the server, so My prints shows it at once. */
export async function keepPicture(partId: string, url: string, format: ModelFormat, colour: string) {
  try {
    const [{ loadModel }, { drawModel }, { savePartPicture }] = await Promise.all([import("@shared/geometry/load"), import("@client/three/picture"), import("@client/lib/api")]);
    await savePartPicture(partId, await drawModel(await loadModel(url, format), colour));
  } catch (error) {
    // My prints draws missing pictures itself.
    console.warn("Could not keep the picture:", error);
  }
}
