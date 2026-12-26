import { useCallback, useEffect, useRef, useState } from "react";

import { reusePart, uploadFile, uploadUrl } from "@client/lib/api";
import type { PartView, Size3, Upload } from "@shared/api";
import { FILAMENTS, choosableColour, choosableFilament } from "@shared/filaments";
import type { ModelFormat } from "@shared/geometry/types";

import { kindOf } from "./words";

/** The most files one print may have. The server says the same. */
export const MAX_PARTS = 20;

/** One file in the composer: it starts going up the moment it is added. */
export type Draft = {
  key: string;
  file: File;
  format: ModelFormat;
  /**
   * The file itself, to draw it without downloading it back. A STEP file can't be drawn here: it has
   * none ("") until the server has made a mesh of it, then the server's copy.
   */
  url: string;
  /** A STEP file: the server makes a mesh (a 3MF) of it once it is up, which takes a while. */
  step: boolean;
  /** One of your earlier parts, used again: its id. The server copies its file instead of an upload. `file` is only its name. */
  from: string | null;
  /** How much has gone up, 0 to 1. */
  fraction: number;
  upload: Upload | null;
  /** Why the upload failed. */
  failed: string | null;
  quantity: number;
  material: string | null;
  colourName: string | null;
  /** The weight for `material`, once asked. `grams` is null if it could not be weighed. */
  weight: { material: string; grams: number | null; size: Size3 | null } | null;
  /** Measured from the model itself, in mm. */
  size: Size3 | null;
  /** A small drawing in its colour (an object URL), once drawn. */
  picture: string | null;
  /** Why the model could not be read here. */
  broken: string | null;
  /** What the server said was wrong with this part. */
  problem: string | null;
};

/** A STEP file is all up, and the server is making a mesh of it: its answer comes once that is done. */
export const makingMesh = (d: Pick<Draft, "step" | "upload" | "failed" | "fraction">) => d.step && !d.upload && !d.failed && d.fraction >= 1;

export type DraftChange = Partial<Pick<Draft, "quantity" | "material" | "colourName" | "weight" | "size" | "picture" | "broken" | "problem">>;

/** Let go of a file still on this computer: its object URL and the model read from it. */
export function forget({ url, format }: Pick<Draft, "url" | "format">) {
  if (!url) return;
  if (url.startsWith("blob:")) URL.revokeObjectURL(url);
  // Loaded already by whoever drew it; imported here so the page itself stays light.
  void import("@shared/geometry/load").then(({ evictModel }) => evictModel(url, format));
}

let made = 0;

/** Black PLA when a profile offers it; else the first material on offer and its first colour. */
function startingChoice(): { material: string | null; colourName: string | null } {
  const pla = choosableFilament("PLA");
  const filament = pla ?? FILAMENTS[0] ?? null;
  if (!filament) return { material: null, colourName: null };
  const colour = filament.colours.find((c) => c.id === "black") ?? filament.colours[0] ?? null;
  return { material: filament.id, colourName: colour?.name ?? null };
}

export function useParts() {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const controls = useRef(new Map<string, AbortController>());

  const patch = useCallback((key: string, change: Partial<Draft>) => setDrafts((list) => list.map((d) => (d.key === key ? { ...d, ...change } : d))), []);

  const send = useCallback(
    (key: string, file: File, from: string | null = null) => {
      controls.current.get(key)?.abort();
      const control = new AbortController();
      controls.current.set(key, control);
      const going = from ? reusePart(from, control.signal) : uploadFile(file, (fraction) => !control.signal.aborted && patch(key, { fraction }), control.signal);
      going.then(
        (upload) => {
          if (control.signal.aborted) return;
          controls.current.delete(key);
          // A STEP file is drawn from the mesh the server made of it; an earlier part, from the server's copy.
          patch(key, { upload, fraction: 1, ...(upload.source || from ? { url: uploadUrl(upload.id), format: upload.format } : {}) });
        },
        (error: Error) => {
          if (control.signal.aborted) return;
          controls.current.delete(key);
          patch(key, { failed: error.message, fraction: 0 });
        },
      );
    },
    [patch],
  );

  /** Takes the files it can; says why it left any out, and which it took. */
  const add = useCallback(
    (files: File[]): { problem: string | null; added: string[] } => {
      const problems: string[] = [];
      const room = MAX_PARTS - drafts.length;
      const fresh: Draft[] = [];
      for (const file of files) {
        const kind = kindOf(file.name);
        if (!kind) problems.push(`${file.name} is not an STL, 3MF or STEP file.`);
        else if (file.size === 0) problems.push(`${file.name} is empty. Export it again.`);
        else if (fresh.length >= room) {
          problems.push(`One print takes ${MAX_PARTS} files at most.`);
          break;
        } else {
          made += 1;
          fresh.push({
            key: `d${made}`,
            file,
            format: kind === "step" ? "3mf" : kind,
            url: kind === "step" ? "" : URL.createObjectURL(file),
            step: kind === "step",
            from: null,
            fraction: 0,
            upload: null,
            failed: null,
            quantity: 1,
            // Most prints are black PLA, so every new part starts as that, when the printers have it.
            ...startingChoice(),
            weight: null,
            size: null,
            picture: null,
            broken: null,
            problem: null,
          });
        }
      }
      if (fresh.length) {
        setDrafts((list) => [...list, ...fresh]);
        for (const d of fresh) send(d.key, d.file);
      }
      return { problem: problems.length ? problems.join(" ") : null, added: fresh.map((d) => d.key) };
    },
    [drafts.length, send],
  );

  /** Earlier parts, used again: each keeps its material and colour when the printers still have them. Says why it left any out, and which it took. */
  const addPast = useCallback(
    (parts: PartView[]): { problem: string | null; added: string[] } => {
      const room = MAX_PARTS - drafts.length;
      const fresh: Draft[] = parts.slice(0, Math.max(0, room)).map((part) => {
        made += 1;
        const same = choosableColour(part.material, part.colourName);
        return {
          key: `d${made}`,
          file: new File([], part.modelName),
          format: part.modelFormat,
          // Drawn from the server's copy once it is made.
          url: "",
          step: false,
          from: part.id,
          fraction: 0,
          upload: null,
          failed: null,
          quantity: 1,
          ...(same ? { material: part.material, colourName: same.name } : startingChoice()),
          weight: null,
          size: part.size,
          picture: null,
          broken: null,
          problem: null,
        };
      });
      if (fresh.length) {
        setDrafts((list) => [...list, ...fresh]);
        for (const d of fresh) send(d.key, d.file, d.from);
      }
      return { problem: fresh.length < parts.length ? `One print takes ${MAX_PARTS} files at most.` : null, added: fresh.map((d) => d.key) };
    },
    [drafts.length, send],
  );

  const change = useCallback(
    (key: string, next: DraftChange) =>
      setDrafts((list) =>
        list.map((d) => {
          if (d.key !== key) return d;
          // Changing what it is clears what the server said; a weight or size arriving does not.
          const touched = next.quantity !== undefined || next.material !== undefined || next.colourName !== undefined;
          const out = { ...d, ...next, problem: "problem" in next ? (next.problem ?? null) : touched ? null : d.problem };
          // A new material keeps the colour only if it comes in it too.
          if (next.material !== undefined && next.material !== d.material && !choosableColour(next.material, out.colourName)) out.colourName = null;
          return out;
        }),
      ),
    [],
  );

  const remove = useCallback((key: string) => {
    controls.current.get(key)?.abort();
    controls.current.delete(key);
    setDrafts((list) => {
      const gone = list.find((d) => d.key === key);
      if (gone) forget(gone);
      return list.filter((d) => d.key !== key);
    });
  }, []);

  const retry = useCallback(
    (key: string) => {
      const d = drafts.find((x) => x.key === key);
      if (!d) return;
      patch(key, { failed: null, fraction: 0 });
      send(key, d.file, d.from);
    },
    [drafts, patch, send],
  );

  /** Start again. The sent files stay on the server; their object URLs are let go (with `forget`) by whoever still draws them. */
  const clear = useCallback(() => {
    controls.current.forEach((c) => c.abort());
    controls.current.clear();
    setDrafts([]);
  }, []);

  // Leaving the page stops any upload and lets go of the files still here.
  const live = useRef(drafts);
  live.current = drafts;
  useEffect(() => {
    const all = controls.current;
    return () => {
      all.forEach((c) => c.abort());
      live.current.forEach(forget);
    };
  }, []);

  return { drafts, add, addPast, change, remove, retry, clear, setDrafts };
}
