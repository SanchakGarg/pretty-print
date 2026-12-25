import mqtt, { type MqttClient } from "mqtt";

import { knownFamily } from "@shared/tray-match";
import type { AmsTray, PrinterState } from "@shared/printer-state";

import { bambuAlerts } from "./errors";
import { homedOf, keepBothNozzles, rangesOf, readingsOf, supportOf, type ToolheadSupport } from "./readings";

/**
 * One printer's MQTT session over the LAN (TLS on 8883, user "bblp", the
 * access code as password). The printer publishes partial "print" reports;
 * we merge them into one picture and ask for a full one ("pushall") on
 * connect and now and then, since partial reports can be missed.
 */

export type LinkConfig = { host: string; serial: string; accessCode: string };

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reports are partial: merge objects; arrays and values replace. */
function merge(target: Json, patch: Json) {
  for (const [key, value] of Object.entries(patch)) {
    if (isObject(value) && isObject(target[key])) merge(target[key] as Json, value);
    else target[key] = value;
  }
}

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** "FF6A13FF" → "#FF6A13"; "00000000" (empty) → null. */
function colourOf(raw: unknown) {
  if (typeof raw !== "string" || raw.length < 6) return null;
  if (/^0{6,8}$/.test(raw)) return null;
  return `#${raw.slice(0, 6).toUpperCase()}`;
}

/** A multicolour spool's colours ("cols": ["FF0000FF", "0000FFFF"]), when there are two or more. */
function coloursOf(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out = raw.map(colourOf).filter((c): c is string => c !== null);
  return out.length > 1 ? out : null;
}

export function trayOf(raw: Json, index: number, unit: number, slot: number, extruder: number): AmsTray {
  const name = typeof raw.tray_sub_brands === "string" && raw.tray_sub_brands ? raw.tray_sub_brands : null;
  const said = typeof raw.tray_type === "string" && raw.tray_type ? raw.tray_type : null;
  // A spool set up by hand can come with only its brand as the type ("SnapSeed") and the material in its
  // name ("SnapSeed PLA"): then the name says what it is.
  const type = said && !knownFamily(said) && knownFamily(name) ? knownFamily(name) : said;
  const remain = num(raw.remain);
  return {
    index,
    unit,
    slot,
    extruder,
    type,
    colour: type ? colourOf(raw.tray_color) : null,
    colours: type ? coloursOf(raw.cols) : null,
    infoIdx: typeof raw.tray_info_idx === "string" && raw.tray_info_idx ? raw.tray_info_idx : null,
    remain: remain !== null && remain >= 0 ? remain : null,
    name,
  };
}

function traysOf(print: Json): AmsTray[] {
  const out: AmsTray[] = [];
  const ams = isObject(print.ams) ? print.ams : null;
  const units = Array.isArray(ams?.ams) ? (ams!.ams as Json[]) : [];
  for (const unit of units) {
    const unitId = num(unit.id) ?? 0;
    // info (hex): bits 0–3 unit type (4 = AMS HT), bits 8–11 the extruder it feeds.
    const info = typeof unit.info === "string" ? Number.parseInt(unit.info, 16) : 0;
    const extruder = Number.isFinite(info) ? (info >> 8) & 0xf : 0;
    const ht = unitId >= 128 || (info & 0xf) === 4;
    for (const tray of Array.isArray(unit.tray) ? (unit.tray as Json[]) : []) {
      const slot = num(tray.id) ?? 0;
      out.push(trayOf(tray, ht ? unitId : unitId * 4 + slot, unitId, slot, extruder));
    }
  }
  // External spools: vir_slot on current printers (P2S: 255; H2C: 254 left, 255 right), vt_tray on older ones.
  const virtual = Array.isArray(print.vir_slot) ? (print.vir_slot as Json[]) : isObject(print.vt_tray) ? [{ id: "254", ...(print.vt_tray as Json) }] : [];
  for (const spool of virtual) {
    const id = num(spool.id) ?? 254;
    if (typeof spool.tray_type === "string" && spool.tray_type) {
      out.push(trayOf(spool, id, -1, 0, id === 254 && Array.isArray(print.vir_slot) && print.vir_slot.length > 1 ? 1 : 0));
    }
  }
  return out;
}

/** print.fun is a hex bit field; bit 29 set means commands must be signed (Developer Mode off). */
function commandsAllowedOf(print: Json): boolean | null {
  if (typeof print.fun !== "string" || !/^[0-9a-f]+$/i.test(print.fun)) return null;
  return ((BigInt(`0x${print.fun}`) >> BigInt(29)) & BigInt(1)) === BigInt(0);
}

/** Bambu Studio numbers its requests 20000–29999; the printer echoes them in replies. */
let sequence = 20000 + Math.floor(Math.random() * 5000);
const nextSequence = () => {
  sequence = sequence >= 29999 ? 20000 : sequence + 1;
  return String(sequence);
};

export type Ack = { result: string; reason?: string; errCode?: number };

export class PrinterLink {
  readonly kind = "bambu" as const;
  /** A made-up printer for test machines (see pretend.ts): nothing is uploaded to it. */
  readonly pretend: boolean = false;
  private client: MqttClient | null = null;
  private report: Json = {};
  private pushTimer: ReturnType<typeof setInterval> | null = null;
  protected listeners = new Set<(state: PrinterState) => void>();
  state: PrinterState = {
    connection: "connecting",
    error: null,
    lastReportAt: null,
    gcodeState: null,
    percent: null,
    remainingMinutes: null,
    layer: null,
    totalLayers: null,
    subtask: null,
    printError: null,
    nozzleTemp: null,
    bedTemp: null,
    nozzleTarget: null,
    bedTarget: null,
    chamberTemp: null,
    chamberTarget: null,
    nozzles: [],
    activeNozzle: null,
    homed: null,
    tempRanges: { nozzle: null, bed: null },
    trays: [],
    trayNow: null,
    commandsAllowed: null,
  };
  private acks = new Map<string, (ack: Ack) => void>();
  private lastPushAll = 0;

  constructor(readonly config: LinkConfig) {}

  get requestTopic() {
    return `device/${this.config.serial}/request`;
  }

  start() {
    if (this.client) return;
    const client = mqtt.connect({
      host: this.config.host,
      port: 8883,
      protocol: "mqtts",
      username: "bblp",
      password: this.config.accessCode,
      // Printers present a self-signed certificate for their serial.
      rejectUnauthorized: false,
      reconnectPeriod: 10_000,
      connectTimeout: 8_000,
      clientId: `pretty-print-${Math.random().toString(16).slice(2, 10)}`,
    });
    this.client = client;
    client.on("connect", () => {
      this.set({ connection: "online", error: null });
      client.subscribe(`device/${this.config.serial}/report`);
      this.pushAll();
    });
    client.on("message", (_topic, payload) => this.onMessage(payload));
    client.on("error", (error) => this.set({ connection: "error", error: describe(error) }));
    client.on("close", () => {
      if (this.state.connection !== "error") this.set({ connection: "offline" });
    });
    // A full report every 5 minutes catches anything partial reports missed.
    this.pushTimer = setInterval(() => this.pushAll(), 5 * 60_000);
  }

  stop() {
    if (this.pushTimer) clearInterval(this.pushTimer);
    this.pushTimer = null;
    this.client?.end(true);
    this.client = null;
    this.set({ connection: "offline" });
  }

  /**
   * The camera stream the printer says it offers (ipcam.rtsp_url): an
   * rtsps:// address, "disable" while LAN Only Liveview is off, or null if it
   * has not said (P1 and A1 printers never do).
   */
  get liveviewUrl(): string | null {
    const ipcam = this.report.ipcam;
    return isObject(ipcam) && typeof ipcam.rtsp_url === "string" ? ipcam.rtsp_url : null;
  }

  /** Which form of each toolhead command it takes (see readings.ts). */
  get support(): ToolheadSupport {
    return supportOf(this.report);
  }

  onChange(listener: (state: PrinterState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Publish a raw message; resolves once it is written to the printer. */
  publish(message: Json): Promise<void> {
    const client = this.client;
    if (!client || !client.connected) return Promise.reject(new Error("The printer is not connected."));
    return new Promise((resolve, reject) =>
      client.publish(this.requestTopic, JSON.stringify(message), { qos: 0 }, (error) => (error ? reject(error) : resolve())),
    );
  }

  /**
   * Send a "print" command and wait for the printer's reply with the same
   * sequence_id. Resolves null if it does not answer in time.
   */
  async command(command: string, fields: Json = {}, timeoutMs = 10_000): Promise<Ack | null> {
    const sequenceId = nextSequence();
    const reply = new Promise<Ack | null>((resolve) => {
      const timer = setTimeout(() => {
        this.acks.delete(sequenceId);
        resolve(null);
      }, timeoutMs);
      this.acks.set(sequenceId, (ack) => {
        clearTimeout(timer);
        this.acks.delete(sequenceId);
        resolve(ack);
      });
    });
    await this.publish({ print: { sequence_id: sequenceId, command, ...fields } });
    return reply;
  }

  /** Ask for a full report now; reconnect first if the connection is down. */
  sync() {
    if (!this.client) return this.start();
    if (!this.client.connected) {
      this.set({ connection: "connecting" });
      this.client.reconnect();
      return;
    }
    this.pushAll();
  }

  pushAll() {
    // Bambu Studio never asks more than once every 3 s; neither do we.
    if (Date.now() - this.lastPushAll < 3000) return;
    this.lastPushAll = Date.now();
    this.publish({ pushing: { sequence_id: nextSequence(), command: "pushall", version: 1, push_target: 1 } }).catch(() => {});
  }

  protected onMessage(payload: Buffer) {
    let message: Json;
    try {
      message = JSON.parse(payload.toString("utf8"));
    } catch {
      return;
    }
    if (!isObject(message.print)) return;
    const print = message.print as Json;
    // A reply to one of our commands.
    if (typeof print.sequence_id === "string" && typeof print.result === "string" && this.acks.has(print.sequence_id)) {
      this.acks.get(print.sequence_id)!({
        result: print.result,
        reason: typeof print.reason === "string" ? print.reason : undefined,
        errCode: num(print.err_code) ?? undefined,
      });
    }
    if (typeof print.command === "string" && print.command !== "push_status") return;
    keepBothNozzles(this.report, print);
    merge(this.report, print);
    const p = this.report;
    this.set({
      connection: "online",
      error: null,
      lastReportAt: Date.now(),
      gcodeState: typeof p.gcode_state === "string" ? p.gcode_state : null,
      percent: num(p.mc_percent),
      remainingMinutes: num(p.mc_remaining_time),
      layer: num(p.layer_num),
      totalLayers: num(p.total_layer_num),
      subtask: typeof p.subtask_name === "string" ? p.subtask_name : null,
      printError: num(p.print_error),
      ...readingsOf(p),
      homed: homedOf(p),
      tempRanges: rangesOf(p),
      trays: traysOf(p),
      trayNow: isObject(p.ams) ? num((p.ams as Json).tray_now) : null,
      alerts: bambuAlerts(p),
      mapping: Array.isArray(p.mapping) ? p.mapping.map(num).filter((n): n is number => n !== null) : null,
      commandsAllowed: commandsAllowedOf(p) ?? this.state.commandsAllowed,
    });
  }

  protected set(patch: Partial<PrinterState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
}

function describe(error: Error & { code?: string | number }) {
  const code = String(error.code ?? "");
  if (code === "5" || /Not authorized/i.test(error.message)) return "The printer refused the access code.";
  if (code === "ECONNREFUSED") return "Nothing is listening at that address on port 8883. Is LAN mode on?";
  if (code === "EHOSTUNREACH" || code === "ETIMEDOUT" || /timeout/i.test(error.message)) return "The printer did not answer. Check the IP address.";
  return error.message;
}
