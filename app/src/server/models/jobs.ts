import { findPieces } from "@shared/geometry/pieces";
import { parse3mf } from "@shared/geometry/threemf";
import { parseStl } from "@shared/geometry/stl";
import type { ModelFormat } from "@shared/geometry/types";
import type { PartPieces } from "@shared/api";
import { stepTo3mf } from "./step";
import { writeStl } from "./write-stl";

/** What the worker is asked to do, and what it answers. Bytes go over as they are (copied). */
export type ModelTask =
  | { kind: "step"; bytes: Uint8Array }
  | { kind: "pieces"; bytes: Uint8Array; format: ModelFormat }
  | { kind: "split"; bytes: Uint8Array; format: ModelFormat };

/** One piece cut out of a model: its name and size, and itself as a binary STL in the file's own frame. */
export type SplitPiece = { name: string; size: { x: number; y: number; z: number }; triangles: number; stl: Uint8Array };

export type ModelAnswer = { kind: "step"; bytes: Uint8Array } | { kind: "pieces"; pieces: PartPieces } | { kind: "split"; pieces: SplitPiece[]; more: number };

function load(bytes: Uint8Array, format: ModelFormat) {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return format === "3mf" ? parse3mf(copy) : parseStl(copy);
}

/** Do one task here and now. The worker calls this; tests may too. */
export async function runModelTask(task: ModelTask): Promise<ModelAnswer> {
  if (task.kind === "step") return { kind: "step", bytes: await stepTo3mf(task.bytes) };
  const model = load(task.bytes, task.format);
  const found = findPieces(model);
  if (task.kind === "pieces") {
    return { kind: "pieces", pieces: { pieces: found.pieces.map((p) => ({ name: p.name, size: p.size, triangles: p.triangleIndices.length })), more: found.more } };
  }
  const positions = model.geometry.getAttribute("position").array as Float32Array;
  const pieces = found.pieces.map((p) => {
    const own = new Float32Array(p.triangleIndices.length * 9);
    p.triangleIndices.forEach((t, i) => own.set(positions.subarray(t * 9, t * 9 + 9), i * 9));
    return { name: p.name, size: p.size, triangles: p.triangleIndices.length, stl: writeStl(own, p.name) };
  });
  return { kind: "split", pieces, more: found.more };
}
