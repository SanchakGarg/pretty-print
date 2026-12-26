import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { serveStatic } from "@hono/node-server/serve-static";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";

import { zitadelConfig } from "@server/auth/config";
import { Oidc } from "@server/auth/oidc";
import { db } from "@server/db";
import { onAnnounce } from "@server/events";
import { HttpError, currentUser, signedIn } from "@server/http";
import { historyRoutes } from "@server/routes/history";
import { jobRoutes } from "@server/routes/jobs";
import { partRoutes } from "@server/routes/parts";
import { plateRoutes } from "@server/routes/plates";
import { printerRoutes } from "@server/routes/printers";
import { queueRoutes } from "@server/routes/queue";
import { accountRoutes, meRoutes, sessionRoutes } from "@server/routes/session";
import { rolesRoutes } from "@server/routes/roles";
import { oidcRoutes } from "@server/routes/sign-in-oidc";
import { uploadRoutes } from "@server/routes/uploads";
import { wrappedRoutes } from "@server/routes/wrapped";
import { sameOriginOnly } from "@server/security/csrf";
import { isHttps } from "@server/security/proxy";
import { rateLimit, sweepEvery } from "@server/security/rate-limit";
import { slicerHealth } from "@server/slicer";
import { FILAMENTS } from "@shared/filaments";
import { UploadError } from "@server/storage";
import type { ApiError, SignInMode, Topic } from "@shared/api";

const SITE = path.resolve(process.env.SITE_DIR ?? "dist/client");

/*
 * One sign-in or the other, from the settings (auth/config.ts). With Zitadel
 * set up, the test account list and the pick-an-account route are never
 * mounted: they answer like any other unknown address.
 */
const authConfig = zitadelConfig();
export const oidc = authConfig ? new Oidc(authConfig) : null;
export const signInMode: SignInMode["mode"] = oidc ? "zitadel" : "pick";
const oidcSignIn = oidc ? oidcRoutes(oidc) : null;

const signInRoutes = oidcSignIn
  ? new Hono().route("/auth", oidcSignIn.auth).route("/session", oidcSignIn.session)
  : new Hono().route("/accounts", accountRoutes).route("/session", sessionRoutes);

const limiter = rateLimit(currentUser);
sweepEvery(limiter.limiter);

const api = new Hono()
  .use("*", limiter)
  .use("*", sameOriginOnly)
  .get("/health", async (c) => {
    const [database, slicer] = await Promise.allSettled([db.execute(sql`select 1`), slicerHealth()]);
    const ok = database.status === "fulfilled";
    return c.json({ app: "ok", database: ok ? "ok" : "down", slicer: slicer.status === "fulfilled" ? slicer.value : { ok: false } }, ok ? 200 : 503);
  })

  .get("/session/mode", (c) => c.json({ mode: signInMode } satisfies SignInMode))
  .route("/", signInRoutes)

  // Everything below needs someone signed in; only the sign-in routes above and /health are open.
  .use("*", signedIn)
  .route("/me", meRoutes)
  // What a new print can be made in, from the printers' filament profiles.
  .get("/filaments", (c) => c.json(FILAMENTS))
  .route("/roles", rolesRoutes(oidc))
  .route("/queue", queueRoutes)
  .route("/jobs", jobRoutes)
  .route("/parts", partRoutes)
  .route("/uploads", uploadRoutes)
  .route("/plates", plateRoutes)
  .route("/printers", printerRoutes)
  .route("/history", historyRoutes)
  .route("/wrapped", wrappedRoutes)

  /**
   * Live updates: one "changed" event naming the topic each time something
   * moves. Bursts are gathered, so a chatty printer costs one refetch, not ten.
   */
  .get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const waiting = new Set<Topic>();
      let wake = () => {};
      const stop = onAnnounce((topic) => {
        waiting.add(topic);
        wake();
      });
      stream.onAbort(() => {
        stop();
        wake();
      });
      await stream.writeSSE({ event: "hello", data: "" });
      while (!stream.aborted) {
        if (waiting.size === 0) {
          // Wake on news, or every 25 s to keep proxies from closing a quiet stream.
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 25_000);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          if (stream.aborted) break;
          await stream.sleep(150);
        }
        const topics = [...waiting];
        waiting.clear();
        await stream.writeSSE({ event: topics.length ? "changed" : "ping", data: topics.join(",") });
      }
    }),
  )
  .all("*", (c) => c.json({ error: "That is not here." } satisfies ApiError, 404));

export const app = new Hono();

app.onError((error, c) => {
  if (error instanceof HttpError) {
    const ranOut = error.status === 401 && error.message.startsWith("Your sign-in ran out");
    return c.json({ error: error.message, fields: error.fields, detail: error.detail, ...(error.status === 401 ? { signIn: true, ...(ranOut ? { ranOut: true } : {}) } : {}) } satisfies ApiError, error.status);
  }
  if (error instanceof UploadError) return c.json({ error: error.message } satisfies ApiError, error.status as 400);
  // Details go to the log, never to the caller: no stack, no message, in any mode.
  console.error(`[api] ${c.req.method} ${c.req.path}:`, error);
  return c.json({ error: "Something broke on our side. Try again." } satisfies ApiError, 500);
});

/*
 * Headers on every answer. The page has one inline script (the theme, set
 * before first paint); its hash is allowed, nothing else inline. React's
 * style props need inline styles. Blob URLs are for 3D textures, picture
 * previews and the G-code worker. HSTS only goes out on HTTPS requests.
 */
let inlineScripts: string[] | null = null;
function inlineScriptHashes(): string[] {
  if (inlineScripts) return inlineScripts;
  const index = path.join(SITE, "index.html");
  if (!fs.existsSync(index)) return [];
  const html = fs.readFileSync(index, "utf8");
  inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${crypto.createHash("sha256").update(m[1]!).digest("base64")}'`);
  return inlineScripts;
}

const baseHeaders = secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", () => inlineScriptHashes().join(" ")],
    styleSrc: ["'self'", "'unsafe-inline'"],
    imgSrc: ["'self'", "data:", "blob:"],
    fontSrc: ["'self'", "data:"],
    // blob: lets the page read a file the user just picked, to draw it before it is sent.
    connectSrc: ["'self'", "blob:"],
    workerSrc: ["'self'", "blob:"],
    mediaSrc: ["'self'", "blob:"],
    manifestSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  },
  xContentTypeOptions: "nosniff",
  xFrameOptions: "DENY",
  referrerPolicy: "same-origin",
  strictTransportSecurity: false,
  crossOriginResourcePolicy: "same-origin",
  crossOriginOpenerPolicy: "same-origin",
});
app.use("*", async (c, next) => {
  await baseHeaders(c, next);
  if (isHttps(c)) c.header("Strict-Transport-Security", "max-age=31536000");
});

app.route("/api", api);

// The site. Built files have a hash in their name, so they can be cached for good.
app.use(
  "*",
  serveStatic({
    root: path.relative(process.cwd(), SITE) || ".",
    onFound: (file, c) => c.header("cache-control", /[\\/]assets[\\/]/.test(file) ? "public, max-age=31536000, immutable" : "no-cache"),
  }),
);
// Every other address is a page of the single-page app.
app.get("*", (c) => {
  const index = path.join(SITE, "index.html");
  if (path.extname(c.req.path) || !fs.existsSync(index)) return c.text("Not found", 404);
  return c.html(fs.readFileSync(index, "utf8"), 200, { "cache-control": "no-cache" });
});
