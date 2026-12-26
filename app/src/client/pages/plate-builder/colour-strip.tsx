import { PixelIcon } from "@client/ui/pixel/icons";
import { Spool3D } from "@client/ui/spool";
import type { PlateFilament } from "@shared/api";

import { slotOfSpool, type Spool } from "./filaments";

/*
 * The colours loaded on the printer, in a strip under the object tools: a
 * little spool per AMS tray, outside spool or toolhead, with what it holds and where.
 * What a click does depends on the printer and the tool:
 *   one     a one-nozzle printer: the spool becomes the plate's filament
 *   colours several nozzles: the picked objects print in it
 *   brush   painting colour: it is the brush's colour
 * Spools the plate can't use (a material no plate prints) are greyed, with the reason. The plate's own
 * filaments that no spool holds are left out: this strip is what is loaded, nothing else.
 */

export type StripMode = "one" | "colours" | "brush";

type Props = {
  spools: readonly Spool[];
  /** The plate's filaments, slot 1 first. */
  filaments: readonly PlateFilament[];
  mode: StripMode;
  /** The base slots of the objects picked ("colours"). */
  picked: readonly number[];
  /** How many objects are picked. */
  pickedCount: number;
  /** The brush's slot ("brush"). */
  brush: number;
  onSpool: (spool: Spool) => void;
  /** Why a spool can't be used on this plate, or null when it can (the builder decides: another material may join or switch it). */
  blocked: (spool: Spool) => string | null;
  /** bar: a row under the paint bar; panel: in the settings panel, under the nozzles. */
  place?: "bar" | "panel";
};

const SHAPE = "rounded-[9px_4px_8px_5px/5px_8px_4px_9px]";
const ON = "bg-flame-wash shadow-[inset_0_-3px_0_var(--color-flame)]";

export function ColourStrip({ spools, filaments, mode, picked, pickedCount, brush, onSpool, blocked, place = "bar" }: Props) {
  // Only what is really on the printer: a filament of the plate that no spool holds is not shown here as "not loaded".
  const several = mode !== "one";
  const markedSlot = (slot: number) => (mode === "brush" ? slot === brush : mode === "colours" ? picked.includes(slot) : slot === 1);
  const hint =
    mode === "one"
      ? "Click a spool to print this plate with it."
      : mode === "brush"
        ? "Click a colour to paint with it."
        : pickedCount
          ? `Click a colour for the ${pickedCount === 1 ? "picked object" : `${pickedCount} picked objects`}.`
          : "Pick objects, then click a colour for them.";
  const panel = place === "panel";
  return (
    <div
      className={panel ? "flex flex-wrap items-center gap-x-1 gap-y-1" : "flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-rule/60 px-2 py-1.5 sm:px-3"}
      role="group"
      aria-label="Colours on the printer"
    >
      <span className={panel ? "mb-1 flex basis-full items-center gap-1 text-[0.86rem] font-semibold" : "font-hand mr-1 flex items-center gap-1 text-[0.9rem] leading-none text-quiet"}>
        <PixelIcon name="spool" size={16} />
        Loaded
      </span>
      {spools.map((spool) => {
        if (!spool.type) return <EmptySlot key={spool.key} place={spool.place} />;
        const slot = slotOfSpool(filaments, spool);
        const on = slot > 0 && markedSlot(slot);
        const why = blocked(spool);
        return (
          <Chip
            key={spool.key}
            hex={spool.colourHex}
            top={spool.type ?? "?"}
            bottom={spool.place}
            slot={several && slot > 0 ? slot : null}
            on={on}
            why={why}
            title={`${spool.type ?? "Filament"} in ${spool.place}${slot && several ? `, colour ${slot} on this plate` : ""}`}
            onClick={() => onSpool(spool)}
          />
        );
      })}
      <span className={panel ? "mt-1 basis-full text-[0.8rem] leading-snug text-quiet" : "ml-auto hidden px-1 text-[0.78rem] leading-snug text-quiet @lg:inline"}>{hint}</span>
    </div>
  );
}

function Chip({ hex, top, bottom, slot, on, why, title, onClick }: { hex: string | null; top: string; bottom: string; slot: number | null; on: boolean; why: string | null; title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={why ? `${title}. ${why}` : title}
      aria-pressed={on}
      aria-disabled={Boolean(why) || undefined}
      onClick={() => !why && onClick()}
      className={`wiggle-on-hover relative inline-flex min-h-9 select-none items-center gap-1.5 ${SHAPE} px-1.5 py-1 text-left transition-colors ${why ? "cursor-not-allowed opacity-40" : on ? ON : "hover:bg-text/[0.06] active:bg-text/[0.1]"}`}
    >
      <span className="relative flex-none">
        <Spool3D colour={hex} size={40} />
        {slot !== null && (
          <span aria-hidden className="tnum absolute -right-1.5 -top-1.5 grid size-[15px] place-items-center rounded-full border-[1.5px] border-ink bg-card text-[0.6rem] font-bold leading-none text-text">
            {slot}
          </span>
        )}
      </span>
      <span className="flex flex-col leading-none">
        <span className="whitespace-nowrap text-[0.72rem] font-semibold">{top}</span>
        <span className="whitespace-nowrap text-[0.66rem] text-quiet">{bottom}</span>
      </span>
    </button>
  );
}

/** An AMS slot with nothing in it: it keeps its place so the slots read as they sit on the printer. */
function EmptySlot({ place }: { place: string }) {
  return (
    <span title={`${place} is empty`} className={`relative inline-flex min-h-9 select-none items-center gap-1.5 ${SHAPE} px-1.5 py-1 opacity-60`}>
      <Spool3D colour={null} empty size={40} />
      <span className="flex flex-col leading-none">
        <span className="whitespace-nowrap text-[0.72rem] font-semibold text-quiet">Empty</span>
        <span className="whitespace-nowrap text-[0.66rem] text-faint">{place}</span>
      </span>
    </span>
  );
}
