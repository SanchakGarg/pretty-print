/**
 * GET /api/wrapped?year=2026 (admins): the makerspace's year in review.
 *
 * Every run started in the year (in the makerspace's own zone, Asia/Kolkata)
 * is read once and rolled up in shared/wrapped.ts: totals, per-printer
 * stats, the printers' race, awards and the personality of the year.
 */
import { and, gte, lt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { printers, printRuns } from "@server/db/schema";
import { HttpError, adminOnly } from "@server/http";
import { MAKERSPACE_ZONE, dayIn } from "@shared/history-stats";
import { isAccent, lookOf } from "@shared/printer-look";
import { buildWrapped, type WrappedYear } from "@shared/wrapped";

/** The makerspace's zone, for SQL: `at time zone 'Asia/Kolkata'`. */
const ZONE = sql.raw(`'${MAKERSPACE_ZONE}'`);
/** The first instant of a year in the makerspace's zone. */
const startOf = (year: number) => sql`((${`${year}-01-01`}::date)::timestamp at time zone ${ZONE})`;

const Query = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });

/** The current year where the makerspace is. */
export const wrappedYearNow = (at = new Date()) => Number(dayIn(at).slice(0, 4));

export const wrappedRoutes = new Hono()
  .use(adminOnly)
  .get("/", async (c) => {
    const parsed = Query.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, "Pick a year like 2026.");
    const year = parsed.data.year ?? wrappedYearNow();
    c.header("Cache-Control", "no-store");

    const [printerRows, runRows, yearRows] = await Promise.all([
      db
        .select({
          id: printers.id,
          code: printers.code,
          name: printers.name,
          model: printers.model,
          brand: printers.brand,
          accent: printers.accent,
          look: printers.look,
          bed: printers.bed,
        })
        .from(printers),
      db
        .select({
          printerId: printRuns.printerId,
          name: printRuns.name,
          startedAt: printRuns.startedAt,
          endedAt: printRuns.endedAt,
          status: printRuns.status,
          filaments: printRuns.filaments,
          gramsUsed: printRuns.gramsUsed,
          gramsEstimated: printRuns.gramsEstimated,
          printSeconds: sql<number | null>`(${printRuns.reported}->>'printSeconds')::float8`,
        })
        .from(printRuns)
        .where(and(gte(printRuns.startedAt, startOf(year)), lt(printRuns.startedAt, startOf(year + 1)))),
      db
        .selectDistinct({ year: sql<number>`extract(year from (${printRuns.startedAt} at time zone ${ZONE}))::int` })
        .from(printRuns),
    ]);

    const wrapped = buildWrapped({
      year,
      zone: MAKERSPACE_ZONE,
      printers: printerRows.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        model: p.model,
        brand: p.brand,
        accent: isAccent(p.accent) ? p.accent : "orange",
        look: p.look ?? lookOf(p.brand, p.model),
        bed: p.bed ?? null,
      })),
      runs: runRows.map((r) => ({
        ...r,
        printSeconds: r.printSeconds == null ? null : Number(r.printSeconds),
      })),
      availableYears: yearRows.map((r) => Number(r.year)).filter((n) => Number.isFinite(n)),
    });
    return c.json(wrapped satisfies WrappedYear);
  });
