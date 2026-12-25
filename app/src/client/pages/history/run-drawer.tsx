import { useRef } from "react";
import { Link } from "react-router";

import type { RunView } from "@shared/history";
import { RequestError } from "@client/lib/api";
import { useRun } from "@client/lib/history";
import { Tag } from "@client/ui/badge";
import { Drawer } from "@client/ui/overlay";
import { EmptyState } from "@client/ui/scene";
import { Fact, Skeleton } from "@client/ui/surface";

import { Filaments, Grams, RunStatus, dateLine } from "./table";
import { runLength } from "./words";

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * A print started on the printer itself: what the portal knows about it.
 */
export function RunDrawer({ id, seed, onClose }: { id: string | null; seed?: RunView; onClose: () => void }) {
  // Keep showing the last run while the drawer slides away.
  const last = useRef<string | null>(id);
  if (id) last.current = id;
  const shown = id ?? last.current;
  const query = useRun(shown);
  const run: RunView | undefined = query.data ?? (seed?.id === shown ? seed : undefined);

  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={run?.name ?? ""} kicker={run && <Tag>{run.source === "printer" ? "On the printer" : "Portal"}</Tag>}>
      {run ? (
        <div className="flex flex-col gap-6">
          <RunStatus run={run} />
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
            <Fact label="Printer">
              <Link to={`/printers/${encodeURIComponent(run.printer.code)}`} className="text-link hover:underline">
                {run.printer.name}
              </Link>
            </Fact>
            {run.source === "portal" && <Fact label="Sent by">{run.sentBy?.name ?? "—"}</Fact>}
            <Fact label="File">{run.file ? <span className="break-all font-mono text-[0.86rem]">{run.file}</span> : "—"}</Fact>
            <Fact label="Filament">
              <Filaments filaments={run.filaments} />
            </Fact>
            <Fact label="Grams">
              <Grams run={run} />
            </Fact>
            <Fact label="Started">{dateLine(run.startedAt)}</Fact>
            <Fact label="Ended">{run.endedAt ? dateLine(run.endedAt) : "—"}</Fact>
            <Fact label="Took">{runLength(run) ?? "—"}</Fact>
            {run.layer != null && <Fact label="Layer">{run.totalLayers ? `${run.layer} of ${run.totalLayers}` : run.layer}</Fact>}
            {run.error && (
              <div className="col-span-2">
                <Fact label="Error">
                  <span className="text-fail-deep">{run.error}</span>
                </Fact>
              </div>
            )}
            {(run.alerts ?? []).length > 0 && (
              <div className="col-span-2">
                <Fact label="The printer reported">
                  <ul className="m-0 list-none p-0">
                    {(run.alerts ?? []).map((a) => (
                      <li key={a.at + a.words} className="mt-0.5 leading-snug">
                        <span className="text-fail-deep">{a.words}</span>
                        <span className="ml-1.5 text-[0.8rem] text-quiet">
                          {timeOf(a.at)}
                          {a.code && <span className="ml-1.5 font-mono">{a.code}</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Fact>
              </div>
            )}
          </dl>

        </div>
      ) : query.error ? (
        <EmptyState art="error" title={query.error instanceof RequestError && query.error.status === 404 ? "This print is not here" : "This print did not load"} size="s">
          {query.error.message}
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-12 w-2/3" />
          <Skeleton className="h-24" />
          <Skeleton className="h-40" />
        </div>
      )}
    </Drawer>
  );
}
