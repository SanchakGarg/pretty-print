import type { CopyView, JobView, PartView } from "@shared/api";
import type { ModelFormat } from "@shared/geometry/types";

/** "monitor_arm-hook_v3.stl" becomes "Monitor arm hook v3". */
export function nameFrom(file: string) {
  const name = file
    .replace(/\.(stl|3mf|step|stp)$/i, "")
    .replace(/[_\-.\s]+/g, " ")
    .trim()
    .slice(0, 120);
  return name ? name[0]!.toUpperCase() + name.slice(1) : "";
}

export const formatOf = (name: string): ModelFormat | null => (/\.stl$/i.test(name) ? "stl" : /\.3mf$/i.test(name) ? "3mf" : null);

/** What kind of file it is by its name: a mesh (STL, 3MF), or a STEP the server turns into one. */
export const kindOf = (name: string): ModelFormat | "step" | null => formatOf(name) ?? (/\.(step|stp)$/i.test(name) ? "step" : null);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Nothing more will happen to it: done, rejected or cancelled ("withdrawn" in the API). */
export const isFinished = (job: Pick<JobView, "status">) => job.status === "done" || job.status === "rejected" || job.status === "withdrawn";

/** The owner may cancel it while it is in review or in the queue and none of it is on a plate. The server checks too. */
export const canWithdraw = (job: JobView) => (job.state === "review" || job.state === "active") && job.counts.planned + job.counts.printing + job.counts.printed === 0;

/** Some copies printing or printed, not all printed: worth a progress bar. */
export const isMoving = (job: JobView) => job.state === "active" && job.counts.printing + job.counts.printed > 0 && job.counts.printed < job.counts.total;

/*
 * Whether copies are laid out on a plate yet is the admins' business: to
 * the person waiting, a copy that is not printing is simply waiting.
 */
export const asWaiting = <C extends { planned: number; waiting: number }>(c: C): C => ({ ...c, waiting: c.waiting + c.planned, planned: 0 });
export const hidePlates = (copies: CopyView[]): CopyView[] => copies.map((c) => (c.state === "planned" ? { state: "waiting", plate: null, objectCode: null } : c));

/** Files an admin would not print, unless every one was (the status says that). */
export const rejectedFiles = (job: JobView) => (job.status === "rejected" ? 0 : job.parts.filter((p) => p.rejected).length);

/** Copies that will be printed: a rejected file's do not count, unless the whole print was rejected (then it is what was asked for). */
export const copiesOf = (job: JobView) => job.parts.reduce((n, p) => n + (p.rejected && job.status !== "rejected" ? 0 : p.quantity), 0);

/** A part as the picture components want it. */
export const thumbOf = (part: PartView) => ({ id: part.id, title: part.modelName, pictureUrl: part.pictureUrl, colourHex: part.colourHex });

/** Runs of copies in the same place: "Copies 1–3, printed on P-243Y3". */
export type CopyRun = { from: number; to: number; copy: CopyView };

export function runsOf(copies: CopyView[]): CopyRun[] {
  const runs: CopyRun[] = [];
  copies.forEach((copy, i) => {
    const last = runs[runs.length - 1];
    if (last && last.copy.state === copy.state && last.copy.plate?.code === copy.plate?.code) last.to = i + 1;
    else runs.push({ from: i + 1, to: i + 1, copy });
  });
  return runs;
}

export const runLabel = ({ from, to }: CopyRun) => (from === to ? `Copy ${from}` : `Copies ${from}–${to}`);
