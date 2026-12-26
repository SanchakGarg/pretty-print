import crypto from "node:crypto";
import fs from "node:fs";
import { Readable } from "node:stream";

import { and, eq, gt, lt } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { ZodType } from "zod";

import { db } from "@server/db";
import { sessions, users, type User } from "@server/db/schema";
import { UUID_RE, sessionToken } from "@server/ids";
import { isHttps } from "@server/security/proxy";
import type { Me } from "@shared/api";

/** An error whose message is fit to show to the person who caused it. */
export class HttpError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 502,
    message: string,
    public fields?: Record<string, string>,
    public detail?: string,
  ) {
    super(message);
  }
}

export const notFound = () => new HttpError(404, "That is not here.");

/*
 * Signing in. The sign-in routes decide who may sign in (routes/session.ts
 * for the test list, routes/sign-in-oidc.ts for Zitadel), then call signIn.
 *
 * The browser keeps a random token in an httpOnly cookie. The sessions table
 * keeps only sha256(token), so a leaked database holds no live sessions. A
 * session lasts a fixed SESSION_HOURS (24) from sign-in, however much it is used.
 */
const SESSION_COOKIE = "pp_session";

export const sessionHours = () => {
  const n = Number(process.env.SESSION_HOURS);
  return Number.isFinite(n) && n > 0 ? n : 24;
};

/** What the sessions table stores for a cookie's token. */
export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export async function signIn(c: Context, userId: string) {
  const token = sessionToken();
  const hours = sessionHours();
  await db.insert(sessions).values({ id: hashToken(token), userId, expiresAt: new Date(Date.now() + hours * 3_600_000) });
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: Math.floor(hours * 3600), secure: isHttps(c) });
}

export async function signOut(c: Context) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: isHttps(c) });
}

/** Remove sessions that have run out. Now, and every hour. */
export async function pruneSessions() {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

export function startSessionPruning() {
  const run = () => pruneSessions().catch((error) => console.error("[sessions] could not prune:", (error as Error).message));
  void run();
  setInterval(run, 3_600_000).unref();
}

/** The signed-in person, or null. Remembered for the rest of the request. */
export async function currentUser(c: Context): Promise<User | null> {
  const known = c.get("user" as never) as User | null | undefined;
  if (known !== undefined) return known;
  const token = getCookie(c, SESSION_COOKIE);
  let user: User | null = null;
  if (token) {
    const [row] = await db
      .select({ user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, hashToken(token)), gt(sessions.expiresAt, new Date())))
      .limit(1);
    user = row?.user ?? null;
    // A cookie that no longer opens anything: its session ran out.
    if (!user) c.set("sessionRanOut" as never, true as never);
  }
  c.set("user" as never, user as never);
  return user;
}

/** The signed-in person. Answers 401 (and tells the page to go to sign-in) when there is none. */
export async function viewer(c: Context): Promise<User> {
  const user = await currentUser(c);
  if (!user) throw new HttpError(401, c.get("sessionRanOut" as never) ? "Your sign-in ran out. Sign in again." : "Sign in first.");
  return user;
}

export const toMe = (user: User): Me => ({ id: user.id, code: user.code, name: user.name, email: user.email, role: user.role, buddyOn: user.buddyOn, avatar: user.avatarSeed ?? user.id, avatarLocked: user.avatarSeed != null });

/** Everything behind this needs someone signed in. */
export const signedIn: MiddlewareHandler = async (c, next) => {
  await viewer(c);
  await next();
};

/** Everything behind this answers 404 to anyone who is not a maker or an admin. */
export const slicerOnly: MiddlewareHandler = async (c, next) => {
  const user = await viewer(c);
  if (user.role !== "admin" && user.role !== "maker") throw notFound();
  await next();
};

/** Everything behind this answers 404 to members: it does not confirm what exists. */
export const adminOnly: MiddlewareHandler = async (c, next) => {
  const user = await viewer(c);
  if (user.role !== "admin") throw notFound();
  await next();
};

/** Read and check a JSON body, turning the first problem per field into words. */
export async function body<T>(c: Context, schema: ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (parsed.success) return parsed.data;
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path.map(String).join(".");
    if (key && !fields[key]) fields[key] = issue.message;
  }
  throw new HttpError(400, parsed.error.issues[0]?.message ?? "That did not look right.", fields);
}

/** A UUID from the path, or 404. */
export function uuidParam(c: Context, name = "id"): string {
  const id = c.req.param(name) ?? "";
  if (!UUID_RE.test(id)) throw notFound();
  return id.toLowerCase();
}

/** Stream a file from disk. */
export function sendFile(full: string, headers: Record<string, string>) {
  if (!fs.existsSync(full)) throw notFound();
  return new Response(Readable.toWeb(fs.createReadStream(full)) as ReadableStream, {
    headers: { "content-length": String(fs.statSync(full).size), ...headers },
  });
}
