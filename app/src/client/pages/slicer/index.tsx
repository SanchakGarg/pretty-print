import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { usePlates, usePrinters } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Page } from "@client/ui/shell";
import { Card, Skeleton } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import type { JobView } from "@shared/api";

import { ACTIVE, inShow } from "../plates/filter";
import { PlateCard } from "../plates/plate-card";
import { Composer } from "../print/composer";

type Show = "active" | "done" | "all";

const inTab = (show: Show, status: Parameters<typeof inShow>[1]) => (show === "done" ? status === "printed" || status === "failed" : inShow(show, status));

/**
 * The Slicer, for makers and admins: drop your own files, then lay them out on
 * plates, slice and print, with no review. The files become one of your
 * prints, already in the queue. Your plates are listed beside it.
 */
export default function SlicerPage() {
  const go = useNavigate();
  // Every part's copies go on the builder at once, one tab per filament.
  const open = (job: JobView) => void go(`/plates/new?parts=${job.parts.map((p) => p.code).join(",")}`);

  return (
    <Page title="Slicer" lead="Lay out your own files on a plate, slice them and send them to a printer." scene="plates">
      <div className="grid items-start gap-x-8 gap-y-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Composer slicer onSent={open} />
        <MyPlates />
      </div>
    </Page>
  );
}

/** The right column: the plates you made, what is on the go first. */
function MyPlates() {
  const plates = usePlates({ mine: true, includeCancelled: true });
  // Live printer news, for each card's print button (is the printer there, and free?).
  const printers = usePrinters();
  const printerOf = useMemo(() => new Map((printers.data ?? []).map((p) => [p.id, p])), [printers.data]);
  const [show, setShow] = useState<Show>("active");

  const list = plates.data ?? [];
  const count = (s: Show) => list.filter((p) => inTab(s, p.status)).length;
  const shown = list.filter((p) => inTab(show, p.status));
  // The server sends newest first; "on the go" sorts by how urgent, keeping that order within each.
  if (show === "active") shown.sort((a, b) => ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status));

  return (
    <section aria-labelledby="my-plates" className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="my-plates" className="text-[1.15rem] font-bold">
          My plates
        </h2>
        {list.length > 0 && (
          <Tabs
            label="Show plates"
            size="s"
            value={show}
            onChange={setShow}
            items={[
              { value: "active", label: "Active", count: count("active") },
              { value: "done", label: "Done", count: count("done") },
              { value: "all", label: "All", count: count("all") },
            ]}
          />
        )}
      </div>

      {plates.isPending ? (
        <div className="flex flex-col gap-3.5" aria-busy>
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      ) : plates.isError ? (
        <Card className="px-4">
          <EmptyState
            art="error"
            size="s"
            title="Your plates did not load"
            action={
              <Button size="s" icon="refresh" onClick={() => void plates.refetch()}>
                Try again
              </Button>
            }
          >
            {plates.error.message}
          </EmptyState>
        </Card>
      ) : shown.length === 0 ? (
        <Card className="px-4">
          <EmptyState art={list.length ? "queue-empty" : "no-prints"} title={list.length ? "Nothing here" : "No plates yet"}>
            {list.length ? "None of your plates are in this tab." : "Add your files and press Build plate. Your plates show up here."}
          </EmptyState>
        </Card>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-4 p-0">
          {shown.map((plate) => (
            <li key={plate.id} className="min-w-0">
              <PlateCard plate={plate} printer={printerOf.get(plate.printer.id)} printersLoading={printers.isPending} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
