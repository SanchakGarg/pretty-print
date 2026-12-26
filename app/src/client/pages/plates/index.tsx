import { useMemo, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";

import { usePlates, usePrinters } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { SearchField } from "@client/ui/fields";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Select, Swatch } from "@client/ui/select";
import { Page } from "@client/ui/shell";
import { Card } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";

import { useSearchText } from "../all-prints/params";
import { ACTIVE, SHOWS, choicesFrom, inShow, isFiltered, plateMatches, summary, type PlateFilters, type Show } from "./filter";
import { NewPlateDialog } from "./new-plate";
import { PlateCard, PlateCardSkeleton } from "./plate-card";

const ANY = "any";

/** What a tab says when nothing in it matches the search and menus. */
const WITHIN: Record<Show, string> = { active: "on the go ", printed: "printed ", failed: "failed ", all: "" };

/** True on a phone-narrow screen, where the full-size tabs do not fit in one row. */
function useNarrow() {
  const query = "(max-width: 420px)";
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

/**
 * Every plate, as cards: what is on the go first, then what printed or
 * failed. Search and the menus narrow every tab; all of it lives in the
 * address bar (?show=printed&q=gear&material=PLA&colour=Black&printer=M-7K3Q).
 */
export default function Plates() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("show") as Show | null;
  const show: Show = asked && SHOWS.includes(asked) ? asked : "active";
  const menus = { material: params.get("material"), colour: params.get("colour"), printer: params.get("printer") };
  // One list, so every tab can be counted from it.
  const plates = usePlates();
  // Live printer news, for each card's print button (is the printer there, and free?).
  const printers = usePrinters();
  const printerOf = useMemo(() => new Map((printers.data ?? []).map((p) => [p.id, p])), [printers.data]);
  const narrow = useNarrow();
  const [making, setMaking] = useState(false);

  const set = (patch: Record<string, string | null>) =>
    setParams(
      (p) => {
        const out = new URLSearchParams(p);
        for (const [key, value] of Object.entries(patch)) {
          if (value) out.set(key, value);
          else out.delete(key);
        }
        return out;
      },
      { replace: true },
    );
  const [text, setText] = useSearchText(params.get("q") ?? "", (q) => set({ q: q || null }));
  // The search works as you type; the address bar catches up a moment later.
  const filters: PlateFilters = { q: text, ...menus };
  const filtered = isFiltered(filters);

  const list = plates.data ?? [];
  const choices = useMemo(() => choicesFrom(list, menus), [list, menus.material, menus.colour, menus.printer]);
  const found = useMemo(() => list.filter((p) => plateMatches(p, filters)), [list, text, menus.material, menus.colour, menus.printer]);
  const counts = useMemo(() => Object.fromEntries(SHOWS.map((s) => [s, found.filter((p) => inShow(s, p.status)).length])) as Record<Show, number>, [found]);
  const shown = useMemo(() => {
    const picked = found.filter((p) => inShow(show, p.status));
    // The server sends newest first; "on the go" sorts by how urgent, keeping that order within each.
    return show === "active" ? picked.sort((a, b) => ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status)) : picked;
  }, [found, show]);

  const pick = (next: Show) => set({ show: next === "active" ? null : next });
  const clear = () => {
    setText("");
    set({ q: null, material: null, colour: null, printer: null });
  };

  return (
    <Page
      title="Plates"
      scene="plates"
      lead={plates.data ? summary(plates.data) : plates.isPending ? "Getting the plates…" : undefined}
      actions={
        <Button kind="main" icon="plus" onClick={() => setMaking(true)}>
          New plate
        </Button>
      }
    >
      {plates.error && !plates.data ? (
        <Card className="p-6">
          <EmptyState
            art="error"
            title="Could not get the plates"
            action={
              <Button icon="refresh" busy={plates.isFetching && "Trying"} onClick={() => void plates.refetch()}>
                Try again
              </Button>
            }
          >
            {plates.error.message}
          </EmptyState>
        </Card>
      ) : plates.data && plates.data.length === 0 ? (
        <Card className="p-6">
          <EmptyState
            art="no-prints"
            title="No plates yet"
            action={
              <Button icon="plus" onClick={() => setMaking(true)}>
                New plate
              </Button>
            }
          >
            Pick prints for one with New plate, or tick parts in All prints and choose Add to plate.
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="mb-5 flex flex-col gap-3">
            <Tabs
              label="Show plates"
              size={narrow ? "s" : "m"}
              value={show}
              onChange={pick}
              className="self-start"
              items={[
                { value: "active", label: "Active", count: plates.data ? counts.active : undefined },
                { value: "printed", label: "Printed", count: plates.data ? counts.printed : undefined },
                { value: "failed", label: "Failed", count: plates.data ? counts.failed : undefined },
                { value: "all", label: "All", count: plates.data ? counts.all : undefined },
              ]}
            />
            <div className="flex flex-col gap-2.5 lg:flex-row lg:items-start">
              <SearchField value={text} onChange={setText} placeholder="Search by name, code, print or person" label="Search plates" className="lg:min-w-[14rem] lg:max-w-[24rem] lg:flex-1" />
              <div className="grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-start lg:flex-nowrap">
                <Select
                  label="Material"
                  hideLabel
                  className="sm:w-[10rem]"
                  value={menus.material ?? ANY}
                  onChange={(m) => set({ material: m === ANY ? null : m, colour: null })}
                  options={[{ value: ANY, label: "Any material" }, ...choices.materials]}
                />
                <Select
                  label="Colour"
                  hideLabel
                  className="sm:w-[11rem]"
                  value={menus.colour ?? ANY}
                  onChange={(c) => set({ colour: c === ANY ? null : c })}
                  options={[{ value: ANY, label: "Any colour" }, ...choices.colours.map((c) => ({ value: c.value, label: c.label, lead: <Swatch hex={c.hex} /> }))]}
                />
                <Select
                  label="Printer"
                  hideLabel
                  className="col-span-2 sm:w-[11rem]"
                  value={menus.printer ?? ANY}
                  onChange={(code) => set({ printer: code === ANY ? null : code })}
                  options={[{ value: ANY, label: "Any printer" }, ...choices.printers]}
                />
                {filtered && (
                  <Button kind="ghost" icon="x" onClick={clear} className="col-span-2 sm:col-span-1">
                    Clear filters
                  </Button>
                )}
              </div>
            </div>
          </div>
          {!plates.data ? (
            <ul className="m-0 grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 xl:grid-cols-3" aria-busy>
              {Array.from({ length: 6 }, (_, i) => (
                <li key={i}>
                  <PlateCardSkeleton />
                </li>
              ))}
            </ul>
          ) : shown.length === 0 ? (
            <Card className="p-6">
              {filtered ? (
                <EmptyState
                  art="no-results"
                  title="No plates match"
                  action={
                    <Button icon="x" onClick={clear}>
                      Clear filters
                    </Button>
                  }
                >
                  Nothing {WITHIN[show]}matches that. Try another name or code, or other filters.
                </EmptyState>
              ) : (
                <Nothing show={show} />
              )}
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
        </>
      )}
      <NewPlateDialog open={making} onClose={() => setMaking(false)} />
    </Page>
  );
}

function Nothing({ show }: { show: Show }) {
  switch (show) {
    case "active":
      return (
        <EmptyState art="queue-empty" title="Nothing active">
          Nothing to slice, send or print right now. Press New plate to make one.
        </EmptyState>
      );
    case "printed":
      return (
        <EmptyState art="no-results" title="Nothing printed yet">
          Plates show up here once they come off the printer.
        </EmptyState>
      );
    case "failed":
      return (
        <EmptyState art="queue-empty" title="No failed plates">
          Every plate so far has sliced and printed.
        </EmptyState>
      );
    case "all":
      return <EmptyState art="no-results" title="No plates" />;
  }
}
