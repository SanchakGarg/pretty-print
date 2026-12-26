import { parentPort } from "node:worker_threads";

import { runModelTask, type ModelTask } from "./jobs";

/*
 * The worker thread: STEP conversion and piece finding are slow and heavy,
 * so they never run on the server's own thread. One task at a time.
 */
parentPort!.on("message", async (message: { id: number; task: ModelTask }) => {
  try {
    const answer = await runModelTask(message.task);
    // Moved, not copied, when the bytes are the whole buffer.
    const whole = (bytes: Uint8Array) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer as ArrayBuffer] : []);
    const transfer = answer.kind === "step" ? whole(answer.bytes) : answer.kind === "split" ? answer.pieces.flatMap((p) => whole(p.stl)) : [];
    parentPort!.postMessage({ id: message.id, answer }, transfer);
  } catch (error) {
    parentPort!.postMessage({ id: message.id, error: (error as Error).message || "It could not be read." });
  }
});
