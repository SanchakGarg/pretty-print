/**
 * What a maker may do, against a real Postgres: Slicer prints skip review, and a maker only
 * ever sees or uses their own plates and parts. Runs only with TEST_DATABASE_URL set:
 *
 *   TEST_DATABASE_URL=postgresql://t:t@localhost:55432/t npx vitest run maker.db
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@shared/print-settings";

const url = process.env.TEST_DATABASE_URL;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe.skipIf(!url)("makers (database)", () => {
  let m: {
    db: typeof import("@server/db")["db"];
    schema: typeof import("@server/db/schema");
    app: typeof import("@server/app")["app"];
    ids: typeof import("@server/ids");
  };
  const made = { users: [] as string[], jobs: [] as string[], plates: [] as string[] };
  const who = { admin: "", maker: "", member: "" };
  const cookie = { admin: "", maker: "", member: "" };
  let printerCode = "";
  let printerId = "";
  let adminPartId = "";
  let adminPlateCode = "";

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-maker-"));
    process.env.MODELS_DIR = path.join(dir, "models");
    process.env.DATA_DIR = path.join(dir, "data");
    fs.mkdirSync(process.env.MODELS_DIR, { recursive: true });
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
    const { migrateAndSeed } = await import("@server/db/migrate");
    await migrateAndSeed();
    m = { db: (await import("@server/db")).db, schema: await import("@server/db/schema"), app: (await import("@server/app")).app, ids: await import("@server/ids") };
    const { db, schema, ids } = m;
    const [printer] = await db
      .insert(schema.printers)
      .values({ code: ids.makeCode("printer"), name: "Maker test printer", model: "Bambu Lab P2S", machinePreset: "t", defaultProcess: "t", link: "none" })
      .returning();
    printerCode = printer!.code;
    printerId = printer!.id;
    for (const role of ["admin", "maker", "member"] as const) {
      const [user] = await db
        .insert(schema.users)
        .values({ code: ids.makeCode("user"), name: `Maker test ${role}`, email: `maker-${role}-${ids.uuidv7()}@test.invalid`, role, demo: true })
        .returning();
      who[role] = user!.id;
      made.users.push(user!.id);
      const res = await m.app.request("/api/session", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ user: user!.id }) });
      cookie[role] = /pp_session=[^;]+/.exec(res.headers.get("set-cookie") ?? "")![0];
    }
    // An admin's approved print, on an admin's plate.
    const [job] = await db.insert(schema.jobs).values({ code: ids.makeCode("job"), ownerId: who.admin, title: "Admin's", state: "active", demo: true }).returning();
    made.jobs.push(job!.id);
    const [part] = await db
      .insert(schema.jobParts)
      .values({ jobId: job!.id, n: 1, modelPath: `models/${ids.uuidv7()}.stl`, modelName: "a.stl", modelBytes: 84, modelFormat: "stl", quantity: 3, material: "PLA", colourName: "Black", colourHex: "#000000" })
      .returning();
    adminPartId = part!.id;
    const [plate] = await db
      .insert(schema.plates)
      .values({ code: ids.makeCode("plate"), printerId, createdBy: who.admin, status: "draft", processPreset: "t", filamentPreset: "t", material: "PLA", colourName: "Black", colourHex: "#000000", bedType: "Textured PEI Plate", settings: DEFAULT_SETTINGS, demo: true })
      .returning();
    adminPlateCode = plate!.code;
    made.plates.push(plate!.id);
  });

  afterAll(async () => {
    if (!m) return;
    const { db, schema } = m;
    const { inArray } = await import("drizzle-orm");
    const own = await db.select({ id: schema.plates.id }).from(schema.plates).where(inArray(schema.plates.createdBy, made.users));
    const jobs = await db.select({ id: schema.jobs.id }).from(schema.jobs).where(inArray(schema.jobs.ownerId, made.users));
    if (own.length) await db.delete(schema.plates).where(inArray(schema.plates.id, own.map((p) => p.id)));
    if (jobs.length) await db.delete(schema.jobs).where(inArray(schema.jobs.id, jobs.map((j) => j.id)));
    await db.delete(schema.sessions).where(inArray(schema.sessions.userId, made.users));
    await db.delete(schema.users).where(inArray(schema.users.id, made.users));
    await db.delete(schema.printers).where(inArray(schema.printers.id, [printerId]));
  });

  const call = (as: keyof typeof cookie, method: string, path: string, json?: unknown) =>
    m.app.request(`/api${path}`, {
      method,
      headers: { host: "localhost", origin: "http://localhost", cookie: cookie[as], ...(json !== undefined ? { "content-type": "application/json" } : {}) },
      body: json === undefined ? undefined : JSON.stringify(json),
    });

  /** A small file on the models volume, uploaded as `as`. */
  const upload = async (as: keyof typeof cookie) => {
    const res = await m.app.request("/api/uploads", { method: "POST", headers: { host: "localhost", origin: "http://localhost", cookie: cookie[as], "x-file-name": "cube.stl" }, body: "solid cube\nendsolid cube\n" });
    expect(res.status).toBe(201);
    return res.json();
  };
  const newJob = async (as: keyof typeof cookie, direct: boolean) => {
    const res = await call(as, "POST", "/jobs", { title: "Slicer test", note: "", direct, parts: [{ upload: await upload(as), quantity: 1, material: "PLA", colourName: "Black", grams: 1 }] });
    expect(res.status).toBe(201);
    return res.json();
  };
  const plateWith = (partId: string) => ({
    plates: [{ printerCode, processPreset: "t", filamentPreset: "t", filament: "PLA", colourName: "Black", settings: DEFAULT_SETTINGS, parts: [{ partId, paint: { enforce: [], block: [] }, matrices: [IDENTITY] }], after: "save" }],
  });

  it("puts a maker's Slicer print straight in the queue, and a member's in review", async () => {
    expect((await newJob("maker", true)).state).toBe("active");
    expect((await newJob("member", true)).state).toBe("review");
    expect((await newJob("maker", false)).state).toBe("review");
  });

  it("lets a maker add files to their own Slicer print, and nobody else's", async () => {
    const job = await newJob("maker", true);
    const more = { parts: [{ upload: await upload("maker"), quantity: 2, material: "PLA", colourName: "Black", grams: 1 }] };
    const res = await call("maker", "POST", `/jobs/${job.code}/parts`, more);
    expect(res.status).toBe(201);
    expect((await res.json()).parts.map((p: { code: string }) => p.code)).toEqual([`${job.code}-1`, `${job.code}-2`]);
    const theirs = await newJob("member", false);
    expect((await call("member", "POST", `/jobs/${theirs.code}/parts`, more)).status).toBe(404);
    expect((await call("maker", "POST", `/jobs/${theirs.code}/parts`, more)).status).toBe(404);
  });

  it("lets a maker plate, list and open only their own", async () => {
    const job = await newJob("maker", true);
    const made = await call("maker", "POST", "/plates", plateWith(job.parts[0].id));
    expect(made.status).toBe(201);
    const [plate] = await made.json();
    const list = (await (await call("maker", "GET", "/plates")).json()) as Array<{ code: string }>;
    expect(list.map((p) => p.code)).toContain(plate.code);
    expect(list.map((p) => p.code)).not.toContain(adminPlateCode);
    expect((await call("maker", "GET", `/plates/${plate.code}`)).status).toBe(200);
    expect((await call("admin", "GET", `/plates/${plate.code}`)).status).toBe(200);
  });

  it("refuses a maker someone else's plate or part", async () => {
    expect((await call("maker", "GET", `/plates/${adminPlateCode}`)).status).toBe(404);
    expect((await call("maker", "DELETE", `/plates/${adminPlateCode}`)).status).toBe(404);
    expect((await call("maker", "POST", `/plates/${adminPlateCode}/send`, { amsTray: null, bedLevelling: false, flowCali: false, timelapse: false })).status).toBe(404);
    expect((await call("maker", "POST", "/plates", plateWith(adminPartId))).status).toBe(404);
    // Their own print, but still in review: not theirs to approve by printing it.
    const waiting = await newJob("maker", false);
    expect((await call("maker", "POST", "/plates", plateWith(waiting.parts[0].id))).status).toBe(404);
  });

  it("keeps plates and printer settings from members, and admin pages from makers", async () => {
    expect((await call("member", "GET", "/plates")).status).toBe(404);
    expect((await call("member", "GET", "/printers")).status).toBe(404);
    expect((await call("maker", "GET", "/printers")).status).toBe(200);
    expect((await call("maker", "GET", "/printers/catalogue")).status).toBe(404);
    expect((await call("maker", "GET", "/history")).status).toBe(404);
    expect((await call("maker", "PATCH", `/printers/${printerCode}`, { name: "x" })).status).toBe(404);
  });
});
