import { formatDuration } from "@shared/format";
import type { RunStatus, RunView } from "@shared/history";

/* Plain words for a run, kept apart from the table so they can be tested. */

export const RUN_LABEL: Record<RunStatus, string> = {
  printing: "Printing",
  paused: "Paused",
  printed: "Printed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const live = (run: Pick<RunView, "status">) => run.status === "printing" || run.status === "paused";

/** "layer 120/300 · 12 min left", or as much of it as the printer said. */
export function progressLine(run: Pick<RunView, "layer" | "totalLayers" | "remainingMinutes">) {
  const bits: string[] = [];
  if (run.layer != null) bits.push(run.totalLayers ? `layer ${run.layer}/${run.totalLayers}` : `layer ${run.layer}`);
  if (run.remainingMinutes != null) bits.push(`${formatDuration(run.remainingMinutes * 60)} left`);
  return bits.join(" · ");
}

/** How long it ran: to its end, or so far while it is still going. */
export function runLength(run: Pick<RunView, "startedAt" | "endedAt" | "status">, now = Date.now()) {
  const end = run.endedAt ? new Date(run.endedAt).getTime() : live(run) ? now : null;
  if (end == null) return null;
  const seconds = (end - new Date(run.startedAt).getTime()) / 1000;
  return seconds >= 0 ? formatDuration(seconds) : null;
}

/** "1–50 of 312". */
export function rangeLine(page: number, pageSize: number, total: number) {
  if (total === 0) return "0 prints";
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return `${first}–${last} of ${total}`;
}

/** "Aarav" from "Aarav Mehta". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** The file is only the print's name with an ending ("Gear.gcode.3mf" for "Gear"), so it says nothing new. */
export function fileAddsNothing(name: string, file: string | null) {
  if (!file) return true;
  const bare = (s: string) => s.trim().toLowerCase().replace(/(\.gcode)?\.3mf$|\.gcode$|\.bgcode$/, "");
  return bare(file) === bare(name);
}

/** Filaments grouped by material, in the order they came: PLA with its colours, then PETG with its own. */
export function byMaterial<F extends { type: string | null; colourHex: string | null }>(filaments: F[]) {
  const groups = new Map<string, Array<string | null>>();
  for (const f of filaments) {
    if (!f.type && !f.colourHex) continue;
    const key = f.type ?? "—";
    const colours = groups.get(key) ?? [];
    if (!colours.includes(f.colourHex)) colours.push(f.colourHex);
    groups.set(key, colours);
  }
  return [...groups].map(([type, colours]) => ({ type, colours }));
}
