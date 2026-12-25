import { and, asc, eq, sql } from "drizzle-orm";

import { db } from "@server/db";
import { bambuAccounts, printRuns, printers, type Printer } from "@server/db/schema";
import { announce } from "@server/events";
import { HttpError } from "@server/http";
import { getLink } from "@server/links/monitor";
import type { ImportResult } from "@shared/history";

import { alreadyRecorded, fromBambuTask, fromMoonrakerJob, type ImportedRun } from "./import-map";

/*
 * "Get earlier history" on a printer's page: the prints it made before the
 * recorder was watching. Klipper printers keep every job in Moonraker's
 * history; Bambu printers keep none on the LAN, but the Bambu account they
 * were used with does, in Bambu's cloud. PrusaLink keeps no history at all.
 */

const PAGE = 100;
/** Moonraker's history and Bambu's cloud both page; this stops a runaway loop. */
const MAX_PAGES = 200;

/** Writes the earlier prints a printer does not have yet. Returns how many were added and skipped. */
async function save(printer: Printer, runs: ImportedRun[]): Promise<ImportResult> {
  const existing = await db
    .select({ name: printRuns.name, file: printRuns.file, startedAt: printRuns.startedAt, key: sql<string | null>`${printRuns.reported}->>'importKey'` })
    .from(printRuns)
    .where(eq(printRuns.printerId, printer.id));
  const keys = new Set(existing.map((e) => e.key).filter(Boolean));
  const fresh = runs.filter((r) => !keys.has(r.key) && !alreadyRecorded(r, existing));
  for (let i = 0; i < fresh.length; i += 200) {
    await db.insert(printRuns).values(
      fresh.slice(i, i + 200).map((r) => ({
        printerId: printer.id,
        source: "printer" as const,
        name: r.name.slice(0, 300),
        file: r.file,
        status: r.status,
        percent: r.status === "printed" ? 100 : null,
        filaments: r.filaments,
        gramsEstimated: r.gramsEstimated,
        gramsUsed: r.gramsUsed,
        error: r.error,
        reported: { ...r.reported, importKey: r.key },
        startedAt: r.startedAt,
        endedAt: r.endedAt ?? r.startedAt,
      })),
    );
  }
  if (fresh.length) announce("history");
  const oldest = runs.reduce<Date | null>((a, r) => (!a || r.startedAt < a ? r.startedAt : a), null);
  console.log(`[history] imported ${fresh.length} earlier prints on ${printer.name} (${runs.length - fresh.length} already there)`);
  return { added: fresh.length, skipped: runs.length - fresh.length, oldest: oldest?.toISOString() ?? null };
}

/* ---------- Klipper (Moonraker) ---------- */

export async function importMoonraker(printer: Printer): Promise<ImportResult> {
  const link = getLink(printer.id);
  if (link?.kind !== "moonraker" || !link.getJson || link.state.connection !== "online") throw new HttpError(409, `${printer.name} is not answering. Try again when it is online.`);
  const runs: ImportedRun[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = (await link.getJson(`/server/history/list?limit=${PAGE}&start=${page * PAGE}&order=desc`)) as { result?: { jobs?: unknown[] } } | null;
    if (!answer) throw new HttpError(502, `${printer.name} did not send its history. Try again.`);
    const jobs = answer.result?.jobs ?? [];
    for (const job of jobs) {
      const run = fromMoonrakerJob(job);
      if (run) runs.push(run);
    }
    if (jobs.length < PAGE) break;
  }
  return save(printer, runs);
}

/* ---------- Bambu Cloud ---------- */

const CLOUD = { global: "https://api.bambulab.com", china: "https://api.bambulab.cn" } as const;
export type CloudRegion = keyof typeof CLOUD;

/** How long a token is trusted when Bambu does not say (it usually gives 90 days). */
const DEFAULT_TOKEN_S = 90 * 24 * 60 * 60;

async function cloud(region: CloudRegion, path: string, init: { method?: string; json?: unknown; token?: string } = {}): Promise<{ status: number; data: any }> {
  let res: Response;
  try {
    res = await fetch(`${CLOUD[region]}${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new HttpError(502, "Could not reach Bambu's cloud. Is this server online?");
  }
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

const cloudWords = (data: any, fallback: string) => (typeof data?.error === "string" && data.error) || (typeof data?.message === "string" && data.message) || fallback;

export type CloudSignIn = { state: "signed-in"; email: string } | { state: "code-sent"; email: string } | { state: "two-factor"; email: string };

const expiry = (data: any) => new Date(Date.now() + (typeof data?.expiresIn === "number" && data.expiresIn > 0 ? data.expiresIn : DEFAULT_TOKEN_S) * 1000);

/** Keeps the account for the whole makerspace: signing in again with the same email replaces its tokens. */
async function keepAccount(adminId: string, email: string, region: CloudRegion, data: any) {
  const values = {
    email: email.toLowerCase(),
    region,
    token: data.accessToken as string,
    refreshToken: typeof data.refreshToken === "string" && data.refreshToken ? data.refreshToken : null,
    expiresAt: expiry(data),
    stale: false,
    addedBy: adminId,
  };
  await db.insert(bambuAccounts).values(values).onConflictDoUpdate({ target: bambuAccounts.email, set: { ...values, addedAt: new Date() } });
}

/**
 * Step 1: email and password. Bambu often answers "send a code" instead of a token: then it is asked
 * to email one, and step 2 (signInWithCode) finishes. Accounts with an authenticator app are not supported.
 * The password is only passed on to Bambu, never kept.
 */
export async function cloudSignIn(adminId: string, email: string, password: string, region: CloudRegion): Promise<CloudSignIn> {
  const { status, data } = await cloud(region, "/v1/user-service/user/login", { method: "POST", json: { account: email, password, apiError: "" } });
  if (status >= 400 || !data) throw new HttpError(400, cloudWords(data, "Bambu did not accept that email and password."));
  if (typeof data.accessToken === "string" && data.accessToken) {
    await keepAccount(adminId, email, region, data);
    return { state: "signed-in", email };
  }
  if (data.loginType === "verifyCode") {
    const sent = await cloud(region, "/v1/user-service/user/sendemail/code", { method: "POST", json: { email, type: "codeLogin" } });
    if (sent.status >= 400) throw new HttpError(400, cloudWords(sent.data, "Bambu would not send a sign-in code. Try again in a minute."));
    return { state: "code-sent", email };
  }
  if (data.loginType === "tfa") return { state: "two-factor", email };
  throw new HttpError(400, cloudWords(data, "Bambu did not sign in. Try again."));
}

/** Step 2: the code Bambu emailed. */
export async function cloudSignInWithCode(adminId: string, email: string, code: string, region: CloudRegion): Promise<CloudSignIn> {
  const { status, data } = await cloud(region, "/v1/user-service/user/login", { method: "POST", json: { account: email, code } });
  if (status >= 400 || typeof data?.accessToken !== "string" || !data.accessToken) throw new HttpError(400, cloudWords(data, "That code did not work. Check it, or ask for a new one."));
  await keepAccount(adminId, email, region, data);
  return { state: "signed-in", email };
}

/** The saved Bambu accounts, oldest first; tokens stay on the server. */
export async function cloudAccounts() {
  const rows = await db.select().from(bambuAccounts).orderBy(asc(bambuAccounts.addedAt));
  return rows.map((a) => ({ id: a.id, email: a.email, stale: a.stale || !a.token }));
}

/** Disconnect: forget the account and its tokens. */
export async function cloudSignOut(id: string) {
  await db.delete(bambuAccounts).where(eq(bambuAccounts.id, id));
}

type Account = typeof bambuAccounts.$inferSelect;

/** A working token for the account: refreshed when it is near its end, marked stale when that fails. */
async function tokenOf(account: Account): Promise<string | null> {
  if (account.stale || !account.token) return null;
  if (account.expiresAt.getTime() - Date.now() > 24 * 60 * 60 * 1000) return account.token;
  return refresh(account);
}

async function refresh(account: Account): Promise<string | null> {
  if (account.refreshToken) {
    const { status, data } = await cloud(account.region, "/v1/user-service/user/refreshtoken", { method: "POST", json: { refreshToken: account.refreshToken } }).catch(() => ({ status: 0, data: null }));
    if (status > 0 && status < 400 && typeof data?.accessToken === "string" && data.accessToken) {
      await db
        .update(bambuAccounts)
        .set({ token: data.accessToken, refreshToken: typeof data.refreshToken === "string" && data.refreshToken ? data.refreshToken : account.refreshToken, expiresAt: expiry(data), stale: false })
        .where(eq(bambuAccounts.id, account.id));
      return data.accessToken;
    }
  }
  await db.update(bambuAccounts).set({ stale: true }).where(eq(bambuAccounts.id, account.id));
  return null;
}

/** The printers bound to an account, as serials; null when its sign-in has run out. */
async function boundSerials(account: Account): Promise<{ token: string; serials: string[] } | null> {
  let token = await tokenOf(account);
  if (!token) return null;
  let bound = await cloud(account.region, "/v1/iot-service/api/user/bind", { token });
  if (bound.status === 401) {
    token = await refresh(account);
    if (!token) return null;
    bound = await cloud(account.region, "/v1/iot-service/api/user/bind", { token });
    if (bound.status === 401) {
      await db.update(bambuAccounts).set({ stale: true }).where(eq(bambuAccounts.id, account.id));
      return null;
    }
  }
  const devices: any[] = Array.isArray(bound.data?.devices) ? bound.data.devices : [];
  return { token, serials: devices.map((d) => String(d?.dev_id ?? "").toUpperCase()).filter(Boolean) };
}

/** Earlier prints from whichever saved Bambu account the printer is on. */
export async function importBambuCloud(printer: Printer): Promise<ImportResult> {
  const accounts = await db.select().from(bambuAccounts).orderBy(asc(bambuAccounts.addedAt));
  if (!accounts.length) throw new HttpError(409, "Sign in to Bambu Cloud first.");
  const serial = printer.serial?.trim().toUpperCase();
  if (!serial) throw new HttpError(409, `${printer.name} has no serial number saved, so its cloud prints can not be found. Add it in its settings.`);

  let found: { account: Account; token: string } | null = null;
  const ranOut: string[] = [];
  for (const account of accounts) {
    const bound = await boundSerials(account);
    if (!bound) {
      ranOut.push(account.email);
      continue;
    }
    if (bound.serials.includes(serial)) {
      found = { account, token: bound.token };
      break;
    }
  }
  if (!found) {
    const tried = accounts.map((a) => a.email).filter((e) => !ranOut.includes(e));
    const lines = [`${printer.name} (${serial}) is not on ${tried.length ? `the Bambu account${tried.length > 1 ? "s" : ""} ${tried.join(", ")}` : "any signed-in Bambu account"}.`];
    if (ranOut.length) lines.push(`The sign-in for ${ranOut.join(", ")} ran out: sign in again.`);
    else lines.push("Sign in with the account it was used with.");
    throw new HttpError(409, lines.join(" "));
  }

  const { account, token } = found;
  const runs: ImportedRun[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { status, data } = await cloud(account.region, `/v1/user-service/my/tasks?deviceId=${encodeURIComponent(serial)}&limit=${PAGE}&offset=${page * PAGE}`, { token });
    if (status >= 400) throw new HttpError(502, cloudWords(data, "Bambu's cloud did not send the print list. Try again."));
    const hits: unknown[] = Array.isArray(data?.hits) ? data.hits : [];
    for (const hit of hits) {
      // The list is per account; keep only this printer's.
      if (String((hit as any)?.deviceId ?? serial).toUpperCase() !== serial) continue;
      const run = fromBambuTask(hit);
      if (run) runs.push(run);
    }
    const total = typeof data?.total === "number" ? data.total : null;
    if (hits.length < PAGE || (total !== null && (page + 1) * PAGE >= total)) break;
  }
  return save(printer, runs);
}

/** What "Get earlier history" can do for a printer. */
export function importKindOf(printer: Pick<Printer, "link">): "moonraker" | "bambu-cloud" | null {
  if (printer.link === "moonraker") return "moonraker";
  if (printer.link === "bambu") return "bambu-cloud";
  return null;
}

/** How many earlier prints were imported for each printer, for the button's line. */
export async function importedCounts(printerId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(printRuns)
    .where(and(eq(printRuns.printerId, printerId), sql`${printRuns.reported} ? 'importKey'`));
  return row?.n ?? 0;
}

export const printerByCode = async (code: string) => (await db.select().from(printers).where(eq(printers.code, code.toUpperCase())))[0] ?? null;
