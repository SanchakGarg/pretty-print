import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";

import type { RunView } from "@shared/history";
import { dayIn } from "@shared/history-stats";
import { useHistory } from "@client/lib/history";
import { Button } from "@client/ui/button";
import { DataTable } from "@client/ui/data-table";
import { EmptyState } from "@client/ui/scene";
import { Page } from "@client/ui/shell";
import { Card } from "@client/ui/surface";

import { useSearchText } from "@client/pages/all-prints/params";

import { historyQuery, useHistoryParams } from "./params";
import { RunDrawer } from "./run-drawer";
import { HistoryStatsSection } from "./stats";
import { historyColumns } from "./table";
import { Toolbar } from "./toolbar";
import { rangeLine } from "./words";

const NO_ROWS: RunView[] = [];

/** The wrap's cards only load once someone opens it. */
const WrappedDialog = lazy(() => import("@client/pages/wrapped/dialog"));

/** Durations of prints still going tick on between live updates. */
function useNow(every = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/**
 * Admins: every print on every printer, newest first, whether it was sent
 * from the portal or started on the printer itself. Prints going now show
 * their progress live.
 */
export default function History() {
  const navigate = useNavigate();
  const { params, set, filtered } = useHistoryParams();
  const [text, setText] = useSearchText(params.q, (q) => set({ q }, { replace: true }));
  const query = useMemo(() => historyQuery(params), [params]);
  const statsQuery = useMemo(() => {
    const { page: _page, ...rest } = query;
    return rest;
  }, [query]);
  const history = useHistory(query);
  const rows = history.data?.runs ?? NO_ROWS;
  const pageSize = history.data?.pageSize ?? 50;
  const pages = history.data ? Math.max(1, Math.ceil(history.data.total / pageSize)) : 1;
  const now = useNow();
  const columns = useMemo(() => historyColumns(now), [now]);
  const top = useRef<HTMLDivElement>(null);

  // Opened from the button, Back closes the wrap; opened from a link, closing just drops it from the address.
  const openedHere = useRef(false);
  const [wrapLoaded, setWrapLoaded] = useState(params.wrapped != null);
  const openWrapped = () => {
    openedHere.current = true;
    setWrapLoaded(true);
    set({ wrapped: "now" });
  };
  const closeWrapped = () => {
    if (openedHere.current) {
      openedHere.current = false;
      navigate(-1);
    } else set({ wrapped: null }, { replace: true });
  };
  useEffect(() => {
    if (params.wrapped != null) setWrapLoaded(true);
    else openedHere.current = false;
  }, [params.wrapped]);

  // A page past the end (the list shrank, or an old link): go to the last one.
  useEffect(() => {
    if (history.data && !history.isPlaceholderData && params.page > pages) set({ page: pages }, { replace: true });
  }, [history.data, history.isPlaceholderData, params.page, pages, set]);

  const clearFilters = () => {
    setText("");
    set({ q: "", printer: null, status: null, filament: null, colour: null, source: null, from: null, to: null });
  };

  const openRun = (run: RunView) => {
    if (run.source === "portal" && run.plateCode) navigate(`/plates/${encodeURIComponent(run.plateCode)}`);
    else set({ run: run.id }, { replace: true });
  };

  const goPage = (page: number) => {
    set({ page });
    top.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const empty = filtered ? (
    <EmptyState
      art="no-results"
      title="No prints match"
      size="s"
      action={
        <Button icon="x" onClick={clearFilters}>
          Clear filters
        </Button>
      }
    >
      Try another search, printer or date.
    </EmptyState>
  ) : (
    <EmptyState art="queue-empty" title="No prints yet" size="s">
      Every print on every printer shows up here, sent from the portal or started on the printer.
    </EmptyState>
  );

  return (
    <Page
      title="History"
      lead="Every print on every printer, from the portal or started on the printer."
      scene="prints"
      wide
      actions={
        <Button kind="main" icon="sparkle" onClick={openWrapped} aria-haspopup="dialog">
          Wrapped {dayIn(new Date()).slice(0, 4)}
        </Button>
      }
    >
      {!(history.error && !history.data) && <HistoryStatsSection query={statsQuery} />}

      {/* A clear break between the charts and the list, then search and filters right above the table (they still shape the stats too). */}
      <div ref={top} className="mt-2 flex scroll-mt-6 items-center gap-3 border-t-2 border-ink/80 pt-5">
        <h2 className="m-0 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">Every print</h2>
        <span className="tnum text-[0.84rem] text-quiet">{history.data ? `${history.data.total}` : ""}</span>
      </div>
      <Toolbar params={params} text={text} onText={setText} set={(patch) => set(patch)} filtered={filtered} onClear={clearFilters} firstStartedAt={history.data?.firstStartedAt} />

      {history.error && !history.data ? (
        <Card className="p-6">
          <EmptyState
            art="error"
            title="The history did not load"
            action={
              <Button icon="refresh" onClick={() => void history.refetch()} busy={history.isFetching && "Trying"}>
                Try again
              </Button>
            }
          >
            {history.error.message}
          </EmptyState>
        </Card>
      ) : (
        <div className={`transition-opacity ${history.isPlaceholderData ? "opacity-60" : ""}`} aria-busy={history.isFetching || undefined}>
          <DataTable
            caption="Print history"
            minWidth="48rem"
            rows={rows}
            rowKey={(r) => r.id}
            columns={columns}
            loading={history.isPending}
            empty={empty}
            active={params.run}
            onRowClick={openRun}
          />
          {history.data && rows.length > 0 && (
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="tnum text-[0.86rem] text-quiet">{rangeLine(history.data.page, pageSize, history.data.total)}</p>
              {pages > 1 && (
                <div className="flex gap-2">
                  <Button size="s" icon="left" onClick={() => goPage(params.page - 1)} disabled={params.page <= 1}>
                    Back
                  </Button>
                  <Button size="s" trail="right" onClick={() => goPage(params.page + 1)} disabled={params.page >= pages}>
                    Next
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {wrapLoaded && (
        <Suspense fallback={null}>
          <WrappedDialog open={params.wrapped != null} year={params.wrapped === "now" ? null : params.wrapped} onYear={(y) => set({ wrapped: y }, { replace: true })} onClose={closeWrapped} />
        </Suspense>
      )}

      <RunDrawer id={params.run} seed={rows.find((r) => r.id === params.run)} onClose={() => set({ run: null }, { replace: true })} />
    </Page>
  );
}
