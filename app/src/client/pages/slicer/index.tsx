import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { usePlates, usePrinters } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { SearchField } from "@client/ui/fields";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Page } from "@client/ui/shell";
import { Card } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import type { JobView } from "@shared/api";

import { ACTIVE, inShow, plateMatches } from "../plates/filter";
import { PlateCard, PlateCardSkeleton } from "../plates/plate-card";
import { Composer } from "../print/composer";
import { MyPrints } from "../print/my-prints";

type Show = "active" | "done" | "all";

const inTab = (show: Show, status: Parameters<typeof inShow>[1]) => (show === "done" ? status === "printed" || status === "failed" : inShow(show, status));

/**
 * The Slicer: the home page for makers and admins, in place of Print. Drop
 * files (or use ones sent before), then either Build plate, which makes the
 * print already approved and opens it in the plate builder, or Add to queue,
 * which sends it for review like anyone's. Your prints sit beside it, your
 * plates under it, as cards.
 */
export default function SlicerPage() {
  const go = useNavigate();
  // The print just added to the queue, marked in My prints for a little while.
  const [fresh, setFresh] = useState<string | null>(null);
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => setFresh(null), 12_000);
    return () => clearTimeout(t);
  }, [fresh]);
  const sent = (job: JobView, plated: boolean) => {
    // Every part's copies go on the builder at once, one tab per filament.
    if (plated) void go(`/plates/new?parts=${job.parts.map((p) => p.code).join(",")}`);
    else setFresh(job.code);
  };

  return (
    <Page title="Slicer" lead="Build a plate from your files and print it, or add them to the queue for an admin to check." scene="plates">
      <div className="flex flex-col gap-10">
        <div className="grid items-start gap-x-8 gap-y-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Composer slicer onSent={sent} />
          <MyPrints fresh={fresh} />
        </div>
        <MyPlates />
      </div>
    </Page>
  );
}

/** Under the drop area: the plates you made, what is on the go first, with a search. */
function MyPlates() {
  const plates = usePlates({ mine: true });
  // Live printer news, for each card's print button (is the printer there, and free?).
  const printers = usePrinters();
  const printerOf = useMemo(() => new Map((printers.data ?? []).map((p) => [p.id, p])), [printers.data]);
  const [show, setShow] = useState<Show>("active");
  const [q, setQ] = useState("");

  const all = plates.data ?? [];
  const list = q.trim() ? all.filter((p) => plateMatches(p, { q, material: null, colour: null, printer: null })) : all;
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
        {all.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <SearchField value={q} onChange={setQ} placeholder="Search by name, code or print" label="Search my plates" className="w-full sm:w-[18rem]" />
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
          </div>
        )}
      </div>

      {plates.isPending ? (
        <ul className="m-0 grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 xl:grid-cols-3" aria-busy>
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <PlateCardSkeleton />
            </li>
          ))}
        </ul>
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
          <EmptyState art={all.length ? "queue-empty" : "no-prints"} title={all.length ? "Nothing here" : "No plates yet"}>
            {!all.length
              ? "Add your files and press Build plate. Your plates show up here."
              : q.trim()
                ? `None of your plates in this tab match “${q.trim()}”.`
                : "None of your plates are in this tab."}
          </EmptyState>
        </Card>
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 xl:grid-cols-3">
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
