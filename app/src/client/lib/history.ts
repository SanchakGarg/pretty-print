/**
 * The print history (admins): a page of runs, and one run in full. Keys sit
 * under "history", the live-update topic the server announces when a run
 * starts, moves or ends, so the list (and its progress bars) refetch on their own.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { CloudSignInState, HistoryPage, HistoryQuery, HistoryStats, HistoryStatsQuery, ImportInfo, ImportResult, RunDetail } from "@shared/history";
import type { WrappedYear } from "@shared/wrapped";

import { request } from "./api";

export const historyKeys = {
  all: ["history"] as const,
  list: (query: HistoryQuery) => ["history", "list", query] as const,
  run: (id: string) => ["history", "one", id] as const,
  stats: (query: HistoryStatsQuery) => ["history", "stats", query] as const,
  importInfo: (printer: string) => ["history", "import", printer] as const,
  wrapped: (year: number | null) => ["history", "wrapped", year] as const,
};

/** "?a=1&b=x" from the values that are set, or "". */
function search(query: HistoryQuery | HistoryStatsQuery) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") out.set(key, String(value));
  const text = out.toString();
  return text ? `?${text}` : "";
}

/** A page of runs, newest first. Keeps the last page on screen while the next loads. */
export const useHistory = (query: HistoryQuery) =>
  useQuery({
    queryKey: historyKeys.list(query),
    queryFn: ({ signal }) => request<HistoryPage>(`/history${search(query)}`, { signal }),
    placeholderData: keepPreviousData,
  });

/** One run with everything its printer reported. */
export const useRun = (id: string | null | undefined) =>
  useQuery({
    queryKey: historyKeys.run(id ?? ""),
    queryFn: ({ signal }) => request<RunDetail>(`/history/${encodeURIComponent(id!)}`, { signal }),
    enabled: Boolean(id),
  });

/** The tiles and charts over the same filters as the list (no page). Keeps the last numbers while new ones load. */
export const useHistoryStats = (query: HistoryStatsQuery, enabled = true) =>
  useQuery({
    queryKey: historyKeys.stats(query),
    queryFn: ({ signal }) => request<HistoryStats>(`/history/stats${search(query)}`, { signal }),
    placeholderData: keepPreviousData,
    enabled,
  });

/** The year in review: every printer's year rolled up. Under "history", so live print updates refresh it. `year` null asks for the current year. */
export const useWrapped = (year: number | null = null, enabled = true) =>
  useQuery({
    queryKey: historyKeys.wrapped(year),
    queryFn: ({ signal }) => request<WrappedYear>(`/wrapped${year != null ? `?year=${year}` : ""}`, { signal }),
    enabled,
  });

/** What "Get earlier history" can do for a printer, and the Bambu account signed in for it. */
export const useImportInfo = (printer: string, enabled = true) =>
  useQuery({
    queryKey: historyKeys.importInfo(printer),
    queryFn: ({ signal }) => request<ImportInfo>(`/history/import/${encodeURIComponent(printer)}`, { signal }),
    enabled,
  });

/** Bring in a printer's earlier prints. Everything under "history" refetches after. */
export function useImportHistory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (printer: string) => request<ImportResult>(`/history/import/${encodeURIComponent(printer)}`, { method: "POST" }),
    onSettled: () => client.invalidateQueries({ queryKey: historyKeys.all }),
  });
}

type CloudInput = { email: string; region: "global" | "china" } & ({ password: string } | { code: string });

/** Sign in to Bambu Cloud: the password first, then (usually) the code Bambu emails. */
export function useCloudSignIn() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CloudInput) => request<CloudSignInState>("code" in input ? "/history/cloud/code" : "/history/cloud/sign-in", { method: "POST", json: input }),
    onSuccess: (state) => {
      if (state.state === "signed-in") void client.invalidateQueries({ queryKey: ["history", "import"] });
    },
  });
}

/** Disconnect a saved Bambu Cloud account: it is forgotten for every printer. */
export function useCloudSignOut() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<{ ok: true }>(`/history/cloud/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSettled: () => client.invalidateQueries({ queryKey: ["history", "import"] }),
  });
}
