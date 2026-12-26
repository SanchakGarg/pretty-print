import { useEffect, useState } from "react";

import { useJobs, useMe } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { Creature } from "@client/ui/creature";
import { SearchField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { FilamentChip, PartThumb } from "@client/ui/part-thumb";
import { EmptyState } from "@client/ui/scene";
import { Skeleton } from "@client/ui/surface";
import type { JobView, PartView } from "@shared/api";

import { plural } from "./words";

/** A search box that waits for a pause in typing before it asks. */
function useSettled(value: string, ms = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/**
 * Use files you sent before in a new print: one row per file, newest print
 * first, with a search. Makers see only their own; admins see everyone's.
 * Rejected files are left out, since an admin turned them away.
 */
export function PastParts({ open, onClose, room, onAdd }: { open: boolean; onClose: () => void; room: number; onAdd: (parts: PartView[]) => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Use an earlier file" wide top>
      {open && <Body onClose={onClose} room={room} onAdd={onAdd} />}
    </Dialog>
  );
}

function Body({ onClose, room, onAdd }: { onClose: () => void; room: number; onAdd: (parts: PartView[]) => void }) {
  const admin = useMe().data?.role === "admin";
  const [q, setQ] = useState("");
  const asked = useSettled(q.trim());
  const query = useJobs({ scope: admin ? "all" : "mine", status: "all", q: asked || undefined, sort: "newest" });
  const [picked, setPicked] = useState<Map<string, PartView>>(new Map());

  const rows: { job: JobView; part: PartView }[] = (query.data?.items ?? []).flatMap((job) => job.parts.filter((p) => !p.rejected).map((part) => ({ job, part })));
  const more = query.data ? query.data.total - query.data.items.length : 0;
  const full = picked.size >= room;

  const flip = (part: PartView, on: boolean) =>
    setPicked((m) => {
      const next = new Map(m);
      if (on) next.set(part.id, part);
      else next.delete(part.id);
      return next;
    });

  return (
    <>
      <p className="mb-3 mt-0 text-[0.92rem] text-quiet">{admin ? "Any file sent before, by anyone." : "Files you sent before."} Each comes in as a new file you can set up again.</p>
      <SearchField value={q} onChange={setQ} placeholder="Search by file, print or code" label="Search earlier files" className="mb-3" />
      <div className={`px max-h-[min(28rem,55dvh)] overflow-y-auto bg-card transition-opacity ${query.isPlaceholderData ? "opacity-60" : ""}`} aria-busy={query.isFetching || undefined}>
        {query.isPending ? (
          <div className="flex flex-col gap-2 p-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : query.isError ? (
          <EmptyState art="error" size="s" title="Could not load your files" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
            {query.error.message}
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState art={asked ? "no-results" : "no-prints"} size="s" title={asked ? "No files match" : "No files yet"}>
            {asked ? "Try another name or code." : "Files you send show up here, to use again."}
          </EmptyState>
        ) : (
          <ul className="m-0 list-none p-0">
            {rows.map(({ job, part }) => {
              const on = picked.has(part.id);
              return (
                <li key={part.id} className={`flex items-center gap-3 border-b border-rule px-3 py-2 last:border-b-0 ${on ? "bg-link-wash/60" : ""}`}>
                  <Checkbox checked={on} disabled={!on && full} label={`Use ${part.modelName} from ${job.title}`} onChange={(next) => flip(part, next)} />
                  <PartThumb part={{ id: part.id, title: part.modelName, pictureUrl: part.pictureUrl, colourHex: part.colourHex }} size={40} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[0.9rem] font-semibold" title={part.modelName}>
                      {part.modelName}
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5 text-[0.8rem] text-quiet">
                      {admin && (
                        <>
                          <span className="inline-flex min-w-0 items-center gap-1">
                            <Creature seed={job.owner.avatar} size={22} still className="-my-1 flex-none" />
                            <span className="truncate">{job.owner.name}</span>
                          </span>
                          <span aria-hidden>·</span>
                        </>
                      )}
                      <span className="truncate" title={job.title}>
                        {job.title}
                      </span>
                      <span aria-hidden>·</span>
                      <span className="flex-none font-mono">{part.code}</span>
                    </div>
                  </div>
                  <FilamentChip material={part.material} colourName={part.colourName} colourHex={part.colourHex} className="hidden flex-none text-[0.8rem] sm:inline-flex" />
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {more > 0 && rows.length > 0 && <p className="mb-0 mt-2 text-[0.82rem] text-quiet">{plural(more, "more print")} not shown. Search to find older ones.</p>}
      {full && <p className="mb-0 mt-2 text-[0.82rem] text-quiet">That is as many files as one print takes.</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          kind="main"
          icon="plus"
          disabled={picked.size === 0}
          onClick={() => {
            onAdd([...picked.values()]);
            onClose();
          }}
        >
          {picked.size ? `Add ${plural(picked.size, "file")}` : "Add files"}
        </Button>
      </div>
    </>
  );
}
