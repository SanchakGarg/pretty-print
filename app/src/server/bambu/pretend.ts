import { PrinterLink } from "./link";

/*
 * A pretend Bambu printer, for test machines only (PRETEND_PRINTERS=1 on the
 * server; links/config.ts decides which printers get one). It speaks to the
 * rest of the app exactly as a real one does: it "reports" a Bambu-shaped
 * status (spools in the AMS, both nozzles on an H2, temperatures), answers
 * every command it is sent with "success", and when a print is started it
 * heats up, runs through its layers over a few minutes and finishes, so the
 * tracker moves the plate along to printing and done. Nothing ever leaves
 * the server: send.ts skips the file upload for a pretend link.
 */

type Json = Record<string, unknown>;

/** Packed the way newer firmware sends it: target in the high 16 bits, current in the low 16. */
const pack = (now: number, target: number) => Math.round(target) * 65536 + Math.round(now);

/** How long a pretend print takes, in minutes (PRETEND_PRINT_MINUTES, default 4). */
const printMinutes = () => {
  const n = Number(process.env.PRETEND_PRINT_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : 4;
};

const TICK_MS = 2000;
const LAYERS = 120;

type Spool = { type: string; colour: string; idx: string; name: string; remain: number };
const spool = (type: string, colour: string, idx: string, name: string, remain = 80): Spool => ({ type, colour, idx, name, remain });

const trayJson = (id: number, s: Spool | null): Json =>
  s
    ? { id: String(id), tray_type: s.type, tray_color: `${s.colour}FF`, tray_info_idx: s.idx, remain: s.remain, tray_sub_brands: s.name }
    : { id: String(id), tray_type: "", tray_color: "00000000", tray_info_idx: "", remain: -1, tray_sub_brands: "" };

export type PretendShape = {
  /** Two nozzles (the H2 series) or one. */
  twoNozzles: boolean;
  /** Nozzle size in mm, for both. */
  nozzle: number;
};

export class PretendLink extends PrinterLink {
  override readonly pretend = true;
  private timer: ReturnType<typeof setInterval> | null = null;
  private temps = { nozzles: [26, 25], bed: 24, chamber: 23 };
  private targets = { nozzles: [0, 0], bed: 0 };
  private job: { name: string; started: number; pausedFor: number; pausedAt: number | null } | null = null;
  private gcode = "IDLE";
  private active = 0;

  constructor(private readonly shape: PretendShape) {
    super({ host: "pretend", serial: "PRETEND", accessCode: "" });
  }

  override start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.feed(this.fullReport());
  }

  override stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.set({ connection: "offline" });
  }

  override sync() {
    if (!this.timer) return this.start();
    this.feed(this.fullReport());
  }

  override pushAll() {
    this.feed(this.fullReport());
  }

  override get liveviewUrl(): string | null {
    return null;
  }

  /** Every command "works": do what it says to the pretend state, then answer success. */
  override publish(message: Json): Promise<void> {
    const print = (message.print ?? {}) as Json;
    const command = typeof print.command === "string" ? print.command : null;
    if (message.pushing) {
      this.pushAll();
      return Promise.resolve();
    }
    if (command) this.obey(command, print);
    const sequenceId = print.sequence_id;
    // The reply comes a moment later, the way a printer's does.
    setTimeout(() => {
      if (typeof sequenceId === "string") this.feed({ sequence_id: sequenceId, command, result: "success" }, true);
      this.feed(this.fullReport());
    }, 150);
    return Promise.resolve();
  }

  private obey(command: string, print: Json) {
    switch (command) {
      case "project_file": {
        const name = typeof print.subtask_name === "string" ? print.subtask_name : "pretend";
        // The nozzle that feeds the first tray it was told to use.
        const first = Array.isArray(print.ams_mapping) ? Number(print.ams_mapping[0]) : NaN;
        const tray = this.trays().find((t) => t.index === first);
        this.active = this.shape.twoNozzles && tray ? tray.extruder : 0;
        this.job = { name, started: Date.now(), pausedFor: 0, pausedAt: null };
        this.gcode = "PREPARE";
        this.targets = { nozzles: this.targets.nozzles.map((_, i) => (i === this.active ? 220 : 0)), bed: 60 };
        console.log(`[pretend] started ${name} (nothing was uploaded: this printer is made up)`);
        break;
      }
      case "pause":
        if (this.job && this.gcode === "RUNNING") {
          this.gcode = "PAUSE";
          this.job.pausedAt = Date.now();
        }
        break;
      case "resume":
        if (this.job && this.gcode === "PAUSE") {
          this.gcode = "RUNNING";
          this.job.pausedFor += Date.now() - (this.job.pausedAt ?? Date.now());
          this.job.pausedAt = null;
        }
        break;
      case "stop":
        if (this.job) {
          this.gcode = "FAILED";
          this.coolDown();
        }
        break;
      case "gcode_line": {
        const g = typeof print.param === "string" ? print.param : "";
        for (const m of g.matchAll(/M104 S(\d+)(?: T(\d))?/g)) this.targets.nozzles[Number(m[2] ?? this.active)] = Number(m[1]);
        for (const m of g.matchAll(/M140 S(\d+)/g)) this.targets.bed = Number(m[1]);
        break;
      }
      default:
        break;
    }
  }

  private coolDown() {
    this.targets = { nozzles: this.targets.nozzles.map(() => 0), bed: 0 };
  }

  private progress(): number {
    const job = this.job;
    if (!job) return 0;
    if (this.gcode === "FINISH") return 100;
    const paused = job.pausedFor + (job.pausedAt ? Date.now() - job.pausedAt : 0);
    // About a tenth of the time warming up, then the layers.
    const ran = Date.now() - job.started - paused - printMinutes() * 6_000;
    return Math.max(0, Math.min(100, Math.floor((ran / (printMinutes() * 54_000)) * 100)));
  }

  private tick() {
    const near = (now: number, target: number, room: number) => {
      const goal = target > 0 ? target : room;
      return Math.abs(goal - now) < 1 ? goal : now + (goal - now) * 0.3;
    };
    this.temps.nozzles = this.temps.nozzles.map((t, i) => near(t, this.targets.nozzles[i] ?? 0, 25));
    this.temps.bed = near(this.temps.bed, this.targets.bed, 24);
    this.temps.chamber = near(this.temps.chamber, this.targets.bed > 0 ? 34 : 0, 23);
    if (this.gcode === "PREPARE" && this.temps.bed >= 55) this.gcode = "RUNNING";
    if (this.gcode === "RUNNING" && this.progress() >= 100) {
      this.gcode = "FINISH";
      this.coolDown();
      console.log(`[pretend] finished ${this.job?.name}`);
    }
    this.feed(this.fullReport());
  }

  /** The spools, the same way round as the report, for working out which nozzle a tray feeds. */
  private trays() {
    return this.state.trays;
  }

  private fullReport(): Json {
    const percent = this.progress();
    const running = this.job != null && ["PREPARE", "RUNNING", "PAUSE"].includes(this.gcode);
    const left = running ? Math.max(1, Math.round(printMinutes() * (1 - percent / 100))) : 0;
    const two = this.shape.twoNozzles;
    const nozzleNow = this.temps.nozzles[this.active] ?? 25;
    const report: Json = {
      gcode_state: this.gcode,
      mc_percent: this.job ? percent : 0,
      mc_remaining_time: left,
      layer_num: this.job ? Math.round((percent / 100) * LAYERS) : 0,
      total_layer_num: this.job ? LAYERS : 0,
      subtask_name: this.job?.name ?? "",
      print_error: 0,
      // Developer mode on: commands need no signature.
      fun: "0",
      home_flag: 7,
      nozzle_temp_range: [0, 350],
      bed_temp_range: [0, 120],
      nozzle_temper: nozzleNow,
      nozzle_target_temper: this.targets.nozzles[this.active] ?? 0,
      bed_temper: this.temps.bed,
      bed_target_temper: this.targets.bed,
      chamber_temper: this.temps.chamber,
    };
    if (two) {
      report.device = {
        extruder: {
          // Low 4 bits: two extruders; next 4: the one in use.
          state: 0x02 | (this.active << 4),
          info: [0, 1].map((id) => ({ id, temp: pack(this.temps.nozzles[id] ?? 25, this.targets.nozzles[id] ?? 0) })),
        },
        nozzle: {
          info: [
            ...[0, 1].map((id) => ({ id, diameter: this.shape.nozzle, type: "HS" })),
            // The H2C's nozzle rack. The ids and field names here are a guess: not yet confirmed from a real H2C.
            ...[
              { id: 16, diameter: 0.4, type: "HS" },
              { id: 17, diameter: 0.6, type: "HS" },
              { id: 18, diameter: 0.4, type: "HH01" },
              { id: 19, diameter: 0.6, type: "HH01" },
            ],
          ],
        },
        bed: { info: { temp: pack(this.temps.bed, this.targets.bed) } },
        ctc: { info: { temp: Math.round(this.temps.chamber) } },
      };
      report.ams = {
        tray_now: running ? "0" : "255",
        ams: [
          // An AMS 2 Pro on the right nozzle, an AMS HT on the left.
          {
            id: "0",
            info: "0002",
            tray: [
              spool("PLA", "1C1C1C", "GFA00", "PLA Basic", 72),
              spool("PLA", "F2F2F2", "GFA00", "PLA Basic", 95),
              spool("PETG", "2B5FD9", "GFG02", "PETG HF", 40),
              spool("PLA", "D93B2B", "GFA00", "PLA Basic", 61),
            ].map((s, i) => trayJson(i, s)),
          },
          { id: "128", info: "0104", tray: [trayJson(0, spool("PLA", "F5C400", "GFA00", "PLA Basic", 88))] },
        ],
      };
      report.vir_slot = [trayJson(254, null), trayJson(255, null)].map((t, i) => ({ ...t, id: i === 0 ? "254" : "255" }));
    } else {
      report.nozzle_diameter = String(this.shape.nozzle);
      report.ams = {
        tray_now: running ? "0" : "255",
        ams: [
          {
            id: "0",
            info: "0002",
            tray: [spool("PLA", "1C1C1C", "GFA00", "PLA Basic", 66), spool("PLA", "FFFFFF", "GFA00", "PLA Basic", 90), spool("PLA", "00AE42", "GFA00", "PLA Basic", 35), null].map((s, i) => trayJson(i, s)),
          },
        ],
      };
      report.vir_slot = [{ ...trayJson(255, null), id: "255" }];
    }
    return report;
  }

  /** Hand a report (or a reply) to the real link's reader, as if it came over MQTT. */
  private feed(print: Json, reply = false) {
    const body = reply ? print : { command: "push_status", ...print };
    this.onMessage(Buffer.from(JSON.stringify({ print: body })));
  }
}
