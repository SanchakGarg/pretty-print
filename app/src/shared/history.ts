import type { ColourFamily } from "./colour-family";

/**
 * The print history (admins only): one row per print run on any printer,
 * sent from the portal or started on the printer itself. The contract
 * between server/history (recorder + routes/history.ts) and pages/history.
 */
export type RunSource = "portal" | "printer";
export type RunStatus = "printing" | "paused" | "printed" | "failed" | "cancelled";
export const RUN_STATUSES: RunStatus[] = ["printing", "paused", "printed", "failed", "cancelled"];

export type RunFilament = {
  /** "PLA", "PETG"… null when the printer did not say. */
  type: string | null;
  /** "#rrggbb", null when unknown. */
  colourHex: string | null;
  /** Grams of this filament, when known. */
  grams: number | null;
};

/** A problem the printer reported during a run, and when it first said so. */
export type RunAlert = { code: string; words: string; at: string };

export type RunView = {
  id: string;
  source: RunSource;
  /** The plate's name for portal runs; the file name the printer reports for the others. */
  name: string;
  /** Portal runs: the plate code, to link to /plates/:code. */
  plateCode: string | null;
  /** The file on the printer, when it says. */
  file: string | null;
  /** Owners of the parts on the plate (portal runs); empty for outside runs. */
  /** `id` seeds their creature, as everywhere else in the app. */
  people: Array<{ id: string; code: string; name: string }>;
  /** Portal runs: who sent the plate to the printer, when it is known. */
  sentBy: { id: string; code: string; name: string } | null;
  printer: { code: string; name: string };
  filaments: RunFilament[];
  /** What the slicer predicted. */
  gramsEstimated: number | null;
  /** What was used, when the printer or file says (finished runs). */
  gramsUsed: number | null;
  status: RunStatus;
  /** 0–100, live while printing or paused; the last value seen otherwise. */
  percent: number | null;
  layer: number | null;
  totalLayers: number | null;
  remainingMinutes: number | null;
  /** The printer's error, for failed runs. */
  error: string | null;
  /** What the printer said was wrong during the run (an AI pause, filament run out…), first seen first. */
  alerts: RunAlert[];
  startedAt: string;
  endedAt: string | null;
};

/** GET /api/history?q=&printer=&status=&filament=&colour=&source=&from=&to=&page= */
export type HistoryQuery = {
  q?: string;
  /** Printer code. */
  printer?: string;
  status?: RunStatus;
  /** Filament type. */
  filament?: string;
  source?: RunSource;
  /** A colour family ("red", "blue"…, see COLOUR_FAMILIES): runs with any filament of that colour. */
  colour?: ColourFamily;
  /** ISO dates, inclusive by day. */
  from?: string;
  to?: string;
  /** 1-based; 50 per page, newest first. */
  page?: number;
};

export type HistoryPage = {
  runs: RunView[];
  total: number;
  page: number;
  pageSize: number;
  /** When the very first run started, whatever the filters: the From date shows it until one is picked. */
  firstStartedAt: string | null;
};

/** GET /api/history/:id: the row plus everything the printer reported, for the drawer on outside runs. */
export type RunDetail = RunView & { reported: Record<string, unknown> };

/** Live updates: the server announces the topic "history" when a run starts, moves (at most every 10 s) or ends. */
export const HISTORY_TOPIC = "history" as const;

/** GET /api/history/stats: the same filters as the list, without `page`. */
export type HistoryStatsQuery = Omit<HistoryQuery, "page">;

type Counts = Record<RunStatus, number>;

/** The tiles and charts above the History table. Days and hours are the makerspace's (see MAKERSPACE_ZONE). */
export type HistoryStats = {
  total: number;
  counts: Counts;
  /** Printed ÷ (printed + failed + cancelled), 0–1; null when nothing has ended. */
  successRate: number | null;
  /** Grams spent: what every ended run really used (failed and cancelled too); a printed run without a count adds its slicer's estimate. */
  grams: { total: number; estimated: number };
  /** Hours of every run that ended, start to end. */
  printHours: number;
  /** Runs started on the printer, not sent from the portal. */
  outside: number;
  timeline: { size: "day" | "week"; from: string; to: string; buckets: Array<{ start: string; counts: Counts }> };
  /** Grams per filament type, most first (printed runs, and failed or cancelled ones that say what they used). `estimated`: some of it is the slicer's guess. */
  materials: Array<{ type: string; grams: number; estimated: boolean }>;
  /** Most prints first. */
  printers: Array<{ code: string; name: string; prints: number; hours: number; successRate: number | null }>;
  /** Starts by weekday (0 = Monday) then hour (0–23). */
  heatmap: number[][];
  zone: string;
};

/** POST /api/history/import/:printerCode: earlier prints the printer (or Bambu's cloud) remembered. */
export type ImportResult = { added: number; skipped: number; oldest: string | null };

/** GET /api/history/import/:printerCode: what "Get earlier history" can do for that printer. */
export type ImportInfo = {
  /** moonraker: from the printer; bambu-cloud: from the Bambu account; null: this printer keeps none. */
  kind: "moonraker" | "bambu-cloud" | null;
  /** Earlier prints already imported. */
  imported: number;
  /** The Bambu Cloud accounts kept for the makerspace; every Bambu printer uses whichever it is on. */
  cloud: CloudAccount[];
};

/** A saved Bambu Cloud account. stale: its sign-in ran out, so it needs signing in again. */
export type CloudAccount = { id: string; email: string; stale: boolean };

/** POST /api/history/cloud/sign-in and /cloud/code. */
export type CloudSignInState = { state: "signed-in" | "code-sent" | "two-factor"; email: string };
