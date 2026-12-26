import { COLOUR_FAMILIES, type ColourFamily } from "@shared/colour-family";
import { FILAMENTS } from "@shared/filaments";
import { RUN_STATUSES, type RunSource, type RunStatus } from "@shared/history";
import { useFilaments, usePrinters } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { DateRange } from "@client/ui/date-picker";
import { longDay } from "@client/ui/date-logic";
import { SearchField } from "@client/ui/fields";
import { Select, Swatch } from "@client/ui/select";

import type { HistoryParams } from "./params";
import { RUN_LABEL } from "./words";

const ANY = "any";

/** Filament types printers commonly say, besides the ones people can ask for. */
const MORE_TYPES = ["ASA", "PLA-CF", "PETG-CF", "PA", "PC", "PVA"];

/** A date as the date field takes it, in this computer's time zone: "2026-12-23". */
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Search, printer, status, filament, colour, where it came from and the dates. Stacks on phones. */
export function Toolbar({
  params,
  text,
  onText,
  set,
  filtered,
  onClear,
  firstStartedAt,
}: {
  params: HistoryParams;
  text: string;
  onText: (q: string) => void;
  set: (patch: Partial<HistoryParams>) => void;
  filtered: boolean;
  onClear: () => void;
  /** Shown in From until a date is picked. */
  firstStartedAt?: string | null;
}) {
  const printers = usePrinters();
  useFilaments();
  const today = localDay(new Date());
  const printerOptions = (printers.data ?? []).map((p) => ({ value: p.code, label: p.name }));
  if (params.printer && !printerOptions.some((o) => o.value === params.printer)) printerOptions.push({ value: params.printer, label: params.printer });
  const types = [...new Set([...FILAMENTS.map((f) => f.id), ...MORE_TYPES, ...(params.filament ? [params.filament] : [])])];
  return (
    <div className="mb-4 flex flex-col gap-2.5">
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-start">
        <SearchField value={text} onChange={onText} placeholder="Search by print, file, person or plate" label="Search history" className="lg:min-w-[14rem] lg:max-w-[24rem] lg:flex-1" />
        <div className="grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-start">
          <Select
            label="Printer"
            hideLabel
            className="sm:w-[11rem]"
            value={params.printer ?? ANY}
            onChange={(v) => set({ printer: v === ANY ? null : v })}
            options={[{ value: ANY, label: "Any printer" }, ...printerOptions]}
          />
          <Select
            label="Status"
            hideLabel
            className="sm:w-[9.5rem]"
            value={params.status ?? ANY}
            onChange={(v) => set({ status: v === ANY ? null : (v as RunStatus) })}
            options={[{ value: ANY, label: "Any status" }, ...RUN_STATUSES.map((s) => ({ value: s, label: RUN_LABEL[s] }))]}
          />
          <Select
            label="Filament"
            hideLabel
            className="sm:w-[9.5rem]"
            value={params.filament ?? ANY}
            onChange={(v) => set({ filament: v === ANY ? null : v })}
            options={[{ value: ANY, label: "Any filament" }, ...types.map((t) => ({ value: t, label: t }))]}
          />
          <Select
            label="Colour"
            hideLabel
            className="sm:w-[9.5rem]"
            value={params.colour ?? ANY}
            onChange={(v) => set({ colour: v === ANY ? null : (v as ColourFamily) })}
            options={[{ value: ANY, label: "Any colour" }, ...COLOUR_FAMILIES.map((f) => ({ value: f.id, label: f.label, lead: <Swatch hex={f.swatch} /> }))]}
          />
          <Select
            label="Sent from"
            hideLabel
            className="sm:w-[10.5rem]"
            value={params.source ?? ANY}
            onChange={(v) => set({ source: v === ANY ? null : (v as RunSource) })}
            options={[
              { value: ANY, label: "Portal or printer" },
              { value: "portal", label: "Portal" },
              { value: "printer", label: "On the printer" },
            ]}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-2.5">
        <DateRange
          from={params.from}
          to={params.to}
          max={today}
          fromPlaceholder={firstStartedAt ? longDay(localDay(new Date(firstStartedAt))) : "The start"}
          toPlaceholder="Today"
          onChange={(r) => set({ from: r.from, to: r.to })}
        />
        {filtered && (
          <Button kind="ghost" icon="x" onClick={onClear}>
            Clear filters
          </Button>
        )}
      </div>
    </div>
  );
}
