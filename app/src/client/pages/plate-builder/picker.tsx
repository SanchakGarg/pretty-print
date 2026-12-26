import { useMemo, useRef, useState } from "react";

import { Button } from "@client/ui/button";
import { NumberField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { FilamentChip, type Thumbable } from "@client/ui/part-thumb";
import type { PartView } from "@shared/api";

import { FileInput } from "../print/drop-zone";
import { extraNumbers } from "./copies";
import { JobSearch, useJobOffers } from "./job-search";
import { copiesWord, type KnownOffer, type PartOffer } from "./offers";

/** A part the plate could take more of, and which copy numbers are free. */
export type Offer = KnownOffer;
/** Copies to add: their numbers (past the quantity: extra ones), and the job's own numbers the part may use. */
export type Pick = { part: PartView; jobTitle: string; numbers: number[]; pool: number[] };

/** Extra copies of one part at a time, at most. */
const MAX_EXTRAS = 20;

type Props = {
  open: boolean;
  onClose: () => void;
  material: string;
  colourName: string;
  colourHex: string;
  /** The plate prints several colours (an H2C, a U1): any part in its material can go on. */
  anyColour?: boolean;
  /** Parts the builder already knows, with copies it could put back (removed ones). */
  known: Offer[];
  /** Copy numbers of a part already on any tab. */
  onBuilder: (partId: string) => ReadonlySet<number>;
  onAdd: (picks: Pick[]) => void;
  thumbOf: (part: PartView) => Thumbable;
  draw?: (thumb: Thumbable) => void;
  /** Makers and admins: put new files from this computer straight on the plate, in its filament. */
  onUpload?: (files: File[]) => Promise<boolean>;
};

/** Parts in this plate's filament to put on it: waiting copies first, and anything else as extra copies. */
export function Picker(props: Props) {
  const { open, onClose, material, colourName, colourHex, anyColour } = props;
  return (
    <Dialog open={open} onClose={onClose} title="Add parts" wide>
      <p className="mb-4 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.92rem] text-quiet">
        {anyColour ? (
          <>
            Any colour of <FilamentChip material={material} colourName={null} colourHex={colourHex} className="text-text" />: each part starts in the loaded spool nearest its colour. A part with nothing waiting goes on as extra copies.
          </>
        ) : (
          <>
            Prints in <FilamentChip material={material} colourName={colourName} colourHex={colourHex} className="text-text" /> only: a plate prints in one filament. A part with nothing waiting goes on as extra copies.
          </>
        )}
      </p>
      <Offers {...props} />
    </Dialog>
  );
}

type Chosen = { offer: PartOffer; jobTitle: string; count: number };

function Offers({ material, colourName, anyColour, known, onBuilder, onAdd, onClose, thumbOf, draw, onUpload }: Props) {
  const [q, setQ] = useState("");
  const files = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | false>(false);
  const upload = async (picked: File[]) => {
    if (!onUpload || !picked.length) return;
    // A STEP file is made into a mesh on the server, which takes a while: say so.
    setUploading(picked.some((f) => /\.(step|stp)$/i.test(f.name)) ? "Making meshes" : "Uploading");
    try {
      if (await onUpload(picked)) onClose();
    } finally {
      setUploading(false);
    }
  };
  const filament = useMemo(() => ({ material, colourName: anyColour ? "" : colourName }), [material, colourName, anyColour]);
  const { offers, query, more } = useJobOffers({ q, filament, known, taken: onBuilder });
  const [chosen, setChosen] = useState<ReadonlyMap<string, Chosen>>(new Map());

  const titleOf = new Map(offers.flatMap((j) => j.parts.map((p): [string, string] => [p.part.id, j.title])));
  const pick = (parts: PartOffer[], on: boolean) =>
    setChosen((before) => {
      const next = new Map(before);
      for (const offer of parts) {
        if (on) next.set(offer.part.id, { offer, jobTitle: titleOf.get(offer.part.id) ?? "", count: offer.free.length || 1 });
        else next.delete(offer.part.id);
      }
      return next;
    });
  const setCount = (id: string, count: number) =>
    setChosen((before) => {
      const had = before.get(id);
      return had ? new Map(before).set(id, { ...had, count }) : before;
    });

  const list = [...chosen.values()];
  const copies = list.reduce((sum, c) => sum + c.count, 0);
  const extras = list.reduce((sum, c) => sum + Math.max(0, c.count - c.offer.free.length), 0);

  const add = () => {
    onAdd(
      list.map(({ offer, jobTitle, count }) => {
        const own = offer.free.slice(0, count);
        const more = extraNumbers(offer.part.quantity, [...onBuilder(offer.part.id), ...own], count - own.length);
        return { part: offer.part, jobTitle, numbers: [...own, ...more], pool: offer.free };
      }),
    );
    setChosen(new Map());
    onClose();
  };

  return (
    <>
      <JobSearch
        q={q}
        onQ={setQ}
        query={query}
        offers={offers}
        more={more}
        empty={{ title: "Nothing to add", text: `No prints in ${anyColour ? material : `${material} · ${colourName}`} are in the queue or done.` }}
        picked={(id) => chosen.has(id)}
        onPick={pick}
        thumbOf={thumbOf}
        draw={draw}
        trail={(offer) => {
          const c = chosen.get(offer.part.id);
          if (!c) return <span className="tnum">{offer.standing}</span>;
          const extra = c.count - offer.free.length;
          return (
            <>
              <NumberField compact label={`Copies of ${offer.part.modelName}`} hideLabel value={c.count} min={1} max={offer.free.length + MAX_EXTRAS} onChange={(n) => setCount(offer.part.id, n)} />
              {extra > 0 && <span className="tnum mt-0.5">{offer.free.length ? `${extra} extra` : extra === 1 ? "1 extra copy" : `${extra} extra copies`}</span>}
            </>
          );
        }}
      />
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2.5">
        {onUpload && (
          <>
            <FileInput ref={files} onFiles={(picked) => void upload(picked)} />
            <Button kind="ghost" icon="upload" busy={uploading} onClick={() => files.current?.click()}>
              Upload files
            </Button>
          </>
        )}
        <span className="mr-auto text-[0.88rem] text-quiet">
          {copies ? `${copiesWord(copies)}${extras ? ` (${extras} extra)` : ""} from ${list.length} ${list.length === 1 ? "part" : "parts"}` : "Tick the parts to add"}
        </span>
        <Button kind="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button icon="plus" disabled={!copies} onClick={add}>
          Add to plate
        </Button>
      </div>
    </>
  );
}
