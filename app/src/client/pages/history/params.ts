import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";

import { COLOUR_FAMILY_IDS, type ColourFamily } from "@shared/colour-family";
import { RUN_STATUSES, type HistoryQuery, type RunSource, type RunStatus } from "@shared/history";

/*
 * What the history shows lives in the address bar, so reload and Back keep it:
 * ?q=gear&printer=PR-1&status=printed&filament=PLA&source=printer&from=2026-12-01&to=2026-12-23&page=2&run=abc
 * Empty values are left out. ?wrapped=1 opens this year's wrap over the page, ?wrapped=2025 an older one.
 */

export type HistoryParams = {
  q: string;
  printer: string | null;
  status: RunStatus | null;
  filament: string | null;
  colour: ColourFamily | null;
  source: RunSource | null;
  /** "YYYY-MM-DD". */
  from: string | null;
  to: string | null;
  page: number;
  /** The outside run whose drawer is open. */
  run: string | null;
  /** The wrap open over the page: this year's ("now"), or a year's. */
  wrapped: "now" | number | null;
};

function readWrapped(v: string | null): HistoryParams["wrapped"] {
  if (!v) return null;
  const year = Number(v);
  return Number.isInteger(year) && year >= 2000 && year <= 2999 ? year : "now";
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: string | null) => (v && DAY.test(v) ? v : null);

export function readHistoryParams(sp: URLSearchParams): HistoryParams {
  const status = sp.get("status");
  const source = sp.get("source");
  return {
    q: sp.get("q") ?? "",
    printer: sp.get("printer") || null,
    status: RUN_STATUSES.includes(status as RunStatus) ? (status as RunStatus) : null,
    filament: sp.get("filament") || null,
    colour: COLOUR_FAMILY_IDS.includes(sp.get("colour") as ColourFamily) ? (sp.get("colour") as ColourFamily) : null,
    source: source === "portal" || source === "printer" ? source : null,
    from: day(sp.get("from")),
    to: day(sp.get("to")),
    page: Math.max(1, Math.floor(Number(sp.get("page")) || 1)),
    run: sp.get("run") || null,
    wrapped: readWrapped(sp.get("wrapped")),
  };
}

export function writeHistoryParams(p: HistoryParams): URLSearchParams {
  const out = new URLSearchParams();
  if (p.q.trim()) out.set("q", p.q.trim());
  if (p.printer) out.set("printer", p.printer);
  if (p.status) out.set("status", p.status);
  if (p.filament) out.set("filament", p.filament);
  if (p.colour) out.set("colour", p.colour);
  if (p.source) out.set("source", p.source);
  if (p.from) out.set("from", p.from);
  if (p.to) out.set("to", p.to);
  if (p.page > 1) out.set("page", String(p.page));
  if (p.run) out.set("run", p.run);
  if (p.wrapped != null) out.set("wrapped", p.wrapped === "now" ? "1" : String(p.wrapped));
  return out;
}

/** What to ask the server for: everything but the open drawer and wrap. */
export function historyQuery(p: HistoryParams): HistoryQuery {
  return {
    q: p.q.trim() || undefined,
    printer: p.printer ?? undefined,
    status: p.status ?? undefined,
    filament: p.filament ?? undefined,
    colour: p.colour ?? undefined,
    source: p.source ?? undefined,
    from: p.from ?? undefined,
    to: p.to ?? undefined,
    page: p.page,
  };
}

export const isFiltered = (p: HistoryParams) => Boolean(p.q.trim() || p.printer || p.status || p.filament || p.colour || p.source || p.from || p.to);

/** Changing what is listed starts again at page 1. */
const RESETS_PAGE: Array<keyof HistoryParams> = ["q", "printer", "status", "filament", "colour", "source", "from", "to"];

export function useHistoryParams() {
  const [sp, setSp] = useSearchParams();
  const params = useMemo(() => readHistoryParams(sp), [sp]);
  const set = useCallback(
    (patch: Partial<HistoryParams>, { replace = false }: { replace?: boolean } = {}) =>
      setSp(
        (prev) => {
          const now = readHistoryParams(prev);
          const next = { ...now, ...patch };
          if (RESETS_PAGE.some((k) => k in patch && patch[k] !== now[k]) && patch.page === undefined) next.page = 1;
          return writeHistoryParams(next);
        },
        { replace },
      ),
    [setSp],
  );
  return { params, set, filtered: isFiltered(params) };
}
