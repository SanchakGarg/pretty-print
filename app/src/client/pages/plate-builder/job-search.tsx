import { useEffect, useMemo, useState, type ReactNode } from "react";

import { useJobs } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { Checkbox, type Checked } from "@client/ui/checkbox";
import { Creature } from "@client/ui/creature";
import { SearchField } from "@client/ui/fields";
import { FilamentChip, PartThumb, ThumbStack, type Thumbable } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { EmptyState } from "@client/ui/scene";
import { Skeleton } from "@client/ui/surface";
import type { Person } from "@shared/api";
import type { FilamentKey } from "@shared/progress";

import { jobPicks, offerJobs, searchOffers, type JobOffer, type KnownOffer, type PartOffer } from "./offers";

/*
 * Find prints to put on a plate: search by part code, file, print or owner,
 * and tick parts. Each row is a print with its owner; a print with several
 * parts opens as a dropdown of them. Prints with copies waiting come first;
 * the rest can go on again as extra copies. Used by the plate builder's
 * "Add parts" (one filament) and the Plates page's "New plate" (every one).
 */

/** The jobs that can go on a plate, as offers, narrowed by the search. */
export function useJobOffers({ q, filament, known, taken }: { q: string; filament?: FilamentKey; known?: readonly KnownOffer[]; taken?: (partId: string) => ReadonlySet<number> }) {
  const query = useJobs({ scope: "all", status: "printable", material: filament?.material, colour: filament?.colourName || undefined, q: q.trim() || undefined, sort: "newest" });
  const offers = useMemo(() => searchOffers(offerJobs(query.data?.items ?? [], { filament, known, taken }), q), [query.data, filament, known, taken, q]);
  const more = query.data ? query.data.total - query.data.items.length : 0;
  return { offers, query, more };
}

type Props = {
  q: string;
  onQ: (q: string) => void;
  query: ReturnType<typeof useJobOffers>["query"];
  offers: JobOffer[];
  /** Prints the server has that this list does not show (past the first page). */
  more: number;
  /** Nothing to offer, with no search: what to say. */
  empty: { title: string; text: string };
  picked: (partId: string) => boolean;
  onPick: (parts: PartOffer[], on: boolean) => void;
  /** The end of a part's row: how many are waiting, or a copies box once it is picked. */
  trail: (offer: PartOffer) => ReactNode;
  /** Show each part's filament: the search spans every filament. */
  filaments?: boolean;
  thumbOf: (part: PartOffer["part"]) => Thumbable;
  draw?: (thumb: Thumbable) => void;
};

export function JobSearch({ q, onQ, query, offers, more, empty, ...rows }: Props) {
  const searching = q.trim() !== "";
  // Searching opens every print; a click flips one.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setFlipped(new Set()), [searching]);
  const isOpen = (code: string) => searching !== flipped.has(code);
  const flip = (code: string) =>
    setFlipped((s) => {
      const next = new Set(s);
      if (!next.delete(code)) next.add(code);
      return next;
    });

  return (
    <>
      <SearchField value={q} onChange={onQ} placeholder="Search by part, file, print or person" label="Search prints" className="mb-3" />
      <div className={`px max-h-[min(28rem,55dvh)] overflow-y-auto bg-card transition-opacity ${query.isPlaceholderData ? "opacity-60" : ""}`} aria-busy={query.isFetching || undefined}>
        {query.isPending && !offers.length ? (
          <div className="flex flex-col gap-2 p-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : query.isError && !offers.length ? (
          <EmptyState art="error" size="s" title="Could not load the prints" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
            {query.error.message}
          </EmptyState>
        ) : offers.length === 0 ? (
          <EmptyState art={searching ? "no-results" : "queue-empty"} size="s" title={searching ? "No prints match" : empty.title}>
            {searching ? "Try another name or code." : empty.text}
          </EmptyState>
        ) : (
          <ul className="m-0 list-none p-0">
            {offers.map((job) =>
              job.parts.length === 1 ? (
                <SingleRow key={job.code} job={job} offer={job.parts[0]!} {...rows} />
              ) : (
                <JobRows key={job.code} job={job} open={isOpen(job.code)} onFlip={() => flip(job.code)} {...rows} />
              ),
            )}
          </ul>
        )}
      </div>
      {more > 0 && offers.length > 0 && <p className="mt-2 text-[0.82rem] text-quiet">{more === 1 ? "1 more print" : `${more} more prints`} not shown. Search to find older ones.</p>}
    </>
  );
}

type RowProps = Pick<Props, "picked" | "onPick" | "trail" | "filaments" | "thumbOf" | "draw">;

/** The owner, with their creature. */
function Owner({ owner }: { owner: Person | null }) {
  if (!owner) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Creature seed={owner.avatar} size={24} still className="-my-1 flex-none" />
      <span className="truncate">{owner.name}</span>
    </span>
  );
}

const Dot = () => <span aria-hidden>·</span>;

/** A print with one part: a single row. */
function SingleRow({ job, offer, picked, onPick, trail, filaments, thumbOf, draw }: RowProps & { job: JobOffer; offer: PartOffer }) {
  const on = picked(offer.part.id);
  return (
    <li className={`flex items-center gap-3 border-b border-rule px-3 py-2 last:border-b-0 ${on ? "bg-link-wash/60" : ""}`}>
      <Checkbox checked={on} label={`Pick ${offer.part.modelName} from ${job.title}`} onChange={(next) => onPick([offer], next)} />
      <PartThumb part={thumbOf(offer.part)} size={40} draw={draw} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.9rem] font-semibold" title={job.title}>
          {job.title}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[0.8rem] text-quiet">
          <Owner owner={job.owner} />
          {job.owner && <Dot />}
          <span className="flex-none font-mono">{offer.part.code}</span>
          <Dot />
          <span className="truncate" title={offer.part.modelName}>
            {offer.part.modelName}
          </span>
        </div>
        {filaments && <FilamentChip material={offer.part.material} colourName={offer.part.colourName} colourHex={offer.part.colourHex} className="mt-0.5 text-[0.8rem]" />}
      </div>
      <div className="flex w-[8rem] flex-none flex-col items-end justify-center text-right text-[0.8rem] text-quiet">{trail(offer)}</div>
    </li>
  );
}

/** A print with several parts: its row opens to show them. */
function JobRows({ job, open, onFlip, picked, onPick, trail, filaments, thumbOf, draw }: RowProps & { job: JobOffer; open: boolean; onFlip: () => void }) {
  const on = job.parts.filter((p) => picked(p.part.id));
  const wanted = jobPicks(job);
  const checked: Checked = on.length === 0 ? false : wanted.every((p) => picked(p.part.id)) ? true : "some";
  const waiting = job.parts.reduce((n, p) => n + p.free.length, 0);
  const id = `parts-of-${job.code}`;
  return (
    <li className="border-b border-rule last:border-b-0">
      <div className={`flex items-center gap-3 px-3 py-2 ${on.length ? "bg-link-wash/60" : ""}`}>
        {/* Ticked at all: a click clears it. Not ticked: the parts with copies waiting, or every part. */}
        <Checkbox checked={checked} label={`Pick ${job.title}`} onChange={() => onPick(on.length ? job.parts : wanted, on.length === 0)} />
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onFlip} className="flex min-w-0 flex-1 items-center gap-3 text-left">
          <ThumbStack parts={job.parts.map((p) => thumbOf(p.part))} size={40} draw={draw} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[0.9rem] font-semibold" title={job.title}>
              {job.title}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-[0.8rem] text-quiet">
              <Owner owner={job.owner} />
              {job.owner && <Dot />}
              <span className="flex-none font-mono">{job.code}</span>
            </span>
          </span>
          <span className="flex w-[8rem] flex-none items-center justify-end gap-2 text-right text-[0.8rem] text-quiet">
            <span className="flex flex-col items-end">
              <span className="tnum font-semibold text-text">{job.parts.length} parts</span>
              <span className="tnum">{waiting ? `${waiting} ${waiting === 1 ? "copy" : "copies"} waiting` : on.length ? `${on.length} picked` : "Nothing waiting"}</span>
            </span>
            <PixelIcon name={open ? "up" : "down"} size={12} label={open ? "Hide its parts" : "Show its parts"} />
          </span>
        </button>
      </div>
      {open && (
        <ul id={id} className="m-0 list-none border-t border-dashed border-rule bg-well/50 p-0">
          {job.parts.map((offer) => {
            const pickedHere = picked(offer.part.id);
            return (
              <li key={offer.part.id} className={`flex items-center gap-3 py-1.5 pl-9 pr-3 ${pickedHere ? "bg-link-wash/60" : ""}`}>
                <Checkbox checked={pickedHere} label={`Pick ${offer.part.modelName}`} onChange={(next) => onPick([offer], next)} />
                <PartThumb part={thumbOf(offer.part)} size={36} draw={draw} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[0.88rem] font-semibold" title={offer.part.modelName}>
                    {offer.part.modelName}
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 text-[0.8rem] text-quiet">
                    <span className="flex-none font-mono">{offer.part.code}</span>
                    {filaments && (
                      <>
                        <Dot />
                        <FilamentChip material={offer.part.material} colourName={offer.part.colourName} colourHex={offer.part.colourHex} className="text-[0.8rem]" />
                      </>
                    )}
                  </div>
                </div>
                <div className="flex w-[8rem] flex-none flex-col items-end justify-center text-right text-[0.8rem] text-quiet">{trail(offer)}</div>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
