import { serve } from "@hono/node-server";

import { app, oidc } from "@server/app";
import { onPrinterState, syncPrinterLinks } from "@server/bambu/monitor";
import { startTracker } from "@server/bambu/tracker";
import { startFilamentSense } from "@server/filament-sense";
import { startNozzleSense } from "@server/nozzle-sense";
import { startRecorder } from "@server/history/recorder";
import { migrateAndSeed } from "@server/db/migrate";
import { announce } from "@server/events";
import { createPrinterNews } from "@server/printer-news";
import { startTempHistory } from "@server/links/temp-history";
import { startSessionPruning } from "@server/http";
import { resumeWeighing } from "@server/jobs";
import { resumeSlicing } from "@server/plates";
import { syncFilamentChoices } from "@server/filament-choices";
import { keyring } from "@server/security/keyring";
import { protectSecrets } from "@server/security/protect";


const port = Number(process.env.PORT ?? 3000);

// The key first: without one, nothing starts (production) or a development key is made.
keyring();
if (/:change-me@/.test(process.env.DATABASE_URL ?? "")) {
  console.warn("[security] The database password is still \"change-me\". Set POSTGRES_PASSWORD in the host's .env (see SECURITY.md).");
}

// Zitadel set up: say so, and check now that its addresses can be read. Never fall back to the account list.
if (oidc) {
  const zitadel = oidc;
  console.log(`[sign-in] Zitadel at ${oidc.config.url}: people sign in on its login page`);
  zitadel.addresses().then(
    () => console.log(`[sign-in] Zitadel answers. Its application must allow ${zitadel.redirectUri} as a redirect URI.`),
    (error: Error) => console.error(`[sign-in] Zitadel's addresses could not be read yet (${error.message}). Sign-in will try again when someone signs in.`),
  );
} else {
  console.log("[sign-in] No Zitadel settings: test sign-in, pick an account (see SECURITY.md)");
}

await migrateAndSeed();
await protectSecrets();
startSessionPruning();
// The demo data, the first time the app starts on an empty database.
if (process.env.SEED_DEMO === "1") {
  await import("@server/seed")
    .then(({ seedIfEmpty }) => seedIfEmpty())
    .catch((error) => console.error("[seed] could not add the demo data:", error));
}

// The materials and colours on offer, from the printers' filament profiles.
await syncFilamentChoices().catch((error) => console.error("[filaments] could not build the list:", error));
startTracker();
await startFilamentSense();
await startNozzleSense();
await startRecorder();
onPrinterState(createPrinterNews(() => announce("printers")));
startTempHistory();
await syncPrinterLinks().catch((error) => console.error("[printers] could not start links:", error));

const server = serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () => console.log(`[app] listening on :${port}`));

// Pick up background work a restart interrupted.
void resumeSlicing()
  .then(resumeWeighing)
  .catch((error) => console.error("[app] could not resume background work:", error));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    // Open event streams would hold the server up; do not wait for them.
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
