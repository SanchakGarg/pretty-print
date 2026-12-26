/**
 * The Roles settings and the one-time avatar, against a real Postgres, with the test
 * sign-in (so roles live in this database). Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run roles.db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("roles and avatars (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    app: typeof import("@server/app")["app"];
    ids: typeof import("@server/ids");
  };
  const made: string[] = [];
  const who = { admin: "", member: "", other: "" };
  const cookie = { admin: "", member: "", other: "" };

  const call = (as: keyof typeof cookie, path: string, method = "GET", json?: unknown) =>
    m.app.request(`/api${path}`, { method, headers: { host: "localhost", cookie: cookie[as], "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = { db: (await import("@server/db")).db, schema: await import("@server/db/schema"), app: (await import("@server/app")).app, ids: await import("@server/ids") };
    const roles = { admin: "admin", member: "member", other: "member" } as const;
    for (const key of ["admin", "member", "other"] as const) {
      const [user] = await m.db
        .insert(m.schema.users)
        .values({ code: m.ids.makeCode("user"), name: `Roles test ${key}`, email: `roles-${key}-${m.ids.uuidv7()}@test.invalid`, role: roles[key], demo: true })
        .returning();
      who[key] = user!.id;
      made.push(user!.id);
      const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: user!.id }) });
      cookie[key] = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
    }
  });

  afterAll(async () => {
    if (!m) return;
    const { inArray } = await import("drizzle-orm");
    await m.db.delete(m.schema.sessions).where(inArray(m.schema.sessions.userId, made));
    await m.db.delete(m.schema.users).where(inArray(m.schema.users.id, made));
  });

  it("is a 404 for members", async () => {
    expect((await call("member", "/roles")).status).toBe(404);
    expect((await call("member", "/roles/people")).status).toBe(404);
    expect((await call("member", `/roles/${who.other}`, "PUT", { role: "maker" })).status).toBe(404);
  });

  it("lists admins and makers from this database", async () => {
    const res = await call("admin", "/roles");
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.source).toBe("local");
    expect(view.consoleUrl).toBeNull();
    expect(view.admins.some((r: { userId: string }) => r.userId === who.admin)).toBe(true);
  });

  it("finds people by name to add", async () => {
    const res = await call("admin", "/roles/people?q=roles%20test%20other");
    const list = await res.json();
    expect(list.map((p: { id: string }) => p.id)).toEqual([who.other]);
    expect(list[0].avatar).toBe(who.other);
  });

  it("does not let an admin remove their own admin role", async () => {
    const res = await call("admin", `/roles/${who.admin}`, "PUT", { role: "member" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/own admin/);
  });

  it("changes someone's role, seen on their next /api/me without signing in again", async () => {
    expect((await (await call("other", "/me")).json()).role).toBe("member");
    const res = await call("admin", `/roles/${who.other}`, "PUT", { role: "maker" });
    expect(res.status).toBe(200);
    expect((await res.json()).makers.some((r: { userId: string }) => r.userId === who.other)).toBe(true);
    expect((await (await call("other", "/me")).json()).role).toBe("maker");
    expect((await call("admin", `/roles/${who.other}`, "PUT", { role: "member" })).status).toBe(200);
    expect((await (await call("other", "/me")).json()).role).toBe("member");
  });

  it("404s an unknown key and 400s a bad role", async () => {
    expect((await call("admin", `/roles/${m.ids.uuidv7()}`, "PUT", { role: "maker" })).status).toBe(404);
    expect((await call("admin", "/roles/z:abc", "PUT", { role: "maker" })).status).toBe(404);
    expect((await call("admin", `/roles/${who.other}`, "PUT", { role: "boss" })).status).toBe(400);
  });

  it("saves an avatar once, then 409", async () => {
    const me = await (await call("member", "/me")).json();
    expect(me).toMatchObject({ avatar: who.member, avatarLocked: false });
    const bad = await call("member", "/me/avatar", "PUT", { seed: "Nope!" });
    expect(bad.status).toBe(400);
    const ok = await call("member", "/me/avatar", "PUT", { seed: "mint-fox-123" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ avatar: "mint-fox-123", avatarLocked: true });
    const again = await call("member", "/me/avatar", "PUT", { seed: "other-seed-9" });
    expect(again.status).toBe(409);
    expect((await (await call("member", "/me")).json()).avatar).toBe("mint-fox-123");
  });
});
