import { and, asc, eq, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { db } from "@server/db";
import { users } from "@server/db/schema";
import { HttpError, body, signIn, signOut, toMe, viewer } from "@server/http";
import { UUID_RE, normaliseCode } from "@server/ids";
import type { Account, AvatarInput, Me, MeInput, SignInInput } from "@shared/api";

const SignIn = z.object({ user: z.string().trim().min(1, "Pick an account.") }) satisfies z.ZodType<SignInInput, unknown>;
const Avatar = z.object({ seed: z.string().trim().min(6, "That avatar is too short.").max(64, "That avatar is too long.").regex(/^[a-z0-9-]+$/, "That avatar did not look right.") }) satisfies z.ZodType<AvatarInput, unknown>;
const MeChange = z.object({ buddyOn: z.boolean() }) satisfies z.ZodType<MeInput, unknown>;

/** The test accounts, admins first. Open to anyone: it is the sign-in screen. */
export const accountRoutes = new Hono().get("/", async (c) => {
  const rows = await db.select().from(users).orderBy(asc(users.role), asc(users.name));
  return c.json(rows.map((u) => ({ id: u.id, code: u.code, name: u.name, role: u.role, demo: u.demo }) satisfies Account));
});

export const sessionRoutes = new Hono()
  /** Sign in as one of the accounts. No password yet. */
  .post("/", async (c) => {
    const { user } = await body(c, SignIn);
    const where = UUID_RE.test(user) ? eq(users.id, user.toLowerCase()) : eq(users.code, normaliseCode(user));
    const [row] = await db.select().from(users).where(or(where)).limit(1);
    if (!row) throw new HttpError(404, "That account is not here any more.");
    await signOut(c);
    await signIn(c, row.id);
    return c.json(toMe(row) satisfies Me, 201);
  })
  .delete("/", async (c) => {
    await signOut(c);
    return c.json({ ok: true });
  });

export const meRoutes = new Hono()
  .get("/", async (c) => c.json(toMe(await viewer(c)) satisfies Me))
  .patch("/", async (c) => {
    const me = await viewer(c);
    const { buddyOn } = await body(c, MeChange);
    const [row] = await db.update(users).set({ buddyOn }).where(eq(users.id, me.id)).returning();
    return c.json(toMe(row!) satisfies Me);
  })
  /** Redo your avatar, once: the first save wins and locks it for good. */
  .put("/avatar", async (c) => {
    const me = await viewer(c);
    const { seed } = await body(c, Avatar);
    const [row] = await db
      .update(users)
      .set({ avatarSeed: seed })
      .where(and(eq(users.id, me.id), isNull(users.avatarSeed)))
      .returning();
    if (!row) throw new HttpError(409, "Your avatar is already set.");
    return c.json(toMe(row) satisfies Me);
  });
