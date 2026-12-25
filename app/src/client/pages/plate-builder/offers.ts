import type { JobView, PartView, Person } from "@shared/api";
import type { FilamentKey } from "@shared/progress";
import type { JobState } from "@shared/status";

import { waitingNumbers } from "./copies";

/*
 * What the job search offers for a plate: every part of every job that can
 * go on one, grouped by job. A part with copies waiting offers those; any
 * other part can still go on as extra copies (a reprint). Pure: shared by
 * the builder's "Add parts" and the Plates page's "New plate".
 */

/** One part in the search, and how much of it can go on the plate. */
export type PartOffer = {
  part: PartView;
  /** The job's own copy numbers free to place: waiting, and not on the plate already. Anything more is extra. */
  free: number[];
  /** What to show beside it: "3 copies waiting", or why none are ("All on plates", "Printed"). */
  standing: string;
};

/** A job and its parts on offer. `owner` is null for a part only the builder knows about. */
export type JobOffer = { code: string; title: string; owner: Person | null; parts: PartOffer[] };

/** A part the builder knows already, with the copy numbers it could put back. */
export type KnownOffer = { part: PartView; jobTitle: string; free: number[] };

/** Jobs whose parts can go on a plate: in the queue, or done (as extra copies). */
export const canReprint = (state: JobState) => state === "active" || state === "done";

export const copiesWord = (n: number) => `${n} ${n === 1 ? "copy" : "copies"}`;

/** Why a part has no copies waiting, in a word or two. */
export function standingOf(job: { state: JobState }, part: Pick<PartView, "counts">): string {
  const c = part.counts;
  if (c.total > 0 && c.printed >= c.total) return "Printed";
  if (job.state === "done") return "Marked done";
  if (c.printed > 0) return "Printed or on plates";
  return "All on plates";
}

/** A part's offer. Only an approved job's copies wait; `taken` are numbers already on the builder. */
export function offerOf(job: { state: JobState }, part: PartView, taken: ReadonlySet<number> = new Set()): PartOffer {
  const waiting = job.state === "active" && !part.rejected ? waitingNumbers(part) : [];
  return withFree(job, part, waiting.filter((n) => !taken.has(n)));
}

function withFree(job: { state: JobState }, part: PartView, free: number[]): PartOffer {
  return { part, free, standing: free.length ? `${copiesWord(free.length)} waiting` : standingOf(job, part) };
}

/** In the plate's filament. A plate with colours on it (an H2C, a U1) takes any colour of its material: `colourName` is "". */
const inFilament = (part: PartView, filament?: FilamentKey) => !filament || (part.material === filament.material && (filament.colourName === "" || part.colourName === filament.colourName));

/**
 * The jobs to offer, from a page of jobs. Only jobs in the queue or done, and
 * never a rejected file. With `filament`, only parts in it. Parts the builder
 * knows use its own free numbers (they include the plate's own copies when
 * editing). Jobs with copies waiting come first; otherwise the order stays.
 */
export function offerJobs(
  jobs: readonly JobView[],
  opts: { filament?: FilamentKey; known?: readonly KnownOffer[]; taken?: (partId: string) => ReadonlySet<number> } = {},
): JobOffer[] {
  const known = new Map((opts.known ?? []).map((k) => [k.part.id, k]));
  const seen = new Set<string>();
  const out: JobOffer[] = [];
  for (const job of jobs) {
    if (!canReprint(job.state)) continue;
    const parts = job.parts
      .filter((p) => !p.rejected && inFilament(p, opts.filament))
      .map((p) => {
        seen.add(p.id);
        const k = known.get(p.id);
        return k ? withFree(job, p, k.free.filter((n) => n <= p.quantity)) : offerOf(job, p, opts.taken?.(p.id));
      });
    if (parts.length) out.push({ code: job.code, title: job.title, owner: job.owner, parts });
  }
  // Copies the builder could put back, of jobs this page did not bring.
  for (const k of known.values()) {
    const free = k.free.filter((n) => n <= k.part.quantity);
    if (seen.has(k.part.id) || !free.length || !inFilament(k.part, opts.filament)) continue;
    const job = out.find((j) => j.code === k.part.jobCode && !j.owner);
    const offer = withFree({ state: "active" }, k.part, free);
    if (job) job.parts.push(offer);
    else out.push({ code: k.part.jobCode, title: k.jobTitle, owner: null, parts: [offer] });
  }
  const waiting = (j: JobOffer) => Number(j.parts.some((p) => p.free.length > 0));
  return out.sort((a, b) => waiting(b) - waiting(a));
}

/** Codes as people type them: O for 0 and I or L for 1 after the prefix, like the server reads them. */
function asCode(value: string) {
  const upper = value.trim().toUpperCase();
  const dash = upper.indexOf("-");
  return dash < 0 ? upper : upper.slice(0, dash + 1) + upper.slice(dash + 1).replace(/O/g, "0").replace(/[IL]/g, "1");
}

/**
 * Narrow the offers to a search: by part code, file name, print title or
 * owner. A job that matches keeps all its parts; otherwise only its parts
 * that match stay.
 */
export function searchOffers(list: readonly JobOffer[], q: string): JobOffer[] {
  const words = q.trim().toLowerCase();
  if (!words) return [...list];
  const code = asCode(q);
  const has = (text: string) => text.toLowerCase().includes(words);
  return list.flatMap((job) => {
    if (has(job.title) || job.code.includes(code) || (job.owner && (has(job.owner.name) || job.owner.code === code))) return [job];
    const parts = job.parts.filter((o) => o.part.code.includes(code) || has(o.part.modelName));
    return parts.length ? [{ ...job, parts }] : [];
  });
}

/** What ticking a whole job picks: its parts with copies free, or every part when none has (a reprint). */
export const jobPicks = (job: JobOffer): PartOffer[] => {
  const free = job.parts.filter((p) => p.free.length > 0);
  return free.length ? free : job.parts;
};
