import { and, count, eq, isNull, ne } from "drizzle-orm";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";

import {
  CameraError,
  mjpegResponse,
  openCamera,
  type CameraTarget,
} from "@server/bambu/camera";
import { cameraKindOf, rtspUrlOf } from "@server/bambu/camera-frames";
import { maskUrl } from "@server/security/mask";
import { markStoppedPlate } from "@server/bambu/controls";
import {
  getBambuLink,
  getLink,
  syncPrinterLinks,
  type OtherLink,
} from "@server/bambu/monitor";
import { emergencyStop as bambuEmergencyStop, sendCommand } from "@server/bambu/send";
import { recheckPrinter } from "@server/bambu/tracker";
import { ToolheadBody, goHome, moveToolhead } from "@server/bambu/toolhead";
import { db } from "@server/db";
import { plates, printers, type Printer } from "@server/db/schema";
import { announce } from "@server/events";
import { clearOptions, optionsCache } from "@server/options-cache";
import { profileRoutes } from "@server/routes/profiles";
import { profilesOf, trayViewsFor } from "@server/profiles";
import { mergedValues } from "@server/profile-resolve";
import { linkConfigured, linkKindOf } from "@server/links/config";
import { tempHistoryOf } from "@server/links/temp-history";
import { withCode } from "@server/ids";
import { HttpError, adminOnly, body, notFound, slicerOnly, viewer } from "@server/http";
import { normaliseCode } from "@server/ids";
import { bedOf, listPrinters } from "@server/plates";
import { lastOutsideRuns, printerJobs } from "@server/printer-jobs";
import { bedWithReach } from "@server/reach";
import {
  SlicerError,
  catalogue,
  presetsFor,
  type CatalogueEntry,
} from "@server/slicer";
import type {
  CatalogueModel,
  NewPrinterInput,
  PrintOptions,
  PrinterInput,
  OutsideRunView,
  PrinterJobView,
  PrinterLinkKind,
  PrinterPatch,
  PrinterView,
} from "@shared/api";
import { resyncFilamentChoices } from "@server/filament-choices";
import { reportsFilamentOf, senseAgain } from "@server/filament-sense";
import { cleanNozzles, misfits, reportsNozzleOf, sameSize, sizesOf } from "@shared/nozzle-sizes";
import { BED_TYPES, DEFAULT_BED_TYPE, bedTypeOf, settingsFromPreset } from "@shared/print-settings";
import {
  isAccent,
  tidyAccent,
  lookOf,
  nextAccent,
  type Accent,
  type PrinterLook,
} from "@shared/printer-look";
import {
  PRINTER_NAME_MAX,
  tidyPrinterName,
  uniquePrinterName,
} from "@shared/printer-name";
import {
  EXTRUDE_MM,
  PRINTER_ACTIONS,
  PRINTING_STATES,
  controlProblem,
  toolheadProblem,
  type PrinterControlInput,
  type ToolheadInput,
} from "@shared/printer-controls";

const kindOf = (p: Printer): PrinterLinkKind => linkKindOf(p);
const isConfigured = (p: Printer) => linkConfigured(p);

/** The access code and the key are write-only: screens learn whether one is saved, never what it is. */
function toView(p: Printer, job: PrinterJobView | null, lastOutside: OutsideRunView | null = null): PrinterView {
  const configured = isConfigured(p);
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    model: p.model,
    brand: p.brand,
    engine: p.engine === "orca" ? "orca" : "bambu",
    link: kindOf(p),
    nozzle: p.nozzle,
    nozzles: sizesOf(p),
    reportsNozzle: reportsNozzleOf(p),
    machinePreset: p.machinePreset,
    accent: accentOf(p),
    look: p.look ?? lookOf(p.brand, p.model),
    bed: bedOf(p),
    bedType: bedTypeOf(p.bedType),
    host: p.host ?? "",
    serial: p.serial ?? "",
    hasAccessCode: Boolean(p.accessCode),
    hasApiKey: Boolean(p.apiKey),
    port: p.port,
    // The address may carry a login: screens get it with that hidden.
    cameraUrl: maskUrl(p.cameraUrl),
    maintenance: {
      on: p.maintenance,
      note: p.maintenanceNote,
      since: p.maintenanceSince?.toISOString() ?? null,
    },
    configured,
    canSend: configured && !p.maintenance,
    live: getLink(p.id)?.state ?? null,
    job,
    lastOutside,
  };
}

const accentOf = (p: Printer): Accent =>
  isAccent(p.accent) ? p.accent : "orange";

/** One printer as the page shows it, with its job. */
const viewOf = async (p: Printer) => {
  const [jobs, outside] = await Promise.all([printerJobs([p.id]), lastOutsideRuns([p.id])]);
  return toView(p, jobs.get(p.id) ?? null, outside.get(p.id) ?? null);
};

const Details = z.object({
  /** Only for a printer that cannot report its nozzle. */
  nozzles: z.array(z.string().regex(/^\d(\.\d{1,2})?$/, "A nozzle size like 0.4.")).max(8).optional(),
  host: z
    .string()
    .trim()
    .max(253)
    .regex(/^$|^[a-zA-Z0-9.-]+$/, "An address like 192.168.1.40."),
  /** Bambu only. */
  serial: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^$|^[A-Z0-9]{8,20}$/,
      "8 to 20 letters and digits, from the printer's settings.",
    )
    .optional(),
  /** Bambu only. Empty means "keep the one saved". */
  accessCode: z
    .string()
    .trim()
    .regex(
      /^$|^[A-Za-z0-9]{6,12}$/,
      "The 8 characters under Settings, Network on the printer.",
    )
    .optional(),
  /** PrusaLink and Moonraker. Empty means "keep the one saved". */
  apiKey: z.string().trim().max(200).optional(),
  port: z
    .number()
    .int()
    .min(1, "A port from 1 to 65535.")
    .max(65535, "A port from 1 to 65535.")
    .nullish(),
  cameraUrl: z
    .string()
    .trim()
    .max(500)
    .regex(
      /^$|^(https?|rtsps?):\/\/\S+$/i,
      "An address starting with http://, https://, rtsp:// or rtsps://.",
    )
    .optional(),
  /** Bambu only. */
  bedType: z.enum(BED_TYPES).optional(),
}) satisfies z.ZodType<PrinterInput, unknown>;

/** A marker colour by name, or any colour as "#rrggbb" (or "#rgb"). */
const AccentInput = z.string().transform((v, ctx) => {
  const accent = tidyAccent(v);
  if (!accent) {
    ctx.addIssue({ code: "custom", message: "Pick a colour, or type one as a hex code like #ff7a00." });
    return z.NEVER;
  }
  return accent;
});

const NewPrinter = z.object({
  machine: z.string().min(1, "Pick a printer."),
  engine: z.enum(["bambu", "orca"]),
  name: z.string().trim().max(PRINTER_NAME_MAX).optional(),
  accent: AccentInput.optional(),
  look: z
    .object({
      base: z.enum([
        "voron2",
        "voron0",
        "ender",
        "prusa",
        "snapmaker",
        "bambu-h2",
        "bambu-p2",
      ]),
      extruders: z.union([z.literal(1), z.literal(2)]),
      ams: z.boolean(),
      spools: z.union([z.literal(0), z.literal(1), z.literal(4)]),
    })
    .optional(),
  bed: z
    .object({
      width: z.number().min(50).max(1000),
      depth: z.number().min(50).max(1000),
      height: z.number().min(50).max(1000),
    })
    .optional(),
}) satisfies z.ZodType<NewPrinterInput, unknown>;

/**
 * The nozzle sizes a printer that cannot say its own has: only what its model has a profile for, at least one.
 * Its own size no longer among them: it becomes the smallest one that is.
 */
async function nozzleSizesSet(printer: Printer, wanted: string[]): Promise<Partial<typeof printers.$inferInsert>> {
  const entry = (await catalogue().catch(() => [])).find((e) => e.engine === printer.engine && e.model === printer.model);
  let sizes: string[];
  try {
    sizes = cleanNozzles(wanted, entry?.nozzles.map((n) => n.nozzle) ?? sizesOf(printer));
  } catch (error) {
    throw new HttpError(400, (error as Error).message, { nozzles: (error as Error).message });
  }
  const set: Partial<typeof printers.$inferInsert> = { nozzles: sizes };
  if (!sizes.some((s) => sameSize(s, printer.nozzle))) Object.assign(set, await nozzleProfile(printer, sizes[0]!));
  return set;
}

const Patch = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Give it a name.")
    .max(PRINTER_NAME_MAX)
    .optional(),
  accent: AccentInput.optional(),
  maintenance: z
    .object({ on: z.boolean(), note: z.string().trim().max(300).optional() })
    .optional(),
  nozzle: z
    .string()
    .trim()
    .regex(/^\d(\.\d{1,2})?$/, "A nozzle size like 0.4.")
    .optional(),
  /** Only for a printer that cannot report its nozzle. */
  nozzles: z.array(z.string().regex(/^\d(\.\d{1,2})?$/, "A nozzle size like 0.4.")).max(8).optional(),
}) satisfies z.ZodType<PrinterPatch, unknown>;

/** How the app reaches a model by default. */
function defaultLink(entry: CatalogueEntry): PrinterLinkKind {
  const brand = entry.brand.toLowerCase();
  if (brand.includes("bambu")) return "bambu";
  if (
    brand.includes("prusa") ||
    entry.nozzles.some((n) => n.hostType === "prusalink")
  )
    return "prusalink";
  if (/voron|creality|custom/.test(brand) || /\bu1\b/i.test(entry.model))
    return "moonraker";
  return "none";
}

const toCatalogueModel = (e: CatalogueEntry): CatalogueModel => ({
  ...e,
  look: lookOf(e.brand, e.model),
  link: defaultLink(e),
});

/** The names of the printers in use, apart from one that is being renamed. */
async function namesInUse(except?: string): Promise<string[]> {
  const rows = await db
    .select({ name: printers.name })
    .from(printers)
    .where(
      except
        ? and(isNull(printers.archivedAt), ne(printers.id, except))
        : isNull(printers.archivedAt),
    );
  return rows.map((r) => r.name);
}

/**
 * Switching a printer to another nozzle size: the catalogue's machine preset
 * for that model and size, with its default process and bed. Not while one
 * of its plates is being sliced (it would finish for the old size).
 */
async function nozzleProfile(printer: Printer, size: string): Promise<Partial<typeof printers.$inferInsert>> {
  const list = await catalogue().catch((error) => {
    throw new HttpError(502, error instanceof SlicerError ? error.message : "Could not load the printer list.");
  });
  const entry = list.find((e) => e.engine === printer.engine && e.model === printer.model);
  const found = entry?.nozzles.find((n) => Number(n.nozzle) === Number(size));
  if (!entry || !found) throw new HttpError(409, `There is no profile for a ${Number(size)} mm nozzle on the ${printer.name}.`);
  const [{ slicing }] = await db
    .select({ slicing: count() })
    .from(plates)
    .where(and(eq(plates.printerId, printer.id), eq(plates.status, "slicing")));
  if (slicing > 0) throw new HttpError(409, `${slicing === 1 ? "A plate is" : "Plates are"} being sliced for the ${printer.name}. Wait for ${slicing === 1 ? "it" : "them"} to finish, then switch the nozzle.`);
  return {
    nozzle: found.nozzle,
    machinePreset: found.machine,
    defaultProcess: found.defaultProcess,
    // A Custom printer's bed is whatever was typed in; the catalogue's own beds are exact.
    ...(entry.brand === "Custom" ? {} : { bed: { ...found.bed, name: entry.model } }),
  };
}

const ToolheadActionBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pick") }),
  z.object({ kind: z.literal("park") }),
  z.object({
    kind: z.literal("temp"),
    celsius: z.number().int().min(0).max(350),
  }),
  z.object({ kind: z.literal("load") }),
  z.object({ kind: z.literal("unload") }),
]);

const Control = z.object({
  action: z.enum(PRINTER_ACTIONS),
}) satisfies z.ZodType<PrinterControlInput, unknown>;


const LIVEVIEW_OFF =
  "Its camera is off for the network. On the printer's screen, open Settings, then Network, and turn on LAN Only Liveview.";

/** How to reach a printer's camera, or why it can't be. */
export function cameraOf(p: Printer): CameraTarget {
  if (!p.host || !p.accessCode)
    throw new HttpError(
      409,
      "Add the printer's address and access code first.",
    );
  const link = getBambuLink(p.id);
  if (link?.state.connection === "offline")
    throw new HttpError(
      502,
      "The printer is not answering, so its camera can't be reached.",
    );
  if (link?.state.connection === "error")
    throw new HttpError(
      502,
      link.state.error ?? "Can't connect to the printer.",
    );
  const kind = cameraKindOf(p.model);
  if (kind === "chamber")
    return { id: p.id, kind, host: p.host, accessCode: p.accessCode };
  const url = rtspUrlOf(link?.liveviewUrl, p.host, p.accessCode);
  if (!url) throw new HttpError(409, LIVEVIEW_OFF);
  return { id: p.id, kind, host: p.host, accessCode: p.accessCode, url };
}

/** A toolhead move on a Klipper or Prusa printer, or a 409 when its link cannot do it. */
async function moveOther(link: OtherLink, input: ToolheadInput, name: string) {
  const cannot = (what: string) =>
    new HttpError(409, `${name} cannot ${what} from here.`);
  switch (input.kind) {
    case "jog":
      if (!link.jog) throw cannot("be moved");
      return link.jog(input.axis, input.step * input.dir);
    case "extrude":
      if (!link.extrude) throw cannot("extrude or retract");
      return link.extrude(input.dir * EXTRUDE_MM);
    default:
      if (!link.setTemp) throw cannot("have its temperatures set");
      return link.setTemp(input.kind, input.temp);
  }
}

const NO_CAMERA = (p: Printer) =>
  `${p.name} has no camera set up. Add its stream address under LAN details.`;

/** The live link of a Klipper or Prusa printer, if it has one. */
function getOtherLink(id: string): OtherLink | null {
  const link = getLink(id);
  return link && link.kind !== "bambu" ? link : null;
}

/** Where a Klipper or Prusa printer's camera is: the address saved on the printer wins, else whatever the link knows. */
async function otherCameraOf(
  p: Printer,
  link: OtherLink | null,
): Promise<{ kind: "mjpeg" | "rtsp" | "snapshot"; url: string }> {
  if (p.cameraUrl) {
    if (/\.jpe?g(\?.*)?$/i.test(p.cameraUrl))
      return { kind: "snapshot", url: p.cameraUrl };
    return {
      kind: /^https?:\/\//i.test(p.cameraUrl) ? "mjpeg" : "rtsp",
      url: p.cameraUrl,
    };
  }
  const found = link ? await link.camera().catch(() => null) : null;
  if (!found) throw new HttpError(409, NO_CAMERA(p));
  return found;
}

/** The printer's own MJPEG stream passed straight on, or, with ?check, one look to see that it answers. */
async function proxyMjpeg(
  p: Printer,
  url: string,
  check: boolean,
  signal: AbortSignal,
): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      signal: check
        ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
        : signal,
    });
  } catch {
    throw new HttpError(
      502,
      `${p.name}'s camera did not answer. Check it is switched on and the address under LAN details is right.`,
    );
  }
  if (!upstream.ok || !upstream.body) {
    void upstream.body?.cancel();
    throw new HttpError(
      502,
      `${p.name}'s camera refused the request (${upstream.status}).`,
    );
  }
  if (check) {
    void upstream.body.cancel();
    return Response.json({ ok: true });
  }
  return new Response(upstream.body, {
    headers: {
      "content-type":
        upstream.headers.get("content-type") ?? "multipart/x-mixed-replace",
      "cache-control": "no-store",
    },
  });
}

const SNAPSHOT_EVERY_MS = 500;
const WAKE_EVERY_MS = 30_000;

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** One JPEG from a snapshot camera, or null when it did not answer with one. */
async function fetchSnapshot(
  url: string,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  try {
    const res = await fetch(
      `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`,
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: { "cache-control": "no-cache" },
      },
    );
    if (
      !res.ok ||
      !/image\/jpeg/i.test(res.headers.get("content-type") ?? "")
    ) {
      void res.body?.cancel();
      return null;
    }
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/** A snapshot camera as an MJPEG stream: a fresh picture about every half second until the page goes away. With ?check, one look. */
async function streamSnapshots(
  p: Printer,
  url: string,
  check: boolean,
  signal: AbortSignal,
  wake?: () => Promise<void>,
): Promise<Response> {
  // A sleeping camera (the U1's) is woken first and kept awake while watched.
  let wokeAt = 0;
  const keepAwake = async () => {
    if (!wake || Date.now() - wokeAt < WAKE_EVERY_MS) return;
    wokeAt = Date.now();
    await wake().catch(() => {});
  };
  await keepAwake();
  const first = await fetchSnapshot(url, signal);
  if (!first)
    throw new HttpError(
      502,
      `${p.name}'s camera did not answer. Check it is switched on and on the network.`,
    );
  if (check) return Response.json({ ok: true });
  const boundary = "ppframe";
  const encoder = new TextEncoder();
  const frame = (jpeg: Uint8Array) => {
    const head = encoder.encode(
      `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
    );
    const out = new Uint8Array(head.length + jpeg.length + 2);
    out.set(head, 0);
    out.set(jpeg, head.length);
    out.set(encoder.encode("\r\n"), head.length + jpeg.length);
    return out;
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let next: Uint8Array | null = first;
      let last: Uint8Array | null = null;
      let misses = 0;
      while (!signal.aborted) {
        const began = Date.now();
        if (next) {
          misses = 0;
          // The same picture again is not sent twice.
          if (!last || !sameBytes(last, next)) {
            try {
              controller.enqueue(frame(next));
            } catch {
              return;
            }
            last = next;
          }
        } else if (++misses >= 6) break;
        await keepAwake();
        const wait = Math.max(0, SNAPSHOT_EVERY_MS - (Date.now() - began));
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, wait);
          signal.addEventListener("abort", () => (clearTimeout(t), resolve()), {
            once: true,
          });
        });
        if (signal.aborted) break;
        next = await fetchSnapshot(url, signal);
      }
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": `multipart/x-mixed-replace; boundary=${boundary}`,
      "cache-control": "no-store",
    },
  });
}

/**
 * For a printer with several nozzle sizes: each size, with the printer's own profiles whose slicer base does not
 * fit that size's machine preset (a 0.4 mm profile for a 0.6 mm nozzle). The slicer's own compatibility decides.
 * A size the slicer cannot be asked about lists no misfits: the builder never blocks on what is not known.
 */
async function sizesFor(
  p: Printer,
  engine: "bambu" | "orca",
  processes: Array<{ name: string; base: string }>,
  filaments: Array<{ name: string; base: string }>,
): Promise<PrintOptions[number]["nozzleSizes"]> {
  const entry = (await catalogue().catch(() => [])).find((e) => e.engine === engine && e.model === p.model);
  // One that reports its nozzles may be made for any size the slicer has; the builder offers those really loaded.
  const sizes = reportsNozzleOf(p) ? [...new Set([p.nozzle, ...(entry?.nozzles.map((n) => n.nozzle) ?? [])])].sort((a, b) => Number(a) - Number(b)) : sizesOf(p);
  if (sizes.length < 2) return [];
  return Promise.all(
    sizes.map(async (size) => {
      const found = entry?.nozzles.find((n) => sameSize(n.nozzle, size));
      if (sameSize(size, p.nozzle) || !found) return { nozzle: size, badProcesses: [], badFilaments: [] };
      const fit = await presetsFor(found.machine, engine).catch(() => null);
      if (!fit) return { nozzle: size, badProcesses: [], badFilaments: [] };
      return {
        nozzle: size,
        badProcesses: misfits(processes, fit.processes.map((x) => x.name)),
        badFilaments: misfits(filaments, fit.filaments.map((x) => x.name)),
      };
    }),
  );
}

/** What each printer can print with, from the slicer's profiles for its machine. Asked for once; cleared when printers change. */
async function loadOptions(): Promise<PrintOptions> {
  const rows = await listPrinters();
  return Promise.all(
    rows.map(async (p) => {
      const engine = p.engine === "orca" ? "orca" : "bambu";
      const [presets, ownProcesses, ownFilaments] = await Promise.all([
        presetsFor(p.machinePreset, engine),
        profilesOf(p.processGroup, "process"),
        profilesOf(p.filamentGroup, "filament"),
      ]);
      // Only the profiles added on the printer's page: none added, none offered (the builder says where to add them).
      const stockProcess = (base: string) => presets.processes.find((x) => x.name === base);
      // Hidden profiles stay on the printer page but are never offered here. Plates saved with one still slice with it (sliceChoiceFor looks them up by name).
      const shownProcesses = ownProcesses.filter((x) => !x.hidden);
      const shownFilaments = ownFilaments.filter((x) => !x.hidden);
      const processes = shownProcesses.map((x) => ({ name: x.name, settings: settingsFromPreset(mergedValues(stockProcess(x.base)?.values ?? {}, x.overrides)) }));
      // The other sizes it is set up for (a printer that cannot report its nozzle): what does not fit each.
      const nozzleSizes = await sizesFor(p, engine, ownProcesses, ownFilaments);
      return {
        id: p.id,
        code: p.code,
        name: p.name,
        nozzle: p.nozzle,
        nozzleSizes,
        reportsNozzle: reportsNozzleOf(p),
        engine,
        accent: accentOf(p),
        look: p.look ?? lookOf(p.brand, p.model),
        maintenance: p.maintenance,
        canSend: isConfigured(p) && !p.maintenance,
        bed: await bedWithReach(p, bedOf(p)),
        bedType: bedTypeOf(p.bedType),
        defaultProcess: shownProcesses.length ? (shownProcesses.find((x) => x.isDefault) ?? shownProcesses[0]!).name : "",
        processes: processes.map((x) => x.name),
        processSettings: Object.fromEntries(processes.map((x) => [x.name, x.settings])),
        filaments: shownFilaments.map((x) => ({
          name: x.name,
          type: x.filamentType ?? "",
          mine: true,
          colours: x.colours.map((c) => c.colourId),
        })),
        reportsFilament: reportsFilamentOf(p),
        trays: [],
      };
    }),
  );
}

/** The cached options with what the printers hold right now, which changes without any setting changing. */
async function withTrays(cached: PrintOptions): Promise<PrintOptions> {
  const rows = await db.select().from(printers);
  return Promise.all(
    cached.map(async (entry) => {
      const printer = rows.find((r) => r.id === entry.id);
      if (!printer || !entry.reportsFilament) return entry;
      // Empty AMS slots too: the builder shows them, empty, in their places.
      const trays = await trayViewsFor(printer, undefined, { empty: true });
      return {
        ...entry,
        trays: trays.map((t) => ({ tray: t.tray, label: t.label, type: t.type, profileName: t.match?.profileName ?? null, colourId: t.match?.colourId ?? null, colourHex: t.colourHex, colourStops: t.colourStops, extruder: t.extruder })),
      };
    }),
  );
}

/**
 * A printer's camera, live, as MJPEG for an <img>, or with ?check just
 * { ok: true } once it answers. Shared by the printer page (admins) and a
 * plate's page while that plate is printing (see plates' /:code/camera).
 */
export async function cameraFeed(c: Context, printer: Printer): Promise<Response> {
  const signal = c.req.raw.signal;
  const check = c.req.query("check") !== undefined;
  let target: CameraTarget;
  if (printer.link === "bambu") target = cameraOf(printer);
  else {
    const other = getOtherLink(printer.id);
    const found = await otherCameraOf(printer, other);
    if (found.kind === "snapshot")
      return streamSnapshots(
        printer,
        found.url,
        check,
        signal,
        other?.wakeCamera ? () => other.wakeCamera!() : undefined,
      );
    if (found.kind === "mjpeg")
      return proxyMjpeg(printer, found.url, check, signal);
    // Any RTSP stream goes through ffmpeg like Bambu's; its login, if any, is in the address.
    target = {
      id: printer.id,
      kind: "rtsps",
      host: printer.host ?? "",
      accessCode: "",
      url: found.url,
    };
  }
  const session = await openCamera(target, signal).catch((error) => {
    throw error instanceof CameraError
      ? new HttpError(502, error.message)
      : error;
  });
  if (check) {
    session.close();
    return c.json({ ok: true });
  }
  return mjpegResponse(session, signal);
}

const PrinterOrder = z.object({ codes: z.array(z.string().min(1).max(40)).min(1).max(200) });

/**
 * Makers build and send their own plates, so they may see the printers, the slicer's options, a printer's
 * temperatures and ask it for news. Everything else here is for admins.
 */
export const makerMay = (method: string, path: string) =>
  (method === "GET" && /\/printers(\/|\/options|\/[^/]+\/temps)?$/.test(path)) || (method === "POST" && /\/printers\/[^/]+\/sync$/.test(path));
const printerGate: MiddlewareHandler = (c, next) => (makerMay(c.req.method, c.req.path) ? slicerOnly(c, next) : adminOnly(c, next));

export const printerRoutes = new Hono()
  .use(printerGate)
  .route("/:code/profiles", profileRoutes)

  .get("/", async (c) => {
    const admin = (await viewer(c)).role === "admin";
    const [rows, jobs, outside] = await Promise.all([listPrinters(), printerJobs(), admin ? lastOutsideRuns() : new Map<string, OutsideRunView>()]);
    // Prints started on the printer itself are in the admins' history, not for makers.
    return c.json(rows.map((p) => toView(p, jobs.get(p.id) ?? null, outside.get(p.id) ?? null)));
  })

  .get("/options", async (c) => {
    optionsCache.promise ??= loadOptions();
    try {
      return c.json(await withTrays(await optionsCache.promise));
    } catch (error) {
      clearOptions();
      throw new HttpError(
        502,
        error instanceof SlicerError
          ? error.message
          : "Could not load the printer profiles.",
      );
    }
  })

  /** The slicer's printer list, for the admin to pick from. */
  .get("/catalogue", async (c) => {
    try {
      return c.json((await catalogue()).map(toCatalogueModel));
    } catch (error) {
      throw new HttpError(
        502,
        error instanceof SlicerError
          ? error.message
          : "Could not load the printer list.",
      );
    }
  })

  /** Add a printer from the catalogue. */
  /** Arrange the printers: their codes in the new order. The same order for everyone. */
  .put("/order", async (c) => {
    const { codes } = await body(c, PrinterOrder);
    const rows = await db.select({ id: printers.id, code: printers.code }).from(printers).where(isNull(printers.archivedAt));
    const idOf = new Map(rows.map((r) => [r.code, r.id]));
    const ids = codes.map((code) => idOf.get(normaliseCode(code))).filter((id): id is string => Boolean(id));
    await db.transaction(async (tx) => {
      for (const [position, id] of ids.entries()) await tx.update(printers).set({ position }).where(eq(printers.id, id));
    });
    announce("printers");
    return c.json({ ok: true });
  })

  .post("/", async (c) => {
    const input = await body(c, NewPrinter);
    const list = await catalogue().catch((error) => {
      throw new HttpError(
        502,
        error instanceof SlicerError
          ? error.message
          : "Could not load the printer list.",
      );
    });
    const entry = list.find(
      (e) =>
        e.engine === input.engine &&
        e.nozzles.some((n) => n.machine === input.machine),
    );
    const nozzle = entry?.nozzles.find((n) => n.machine === input.machine);
    if (!entry || !nozzle)
      throw new HttpError(400, "That printer is not in the list.");
    const custom = entry.brand === "Custom";
    const name = uniquePrinterName(
      tidyPrinterName(input.name ?? "") || entry.model,
      await namesInUse(),
    );
    const accent =
      input.accent ?? nextAccent((await listPrinters()).map((p) => p.accent));
    const bed =
      custom && input.bed
        ? {
            ...nozzle.bed,
            name: entry.model,
            ...input.bed,
            excludeAreas: [],
            keepClearAreas: [],
          }
        : { ...nozzle.bed, name: entry.model };
    const [row] = await withCode("printer", (code) =>
      db
        .insert(printers)
        .values({
          code,
          name,
          model: entry.model,
          brand: entry.brand,
          vendor: entry.vendor,
          engine: entry.engine,
          link: defaultLink(entry),
          machinePreset: nozzle.machine,
          defaultProcess: nozzle.defaultProcess,
          nozzle: nozzle.nozzle,
          nozzles: [nozzle.nozzle],
          accent,
          look: custom
            ? ((input.look as PrinterLook | undefined) ?? null)
            : null,
          bed,
          bedType: DEFAULT_BED_TYPE,
        })
        .returning(),
    );
    clearOptions();
    announce("printers");
    return c.json(await viewOf(row!), 201);
  })

  /** Rename, recolour, or put a printer into or out of maintenance. */
  .patch("/:code", async (c) => {
    const input = await body(c, Patch);
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    const set: Partial<typeof printers.$inferInsert> = {};
    if (input.name !== undefined)
      set.name = uniquePrinterName(
        tidyPrinterName(input.name),
        await namesInUse(printer.id),
      );
    if (input.accent) set.accent = input.accent;
    if (input.nozzle !== undefined && Number(input.nozzle) !== Number(printer.nozzle)) {
      Object.assign(set, await nozzleProfile(printer, input.nozzle));
      // A printer that says its nozzle is just set to it; one that cannot keeps its other sizes, with this one among them.
      set.nozzles = reportsNozzleOf(printer) ? [String(set.nozzle)] : sizesOf({ nozzle: String(set.nozzle), nozzles: printer.nozzles });
    }
    if (input.nozzles !== undefined) {
      if (reportsNozzleOf(printer)) throw new HttpError(409, `The ${printer.name} says which nozzle it has: its sizes are not set here.`);
      Object.assign(set, await nozzleSizesSet(printer, input.nozzles));
    }
    if (input.maintenance?.on) {
      set.maintenance = true;
      set.maintenanceNote = input.maintenance.note || null;
      if (!printer.maintenance) set.maintenanceSince = new Date();
    } else if (input.maintenance) {
      set.maintenance = false;
      set.maintenanceNote = null;
      set.maintenanceSince = null;
    }
    const [row] = Object.keys(set).length
      ? await db
          .update(printers)
          .set(set)
          .where(eq(printers.id, printer.id))
          .returning()
      : [printer];
    clearOptions();
    announce("printers", "plates");
    return c.json(await viewOf(row!));
  })

  /** Take a printer away: archived when plates point at it, so they keep their history, deleted otherwise. */
  .delete("/:code", async (c) => {
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    const [{ used }] = await db
      .select({ used: count() })
      .from(plates)
      .where(eq(plates.printerId, printer.id));
    if (used > 0)
      await db
        .update(printers)
        .set({ archivedAt: new Date() })
        .where(eq(printers.id, printer.id));
    else await db.delete(printers).where(eq(printers.id, printer.id));
    clearOptions();
    // Its filament profiles no longer count towards what new prints can be made in.
    await resyncFilamentChoices();
    await syncPrinterLinks();
    announce("printers", "plates");
    return c.json(used > 0 ? { archived: true } : { deleted: true });
  })

  .put("/:code", async (c) => {
    const input = await body(c, Details);
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    const link = kindOf(printer);
    const set: Partial<typeof printers.$inferInsert> = {
      host: input.host || null,
      port: input.port ?? null,
      // Set up again: look again at whether it says what is loaded.
      reportsFilament: null,
      // The page shows the address with its login hidden; sending that back means "keep the saved one".
      cameraUrl: !input.cameraUrl ? null : printer.cameraUrl && input.cameraUrl === maskUrl(printer.cameraUrl) ? printer.cameraUrl : input.cameraUrl,
    };
    if (link === "bambu") {
      if (input.serial !== undefined) set.serial = input.serial || null;
      if (input.accessCode) set.accessCode = input.accessCode;
      if (input.bedType) set.bedType = input.bedType;
    } else if (link !== "none" && input.apiKey) set.apiKey = input.apiKey;
    // The sizes to offer: only where the printer cannot say its own, and only what the model has a profile for.
    if (input.nozzles !== undefined && !reportsNozzleOf(printer)) Object.assign(set, await nozzleSizesSet(printer, input.nozzles));
    const [row] = await db
      .update(printers)
      .set(set)
      .where(eq(printers.id, printer.id))
      .returning();
    if (row) senseAgain(row);
    clearOptions();
    await syncPrinterLinks();
    announce("printers", "plates");
    return c.json(await viewOf(row));
  })

  /**
   * The printer's camera, live, as MJPEG for an <img>. It answers once the
   * first picture is in, or with an error that says what to do. With ?check
   * it answers { ok: true } instead of the pictures: the page asks that
   * first, since an <img> cannot read an error.
   */
  .get("/:code/camera", async (c) => {
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    return cameraFeed(c, printer);
  })

  /**
   * Home, pause, resume or stop, on whatever the printer is running (a print
   * from Bambu Studio included). Stopping one of our plates marks it failed.
   */
  /**
   * Ask the printer for everything again now (reconnecting if it dropped),
   * and act on what it says, as if it were news. Waits a moment for the
   * answer so the page shows it at once.
   */
  /** The last half hour of the printer's temperatures, for the graph on its page. */
  .get("/:code/temps", async (c) => {
    const [printer] = await db
      .select({ id: printers.id })
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    return c.json(await tempHistoryOf(printer.id));
  })

  .post("/:code/sync", async (c) => {
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    const link = getLink(printer.id);
    if (!link)
      throw new HttpError(
        409,
        `The ${printer.name} is not connected to this app. Add its address on the Printers page.`,
      );
    recheckPrinter(printer.id);
    const heard = new Promise<void>((resolve) => {
      const timer = setTimeout(done, 4000);
      const off = link.onChange(() => done());
      function done() {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
    link.sync();
    await heard;
    announce("printers", "plates");
    return c.json({ ok: true, connection: link.state.connection });
  })

  .post("/:code/control", async (c) => {
    const { action } = await body(c, Control);
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    const link = getLink(printer.id);
    const problem = controlProblem(action, {
      configured: isConfigured(printer),
      live: link?.state ?? null,
    });
    if (problem || !link)
      throw new HttpError(
        409,
        problem ?? "The printer is not connected right now.",
      );
    const subtask = link.state.subtask;
    const wasPrinting = ["RUNNING", "PREPARE", "PAUSE"].includes(link.state.gcodeState ?? "");
    try {
      if (action === "estop") {
        if (link.kind === "bambu") await bambuEmergencyStop(link);
        else await link.emergencyStop();
      } else if (action === "restart") {
        if (link.kind === "bambu" || !link.firmwareRestart)
          throw new HttpError(409, `${printer.name} has no firmware to restart from here.`);
        await link.firmwareRestart();
      } else if (link.kind === "bambu") {
        if (action === "home") await goHome(link);
        else await sendCommand(link, action);
      } else if (action === "home") {
        if (!link.home)
          throw new HttpError(
            409,
            `${printer.name} cannot be homed from here.`,
          );
        await link.home();
      } else await link.control(action);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, (error as Error).message);
    }
    // Some printers say little after a command: ask for the whole picture once it has settled.
    setTimeout(() => link.sync(), 3000);
    const plate =
      action === "stop" || (action === "estop" && wasPrinting) ? await markStoppedPlate(printer.id, subtask) : null;
    return c.json({ ok: true, plate });
  })

  /**
   * Jog the toolhead or the bed, extrude or retract, or set the nozzle or
   * bed temperature, while nothing is printing. Same rules as the page.
   */
  .post("/:code/toolhead", async (c) => {
    const input = await body(c, ToolheadBody);
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    const link = getLink(printer.id);
    const problem = toolheadProblem(input, {
      configured: isConfigured(printer),
      live: link?.state ?? null,
      model: printer.model,
    });
    if (problem || !link)
      throw new HttpError(
        409,
        problem ?? "The printer is not connected right now.",
      );
    try {
      if (link.kind === "bambu") await moveToolhead(link, input, printer.model);
      else await moveOther(link, input, printer.name);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, (error as Error).message);
    }
    return c.json({ ok: true });
  })

  /**
   * Pick up, park, heat, load or unload one toolhead of a toolchanger (the
   * Snapmaker U1). Index is 0-based; the screens call it T1 and up.
   */
  .post("/:code/toolheads/:index", async (c) => {
    const input = await body(c, ToolheadActionBody);
    const index = Number(c.req.param("index"));
    if (!Number.isInteger(index) || index < 0 || index > 15)
      throw new HttpError(400, "That toolhead does not exist.");
    const [printer] = await db
      .select()
      .from(printers)
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .limit(1);
    if (!printer) throw notFound();
    const link = getLink(printer.id);
    if (!isConfigured(printer) || !link || link.state.connection !== "online")
      throw new HttpError(409, `${printer.name} is not connected right now.`);
    const state = link.state.gcodeState ?? "IDLE";
    if (
      (PRINTING_STATES as readonly string[]).includes(state) ||
      state === "PAUSE"
    )
      throw new HttpError(
        409,
        `${printer.name} is printing. Toolheads can be changed when it is idle.`,
      );
    const toolchanger = (link.state.toolheads ?? []).some(
      (t) => t.state != null,
    );
    if (link.kind === "bambu" || !link.toolheadAction || !toolchanger)
      throw new HttpError(
        409,
        `${printer.name} has no toolheads to change from here.`,
      );
    if (!(link.state.toolheads ?? []).some((t) => t.index === index))
      throw new HttpError(
        404,
        `${printer.name} has no toolhead T${index + 1}.`,
      );
    try {
      await link.toolheadAction(index, input);
    } catch (error) {
      throw new HttpError(502, (error as Error).message);
    }
    return c.json({ ok: true });
  })

  /** Forget the saved access code, for instance after it was reset on the printer. */
  .delete("/:code/access-code", async (c) => {
    const [row] = await db
      .update(printers)
      .set({ accessCode: null })
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .returning();
    if (!row) throw notFound();
    await syncPrinterLinks();
    announce("printers", "plates");
    return c.json(await viewOf(row));
  })

  /** Forget the saved key, for instance after it was changed on the printer. */
  .delete("/:code/api-key", async (c) => {
    const [row] = await db
      .update(printers)
      .set({ apiKey: null })
      .where(eq(printers.code, normaliseCode(c.req.param("code"))))
      .returning();
    if (!row) throw notFound();
    clearOptions();
    announce("printers", "plates");
    return c.json(await viewOf(row));
  });
