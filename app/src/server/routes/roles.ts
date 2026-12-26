import { and, asc, desc, eq, ilike, isNotNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { ADMIN_ROLE, MAKER_ROLE, zitadelOrgId, zitadelServiceToken } from "@server/auth/config";
import { OidcDown, OidcError, type Oidc } from "@server/auth/oidc";
import { ZitadelRoles, type Grant } from "@server/auth/zitadel-roles";
import { db } from "@server/db";
import { users, type User } from "@server/db/schema";
import { HttpError, adminOnly, body, notFound, viewer } from "@server/http";
import { announce } from "@server/events";
import { UUID_RE } from "@server/ids";
import type { Role, RoleInput, RolePerson, RoleRow, RoleSource, RolesView } from "@shared/api";

const Input = z.object({ role: z.enum(["admin", "maker", "member"]) }) satisfies z.ZodType<RoleInput, unknown>;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");
const byName = (a: RoleRow, b: RoleRow) => a.name.localeCompare(b.name);

const rowOfUser = (u: User, role: "admin" | "maker"): RoleRow => ({
  key: u.id,
  userId: u.id,
  name: u.name,
  email: u.email,
  code: u.code,
  avatar: u.avatarSeed ?? u.id,
  role,
  signedIn: true,
});

/** The roles page: who is admin or maker, and the way to change it. Admins only. */
export function rolesRoutes(oidc: Oidc | null, token = zitadelServiceToken(), orgId = zitadelOrgId(), fetcher: typeof fetch = fetch) {
  const source: RoleSource = !oidc ? "local" : token ? "zitadel" : "readonly";
  const zitadel = oidc && token ? new ZitadelRoles(oidc.config, token, orgId, fetcher) : null;
  const consoleUrl = oidc ? `${oidc.config.url}/ui/console/projects/${oidc.config.projectId}` : null;

  const roleOf = (g: Grant): Role | null => (g.roleKeys.includes(ADMIN_ROLE()) ? "admin" : g.roleKeys.includes(MAKER_ROLE()) ? "maker" : null);

  /** Zitadel's errors, in plain words. */
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof OidcDown || error instanceof OidcError) throw new HttpError(502, `Zitadel did not accept that: ${error.message}`);
      throw error;
    }
  };

  async function view(): Promise<RolesView> {
    const rows: RoleRow[] = [];
    if (zitadel) {
      const grants = await guard(() => zitadel.grants());
      const roleByUser = new Map<string, Role>();
      const grantOf = new Map<string, Grant>();
      for (const g of grants) {
        const role = roleOf(g);
        if (!role) continue;
        // Several grants for one person: admin wins.
        if (roleByUser.get(g.userId) !== "admin") {
          roleByUser.set(g.userId, role);
          grantOf.set(g.userId, g);
        }
      }
      const locals = await db.select().from(users).where(isNotNull(users.zitadelId));
      // Console changes take effect without signing in again.
      for (const u of locals) {
        const role = roleByUser.get(u.zitadelId!) ?? "member";
        if (u.role !== role) await db.update(users).set({ role }).where(eq(users.id, u.id));
        if (role !== "member") rows.push(rowOfUser(u, role));
      }
      const known = new Set(locals.map((u) => u.zitadelId));
      for (const [userId, role] of roleByUser) {
        if (known.has(userId) || role === "member") continue;
        const g = grantOf.get(userId)!;
        rows.push({ key: `z:${userId}`, userId: null, name: g.name || g.email || userId, email: g.email, code: null, avatar: userId, role, signedIn: false });
      }
    } else {
      const locals = await db.select().from(users).where(or(eq(users.role, "admin"), eq(users.role, "maker")));
      for (const u of locals) rows.push(rowOfUser(u, u.role as "admin" | "maker"));
    }
    return {
      source,
      admins: rows.filter((r) => r.role === "admin").sort(byName),
      makers: rows.filter((r) => r.role === "maker").sort(byName),
      consoleUrl,
    };
  }

  return new Hono()
    .use(adminOnly)

    .get("/", async (c) => c.json(await view()))

    .get("/people", async (c) => {
      const q = (c.req.query("q") ?? "").trim().slice(0, 80);
      const like = `%${escapeLike(q)}%`;
      const filters = [];
      if (oidc) filters.push(isNotNull(users.zitadelId));
      if (q) filters.push(or(ilike(users.name, like), ilike(users.email, like), ilike(users.code, like)));
      const rows = await db
        .select()
        .from(users)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(q ? asc(users.name) : desc(users.createdAt))
        .limit(20);
      return c.json(rows.map((u) => ({ id: u.id, code: u.code, name: u.name, email: u.email, avatar: u.avatarSeed ?? u.id, role: u.role }) satisfies RolePerson));
    })

    .put("/:key", async (c) => {
      const me = await viewer(c);
      const key = c.req.param("key");
      const { role } = await body(c, Input);
      if (source === "readonly") throw new HttpError(409, "Set ZITADEL_SERVICE_TOKEN to change roles here.");

      // Who is it: a local user, or someone who has a Zitadel grant but never signed in here.
      let local: User | null = null;
      let zitadelUserId: string | null = null;
      if (key.startsWith("z:")) {
        if (!zitadel) throw notFound();
        zitadelUserId = key.slice(2);
        if (!zitadelUserId) throw notFound();
        const [known] = await db.select().from(users).where(eq(users.zitadelId, zitadelUserId)).limit(1);
        local = known ?? null;
      } else {
        if (!UUID_RE.test(key)) throw notFound();
        const [row] = await db.select().from(users).where(eq(users.id, key.toLowerCase())).limit(1);
        if (!row) throw notFound();
        local = row;
        zitadelUserId = row.zitadelId;
      }
      if (zitadel && !zitadelUserId) throw new HttpError(409, "They have to sign in through Zitadel once before they can have a role.");

      const before = await view();
      const current: Role = before.admins.some((r) => r.key === key || (local && r.userId === local.id)) ? "admin" : before.makers.some((r) => r.key === key || (local && r.userId === local.id)) ? "maker" : "member";
      if (current === "admin" && role !== "admin") {
        if (local?.id === me.id) throw new HttpError(409, "You can't remove your own admin role.");
        if (before.admins.length <= 1) throw new HttpError(409, "There has to be at least one admin.");
      }

      if (zitadel) await guard(() => zitadel.setRole(zitadelUserId!, role));
      if (local) await db.update(users).set({ role }).where(eq(users.id, local.id));
      announce("users");
      return c.json(await view());
    });
}
