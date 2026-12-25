import { readFileSync } from "node:fs";
import { TEMP_EVERY_MS, type TempSample } from "@shared/printer-temps";

import type {
  NozzleReading,
  PrinterState,
  ToolheadReading,
} from "@shared/printer-state";

import type { Link } from "./types";
import { blankState, jobName } from "./types";
import { knownFamily } from "@shared/tray-match";

/**
 * A Klipper printer through Moonraker: a websocket (JSON-RPC) for what it is
 * doing, and plain HTTP for sending files and commands.
 */

export type MoonrakerConfig = {
  host: string;
  port?: number | null;
  apiKey?: string | null;
  /** The printer model, e.g. "Snapmaker U1": the U1 has a stock snapshot camera. */ model?:
    string | null;
};

/** What a toolhead can be told to do (a toolchanger, like the Snapmaker U1). */
export type ToolheadAction =
  | { kind: "pick" }
  | { kind: "park" }
  | { kind: "temp"; celsius: number }
  | { kind: "load" }
  | { kind: "unload" };

/** The Klipper extruder object for a toolhead index: 0 is "extruder", N is "extruderN". */
export const extruderName = (index: number) =>
  index === 0 ? "extruder" : `extruder${index}`;

/**
 * The G-code lines for one toolhead action on a Snapmaker U1 (from its Klipper
 * source and macros). Pick and park are PICK_/PARK_ plus the upper-cased
 * extruder name; load and unload are AUTO_FEEDING in two stages.
 */
export function toolheadGcode(index: number, action: ToolheadAction): string[] {
  if (!Number.isInteger(index) || index < 0)
    throw new Error("That toolhead does not exist.");
  const name = extruderName(index).toUpperCase();
  switch (action.kind) {
    case "pick":
      return [`PICK_${name}`];
    case "park":
      return [`PARK_${name}`];
    case "temp":
      return [`M104 S${Math.round(action.celsius)} T${index}`];
    case "load":
      return [
        `AUTO_FEEDING EXTRUDER=${index} LOAD=1 STAGE=prepare`,
        `AUTO_FEEDING EXTRUDER=${index} LOAD=1 STAGE=doing`,
      ];
    case "unload":
      return [
        `AUTO_FEEDING EXTRUDER=${index} UNLOAD=1 STAGE=prepare`,
        `AUTO_FEEDING EXTRUDER=${index} UNLOAD=1 STAGE=doing`,
      ];
  }
}

type Json = Record<string, any>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function merge(target: Json, patch: Json) {
  for (const [key, value] of Object.entries(patch)) {
    if (isObject(value) && isObject(target[key])) merge(target[key], value);
    else target[key] = value;
  }
}

const GCODE_STATE: Record<string, string> = {
  standby: "IDLE",
  printing: "RUNNING",
  paused: "PAUSE",
  complete: "FINISH",
  cancelled: "FAILED",
  error: "FAILED",
};

/** "#RRGGBB" from a hex string ("ff6a13", "#FF6A13FF") or a colour number. */
function colourOf(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw))
    return `#${(raw & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}`;
  if (typeof raw === "string") {
    const hex = raw.replace(/^#|^0x/i, "");
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex))
      return `#${hex.slice(0, 6).toUpperCase()}`;
  }
  return null;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The extruder objects present, as indexes: "extruder" is 0, "extruder1" is 1. */
function extruderIndexes(status: Json) {
  const out: number[] = [];
  for (const key of Object.keys(status)) {
    const m = /^extruder(\d*)$/.exec(key);
    if (m) out.push(m[1] ? Number(m[1]) : 0);
  }
  return out.sort((a, b) => a - b);
}

/**
 * The material and its sub-type together: "PLA" + "SnapSpeed" is "PLA SnapSpeed",
 * "PLA" + "Silk" is "PLA Silk". The sub-type alone ("SnapSpeed") names no
 * material, so the app could not tell the spool is PLA. A sub-type that is a
 * material itself ("PLA" + "PLA-CF") stands alone.
 */
export function withSubType(type: string | null, sub: string | null): string | null {
  if (!type) return null;
  if (!sub || sub.toUpperCase() === type.toUpperCase()) return type;
  if (knownFamily(sub)) return sub;
  return `${type} ${sub}`;
}

/** "#RRGGBB" from a Snapmaker "RRGGBBAA" string. */
const rgbaColour = (v: unknown) => colourOf(typeof v === "string" ? v : null);

/**
 * What is loaded in toolhead `index` of a Snapmaker U1: its print_task_config
 * (the filament the printer is set to use), then the RFID reader's
 * filament_detect.info, then a guess from any other filament-ish object.
 */
function filamentOf(status: Json, index: number): ToolheadReading["filament"] {
  const cfg = isObject(status.print_task_config)
    ? status.print_task_config
    : null;
  if (cfg && Array.isArray(cfg.filament_exist)) {
    if (
      cfg.filament_exist[index] === true ||
      cfg.filament_exist[index] === undefined
    ) {
      const type = str(cfg.filament_type?.[index]);
      const sub = str(cfg.filament_sub_type?.[index]);
      const vendor = str(cfg.filament_vendor?.[index]);
      const colour = rgbaColour(cfg.filament_color_rgba?.[index]);
      if (type || colour)
        return {
          type: withSubType(type, sub),
          colour,
          name: vendor,
        };
    }
    return null;
  }
  const detect =
    isObject(status.filament_detect) &&
    Array.isArray(status.filament_detect.info)
      ? status.filament_detect.info[index]
      : null;
  if (isObject(detect)) {
    const vendor = str(detect.VENDOR);
    const type = str(detect.MAIN_TYPE);
    if (vendor && vendor !== "NONE" && type && type !== "NONE")
      return { type, colour: colourOf(detect.RGB_1), name: vendor };
  }
  return filamentFor(status, index);
}

/** Is filament sitting in toolhead `index`: its feed channel first, then its motion sensor. */
function loadedOf(status: Json, index: number): boolean | null {
  const feed = feedOf(status, index);
  if (feed && typeof feed.filament_detected === "boolean")
    return feed.filament_detected;
  const sensor = status[`filament_motion_sensor e${index}_filament`];
  if (isObject(sensor) && typeof sensor.filament_detected === "boolean")
    return sensor.filament_detected;
  return null;
}

/** The feed channel entry for toolhead `index` (filament_feed left holds 0 and 1, right holds 2 and 3). */
function feedOf(status: Json, index: number): Json | null {
  for (const side of ["left", "right"]) {
    const group = status[`filament_feed ${side}`];
    const entry = isObject(group) ? group[`extruder${index}`] : null;
    if (isObject(entry)) return entry;
  }
  return null;
}

/**
 * Last resort guess: Klipper has no standard object
 * for loaded filament, so we look through any object whose name mentions
 * filament, tool, rfid or mmu, for fields like filament_type, color/colour
 * and vendor/name, and match each to a tool by the number in its name (or by
 * its position in a list). The real U1 may name these differently.
 */
function filamentFor(status: Json, index: number): ToolheadReading["filament"] {
  const read = (o: Json) => {
    const type = str(o.filament_type) ?? str(o.type) ?? str(o.material);
    const colour = colourOf(
      o.color ?? o.colour ?? o.filament_color ?? o.filament_colour,
    );
    const name =
      str(o.vendor) ?? str(o.name) ?? str(o.filament_name) ?? str(o.sub_type);
    return type || colour || name ? { type, colour, name } : null;
  };
  for (const [key, value] of Object.entries(status)) {
    if (
      !/filament|tool|rfid|mmu/i.test(key) ||
      !isObject(value) ||
      /^(toolhead)$/i.test(key)
    )
      continue;
    const m = /(\d+)\s*$/.exec(key);
    if (m && Number(m[1]) === index) {
      const direct = read(value);
      if (direct) return direct;
    }
    // One object holding every tool, as a list or as "0"/"tool0" keys.
    for (const list of [
      value.channels,
      value.tools,
      value.filaments,
      value.slots,
    ]) {
      if (Array.isArray(list) && isObject(list[index])) {
        const f = read(list[index]);
        if (f) return f;
      }
    }
    for (const k of [String(index), `tool${index}`, `extruder${index}`]) {
      if (isObject(value[k])) {
        const f = read(value[k]);
        if (f) return f;
      }
    }
  }
  return null;
}

/** Turns Moonraker's merged object status into the state the rest of the app understands. */
export function moonrakerState(
  status: Json,
  prev?: PrinterState,
): PrinterState {
  const base = prev ?? blankState();
  const ps = isObject(status.print_stats) ? status.print_stats : {};
  const sd = isObject(status.virtual_sdcard) ? status.virtual_sdcard : {};
  const ds = isObject(status.display_status) ? status.display_status : {};
  const bed = isObject(status.heater_bed) ? status.heater_bed : {};
  const th = isObject(status.toolhead) ? status.toolhead : {};
  const wh = isObject(status.webhooks) ? status.webhooks : {};

  let gcodeState: string | null =
    GCODE_STATE[String(ps.state)] ?? base.gcodeState;
  let error: string | null = null;
  const printing = ps.state === "printing" || ps.state === "paused";
  if (
    !printing &&
    ps.state !== "complete" &&
    ps.state !== "cancelled" &&
    ps.state !== "error"
  ) {
    if (wh.state === "startup") gcodeState = "PREPARE";
  }
  if (wh.state === "shutdown" || wh.state === "error") {
    gcodeState = "FAILED";
    error =
      str(wh.state_message) ??
      "The printer firmware has shut down. Restart it from Mainsail or Fluidd.";
  } else if (ps.state === "error") {
    error = str(ps.message) ?? "The printer reported an error.";
  }

  const progress = num(ds.progress) ?? num(sd.progress);
  const duration = num(ps.print_duration);
  const info = isObject(ps.info) ? ps.info : {};

  const indexes = extruderIndexes(status);
  const nozzles: NozzleReading[] = indexes.map((id) => {
    const e = status[id === 0 ? "extruder" : `extruder${id}`] as Json;
    return { id, temp: num(e.temperature) ?? 0, target: num(e.target) ?? 0 };
  });
  const activeName = str(th.extruder) ?? "extruder";
  const activeIndex = Number(/^extruder(\d*)$/.exec(activeName)?.[1] || 0);
  const active = isObject(status[activeName])
    ? (status[activeName] as Json)
    : null;

  const axes = str(th.homed_axes);
  const out: PrinterState = {
    ...base,
    gcodeState,
    firmwareDown: wh.state === "shutdown" || wh.state === "error",
    error,
    percent: progress === null ? null : Math.round(100 * progress),
    remainingMinutes:
      duration !== null && progress !== null && progress >= 0.01
        ? Math.round((duration / progress - duration) / 60)
        : null,
    layer: num(info.current_layer),
    totalLayers: num(info.total_layer),
    subtask: jobName(ps.filename),
    nozzleTemp: num(active?.temperature),
    nozzleTarget: num(active?.target),
    bedTemp: num(bed.temperature),
    bedTarget: num(bed.target),
    nozzles,
    activeNozzle: active ? activeIndex : null,
    homed:
      axes === null
        ? null
        : {
            x: axes.includes("x"),
            y: axes.includes("y"),
            z: axes.includes("z"),
          },
    trays: [],
    commandsAllowed: true,
  };
  if (indexes.length > 1) {
    out.toolheads = indexes.map((index) => {
      const n = nozzles.find((x) => x.id === index)!;
      const e = status[extruderName(index)] as Json;
      const state = str(e.state);
      const feed = feedOf(status, index);
      return {
        index,
        temp: n.temp,
        target: n.target,
        active:
          index === activeIndex && active !== null && str(th.extruder) !== null,
        filament: filamentOf(status, index),
        parked: state === null ? null : state === "PARKED",
        state,
        loaded: loadedOf(status, index),
        feed: str(feed?.channel_state),
        nozzle: num(e.nozzle_diameter),
      };
    });
  } else delete out.toolheads;
  return out;
}

export class MoonrakerLink implements Link {
  readonly kind = "moonraker" as const;
  state: PrinterState = blankState();

  private listeners = new Set<(s: PrinterState) => void>();
  private status: Json = {};
  private socket: WebSocket | null = null;
  private stopped = true;
  private retry = 2000;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private port: number | null;
  private nextId = 1;
  private pending = new Map<number, (r: any) => void>();

  constructor(private config: MoonrakerConfig) {
    this.port = config.port ?? null;
  }

  private get base() {
    return `http://${this.config.host}:${this.port ?? 7125}`;
  }

  private headers(extra: Record<string, string> = {}) {
    return this.config.apiKey
      ? { "X-Api-Key": this.config.apiKey, ...extra }
      : extra;
  }

  onChange(listener: (s: PrinterState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<PrinterState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close();
    this.socket = null;
  }

  /** Read everything again now: subscribing answers with the full status. Reconnects at once if down. */
  sync() {
    if (this.stopped) return this.start();
    if (this.socket?.readyState === 1) {
      void this.subscribe();
      return;
    }
    // Still opening, or already trying: it reads everything once it is in.
    if (this.socket || this.state.connection === "connecting") return;
    if (this.timer) clearTimeout(this.timer);
    this.retry = 2000;
    void this.connect();
  }

  private again() {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.connect(), this.retry);
    this.retry = Math.min(this.retry * 2, 30000);
  }

  /** Finds the port: the one given, else 7125, else 80 (behind Mainsail/Fluidd's nginx). */
  private async reach(): Promise<
    { ok: true } | { ok: false; authError: boolean }
  > {
    const tryPort = async (port: number) => {
      try {
        const res = await fetch(
          `http://${this.config.host}:${port}/server/info`,
          { headers: this.headers(), signal: AbortSignal.timeout(4000) },
        );
        return res;
      } catch {
        return null;
      }
    };
    const candidates = this.config.port
      ? [this.config.port]
      : this.port
        ? [this.port]
        : [7125, 80];
    for (const port of candidates) {
      const res = await tryPort(port);
      if (!res) continue;
      if (res.status === 401 || res.status === 403)
        return { ok: false, authError: true };
      if (res.ok) {
        this.port = port;
        return { ok: true };
      }
    }
    return { ok: false, authError: false };
  }

  private async connect() {
    if (this.stopped) return;
    this.set({ connection: "connecting" });
    const reached = await this.reach();
    if (this.stopped) return;
    if (!reached.ok) {
      if (reached.authError)
        this.set({
          connection: "error",
          error:
            "The printer did not accept the API key. Check it in Moonraker's settings.",
        });
      else this.set({ connection: "offline", error: null });
      return this.again();
    }
    try {
      let query = "";
      if (this.config.apiKey) {
        const res = await fetch(`${this.base}/access/oneshot_token`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(4000),
        });
        if (res.status === 401 || res.status === 403) {
          this.set({
            connection: "error",
            error:
              "The printer did not accept the API key. Check it in Moonraker's settings.",
          });
          return this.again();
        }
        const body = (await res.json()) as { result?: string };
        if (body.result) query = `?token=${encodeURIComponent(body.result)}`;
      }
      this.open(
        `ws://${this.config.host}:${this.port ?? 7125}/websocket${query}`,
      );
    } catch {
      this.set({ connection: "offline", error: null });
      this.again();
    }
  }

  private rpc(method: string, params?: Json): Promise<any> {
    return new Promise((resolve, reject) => {
      const ws = this.socket;
      if (!ws || ws.readyState !== 1)
        return reject(new Error("The printer is not connected."));
      const id = this.nextId++;
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The printer did not answer."));
      }, 10000);
      this.pending.set(id, (msg) => {
        clearTimeout(t);
        if (msg.error)
          reject(new Error(msg.error.message ?? "The printer refused."));
        else resolve(msg.result);
      });
      ws.send(JSON.stringify({ jsonrpc: "2.0", method, params, id }));
    });
  }

  private open(url: string) {
    const ws = new WebSocket(url);
    this.socket = ws;
    ws.addEventListener("open", () => void this.subscribe());
    ws.addEventListener("message", (event) => {
      let msg: Json;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const done = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        return done(msg);
      }
      if (msg.method === "notify_status_update" && isObject(msg.params?.[0]))
        this.apply(msg.params[0]);
      // After an emergency stop Klipper shuts down; a firmware restart drops every subscription, so ask again once it is ready.
      else if (msg.method === "notify_klippy_shutdown")
        this.apply({ webhooks: { state: "shutdown", state_message: "Emergency stop: the firmware is shut down. Restart it to carry on." } });
      else if (msg.method === "notify_klippy_disconnected")
        this.apply({ webhooks: { state: "startup" } });
      else if (msg.method === "notify_klippy_ready") void this.subscribe();
    });
    ws.addEventListener("close", () => {
      if (this.socket !== ws) return;
      this.socket = null;
      if (this.stopped) return;
      this.status = {};
      if (this.state.connection !== "error")
        this.set({ connection: "offline" });
      this.again();
    });
    ws.addEventListener("error", () => {
      /* "close" follows and handles it */
    });
  }

  private async subscribe() {
    try {
      const list = await this.rpc("printer.objects.list");
      const names: string[] = list?.objects ?? [];
      const wanted = names.filter(
        (n) =>
          [
            "print_stats",
            "virtual_sdcard",
            "display_status",
            "heater_bed",
            "toolhead",
            "webhooks",
            "extruder",
          ].includes(n) ||
          /^extruder\d+$/.test(n) ||
          /filament|tool|rfid|mmu/i.test(n) ||
          n === "print_task_config",
      );
      const sub = await this.rpc("printer.objects.subscribe", {
        objects: Object.fromEntries(wanted.map((n) => [n, null])),
      });
      this.retry = 2000;
      this.status = {};
      this.apply(sub?.status ?? {});
    } catch {
      // Klipper may still be starting; the socket's close or the next report will sort it out.
      this.socket?.close();
    }
  }

  private apply(patch: Json) {
    merge(this.status, patch);
    this.set({
      ...moonrakerState(this.status, this.state),
      connection: "online",
      lastReportAt: Date.now(),
    });
  }

  /** A small file from the printer (a thumbnail), for the print history; null on any trouble or past `bytes`. */
  async getBytes(path: string, bytes: number): Promise<Uint8Array | null> {
    try {
      const res = await fetch(`${this.base}${path}`, { headers: this.headers(), signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const data = new Uint8Array(await res.arrayBuffer());
      return data.length > 0 && data.length <= bytes ? data : null;
    } catch {
      return null;
    }
  }

  /** A quick read for the print history; null on any trouble. */
  async getJson(path: string): Promise<unknown | null> {
    try {
      const res = await fetch(`${this.base}${path}`, { headers: this.headers(), signal: AbortSignal.timeout(4000) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  private async http(path: string, init: RequestInit = {}) {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        ...init,
        headers: this.headers((init.headers as Record<string, string>) ?? {}),
        signal: AbortSignal.timeout(60000),
      });
    } catch {
      throw new Error(
        "The printer could not be reached. Check that it is on and on the network.",
      );
    }
    if (res.status === 401 || res.status === 403)
      throw new Error("The printer did not accept the API key.");
    if (!res.ok) {
      let detail = "";
      try {
        detail = ((await res.json()) as any)?.error?.message ?? "";
      } catch {
        /* no body */
      }
      throw new Error(
        `The printer refused (${res.status})${detail ? `: ${detail}` : "."}`,
      );
    }
    return res;
  }

  async printFile(localPath: string, remoteName: string) {
    const name = /\.[a-z0-9]+$/i.test(remoteName)
      ? remoteName
      : `${remoteName}.gcode`;
    const form = new FormData();
    form.append("file", new Blob([readFileSync(localPath)]), name);
    form.append("root", "gcodes");
    form.append("print", "true");
    await this.http("/server/files/upload", { method: "POST", body: form });
  }

  async control(action: "pause" | "resume" | "stop") {
    await this.http(`/printer/print/${action === "stop" ? "cancel" : action}`, {
      method: "POST",
    });
  }

  /** Klipper's M112: heaters and motors off at once; the firmware then waits for a restart. */
  async emergencyStop() {
    await this.http("/printer/emergency_stop", { method: "POST" });
  }

  /**
   * Moonraker's temperature store: one reading a second for the last 20
   * minutes of every heater. Thinned to one every two seconds, keyed as the
   * screens key them (t0, t1… on a toolchanger, else nozzle; bed).
   */
  async tempHistory(): Promise<TempSample[]> {
    const res = await this.http("/server/temperature_store");
    const body = (await res.json()) as { result?: Record<string, { temperatures?: number[]; targets?: number[] }> };
    const store = body.result ?? {};
    const tools = (this.state.toolheads ?? []).length > 0;
    const series: Array<[string, number[], number[] | undefined]> = [];
    for (const [name, entry] of Object.entries(store)) {
      const m = /^extruder(\d*)$/.exec(name);
      const key = m ? (tools ? `t${Number(m[1] || 0)}` : m[1] ? null : "nozzle") : name === "heater_bed" ? "bed" : null;
      if (key && Array.isArray(entry.temperatures)) series.push([key, entry.temperatures, entry.targets]);
    }
    const length = Math.max(0, ...series.map(([, t]) => t.length));
    const now = Date.now();
    const tenth = (n: number) => Math.round(n * 10) / 10;
    const out: TempSample[] = [];
    // From the newest backwards, so every other reading lands on "now".
    for (let back = 0; back < length; back += TEMP_EVERY_MS / 1000) {
      const r: TempSample["r"] = {};
      for (const [key, temps, targets] of series) {
        const i = temps.length - 1 - back;
        const v = temps[i];
        if (i < 0 || v == null || !Number.isFinite(v)) continue;
        const target = targets?.[i];
        r[key] = [tenth(v), target && target > 0 ? tenth(target) : null];
      }
      if (Object.keys(r).length > 0) out.push({ t: now - back * 1000, r });
    }
    return out.reverse();
  }

  async firmwareRestart() {
    await this.http("/printer/firmware_restart", { method: "POST" });
  }

  private gcode(lines: string[]) {
    return this.http(
      `/printer/gcode/script?script=${encodeURIComponent(lines.join("\n"))}`,
      { method: "POST" },
    );
  }

  async home() {
    await this.gcode(["G28"]);
  }

  async jog(axis: "x" | "y" | "z", mm: number) {
    await this.gcode([
      "G91",
      `G1 ${axis.toUpperCase()}${mm} F${axis === "z" ? 600 : 6000}`,
      "G90",
    ]);
  }

  async extrude(mm: number) {
    await this.gcode(["M83", `G1 E${mm} F300`]);
  }

  async setTemp(heater: "nozzle" | "bed", celsius: number, tool?: number) {
    await this.gcode([
      heater === "bed"
        ? `M140 S${celsius}`
        : `M104 S${celsius}${tool === undefined ? "" : ` T${tool}`}`,
    ]);
  }

  /** A toolchanger (2+ extruders that report a state), once the printer has said so. */
  get hasToolchanger() {
    return (this.state.toolheads ?? []).some(
      (t) => t.state !== null && t.state !== undefined,
    );
  }

  async toolheadAction(index: number, action: ToolheadAction) {
    if (!this.hasToolchanger)
      throw new Error("This printer has no toolheads to change from here.");
    if (!(this.state.toolheads ?? []).some((t) => t.index === index))
      throw new Error("That toolhead does not exist.");
    await this.gcode(toolheadGcode(index, action));
  }

  /**
   * The U1's camera sleeps until asked. camera.start_monitor (websocket only,
   * as Snapmaker's own slicer sends it) makes it write a fresh monitor.jpg
   * about once a second for a few minutes.
   */
  async wakeCamera() {
    if (!isU1(this.config.model)) return;
    await this.rpc("camera.start_monitor", { domain: "lan", interval: 0 });
  }

  /** The U1's stock camera: a JPEG snapshot served on port 80. */
  private get snapshotUrl() {
    return `http://${this.config.host}/server/files/camera/monitor.jpg`;
  }

  async camera() {
    if (isU1(this.config.model))
      return { kind: "snapshot" as const, url: this.snapshotUrl };
    try {
      const res = await this.http("/server/webcams/list");
      const body = (await res.json()) as any;
      const cam = (body?.result?.webcams ?? []).find(
        (c: Json) => c.enabled !== false && str(c.stream_url),
      );
      if (cam) {
        const url: string = cam.stream_url;
        if (/^https?:\/\//i.test(url)) return { kind: "mjpeg" as const, url };
        // A path like /webcam/?action=stream is served by the web page's nginx on port 80, not by Moonraker.
        return {
          kind: "mjpeg" as const,
          url: `http://${this.config.host}${url.startsWith("/") ? url : `/${url}`}`,
        };
      }
    } catch {
      /* fall through to the snapshot */
    }
    try {
      const res = await fetch(this.snapshotUrl, {
        signal: AbortSignal.timeout(4000),
      });
      const ok =
        res.ok && /image\/jpeg/i.test(res.headers.get("content-type") ?? "");
      void res.body?.cancel();
      if (ok) return { kind: "snapshot" as const, url: this.snapshotUrl };
    } catch {
      /* no camera */
    }
    return null;
  }
}

const isU1 = (model?: string | null) => /\bu1\b/i.test(model ?? "");
