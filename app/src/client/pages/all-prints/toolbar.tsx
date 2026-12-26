import { useEffect, useRef } from "react";

import type { JobSort } from "@shared/api";
import { FILAMENTS, filamentById } from "@shared/filaments";
import { JOB_FILTER_LABEL, JOB_FILTER_TABS, type JobFilter } from "@shared/progress";
import { useFilaments } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { SearchField } from "@client/ui/fields";
import { Select, Swatch } from "@client/ui/select";
import { Tabs } from "@client/ui/tabs";

import { SORTS, type ListParams } from "./params";

const ANY = "any";

/** Status tabs on top; search, material, colour and sort underneath. Stacks on phones. */
export function Toolbar({
  params,
  counts,
  text,
  onText,
  set,
  filtered,
  onClear,
}: {
  params: ListParams;
  counts: Record<JobFilter, number> | undefined;
  text: string;
  onText: (q: string) => void;
  set: (patch: Partial<ListParams>) => void;
  filtered: boolean;
  onClear: () => void;
}) {
  useFilaments();
  const colours = filamentById(params.material)?.colours ?? null;
  const tabs = useRef<HTMLDivElement>(null);
  // On a phone the tabs scroll sideways: keep the chosen one in sight.
  useEffect(() => {
    const list = tabs.current?.querySelector<HTMLElement>("[role=tablist]");
    const on = list?.querySelector<HTMLElement>("[aria-selected=true]");
    if (!list || !on) return;
    if (on.offsetLeft < list.scrollLeft || on.offsetLeft + on.offsetWidth > list.scrollLeft + list.clientWidth) list.scrollLeft = on.offsetLeft - 16;
  }, [params.filter]);
  return (
    <div ref={tabs} className="mb-4 flex flex-col gap-3">
      <Tabs label="Status" value={params.filter} onChange={(filter) => set({ filter })} className="self-start" items={JOB_FILTER_TABS.map((f) => ({ value: f, label: JOB_FILTER_LABEL[f], count: counts?.[f] }))} />
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-start">
        <SearchField value={text} onChange={onText} placeholder="Search by person, print or code" label="Search prints" className="lg:min-w-[14rem] lg:max-w-[24rem] lg:flex-1" />
        <div className="grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-start lg:flex-nowrap">
          <Select
            label="Material"
            hideLabel
            className="sm:w-[10rem]"
            value={params.material ?? ANY}
            onChange={(m) => set({ material: m === ANY ? null : m })}
            options={[{ value: ANY, label: "Any material" }, ...FILAMENTS.map((f) => ({ value: f.id, label: f.label }))]}
          />
          <Select
            label="Colour"
            hideLabel
            className="sm:w-[11.5rem]"
            locked={colours ? null : "Pick a material"}
            value={params.colour ?? ANY}
            onChange={(c) => set({ colour: c === ANY ? null : c })}
            options={[{ value: ANY, label: "Any colour" }, ...(colours ?? []).map((c) => ({ value: c.name, label: c.name, lead: <Swatch hex={c.hex} /> }))]}
          />
          <Select<JobSort> label="Sort" hideLabel className="col-span-2 sm:w-[10.5rem]" value={params.sort} onChange={(sort) => set({ sort })} options={SORTS} />
          {filtered && (
            <Button kind="ghost" icon="x" onClick={onClear} className="col-span-2 sm:col-span-1">
              Clear filters
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
