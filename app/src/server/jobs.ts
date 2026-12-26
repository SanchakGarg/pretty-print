import { and, asc, count, eq, gte, inArray, isNull, sql, type SQL } from "drizzle-orm";

import { db } from "@server/db";
import { jobParts, jobs, plateObjects, plates, users, type Job, type JobPart, type User } from "@server/db/schema";
import { announce } from "@server/events";
import { normaliseCode, objectCode, partCode, parsePartCode } from "@server/ids";
import { estimate } from "@server/slicer";
import type { CopyView, FinishedStatus, JobPage, JobQuery, JobSort, JobView, PartView, Person, PlateRef, QueueRow, QueueView } from "@shared/api";
import { filamentById } from "@shared/filaments";
import {
  HOLDING_PLATE_STATUSES,
  JOB_FILTERS,
  JOB_STATUSES,
  PLATE_COUNTS_AS,
  addCounts,
  jobStatus,
  matchesFilter,
  partCounts,
  queuePlaces,
  type Counts,
  type JobFilter,
} from "@shared/progress";
import type { PlateStatus } from "@shared/status";

export const PAGE_SIZE = 50;

/** Changes whenever the picture does, so browsers can cache it for good. */
export const versionOf = (picturePath: string) => picturePath.replace(/^.*-|\.png$/g, "");

export const partUrls = (part: Pick<JobPart, "id" | "thumbPath" | "sourcePath">) => ({
  pictureUrl: part.thumbPath ? `/api/parts/${part.id}/picture?v=${versionOf(part.thumbPath)}` : null,
  modelUrl: `/api/parts/${part.id}/model`,
  meshUrl: `/api/parts/${part.id}/mesh`,
  sourceUrl: part.sourcePath ? `/api/parts/${part.id}/source` : null,
});

export const personOf = (u: Pick<User, "id" | "code" | "name" | "avatarSeed">): Person => ({ id: u.id, code: u.code, name: u.name, avatar: u.avatarSeed ?? u.id });

/** Copies of a part that count: none once an admin has rejected the file. */
export const liveQuantity = (part: Pick<JobPart, "quantity" | "rejectedAt">) => (part.rejectedAt ? 0 : part.quantity);

/** Plate statuses whose copies count as planned (laid out, not yet on a printer). */
const PLANNING = (Object.keys(PLATE_COUNTS_AS) as PlateStatus[]).filter((st) => PLATE_COUNTS_AS[st] === "planned");
const statusIn = (list: readonly PlateStatus[]) =>
  sql`${plates.status} in (${sql.join(
    list.map((st) => sql`${st}`),
    sql`, `,
  )})`;

/* ---------- loading ---------- */

type ObjectOnPlate = { partId: string; n: number; plateId: string; plateCode: string; plateStatus: PlateStatus; plateCreatedAt: Date; finishedAt: Date | null };
export type LoadedJob = { job: Job; owner: Person; parts: Array<JobPart & { objects: ObjectOnPlate[] }> };

/**
 * Jobs with their owner, parts, and every object of theirs on any plate.
 * Extra copies (reprints an admin added) are left out: they are not the
 * job's, so they never count towards it and its owner never sees them.
 * Retired parts (a whole that was split into pieces, or pieces joined back) are
 * left out unless `retired` asks for them.
 */
export async function loadJobs(where?: SQL, opts: { retired?: boolean } = {}): Promise<LoadedJob[]> {
  const rows = await db
    .select({ job: jobs, owner: { id: users.id, code: users.code, name: users.name, avatarSeed: users.avatarSeed } })
    .from(jobs)
    .innerJoin(users, eq(users.id, jobs.ownerId))
    .where(where);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.job.id);
  // Everything at once when that is most of it; otherwise just these jobs'.
  const partRows = await db
    .select()
    .from(jobParts)
    .where(and(where ? inArray(jobParts.jobId, ids) : undefined, opts.retired ? undefined : isNull(jobParts.retiredAt)))
    .orderBy(asc(jobParts.n));
  const partIds = partRows.map((p) => p.id);
  const objectRows: ObjectOnPlate[] = partIds.length
    ? await db
        .select({
          partId: plateObjects.partId,
          n: plateObjects.n,
          plateId: plates.id,
          plateCode: plates.code,
          plateStatus: plates.status,
          plateCreatedAt: plates.createdAt,
          finishedAt: plates.finishedAt,
        })
        .from(plateObjects)
        .innerJoin(plates, eq(plates.id, plateObjects.plateId))
        .where(and(eq(plateObjects.extra, false), where ? inArray(plateObjects.partId, partIds) : undefined))
        .orderBy(asc(plates.createdAt), asc(plateObjects.n))
    : [];
  const objectsOf = new Map<string, ObjectOnPlate[]>();
  for (const o of objectRows) {
    let list = objectsOf.get(o.partId);
    if (!list) objectsOf.set(o.partId, (list = []));
    list.push(o);
  }
  const partsOf = new Map<string, LoadedJob["parts"]>();
  for (const p of partRows) {
    let list = partsOf.get(p.jobId);
    if (!list) partsOf.set(p.jobId, (list = []));
    list.push({ ...p, objects: objectsOf.get(p.id) ?? [] });
  }
  return rows.map((r) => ({ job: r.job, owner: personOf(r.owner), parts: partsOf.get(r.job.id) ?? [] }));
}

/**
 * Places in the queue for every job in it: approved jobs with copies not yet
 * on a printer (see queuePlaces). Rejected files do not count. Worked out in
 * one query.
 */
export async function queuePlaceMap(): Promise<Map<string, number>> {
  const rows = await db
    .select({
      jobId: jobs.id,
      code: jobs.code,
      createdAt: jobs.createdAt,
      quantity: jobParts.quantity,
      byHand: jobParts.printedByHand,
      held: sql<number>`count(${plateObjects.id}) filter (where ${statusIn(HOLDING_PLATE_STATUSES)})`.mapWith(Number),
      planned: sql<number>`count(${plateObjects.id}) filter (where ${statusIn(PLANNING)})`.mapWith(Number),
    })
    .from(jobParts)
    .innerJoin(jobs, and(eq(jobs.id, jobParts.jobId), eq(jobs.state, "active")))
    // Extra copies are not the job's: they hold no place.
    .leftJoin(plateObjects, and(eq(plateObjects.partId, jobParts.id), eq(plateObjects.extra, false)))
    .leftJoin(plates, eq(plates.id, plateObjects.plateId))
    .where(and(isNull(jobParts.rejectedAt), isNull(jobParts.retiredAt)))
    .groupBy(jobParts.id, jobs.id);
  const byJob = new Map<string, { id: string; code: string; state: "active"; createdAt: Date; counts: Counts }>();
  for (const r of rows) {
    const entry = byJob.get(r.jobId) ?? { id: r.jobId, code: r.code, state: "active" as const, createdAt: r.createdAt, counts: { printed: 0, printing: 0, planned: 0, waiting: 0, total: 0 } };
    entry.counts.waiting += Math.max(0, r.quantity - r.held - r.byHand);
    entry.counts.printed += r.byHand;
    entry.counts.planned += r.planned;
    entry.counts.total += r.quantity;
    byJob.set(r.jobId, entry);
  }
  return queuePlaces([...byJob.values()]);
}

/* ---------- views ---------- */

const COPY_ORDER = { printed: 0, printing: 1, planned: 2, waiting: 3 } as const;

export function toPartView(jobCode: string, part: LoadedJob["parts"][number]): PartView {
  const holding = part.objects.filter((o) => PLATE_COUNTS_AS[o.plateStatus]);
  const byHand = part.rejectedAt ? 0 : part.printedByHand;
  const counts = partCounts(
    liveQuantity(part),
    part.objects.map((o) => o.plateStatus),
    byHand,
  );
  const copies: CopyView[] = holding
    .map((o) => ({ state: PLATE_COUNTS_AS[o.plateStatus]!, plate: { code: o.plateCode, status: o.plateStatus }, objectCode: objectCode(o.plateCode, o.n) }))
    .sort((a, b) => COPY_ORDER[a.state] - COPY_ORDER[b.state]);
  // Printed by hand: printed copies with no plate, after the ones on plates.
  const firstNotPrinted = copies.findIndex((c) => c.state !== "printed");
  const byHandCopies: CopyView[] = Array.from({ length: byHand }, () => ({ state: "printed" as const, plate: null, objectCode: null, byHand: true }));
  copies.splice(firstNotPrinted < 0 ? copies.length : firstNotPrinted, 0, ...byHandCopies);
  for (let i = 0; i < counts.waiting; i += 1) copies.push({ state: "waiting", plate: null, objectCode: null });

  const plateMap = new Map<string, PlateRef & { copies: number }>();
  for (const o of part.objects) {
    if (o.plateStatus === "cancelled") continue;
    const entry = plateMap.get(o.plateCode) ?? { code: o.plateCode, status: o.plateStatus, copies: 0 };
    entry.copies += 1;
    plateMap.set(o.plateCode, entry);
  }
  return {
    id: part.id,
    code: partCode(jobCode, part.n),
    n: part.n,
    jobCode,
    modelName: part.modelName,
    modelFormat: part.modelFormat,
    modelBytes: part.modelBytes,
    size: part.size,
    grams: part.grams,
    weighing: part.weighState === "pending",
    quantity: part.quantity,
    printedByHand: part.printedByHand,
    material: part.material,
    colourName: part.colourName,
    colourHex: part.colourHex,
    ...partUrls(part),
    counts,
    copies,
    plates: [...plateMap.values()],
    rejected: part.rejectedAt ? { reason: part.rejectReason ?? "", at: part.rejectedAt.toISOString() } : null,
  };
}

export function toJobView(loaded: LoadedJob, places: Map<string, number>): JobView {
  const { job, owner } = loaded;
  const parts = loaded.parts.map((p) => toPartView(job.code, p));
  const counts = addCounts(parts.map((p) => p.counts));
  const status = jobStatus(job.state, counts);

  const plateList = new Map<string, PlateRef & { at: number }>();
  let lastPrinted: Date | null = null;
  for (const part of loaded.parts) {
    for (const o of part.objects) {
      if (o.plateStatus === "cancelled") continue;
      if (!plateList.has(o.plateCode)) plateList.set(o.plateCode, { code: o.plateCode, status: o.plateStatus, at: o.plateCreatedAt.getTime() });
      if (o.plateStatus === "printed" && o.finishedAt && (!lastPrinted || o.finishedAt > lastPrinted)) lastPrinted = o.finishedAt;
    }
  }
  // Copies marked as printed by hand bump the job's updatedAt, so the last of those and the last plate to print is when it finished.
  const byHandAt = loaded.parts.some((p) => !p.rejectedAt && p.printedByHand > 0) ? job.updatedAt : null;
  const doneAt = status !== "done" ? null : job.state === "done" ? (job.stateChangedAt ?? job.updatedAt) : byHandAt && (!lastPrinted || byHandAt > lastPrinted) ? byHandAt : lastPrinted;
  const known = loaded.parts.filter((p) => p.grams != null && !p.rejectedAt);
  return {
    id: job.id,
    code: job.code,
    title: job.title,
    note: job.note,
    state: job.state,
    status,
    remarks: job.remarks,
    owner,
    parts,
    counts,
    place: places.get(job.id) ?? null,
    plates: [...plateList.values()].sort((a, b) => a.at - b.at).map(({ code, status }) => ({ code, status })),
    grams: known.length ? known.reduce((g, p) => g + p.grams! * p.quantity, 0) : null,
    demo: job.demo,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    doneAt: doneAt?.toISOString() ?? null,
  };
}

/* ---------- lists ---------- */

function matchesSearch(view: JobView, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const code = normaliseCode(q);
  const part = parsePartCode(q);
  if (part) return view.code === part.jobCode && view.parts.some((p) => p.n === part.n);
  if (view.code.startsWith(code) || view.parts.some((p) => p.code.startsWith(code))) return true;
  return (
    view.title.toLowerCase().includes(needle) ||
    view.owner.name.toLowerCase().includes(needle) ||
    view.owner.code === code ||
    view.parts.some((p) => p.modelName.toLowerCase().includes(needle))
  );
}

/** An approved job with copies waiting for a plate, in the material and colour asked for (if any). */
export const hasWaiting = (view: Pick<JobView, "state" | "parts">, filament: Pick<JobQuery, "material" | "colour"> = {}) =>
  view.state === "active" &&
  view.parts.some(
    (p) =>
      !p.rejected &&
      p.counts.waiting > 0 &&
      (!filament.material || p.material === filament.material) &&
      (!filament.colour || p.colourName.toLowerCase() === filament.colour.toLowerCase()),
  );

const SORTS: Record<JobSort, (a: JobView, b: JobView) => number> = {
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt) || b.code.localeCompare(a.code),
  oldest: (a, b) => a.createdAt.localeCompare(b.createdAt) || a.code.localeCompare(b.code),
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
  owner: (a, b) => a.owner.name.localeCompare(b.owner.name) || a.createdAt.localeCompare(b.createdAt),
  status: (a, b) => JOB_STATUSES.indexOf(a.status) - JOB_STATUSES.indexOf(b.status) || a.createdAt.localeCompare(b.createdAt),
};

/** One page of jobs, with how many each filter holds. Members only ever see their own. */
export async function listJobs(query: JobQuery, who: User): Promise<JobPage> {
  const scope = who.role === "admin" && query.scope === "all" ? "all" : "mine";
  const [loaded, places] = await Promise.all([loadJobs(scope === "mine" ? eq(jobs.ownerId, who.id) : undefined), queuePlaceMap()]);
  let views = loaded.map((l) => toJobView(l, places));

  if (query.q) views = views.filter((v) => matchesSearch(v, query.q!));
  if (query.owner) views = views.filter((v) => v.owner.code === normaliseCode(query.owner!));
  if (query.material) views = views.filter((v) => v.parts.some((p) => p.material === query.material));
  if (query.colour) views = views.filter((v) => v.parts.some((p) => p.colourName.toLowerCase() === query.colour!.toLowerCase()));

  const counts = Object.fromEntries(JOB_FILTERS.map((f) => [f, views.filter((v) => matchesFilter(v.status, f)).length])) as Record<JobFilter, number>;
  const filter = query.status ?? "all";
  views = views.filter((v) => matchesFilter(v.status, filter));
  views.sort(SORTS[query.sort ?? (scope === "all" ? "oldest" : "newest")]);
  // The plate builder's job search: prints with copies waiting come first, then the ones to print again.
  if (filter === "printable") views.sort((a, b) => Number(hasWaiting(b, query)) - Number(hasWaiting(a, query)));

  const page = Math.max(1, Math.floor(query.page ?? 1));
  return { items: views.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: views.length, page, pageSize: PAGE_SIZE, counts };
}

/** One job, if this person may see it: their own, or any for an admin. */
export async function findJob(code: string, who: User): Promise<LoadedJob | null> {
  const normal = normaliseCode(code);
  const where = who.role === "admin" ? eq(jobs.code, normal) : and(eq(jobs.code, normal), eq(jobs.ownerId, who.id));
  const [loaded] = await loadJobs(where);
  return loaded ?? null;
}

export async function viewJobByCode(code: string, who: User): Promise<JobView | null> {
  const loaded = await findJob(code, who);
  return loaded ? toJobView(loaded, await queuePlaceMap()) : null;
}

/* ---------- the queue ---------- */

/**
 * What everyone sees: no names, no times; your own marked. A print is
 * printing, in the queue, or in review: whether it is on a plate yet is
 * never said.
 */
/** How long a finished print stays in the queue's Completed section. */
export const COMPLETED_FOR_MS = 7 * 86_400_000;

export async function queueView(who: User): Promise<QueueView> {
  const weekAgo = new Date(Date.now() - COMPLETED_FOR_MS);
  const [loaded, printingPlates, settled] = await Promise.all([
    loadJobs(inArray(jobs.state, ["review", "active"])),
    db
      .select({ n: count() })
      .from(plates)
      .where(inArray(plates.status, ["sending", "printing"])),
    // Marked done, rejected or cancelled in the last week.
    loadJobs(and(inArray(jobs.state, ["done", "rejected", "sent_back", "withdrawn"]), sql`coalesce(${jobs.stateChangedAt}, ${jobs.updatedAt}) >= ${weekAgo.toISOString()}`)),
  ]);
  const countsOf = (l: LoadedJob) => addCounts(l.parts.map((p) => partCounts(liveQuantity(p), p.objects.map((o) => o.plateStatus), p.rejectedAt ? 0 : p.printedByHand)));
  const all = loaded.map((l) => ({ loaded: l, counts: countsOf(l) }));
  const views = all.filter((v) => v.loaded.job.state === "active");
  const places = queuePlaces(views.map((v) => ({ id: v.loaded.job.id, code: v.loaded.job.code, state: v.loaded.job.state, createdAt: v.loaded.job.createdAt, counts: v.counts })));
  const row = (job: Job, copies: number): QueueRow => ({ code: job.code, title: job.title, mine: job.ownerId === who.id, copies });
  const byAge = (a: (typeof views)[number], b: (typeof views)[number]) => a.loaded.job.createdAt.getTime() - b.loaded.job.createdAt.getTime() || a.loaded.job.code.localeCompare(b.loaded.job.code);

  const printing = views.filter((v) => v.counts.printing > 0).sort(byAge);
  const waiting = views.filter((v) => places.has(v.loaded.job.id)).sort((a, b) => places.get(a.loaded.job.id)! - places.get(b.loaded.job.id)!);
  const review = all.filter((v) => v.loaded.job.state === "review").sort(byAge);

  // Finished in the last week: approved jobs whose last copy printed then, and jobs marked done, rejected or cancelled then.
  const lastPrinted = (l: LoadedJob) => Math.max(0, ...l.parts.flatMap((p) => p.objects.filter((o) => o.plateStatus === "printed" && o.finishedAt).map((o) => o.finishedAt!.getTime())));
  const printedOut = views.filter((v) => v.counts.total > 0 && v.counts.printed >= v.counts.total && lastPrinted(v.loaded) >= weekAgo.getTime());
  const completed = [
    ...printedOut.map((v) => ({ job: v.loaded.job, status: "done" as const, at: lastPrinted(v.loaded), copies: v.counts.printed })),
    ...settled.map((l) => {
      const counts = countsOf(l);
      const status: FinishedStatus = l.job.state === "done" ? "done" : l.job.state === "withdrawn" ? "withdrawn" : "rejected";
      return { job: l.job, status, at: (l.job.stateChangedAt ?? l.job.updatedAt).getTime(), copies: status === "done" ? Math.max(counts.printed, counts.total) : counts.total };
    }),
  ].sort((a, b) => b.at - a.at || a.job.code.localeCompare(b.job.code));

  return {
    stats: {
      inQueue: waiting.length,
      partsWaiting: waiting.reduce((n, v) => n + v.counts.waiting + v.counts.planned, 0),
      inReview: review.length,
      printingNow: printingPlates[0]?.n ?? 0,
      doneThisWeek: completed.filter((c) => c.status === "done").length,
    },
    printing: printing.map((v) => row(v.loaded.job, v.counts.printing)),
    waiting: waiting.map((v) => ({ ...row(v.loaded.job, v.counts.waiting + v.counts.planned), place: places.get(v.loaded.job.id)! })),
    review: review.map((v) => row(v.loaded.job, v.counts.total)),
    completed: completed.map((c) => ({ ...row(c.job, c.copies), status: c.status })),
  };
}

/* ---------- weighing ---------- */

/**
 * Slice a part's model once with the default settings, for its weight. Runs
 * behind the scenes: sending a print in never waits for it.
 */
export async function weighPart(partId: string) {
  const [part] = await db.select().from(jobParts).where(eq(jobParts.id, partId)).limit(1);
  if (!part) return;
  try {
    const result = await estimate(part.modelPath, { filament: filamentById(part.material)?.weighWith });
    await db
      .update(jobParts)
      .set({ weighState: "done", grams: result.grams, weighError: null, size: result.objects[0]?.size ?? part.size })
      .where(eq(jobParts.id, partId));
  } catch (error) {
    await db
      .update(jobParts)
      .set({ weighState: "failed", weighError: (error as Error).message })
      .where(eq(jobParts.id, partId));
  }
  announce("jobs");
}

/** Weigh whatever was still waiting when the server last stopped. */
export async function resumeWeighing() {
  const rows = await db
    .select({ id: jobParts.id })
    .from(jobParts)
    .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(and(eq(jobParts.weighState, "pending"), isNull(jobParts.retiredAt), inArray(jobs.state, ["review", "active"])));
  for (const { id } of rows) await weighPart(id);
}
