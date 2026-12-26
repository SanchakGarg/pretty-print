import { alias } from "drizzle-orm/pg-core";
import { and, desc, eq, gte, ilike, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { jobParts, jobs, plateObjects, plates, printRuns, printers, users, type PrintRun } from "@server/db/schema";
import { cloudAccounts, cloudSignIn, cloudSignInWithCode, cloudSignOut, importBambuCloud, importKindOf, importMoonraker, importedCounts, printerByCode } from "@server/history/import";
import { HttpError, adminOnly, body, notFound, sendFile, uuidParam, viewer } from "@server/http";
import { personOf } from "@server/jobs";
import { pictureFile, pictureOf } from "@server/history/pictures";
import { RUN_STATUSES, type HistoryPage, type HistoryStats, type CloudSignInState, type ImportInfo, type RunAlert, type RunDetail, type RunStatus, type RunView } from "@shared/history";
import type { Person } from "@shared/api";
import { COLOUR_FAMILY_IDS, familyOf } from "@shared/colour-family";
import { MAKERSPACE_ZONE, addDays, bucketSizeFor, dayIn, fillBuckets, gramsByType, noCounts, successRate } from "@shared/history-stats";

const PAGE_SIZE = 50;
const Region = z.enum(["global", "china"]).default("global");
const CloudSignInBody = z.object({ email: z.string().trim().email("Type the Bambu account's email."), password: z.string().min(1, "Type the password.").max(200), region: Region });
const CloudCodeBody = z.object({ email: z.string().trim().email(), code: z.string().trim().regex(/^\d{4,8}$/, "Type the code from Bambu's email."), region: Region });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}/, "Use a date like 2026-12-23.").transform((s) => s.slice(0, 10));
const Query = z.object({
  q: z.string().trim().max(100).optional(),
  printer: z.string().trim().max(40).optional(),
  status: z.enum(RUN_STATUSES as [string, ...string[]]).optional(),
  filament: z.string().trim().max(40).optional(),
  source: z.enum(["portal", "printer"]).optional(),
  colour: z.enum(COLOUR_FAMILY_IDS as [string, ...string[]]).optional(),
  from: Day.optional(),
  to: Day.optional(),
  page: z.coerce.number().int().min(1).default(1),
});

type Filters = Omit<z.infer<typeof Query>, "page"> & {
  /** The exact colours in the asked-for family (see withColours). */
  hexes?: string[];
};

/** A colour family is many exact shades: find the ones the history holds, so the WHERE can match them. */
async function withColours<T extends Filters>(f: T): Promise<T> {
  if (!f.colour) return f;
  const rows = await db.execute<{ hex: string }>(sql`select distinct lower(fil->>'colourHex') as hex from ${printRuns}, jsonb_array_elements(${printRuns.filaments}) fil where fil->>'colourHex' is not null`);
  return { ...f, hexes: [...rows].map((r) => r.hex).filter((hex) => familyOf(hex) === f.colour) };
}

/** The makerspace's zone, for SQL: `at time zone ${ZONE}`. */
const ZONE = sql.raw(`'${MAKERSPACE_ZONE}'`);
/** A day in the makerspace's zone, as the instant it starts. */
const dayStart = (day: string) => sql`((${day}::date)::timestamp at time zone ${ZONE})`;

/** The WHERE for the list and the stats alike. Needs printers and plates joined. Dates are the makerspace's days. */
function whereOf(f: Filters) {
  const where: Array<SQL | undefined> = [];
  if (f.printer) where.push(eq(printers.code, f.printer.toUpperCase()));
  if (f.status) where.push(eq(printRuns.status, f.status as never));
  if (f.source) where.push(eq(printRuns.source, f.source));
  if (f.colour) {
    const hexes = f.hexes ?? [];
    where.push(hexes.length ? sql`exists (select 1 from jsonb_array_elements(${printRuns.filaments}) fil where lower(fil->>'colourHex') in (${sql.join(hexes.map((h) => sql`${h}`), sql`, `)}))` : sql`false`);
  }
  if (f.filament) where.push(sql`exists (select 1 from jsonb_array_elements(${printRuns.filaments}) fil where lower(fil->>'type') = lower(${f.filament}))`);
  if (f.from) where.push(gte(printRuns.startedAt, dayStart(f.from)));
  if (f.to) where.push(lt(printRuns.startedAt, dayStart(addDays(f.to, 1))));
  if (f.q) {
    const like = `%${escapeLike(f.q)}%`;
    where.push(
      or(
        ilike(printRuns.name, like),
        ilike(printRuns.file, like),
        ilike(plates.code, like),
        sql`exists (select 1 from users su where su.id = ${printRuns.sentBy} and su.name ilike ${like})`,
        sql`exists (select 1 from plate_objects po join job_parts jp on jp.id = po.part_id join jobs j on j.id = jp.job_id join users u on u.id = j.owner_id where po.plate_id = ${printRuns.plateId} and u.name ilike ${like})`,
      ),
    );
  }
  return and(...where);
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

type Row = { run: PrintRun; printer: { code: string; name: string }; plateCode: string | null; sender: { id: string; code: string; name: string; avatarSeed: string | null } | null };

const senders = alias(users, "senders");

async function peopleOf(plateIds: string[]) {
  const byPlate = new Map<string, Person[]>();
  if (!plateIds.length) return byPlate;
  const rows = await db
    .selectDistinct({ plateId: plateObjects.plateId, id: users.id, code: users.code, name: users.name, avatarSeed: users.avatarSeed })
    .from(plateObjects)
    .innerJoin(jobParts, eq(jobParts.id, plateObjects.partId))
    .innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .innerJoin(users, eq(users.id, jobs.ownerId))
    .where(inArray(plateObjects.plateId, plateIds));
  for (const r of rows) byPlate.set(r.plateId, [...(byPlate.get(r.plateId) ?? []), personOf(r)]);
  return byPlate;
}

export function toRunView(row: Row, people: Person[]): RunView {
  const r = row.run;
  return {
    id: r.id,
    source: r.source,
    name: r.name,
    plateCode: row.plateCode,
    file: r.file,
    people,
    sentBy: row.sender ? personOf(row.sender) : null,
    printer: row.printer,
    filaments: r.filaments,
    gramsEstimated: r.gramsEstimated,
    gramsUsed: r.gramsUsed,
    status: r.status,
    percent: r.percent,
    layer: r.layer,
    totalLayers: r.totalLayers,
    remainingMinutes: r.remainingMinutes,
    error: r.error,
    alerts: Array.isArray(r.reported.alerts) ? (r.reported.alerts as RunAlert[]) : [],
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt?.toISOString() ?? null,
  };
}

const select = () =>
  db
    .select({ run: printRuns, printer: { code: printers.code, name: printers.name }, plateCode: plates.code, sender: { id: senders.id, code: senders.code, name: senders.name, avatarSeed: senders.avatarSeed } })
    .from(printRuns)
    .innerJoin(printers, eq(printers.id, printRuns.printerId))
    .leftJoin(plates, eq(plates.id, printRuns.plateId))
    .leftJoin(senders, eq(senders.id, printRuns.sentBy));

export const historyRoutes = new Hono()
  .use(adminOnly)

  .get("/", async (c) => {
    const parsed = Query.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "That search did not look right.");
    const f = await withColours(parsed.data);
    const condition = whereOf(f);
    const [totalRow] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(printRuns)
      .innerJoin(printers, eq(printers.id, printRuns.printerId))
      .leftJoin(plates, eq(plates.id, printRuns.plateId))
      .where(condition);
    const rows = await select()
      .where(condition)
      .orderBy(desc(printRuns.startedAt))
      .limit(PAGE_SIZE)
      .offset((f.page - 1) * PAGE_SIZE);
    const [first] = await db.select({ at: sql<Date | null>`min(${printRuns.startedAt})` }).from(printRuns);
    const people = await peopleOf(rows.flatMap((r) => (r.run.plateId ? [r.run.plateId] : [])));
    return c.json({
      runs: rows.map((r) => toRunView(r, (r.run.plateId && people.get(r.run.plateId)) || [])),
      total: totalRow?.n ?? 0,
      page: f.page,
      pageSize: PAGE_SIZE,
      firstStartedAt: first?.at ? new Date(first.at).toISOString() : null,
    } satisfies HistoryPage);
  })

  .get("/stats", async (c) => {
    const parsed = Query.omit({ page: true }).safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "That search did not look right.");
    c.header("Cache-Control", "no-store");
    return c.json(await statsOf(parsed.data));
  })

  .get("/:id/picture", async (c) => {
    const id = uuidParam(c);
    const [run] = await db.select().from(printRuns).where(eq(printRuns.id, id));
    const picture = run ? await pictureOf(run) : null;
    if (!picture) throw notFound();
    return sendFile(pictureFile(picture), { "content-type": picture.endsWith(".jpg") ? "image/jpeg" : "image/png", "cache-control": "private, max-age=31536000, immutable" });
  })

  .get("/import/:code", async (c) => {
    const printer = await printerByCode(c.req.param("code"));
    if (!printer) throw notFound();
    const kind = importKindOf(printer);
    return c.json({ kind, imported: await importedCounts(printer.id), cloud: kind === "bambu-cloud" ? await cloudAccounts() : [] } satisfies ImportInfo);
  })

  .post("/import/:code", async (c) => {
    const printer = await printerByCode(c.req.param("code"));
    if (!printer) throw notFound();
    const kind = importKindOf(printer);
    if (kind === "moonraker") return c.json(await importMoonraker(printer));
    if (kind === "bambu-cloud") return c.json(await importBambuCloud(printer));
    throw new HttpError(400, `${printer.name} keeps no history of its own to bring in.`);
  })

  .post("/cloud/sign-in", async (c) => {
    const input = await body(c, CloudSignInBody);
    const me = await viewer(c);
    return c.json((await cloudSignIn(me.id, input.email, input.password, input.region)) satisfies CloudSignInState);
  })

  .post("/cloud/code", async (c) => {
    const input = await body(c, CloudCodeBody);
    const me = await viewer(c);
    return c.json((await cloudSignInWithCode(me.id, input.email, input.code, input.region)) satisfies CloudSignInState);
  })

  .delete("/cloud/:id", async (c) => {
    await cloudSignOut(uuidParam(c));
    return c.json({ ok: true });
  })

  .get("/:id", async (c) => {
    const [row] = await select().where(eq(printRuns.id, uuidParam(c)));
    if (!row) throw notFound();
    const people = await peopleOf(row.run.plateId ? [row.run.plateId] : []);
    return c.json({ ...toRunView(row, (row.run.plateId && people.get(row.run.plateId)) || []), reported: row.run.reported } satisfies RunDetail);
  });

const localStart = sql`(${printRuns.startedAt} at time zone ${ZONE})`;
/**
 * Hours spent printing: the printer's own count when it gave one (imported Klipper jobs, which
 * leave out time paused or waiting), else start to end; never below nothing, whatever a clock said.
 */
const hoursOf = sql<number>`coalesce(sum(greatest(coalesce((${printRuns.reported}->>'printSeconds')::float8, extract(epoch from (${printRuns.endedAt} - ${printRuns.startedAt}))), 0)) filter (where ${printRuns.endedAt} is not null), 0)::float8 / 3600`;

/** The tiles and charts for the filters. Every query joins runs as the list does, so whereOf fits. */
export async function statsOf(filters: Filters): Promise<HistoryStats> {
  const f = await withColours(filters);
  const condition = whereOf(f);
  const num = (v: unknown) => Number(v ?? 0);

  const [statusRows, [totals], printerRows, heatRows, printedRuns] = await Promise.all([
    db
      .select({ status: sql<RunStatus>`${printRuns.status}`, n: sql<number>`count(*)::int` })
      .from(printRuns)
      .innerJoin(printers, eq(printers.id, printRuns.printerId))
      .leftJoin(plates, eq(plates.id, printRuns.plateId))
      .where(condition)
      .groupBy(printRuns.status),
    db
      .select({
        outside: sql<number>`count(*) filter (where ${printRuns.source} = 'printer')::int`,
        hours: hoursOf,
        // Filament spent: what each print really used, failed and cancelled ones too; a finished print without a count, its slicer's estimate.
        grams: sql<number>`coalesce(sum(coalesce(${printRuns.gramsUsed}, case when ${printRuns.status} = 'printed' then ${printRuns.gramsEstimated} end)) filter (where ${printRuns.endedAt} is not null), 0)::float8`,
        estimated: sql<number>`coalesce(sum(${printRuns.gramsEstimated}) filter (where ${printRuns.status} = 'printed' and ${printRuns.gramsUsed} is null), 0)::float8`,
        first: sql<string | null>`to_char(min(${localStart}), 'YYYY-MM-DD')`,
      })
      .from(printRuns)
      .innerJoin(printers, eq(printers.id, printRuns.printerId))
      .leftJoin(plates, eq(plates.id, printRuns.plateId))
      .where(condition),
    db
      .select({
        code: sql<string>`${printers.code}`,
        name: sql<string>`${printers.name}`,
        prints: sql<number>`count(*)::int`,
        hours: hoursOf,
        printed: sql<number>`count(*) filter (where ${printRuns.status} = 'printed')::int`,
        failed: sql<number>`count(*) filter (where ${printRuns.status} = 'failed')::int`,
        cancelled: sql<number>`count(*) filter (where ${printRuns.status} = 'cancelled')::int`,
      })
      .from(printRuns)
      .innerJoin(printers, eq(printers.id, printRuns.printerId))
      .leftJoin(plates, eq(plates.id, printRuns.plateId))
      .where(condition)
      .groupBy(printers.code, printers.name),
    db
      .select({
        dow: sql<number>`(extract(isodow from ${localStart}) - 1)::int`,
        hour: sql<number>`extract(hour from ${localStart})::int`,
        n: sql<number>`count(*)::int`,
      })
      .from(printRuns)
      .innerJoin(printers, eq(printers.id, printRuns.printerId))
      .leftJoin(plates, eq(plates.id, printRuns.plateId))
      .where(condition)
      .groupBy(sql`1`, sql`2`),
    db
      .select({
        filaments: sql<PrintRun["filaments"]>`${printRuns.filaments}`,
        gramsUsed: sql<number | null>`${printRuns.gramsUsed}`,
        gramsEstimated: sql<number | null>`${printRuns.gramsEstimated}`,
      })
      .from(printRuns)
      .innerJoin(printers, eq(printers.id, printRuns.printerId))
      .leftJoin(plates, eq(plates.id, printRuns.plateId))
      // Finished prints, and failed or cancelled ones that say what they used.
      .where(and(condition, or(eq(printRuns.status, "printed"), and(inArray(printRuns.status, ["failed", "cancelled"]), isNotNull(printRuns.gramsUsed))))),
  ]);

  const counts = noCounts();
  for (const r of statusRows) counts[r.status] = num(r.n);
  const total = RUN_STATUSES.reduce((a, s) => a + counts[s], 0);

  // The timeline runs over the picked dates, else from the first run shown to today.
  const today = dayIn(new Date());
  const from = f.from ?? totals?.first ?? today;
  const to = f.to ?? (from > today ? from : today);
  const size = bucketSizeFor(from, to);
  const unit = size === "week" ? sql.raw("'week'") : sql.raw("'day'");
  const timelineRows = total
    ? await db
        .select({
          start: sql<string>`to_char(date_trunc(${unit}, ${localStart}), 'YYYY-MM-DD')`,
          status: sql<RunStatus>`${printRuns.status}`,
          n: sql<number>`count(*)::int`,
        })
        .from(printRuns)
        .innerJoin(printers, eq(printers.id, printRuns.printerId))
        .leftJoin(plates, eq(plates.id, printRuns.plateId))
        .where(condition)
        .groupBy(sql`1`, printRuns.status)
    : [];

  const materials = new Map<string, { type: string; grams: number; estimated: boolean }>();
  for (const run of printedRuns) {
    for (const part of gramsByType(run)) {
      const key = part.type.toUpperCase();
      const m = materials.get(key) ?? { type: part.type, grams: 0, estimated: false };
      m.grams += part.grams;
      if (run.gramsUsed == null) m.estimated = true;
      materials.set(key, m);
    }
  }

  const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const r of heatRows) if (heatmap[num(r.dow)]) heatmap[num(r.dow)]![num(r.hour)] = num(r.n);

  return {
    total,
    counts,
    successRate: successRate(counts),
    grams: { total: num(totals?.grams), estimated: num(totals?.estimated) },
    printHours: num(totals?.hours),
    outside: num(totals?.outside),
    timeline: { size, from, to, buckets: fillBuckets(timelineRows.map((r) => ({ start: r.start, status: r.status, n: num(r.n) })), from, to, size) },
    materials: [...materials.values()].map((m) => ({ ...m, grams: Math.round(m.grams * 10) / 10 })).sort((a, b) => b.grams - a.grams),
    printers: printerRows
      .map((r) => ({
        code: r.code,
        name: r.name,
        prints: num(r.prints),
        hours: num(r.hours),
        successRate: successRate({ printed: num(r.printed), failed: num(r.failed), cancelled: num(r.cancelled) }),
      }))
      .sort((a, b) => b.prints - a.prints),
    heatmap,
    zone: MAKERSPACE_ZONE,
  };
}
