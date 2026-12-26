import { Worker } from "node:worker_threads";

import type { PartPieces } from "@shared/api";
import type { ModelFormat } from "@shared/geometry/types";
import type { ModelAnswer, ModelTask, SplitPiece } from "./jobs";

export type { SplitPiece } from "./jobs";

/**
 * One worker thread does the heavy model work (STEP conversion, finding
 * pieces, cutting them out), one task at a time, first come first served.
 * A task that takes longer than MODEL_JOB_SECONDS is given up on: the worker
 * is stopped and a fresh one starts for the next.
 */
const TIMEOUT_MS = Number(process.env.MODEL_JOB_SECONDS ?? 180) * 1000;

/** The worker's file: next to this one under tsx (dev, tests), or the tsup bundle next to main.js (prod). */
const workerUrl = () => (import.meta.url.endsWith(".ts") ? new URL("./worker.ts", import.meta.url) : new URL("./models-worker.js", import.meta.url));

type Waiting = { task: ModelTask; resolve: (answer: ModelAnswer) => void; reject: (error: Error) => void };

let worker: Worker | null = null;
let current: (Waiting & { id: number; timer: NodeJS.Timeout }) | null = null;
const queue: Waiting[] = [];
let counter = 0;

function stop(error: Error) {
  const had = current;
  current = null;
  const old = worker;
  worker = null;
  if (old) {
    old.removeAllListeners();
    old.on("error", () => {});
    void old.terminate();
  }
  if (had) {
    clearTimeout(had.timer);
    had.reject(error);
  }
  next();
}

function next() {
  if (current || queue.length === 0) return;
  const job = queue.shift()!;
  if (!worker) {
    worker = new Worker(workerUrl());
    // Not keeping the server alive just for this.
    worker.unref();
    worker.on("message", (message: { id: number; answer?: ModelAnswer; error?: string }) => {
      if (!current || current.id !== message.id) return;
      const done = current;
      current = null;
      clearTimeout(done.timer);
      if (message.answer) done.resolve(message.answer);
      else done.reject(new Error(message.error ?? "It could not be read."));
      next();
    });
    worker.on("error", (error) => stop(new Error(`The model worker stopped: ${error.message}`)));
    worker.on("exit", (code) => {
      if (worker && code !== 0) stop(new Error("The model worker stopped."));
    });
  }
  const id = (counter += 1);
  const timer = setTimeout(() => stop(new Error(`That took more than ${Math.round(TIMEOUT_MS / 1000)} seconds, so it was stopped.`)), TIMEOUT_MS);
  current = { ...job, id, timer };
  worker.postMessage({ id, task: job.task });
}

function run<K extends ModelAnswer["kind"]>(task: ModelTask): Promise<Extract<ModelAnswer, { kind: K }>> {
  return new Promise((resolve, reject) => {
    queue.push({ task, resolve: resolve as (answer: ModelAnswer) => void, reject });
    next();
  });
}

/** A STEP file's bytes as a 3MF, one object per body. Rejects with the reason it could not. */
export async function convertStep(bytes: Uint8Array): Promise<Uint8Array> {
  return (await run<"step">({ kind: "step", bytes })).bytes;
}

/** A model's separate pieces, as the part cache stores them. */
export async function findModelPieces(bytes: Uint8Array, format: ModelFormat): Promise<PartPieces> {
  return (await run<"pieces">({ kind: "pieces", bytes, format })).pieces;
}

/** Every piece of a model cut out as a binary STL (in the file's own frame). `more` is above the limit. */
export async function cutModelPieces(bytes: Uint8Array, format: ModelFormat): Promise<{ pieces: SplitPiece[]; more: number }> {
  const answer = await run<"split">({ kind: "split", bytes, format });
  return { pieces: answer.pieces, more: answer.more };
}
