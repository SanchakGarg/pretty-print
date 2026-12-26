import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { runCli, cliVersion } from "./cli.js";
import { ENGINES, listCatalogue, listPresets, materializePreset, presetsFor, reloadPresets, resolvePreset } from "./presets.js";
import { extruderPlan, remapPaint } from "./extruder.js";
import { createProgress, createTiming } from "./progress.js";
import { readSliceInfo } from "./threemf.js";
import { fitMatrix, moved, movement, readArranged } from "./arrange.js";
import { readCanonicalMesh, readMesh, toBinaryStl, writePlate3mf } from "./mesh.js";

const PORT = Number(process.env.PORT ?? 4000);
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "/data");
// Uploaded models live on their own volume; the app names them "models/<id>.<ext>".
const MODELS_DIR = path.resolve(process.env.MODELS_DIR ?? "/models");
const MODELS_PREFIX = "models/";
const WORK_DIR = path.join(DATA_DIR, "work");

/** Defaults for the quick estimate a member sees right after uploading. */
const ESTIMATE_DEFAULTS = {
  machine: process.env.ESTIMATE_MACHINE ?? "Bambu Lab P2S 0.4 nozzle",
  process: process.env.ESTIMATE_PROCESS ?? "0.20mm Standard @BBL P2S",
  filament: process.env.ESTIMATE_FILAMENT ?? "Bambu PLA Basic @BBL P2S",
  // The plate decides which filaments validate: Cool Plate refuses PETG.
  bedType: process.env.ESTIMATE_BED ?? "Textured PEI Plate",
};

/**
 * One slice at a time. Slicing is CPU-bound and, on an Apple Silicon host,
 * emulated — running two at once makes both slower than running them in turn.
 *
 * `line` holds every task in order, the running one first, so a job knows
 * how many are ahead of it. Estimates queue too; only slices carry a job id.
 */
let tail = Promise.resolve();
const line = [];
function enqueue(task, ticket = {}) {
  line.push(ticket);
  const start = () => task(ticket);
  const run = tail.then(start, start).finally(() => {
    line.splice(line.indexOf(ticket), 1);
  });
  tail = run.catch(() => {});
  return run;
}

/** Arranging is quick and light, so it has its own line and never waits behind a slice. */
let arrangeTail = Promise.resolve();
function arrangeQueue(task) {
  const run = arrangeTail.then(task, task);
  arrangeTail = run.catch(() => {});
  return run;
}

/*
 * Slices people are waiting on, by the job id the caller gave
 * ("<plate id>:<revision>"): waiting with N ahead, slicing with a percent and
 * a stage, then done or failed. Finished ones are forgotten after a while.
 */
const jobs = new Map();
const FORGET_AFTER_MS = 15 * 60_000;
/** How long slices take here, per triangle: the estimate when the CLI says nothing. */
const timing = createTiming();

function track(id) {
  const job = { id, state: "waiting", queuedAt: Date.now(), startedAt: null, finishedAt: null, progress: null, error: null };
  if (id) jobs.set(id, job);
  return job;
}

function settle(job, state, error = null) {
  job.state = state;
  job.finishedAt = Date.now();
  job.error = error;
  if (state === "done") job.progress?.finish();
  setTimeout(() => {
    if (jobs.get(job.id) === job) jobs.delete(job.id);
  }, FORGET_AFTER_MS).unref();
}

function progressOf(id) {
  const job = jobs.get(id);
  if (!job) return { state: "unknown", ahead: null, percent: null, stage: null, queuedAt: null, startedAt: null };
  const at = line.findIndex((t) => t.job === job);
  const now = job.progress?.snapshot();
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  return {
    state: job.state,
    ahead: job.state === "waiting" ? Math.max(0, at) : 0,
    percent: job.state === "done" ? 100 : job.state === "waiting" ? 0 : (now?.percent ?? 0),
    stage: job.state === "waiting" ? null : job.state === "failed" ? job.error : (now?.stage ?? "Getting the models ready"),
    real: now?.real ?? null,
    queuedAt: iso(job.queuedAt),
    startedAt: iso(job.startedAt),
    finishedAt: iso(job.finishedAt),
  };
}

/**
 * A path inside DATA_DIR, or inside MODELS_DIR for "models/…" paths, or an
 * error — never anywhere else on disk.
 */
function dataPath(relative) {
  const rel = String(relative ?? "");
  const [root, rest] = rel.startsWith(MODELS_PREFIX) ? [MODELS_DIR, rel.slice(MODELS_PREFIX.length)] : [DATA_DIR, rel];
  const full = path.resolve(root, rest);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw Object.assign(new Error("Path escapes the data directory"), { status: 400 });
  }
  return full;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Which slicer a request is for: Bambu Studio unless it says Orca. */
function engineOf(body) {
  const engine = body?.engine ?? "bambu";
  if (!ENGINES.includes(engine)) throw Object.assign(new Error(`Unknown slicer "${engine}"`), { status: 400 });
  return engine;
}

/** The plate type, which only Bambu Studio's CLI takes. */
const bedArgs = (engine, bedType) => (engine === "bambu" ? ["--curr-bed-type", bedType] : []);

/**
 * The CLI's own report of a run (outputdir/result.json): return code, error
 * string, and per plate the filament use, feature times and object boxes.
 */
function readResult(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8"));
  } catch {
    return null;
  }
}

/**
 * The CLI's last meaningful lines, for an error a person can act on. Slices
 * log at debug level for their progress; the debug and info chatter is left
 * out, unless nothing else is there.
 */
function lastLines(output, n = 12) {
  const all = output.split("\n").filter(Boolean);
  const loud = all.filter((l) => !/\]\s*\[(debug|info|trace)\]/.test(l));
  return (loud.length ? loud : all).slice(-n).join("\n");
}

/**
 * Slice one model with the estimate presets and report grams and time.
 * The model is sliced as uploaded (no auto-orient), so the number matches
 * what the member is looking at.
 */
async function estimate({ file, machine, process: proc, filament, bedType, engine: asked }) {
  const engine = engineOf({ engine: asked });
  const input = dataPath(file);
  if (!fs.existsSync(input)) throw Object.assign(new Error("Model file not found"), { status: 404 });

  const presets = {
    machine: machine ?? ESTIMATE_DEFAULTS.machine,
    process: proc ?? ESTIMATE_DEFAULTS.process,
    filament: filament ?? ESTIMATE_DEFAULTS.filament,
    bedType: bedType ?? ESTIMATE_DEFAULTS.bedType,
  };
  const work = path.join(WORK_DIR, `estimate-${crypto.randomUUID()}`);
  fs.mkdirSync(work, { recursive: true });

  try {
    const args = [
      "--debug", "2",
      "--arrange", "1",
      "--ensure-on-bed",
      "--load-settings", `${materializePreset(presets.machine, {}, engine)};${materializePreset(presets.process, {}, engine)}`,
      "--load-filaments", materializePreset(presets.filament, {}, engine),
      ...bedArgs(engine, presets.bedType),
      "--slice", "0",
      "--outputdir", work,
      "--export-3mf", "estimate.3mf",
      input,
    ];
    const run = await runCli(args, { cwd: work, timeoutMs: 10 * 60_000, engine });
    const out = path.join(work, "estimate.3mf");
    if (run.code !== 0 || !fs.existsSync(out)) {
      throw Object.assign(new Error(`Slicer exited with ${run.code ?? run.signal}`), {
        status: 422,
        detail: lastLines(run.output),
      });
    }
    const info = readSliceInfo(out);
    const plate = info?.plates?.[0];
    const result = readResult(work);
    const sliced = result?.sliced_plates?.[0];
    return {
      presets,
      grams: plate?.grams ?? null,
      seconds: plate?.seconds ?? null,
      filaments: plate?.filaments ?? [],
      warnings: plate?.warnings ?? [],
      objects: (sliced?.objects ?? []).map((o) => ({
        name: o.name,
        size: o.bbox ? { x: o.bbox.width, y: o.bbox.depth, z: o.bbox.height } : null,
      })),
      supportUsed: plate?.supportUsed ?? false,
      sliceMs: run.ms,
    };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The canonical mesh of a model as binary STL: the triangle order support
 * painting is indexed by. Cached next to the data, since uploads never change.
 */
function canonicalStl(file) {
  const input = dataPath(file);
  if (!fs.existsSync(input)) throw Object.assign(new Error("Model file not found"), { status: 404 });
  const cacheDir = path.join(DATA_DIR, "cache", "mesh");
  // Bump the suffix whenever readCanonicalMesh changes, or old paint indices go stale.
  const cached = path.join(cacheDir, `${crypto.createHash("sha1").update(`${file}:canonical-v2`).digest("hex").slice(0, 20)}.stl`);
  if (fs.existsSync(cached) && fs.statSync(cached).mtimeMs >= fs.statSync(input).mtimeMs) return fs.readFileSync(cached);
  const stl = toBinaryStl(readCanonicalMesh(input));
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cached, stl);
  return stl;
}

const OUTPUT_RE = /^plates\/[\w.-]+\.3mf$/;

/**
 * Slice a plate: several models, each with its painted supports and a
 * filament slot; one printer, one process with the admin's overrides, the
 * filaments loaded in the AMS.
 *
 * An object says where its copies go in one of two ways:
 *   transforms  one matrix per copy: every copy prints exactly there;
 *   transform   one matrix and a copy count: the slicer spreads them out
 *               (plates made before copies had their own spots).
 *
 * Writes the sliced 3MF (G-code inside, what the printer is sent) to
 * `output` under the data dir and reports what the slicer predicted.
 */
/** Process keys holding a filament slot for one part of the print (walls, infill, supports, the prime tower). */
const FEATURE_FILAMENT_KEYS = ["wall_filament", "sparse_infill_filament", "solid_infill_filament", "support_filament", "support_interface_filament", "wipe_tower_filament"];

async function slicePlate(body, job) {
  const objects = Array.isArray(body.objects) ? body.objects : [];
  if (objects.length === 0) throw Object.assign(new Error("Nothing to slice"), { status: 400 });
  if (!body.machine || !body.process) throw Object.assign(new Error("machine and process are required"), { status: 400 });
  const asked = Array.isArray(body.filaments) && body.filaments.length ? body.filaments : [ESTIMATE_DEFAULTS.filament];
  const output = String(body.output ?? `plates/${crypto.randomUUID()}.3mf`);
  if (!OUTPUT_RE.test(output)) throw Object.assign(new Error("output must be plates/<name>.3mf"), { status: 400 });
  const arrange = body.arrange !== false;
  const engine = engineOf(body);
  // A chosen nozzle or toolhead: which filament slot the objects take, and what else it needs.
  const plan = extruderPlan({ extruder: body.extruder, filamentMap: body.filamentMap, filaments: asked, machineConfig: resolvePreset(body.machine, engine), engine, nozzles: body.nozzles });
  const filaments = plan.filaments;
  // Parallel to the filaments asked for; a padded slot (Orca, chosen nozzle) repeats the first one's.
  const asOverrides = Array.isArray(body.filamentOverrides)
    ? body.filamentOverrides.map((o) => (o && typeof o === "object" && !Array.isArray(o) ? o : {}))
    : [];
  // Parallel to the filaments loaded (plan.order says which asked-for filament each is).
  const filamentOverrides = plan.order.map((o) => asOverrides[o] ?? asOverrides[0] ?? {});

  const work = path.join(WORK_DIR, `slice-${crypto.randomUUID()}`);
  fs.mkdirSync(work, { recursive: true });
  try {
    const spots = objects.map((o) => (Array.isArray(o.transforms) && o.transforms.length ? o.transforms : null));
    const copies = objects.map((o, i) => (spots[i] ? spots[i].length : Math.max(1, Math.min(50, Number(o.copies) || 1))));
    // Copies stacked on one spot have to be spread out, whatever the caller asked.
    const spread = arrange || copies.some((c, i) => c > 1 && !spots[i]);
    const chosen = body.extruder !== null && body.extruder !== undefined && plan.slot > 1 ? plan.slot : null;
    // Each object's base slot and painted colours, in the slots really loaded.
    const perObject = objects.map((o) => {
      const base = remapPaint({ ...o.paint, colour: o.paint?.colour ?? { base: o.filament ?? 1, slots: {} } }, plan.slotOf, asked.length);
      return chosen ? { paint: o.paint, filament: chosen } : base;
    });
    const slots = perObject.map((p) => p.filament);
    const usedSlots = new Set(perObject.flatMap((p) => [p.filament, ...Object.keys(chosen ? {} : (p.paint?.colour?.slots ?? {})).map(Number)]));
    const overrides = { ...(body.overrides && typeof body.overrides === "object" ? body.overrides : {}), ...plan.overrides };
    // What each part of the print is printed in names a requested slot: it moves with the slots (0 is each object's own).
    for (const key of FEATURE_FILAMENT_KEYS) {
      if (!(key in overrides)) continue;
      const n = Number(overrides[key]);
      overrides[key] = Number.isInteger(n) && n >= 1 && n <= asked.length && !chosen ? String(plan.slotOf(n)) : "0";
    }
    // The prime tower's spot is one per plate in the slicers' own files.
    for (const key of ["wipe_tower_x", "wipe_tower_y"]) if (key in overrides && !Array.isArray(overrides[key])) overrides[key] = [String(overrides[key])];

    const plateObjects = objects.flatMap((o, i) => {
      const input = dataPath(o.file);
      if (!fs.existsSync(input)) throw Object.assign(new Error(`Model ${i + 1} not found`), { status: 404 });
      const mesh = readCanonicalMesh(input);
      return Array.from({ length: copies[i] }, (_, k) => ({
        mesh,
        name: copies[i] > 1 ? `${o.name ?? `object ${i + 1}`} (${k + 1})` : o.name,
        transform: spots[i] ? spots[i][k] : o.transform,
        paint: perObject[i].paint,
        filament: slots[i],
      }));
    });
    const input = path.join(work, "plate-input.3mf");
    fs.writeFileSync(input, writePlate3mf(plateObjects, plan.plate));

    // Level 4 prints every step with its percent; see progress.js.
    const triangles = plateObjects.reduce((n, o) => n + o.mesh.triangles.length / 3, 0);
    job.progress = createProgress({ expectedMs: timing.expect(triangles) });
    const args = [
      "--debug", "4",
      "--arrange", spread ? "1" : "0",
      "--ensure-on-bed",
      "--load-settings", `${materializePreset(body.machine, plan.machine, engine)};${materializePreset(body.process, overrides, engine)}`,
      "--load-filaments", filaments.map((f, i) => materializePreset(f, filamentOverrides[i], engine)).join(";"),
      ...bedArgs(engine, body.bedType ?? ESTIMATE_DEFAULTS.bedType),
      "--slice", "0",
      "--outputdir", work,
      "--export-3mf", "plate.3mf",
    ];
    if (usedSlots.size > 1) args.push("--allow-multicolor-oneplate");
    args.push(input);

    const run = await runCli(args, { cwd: work, timeoutMs: 30 * 60_000, onOutput: (l) => job.progress.feed(l), engine });
    const out = path.join(work, "plate.3mf");
    if (run.code !== 0 || !fs.existsSync(out)) {
      const result = readResult(work);
      throw Object.assign(new Error(result?.error_string || `Slicer exited with ${run.code ?? run.signal}`), {
        status: 422,
        detail: lastLines(run.output),
      });
    }
    const target = dataPath(output);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(out, target);
    if (process.getuid?.() === 0) fs.chownSync(target, Number(process.env.APP_UID ?? 1001), Number(process.env.APP_UID ?? 1001));

    timing.learn(triangles, run.ms);
    const info = readSliceInfo(out);
    const result = readResult(work);
    const plates = info?.plates ?? [];
    return {
      output,
      bytes: fs.statSync(target).size,
      plates: plates.length,
      grams: plates.reduce((g, p) => g + (p.grams || 0), 0),
      seconds: plates.reduce((s, p) => s + (p.seconds || 0), 0),
      filaments: plates[0]?.filaments ?? [],
      supportUsed: plates.some((p) => p.supportUsed),
      warnings: plates.flatMap((p) => p.warnings),
      objects: (result?.sliced_plates ?? []).flatMap((p) =>
        (p.objects ?? []).map((o) => ({
          name: o.name,
          plate: p.id,
          size: o.bbox ? { x: o.bbox.width, y: o.bbox.depth, z: o.bbox.height } : null,
          // Where it really landed, to check against where it was put.
          bbox: o.bbox ?? null,
        })),
      ),
      sliceMs: run.ms,
    };
  } finally {
    if (!process.env.KEEP_WORK) fs.rmSync(work, { recursive: true, force: true });
  }
}

/** The space arranging leaves between objects, in mm (the CLIs' own is about 2): room for brims and the nozzle. */
const ARRANGE_GAP = Number(process.env.ARRANGE_GAP ?? 6);
/** What the Bambu and Orca arrangers leave between objects by themselves, in mm. */
const CLI_GAP = 2;

/**
 * The least room between objects their supports and brim need, in mm. Tree supports grow outwards and,
 * too close, clash with the next object's (Orca turns the slice away as a G-code conflict: 8 mm failed
 * with a 5 mm brim, 10 worked), so they get 12; a brim someone turned on, its width on each side.
 * Normal supports stay under their object, and an auto brim is usually none at all (the slicer merges
 * brims that meet), so neither asks for more than the spacing chosen.
 */
function roomNeeded(o) {
  const support = o.enable_support === "1" || o.enable_support === "true";
  const tree = support && /tree/i.test(String(o.support_type ?? ""));
  const brim = o.brim_type && o.brim_type !== "no_brim" && o.brim_type !== "auto_brim" ? 2 * (Number(o.brim_width) || 0) : 0;
  return Math.min(40, Math.max(tree ? 12 : 0, brim));
}

/**
 * The matrix for arranging an object with `gap` mm round it: its footprint stretched about its own middle,
 * X and Y each by enough to add the gap, Z left alone. The arranger packs these; the real one takes the same move.
 */
function padded(mesh, m, gap) {
  if (gap === 0) return m;
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  const v = mesh.vertices;
  for (let k = 0; k < v.length; k += 3) {
    const x = m[0] * v[k] + m[4] * v[k + 1] + m[8] * v[k + 2] + m[12];
    const y = m[1] * v[k] + m[5] * v[k + 1] + m[9] * v[k + 2] + m[13];
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
  }
  // A negative gap shrinks it, for objects closer than the arranger's own spacing (never below a fifth of its size).
  const scale = [0, 1].map((a) => { const size = max[a] - min[a]; return size > 0.01 ? Math.max(0.2, (size + gap) / size) : 1; });
  const mid = [0, 1].map((a) => (min[a] + max[a]) / 2);
  const out = m.slice();
  // World X and Y rows of every column, scaled about the middle (the last column carries the position).
  for (let col = 0; col < 4; col++) {
    for (const a of [0, 1]) out[col * 4 + a] = m[col * 4 + a] * scale[a] + (col === 3 ? mid[a] * (1 - scale[a]) : 0);
  }
  return out;
}

/**
 * A process and filament the CLI accepts with this machine, for arranging only: the ones asked for when they
 * fit it, else the machine's own defaults, else its first PLA (any filament at all). A P2S filament on a U1, or
 * a process for another printer, makes the CLI refuse to run.
 */
function arrangeProfiles(machine, process, filament, engine) {
  const own = presetsFor(machine, engine);
  const has = (list, name) => Boolean(name) && list.some((p) => p.name === name);
  const pickProcess = has(own.processes, process) ? process : has(own.processes, own.defaultProcess) ? own.defaultProcess : own.processes[0]?.name;
  const pla = own.filaments.find((f) => f.filamentType === "PLA");
  const pickFilament = has(own.filaments, filament) ? filament : has(own.filaments, own.defaultFilament) ? own.defaultFilament : (pla ?? own.filaments[0])?.name;
  return { process: pickProcess ?? process ?? ESTIMATE_DEFAULTS.process, filament: pickFilament ?? filament ?? ESTIMATE_DEFAULTS.filament };
}

/**
 * Lay objects out on a printer's bed with Bambu Studio's own arranger.
 * Nothing is sliced: the CLI loads the objects where they are, arranges
 * them (turning them round Z only if `rotate`; the CLI's own default is to turn them), and exports a 3MF, which is
 * read back for where each one went.
 *
 * Takes { machine, process?, bedType?, rotate, spacing?, objects: [{ file, matrix }] } (spacing: mm between objects)
 * (matrix: raw mesh -> plate, column-major, as in a slice). Answers
 * { placements: [{ index, matrix }], left: [index] }, by position in
 * `objects`; `left` did not fit the first plate, and has no placement.
 */
async function arrangePlate(body) {
  const objects = Array.isArray(body.objects) ? body.objects : [];
  if (objects.length === 0) throw Object.assign(new Error("Nothing to arrange"), { status: 400 });
  if (objects.length > 200) throw Object.assign(new Error("Too many objects to arrange"), { status: 400 });
  if (!body.machine) throw Object.assign(new Error("machine is required"), { status: 400 });
  const rotate = body.rotate === true;
  const engine = engineOf(body);

  const fit = arrangeProfiles(body.machine, body.process, body.filament, engine);
  // The CLIs leave about 2 mm between objects, with no setting for it: each goes in a little bigger instead.
  const overrides = body.overrides && typeof body.overrides === "object" ? body.overrides : {};
  // `spacing` is the gap wanted between objects, never less than the supports and brim need. The CLIs
  // leave about 2 mm of their own; the rest is padding.
  const asked = Number.isFinite(body.spacing) ? Math.max(0, Math.min(50, body.spacing)) : ARRANGE_GAP + CLI_GAP;
  const spacing = Math.max(asked, roomNeeded(overrides));
  // Closer than the CLI's own spacing: each object goes in smaller. A point moves at most gap/2 on each axis,
  // so two corners facing on a diagonal close by up to gap·√2: shrink by that much less, never into each other.
  const gap = spacing >= CLI_GAP ? spacing - CLI_GAP : (spacing - CLI_GAP) / Math.SQRT2;
  const work = path.join(WORK_DIR, `arrange-${crypto.randomUUID()}`);
  fs.mkdirSync(work, { recursive: true });
  try {
    const meshes = new Map();
    const plateObjects = objects.map((o, i) => {
      if (!Array.isArray(o.matrix) || o.matrix.length !== 16 || !o.matrix.every(Number.isFinite)) {
        throw Object.assign(new Error(`Object ${i + 1} has no usable matrix`), { status: 400 });
      }
      const input = dataPath(o.file);
      if (!fs.existsSync(input)) throw Object.assign(new Error(`Model ${i + 1} not found`), { status: 404 });
      // The file as it is, not refined for painting: arranging only needs its shape.
      if (!meshes.has(input)) meshes.set(input, readMesh(input));
      return { mesh: meshes.get(input), name: `o${i}`, transform: padded(meshes.get(input), o.matrix, gap), filament: 1 };
    });
    const input = path.join(work, "arrange-input.3mf");
    fs.writeFileSync(input, writePlate3mf(plateObjects));

    const args = [
      "--debug", "2",
      "--arrange", "1",
      "--orient", "0",
      // Rotation is on unless told otherwise, and only the "=" form can turn it off.
      `--allow-rotations=${rotate ? 1 : 0}`,
      "--load-settings", `${materializePreset(body.machine, {}, engine)};${materializePreset(fit.process, overrides, engine)}`,
      "--load-filaments", materializePreset(fit.filament, {}, engine),
      ...bedArgs(engine, body.bedType ?? ESTIMATE_DEFAULTS.bedType),
      "--outputdir", work,
      "--export-3mf", "arranged.3mf",
      input,
    ];
    const run = await runCli(args, { cwd: work, timeoutMs: 2 * 60_000, engine });
    const out = path.join(work, "arranged.3mf");
    if (run.code !== 0 || !fs.existsSync(out)) {
      throw Object.assign(new Error(`Slicer exited with ${run.code ?? run.signal}`), { status: 422, detail: lastLines(run.output) });
    }

    const arranged = new Map(readArranged(fs.readFileSync(out)).map((item) => [item.name, item]));
    const placements = [];
    const left = [];
    objects.forEach((o, i) => {
      const item = arranged.get(`o${i}`);
      if (!item) throw Object.assign(new Error("The arranger lost an object"), { status: 422 });
      if (item.plate > 1) return left.push(i);
      // Where its vertices were sent, to compare with where they came back.
      const mesh = plateObjects[i].mesh;
      const before = new Float64Array(mesh.vertices.length);
      // The bigger one, as it was sent: its move is the real object's too (the same middle, the same turn).
      const m = plateObjects[i].transform;
      for (let k = 0; k < before.length; k += 3) {
        const [x, y, z] = [mesh.vertices[k], mesh.vertices[k + 1], mesh.vertices[k + 2]];
        before[k] = m[0] * x + m[4] * y + m[8] * z + m[12];
        before[k + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        before[k + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      const move = movement(before, item.vertices);
      if (move.residual > 0.5) throw Object.assign(new Error("Could not tell where the arranger put an object"), { status: 422 });
      // No turning allowed means none: drop the fit's noise.
      if (!rotate) move.angle = 0;
      placements.push({ index: i, matrix: moved(o.matrix, move) });
    });
    return { placements, left, spacing, arrangeMs: run.ms };
  } finally {
    if (!process.env.KEEP_WORK) fs.rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Turn objects the way the printer's slicer thinks they print best (its Auto orient), one by one. Nothing is
 * sliced or arranged: the CLI loads the objects where they are, orients each, and exports a 3MF, which is read
 * back for each one's new matrix. The caller keeps only the turn; where an object stands is its own business.
 *
 * Takes { machine, engine?, process?, filament?, bedType?, objects: [{ file, matrix }] } (matrix: raw mesh ->
 * plate, column-major). Answers { placements: [{ index, matrix }] }, by position in `objects`.
 */
async function orientPlate(body) {
  const objects = Array.isArray(body.objects) ? body.objects : [];
  if (objects.length === 0) throw Object.assign(new Error("Nothing to orient"), { status: 400 });
  if (objects.length > 200) throw Object.assign(new Error("Too many objects to orient"), { status: 400 });
  if (!body.machine) throw Object.assign(new Error("machine is required"), { status: 400 });
  const engine = engineOf(body);
  const fit = arrangeProfiles(body.machine, body.process, body.filament, engine);
  const work = path.join(WORK_DIR, `orient-${crypto.randomUUID()}`);
  fs.mkdirSync(work, { recursive: true });
  try {
    const meshes = new Map();
    const plateObjects = objects.map((o, i) => {
      if (!Array.isArray(o.matrix) || o.matrix.length !== 16 || !o.matrix.every(Number.isFinite)) {
        throw Object.assign(new Error(`Object ${i + 1} has no usable matrix`), { status: 400 });
      }
      const input = dataPath(o.file);
      if (!fs.existsSync(input)) throw Object.assign(new Error(`Model ${i + 1} not found`), { status: 404 });
      if (!meshes.has(input)) meshes.set(input, readMesh(input));
      return { mesh: meshes.get(input), name: `o${i}`, transform: o.matrix, filament: 1 };
    });
    const input = path.join(work, "orient-input.3mf");
    fs.writeFileSync(input, writePlate3mf(plateObjects));
    const args = [
      "--debug", "2",
      "--orient", "1",
      "--arrange", "0",
      "--load-settings", `${materializePreset(body.machine, {}, engine)};${materializePreset(fit.process, {}, engine)}`,
      "--load-filaments", materializePreset(fit.filament, {}, engine),
      ...bedArgs(engine, body.bedType ?? ESTIMATE_DEFAULTS.bedType),
      "--outputdir", work,
      "--export-3mf", "oriented.3mf",
      input,
    ];
    const run = await runCli(args, { cwd: work, timeoutMs: 2 * 60_000, engine });
    const out = path.join(work, "oriented.3mf");
    if (run.code !== 0 || !fs.existsSync(out)) {
      throw Object.assign(new Error(`Slicer exited with ${run.code ?? run.signal}`), { status: 422, detail: lastLines(run.output) });
    }
    const oriented = new Map(readArranged(fs.readFileSync(out)).map((item) => [item.name, item]));
    const placements = objects.map((o, i) => {
      const item = oriented.get(`o${i}`);
      if (!item) throw Object.assign(new Error("The slicer lost an object while orienting"), { status: 422 });
      // Straight from the raw mesh to where it came back: the slicer re-centres meshes, so the file's own transform will not do.
      const { matrix, residual } = fitMatrix(plateObjects[i].mesh.vertices, item.vertices);
      if (residual > 0.5) throw Object.assign(new Error("Could not tell how the slicer turned an object"), { status: 422 });
      return { index: i, matrix };
    });
    return { placements, orientMs: run.ms };
  } finally {
    if (!process.env.KEEP_WORK) fs.rmSync(work, { recursive: true, force: true });
  }
}

let versionCache;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://slicer");
  try {
    if (req.method === "GET" && url.pathname === "/health") {
      versionCache ??= { bambu: await cliVersion("bambu"), orca: await cliVersion("orca") };
      return send(res, 200, { ok: Boolean(versionCache.bambu && versionCache.orca), version: versionCache.bambu, versions: versionCache, queued: line.length });
    }
    if (req.method === "GET" && url.pathname === "/presets") {
      if (url.searchParams.has("reload")) reloadPresets();
      // With a machine: what goes with that one printer. Without: the old list for the H2C and P2S.
      const machine = url.searchParams.get("machine");
      if (machine) return send(res, 200, presetsFor(machine, engineOf({ engine: url.searchParams.get("engine") ?? undefined })));
      return send(res, 200, listPresets());
    }
    if (req.method === "GET" && url.pathname === "/preset") {
      const name = url.searchParams.get("name");
      if (!name) return send(res, 400, { error: "name is required" });
      const engine = engineOf({ engine: url.searchParams.get("engine") ?? undefined });
      let values;
      try {
        values = resolvePreset(name, engine, url.searchParams.get("vendor") || undefined);
      } catch (error) {
        return send(res, 404, { error: error.message });
      }
      return send(res, 200, { base: name, values });
    }
    if (req.method === "GET" && url.pathname === "/catalogue") {
      return send(res, 200, listCatalogue());
    }
    if (req.method === "POST" && url.pathname === "/estimate") {
      const body = await readBody(req);
      const result = await enqueue(() => estimate(body), { kind: "estimate" });
      return send(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/mesh") {
      const body = await readBody(req);
      const stl = canonicalStl(body.file);
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": stl.length });
      return res.end(stl);
    }
    if (req.method === "POST" && url.pathname === "/slice") {
      const body = await readBody(req);
      const job = track(typeof body.job === "string" && body.job ? body.job.slice(0, 120) : null);
      try {
        const result = await enqueue(
          () => {
            job.state = "slicing";
            job.startedAt = Date.now();
            return slicePlate(body, job);
          },
          { job },
        );
        settle(job, "done");
        return send(res, 200, result);
      } catch (error) {
        settle(job, "failed", error.message);
        throw error;
      }
    }
    if (req.method === "POST" && url.pathname === "/arrange") {
      const body = await readBody(req);
      // Not in the slicing queue: it takes a second, and nobody should wait behind a slice for it.
      // Arranges go one at a time among themselves.
      const result = await arrangeQueue(() => arrangePlate(body));
      return send(res, 200, result);
    }
    if (req.method === "POST" && url.pathname === "/orient") {
      const body = await readBody(req);
      // Like arranging: quick, kept out of the slicing queue, one at a time with the arranges.
      const result = await arrangeQueue(() => orientPlate(body));
      return send(res, 200, result);
    }
    if (req.method === "GET" && url.pathname === "/progress") {
      return send(res, 200, progressOf(url.searchParams.get("job") ?? ""));
    }
    return send(res, 404, { error: "Not found" });
  } catch (error) {
    const status = error.status ?? 500;
    console.error(`[slicer] ${req.method} ${url.pathname}:`, error.message, error.detail ?? "");
    return send(res, status, { error: error.message, detail: error.detail });
  }
});

/**
 * The web app runs as an unprivileged user (uid 1001) and writes uploads to
 * this shared volume; whichever container creates the volume first decides
 * who owns it. This one runs as root, so it settles that at start-up.
 */
function prepareDataDir() {
  const appUid = Number(process.env.APP_UID ?? 1001);
  for (const dir of [DATA_DIR, path.join(DATA_DIR, "plates"), MODELS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
    if (process.getuid?.() === 0) fs.chownSync(dir, appUid, appUid);
  }
  fs.mkdirSync(WORK_DIR, { recursive: true });
}

server.listen(PORT, () => {
  prepareDataDir();
  console.log(`[slicer] listening on :${PORT}, data in ${DATA_DIR}, models in ${MODELS_DIR}`);
});
