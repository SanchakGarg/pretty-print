import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import { ADMIN_ROLE, MAKER_ROLE } from "@server/auth/config";
import { localUserFor } from "@server/auth/local-user";
import { OidcDown, randomToken, type Oidc, type Pending } from "@server/auth/oidc";
import { HttpError, hashToken, signIn, signOut } from "@server/http";
import { isHttps } from "@server/security/proxy";
import type { Role } from "@shared/api";

/*
 * Sign-in when Zitadel is set up: on Zitadel's own login page.
 *
 *   GET /auth/login?next=     off to Zitadel
 *   GET /auth/callback        back from Zitadel: signs in, goes on to `next`
 *   DELETE /session           signs out here; answers Zitadel's sign-out address
 *
 * What goes wrong on the way back ends on /sign-in?error=<reason>, which the
 * page puts in words.
 */

/** Set when a sign-in starts here: coming back without it (a link from someone else) is refused. */
const COOKIE = "pp_oidc";
const WAIT_MS = 10 * 60_000;
const waiting = new Map<string, Pending & { next: string; expires: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [key, w] of waiting) if (w.expires <= now) waiting.delete(key);
}, 60_000).unref();

/** Only a path on this site, never somewhere else. */
const safeNext = (next: string | undefined) => (next && /^\/(?![/\\])/.test(next) && !next.startsWith("/sign-in") ? next : "/");

/** Admin with the admin role in our Zitadel project, maker with the maker role; everyone else who signs in is a member. */
export const roleFrom = (roles: string[]): Role => (roles.includes(ADMIN_ROLE()) ? "admin" : roles.includes(MAKER_ROLE()) ? "maker" : "member");

export function oidcRoutes(oidc: Oidc) {
  const app = oidc.config.appUrl;
  const back = (reason: string) => `${app}/sign-in?error=${reason}`;

  const auth = new Hono()
    .get("/login", async (c) => {
      let start;
      try {
        start = await oidc.start();
      } catch (error) {
        console.error("[sign-in] start:", (error as Error).message);
        return c.redirect(back("down"));
      }
      const token = randomToken();
      waiting.set(hashToken(token), { ...start.pending, next: safeNext(c.req.query("next")), expires: Date.now() + WAIT_MS });
      // Lax, not Strict: the way back is a redirect from Zitadel (and maybe Google before it).
      setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/api/auth", maxAge: WAIT_MS / 1000, secure: isHttps(c) });
      return c.redirect(start.url);
    })

    .get("/callback", async (c) => {
      const token = getCookie(c, COOKIE);
      const key = token ? hashToken(token) : "";
      const w = waiting.get(key);
      waiting.delete(key);
      deleteCookie(c, COOKIE, { path: "/api/auth", secure: isHttps(c) });
      // Cancelled on Zitadel's page, or it refused them.
      if (c.req.query("error")) {
        console.warn(`[sign-in] Zitadel said: ${c.req.query("error")} ${c.req.query("error_description") ?? ""}`);
        return c.redirect(back(c.req.query("error") === "access_denied" ? "denied" : "failed"));
      }
      if (!w || w.expires <= Date.now() || c.req.query("state") !== w.state) return c.redirect(back("again"));
      const code = c.req.query("code");
      if (!code) return c.redirect(back("failed"));
      try {
        const { person } = await oidc.finish(code, w);
        if (!person.id || !person.email) return c.redirect(back("no-email"));
        const user = await localUserFor(person, roleFrom(person.roles));
        await signOut(c);
        await signIn(c, user.id);
        return c.redirect(`${app}${w.next}`);
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) return c.redirect(back("email-taken"));
        console.error("[sign-in] callback:", (error as Error).message);
        return c.redirect(back(error instanceof OidcDown ? "down" : "failed"));
      }
    });

  const session = new Hono().delete("/", async (c) => {
    await signOut(c);
    // Zitadel remembers them too: without its sign-out, the next "Sign in" would let them straight back in.
    return c.json({ ok: true as const, signOutUrl: await oidc.signOutUrl(null) });
  });

  return { auth, session };
}
