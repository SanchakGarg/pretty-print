import { Popover } from "radix-ui";
import { createContext, useContext, useState, type ReactNode } from "react";

import { PixelIcon } from "./pixel/icons";
import { Spool3D } from "./spool";

/*
 * A plate's filaments as a row of small boxes, the way Bambu Studio lays
 * them out: each a little inked box holding its colour as a spool, with its
 * number on a tab in the corner, and one compact control under it (a profile
 * dropdown in the slicer, the nozzle or the spool it prints from in Send).
 * A click on the box opens what the caller gives it: the profile's colours,
 * or the spools loaded on the printer. Where the box prints from is said in
 * its tooltip only, to keep the row quiet. A box that can't be picked is
 * greyed, with the reason in its tooltip. Two boxes printing from one spool
 * get a little chain between them.
 *
 *   panel  the slicer's settings: narrow columns
 *   send   the send dialog: wider columns, a caption beside the spool
 *   bar    the paint bar: a row of chips, a click picks the colour
 */

export type SlotsSize = "panel" | "send" | "bar";

const SizeOf = createContext<SlotsSize>("panel");

/** The columns each size wraps into. */
const ROW: Record<SlotsSize, string> = {
  panel: "grid grid-cols-[repeat(auto-fill,minmax(4.5rem,5rem))] gap-x-1.5 gap-y-2.5",
  send: "grid grid-cols-[repeat(auto-fill,minmax(8.25rem,1fr))] gap-x-2.5 gap-y-3",
  bar: "flex flex-wrap items-center gap-1.5",
};

/** White or ink on a filament colour, whichever reads. */
export function inkOn(hex: string | null | undefined): string {
  const m = /^#?([0-9a-f]{6})/i.exec(hex ?? "");
  if (!m) return "var(--color-ink)";
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#2a2622" : "#fff";
}

/** The number tab in a box's corner, on the box's colour; grey on an empty box. */
function Tab({ n, colourHex, empty }: { n: number; colourHex: string | null; empty: boolean }) {
  return (
    <span
      aria-hidden
      className={`tnum absolute left-0 top-0 z-[1] grid h-[17px] min-w-[17px] place-items-center rounded-br-[6px] px-1 text-[0.7rem] font-bold leading-none shadow-[1.5px_1.5px_0_0_var(--color-ink)] ${empty ? "bg-(--ui-off) text-quiet" : ""}`}
      style={empty ? undefined : { background: colourHex ?? "var(--ui-off)", color: inkOn(colourHex) }}
    >
      {n}
    </span>
  );
}

/** The small square box for one filament: its number on its colour, and the colour as a spool. */
export function FilamentBox({ slot, colourHex, empty = false, size = 44 }: { slot: number; colourHex: string | null; empty?: boolean; size?: number }) {
  return (
    <span
      className={`px relative grid flex-none place-items-center overflow-hidden [--px-b:1.5px] [--px-r:8px] ${empty ? "bg-transparent [--px-c:var(--ui-off-edge)]" : "bg-well [--px-c:var(--color-ink)]"}`}
      style={{ width: size, height: size }}
    >
      <Spool3D colour={empty ? null : colourHex} empty={empty} size={size - 12} />
      <Tab n={slot} colourHex={colourHex} empty={empty} />
    </span>
  );
}

/** A row of filament boxes, and a + at the end to add one (when `onAdd` is given). */
export function FilamentSlots({ label, size = "panel", onAdd, addLabel = "Add a filament", children }: { label: string; size?: SlotsSize; onAdd?: () => void; addLabel?: string; children: ReactNode }) {
  return (
    <SizeOf.Provider value={size}>
      <div role="group" aria-label={label} className={ROW[size]}>
        {children}
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            aria-label={addLabel}
            title={addLabel}
            className={`grid cursor-pointer place-items-center rounded-[9px_4px_8px_5px/5px_8px_4px_9px] border-[1.5px] border-dashed border-faint/60 text-quiet outline-none transition-colors hover:border-ink hover:bg-text/[0.04] hover:text-text focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-link ${size === "bar" ? "size-10" : size === "panel" ? "h-9" : "h-12"}`}
          >
            <PixelIcon name="plus" size={14} />
          </button>
        )}
      </div>
    </SizeOf.Provider>
  );
}

type SlotProps = {
  /** The number on its tab (its slot, from 1). */
  n: number;
  colourHex: string | null;
  /** Nothing in it yet: an empty spool, a grey tab. */
  empty?: boolean;
  /** What it is and where it prints from, for the tooltip and screen readers. */
  title: string;
  /** Beside the spool (send, bar): its material and colour, say. */
  caption?: ReactNode;
  /** Picked: the brush's colour, in the paint bar. */
  on?: boolean;
  /** Why it can't be picked now: greyed, with this in its tooltip. */
  blocked?: string | null;
  /** Something is wrong with it: a red edge. */
  wrong?: boolean;
  /** What a click on it opens, given a way to close it again. */
  popover?: (close: () => void) => ReactNode;
  /** What the popover is, for screen readers. */
  popoverLabel?: string;
  /** Or what a click does, when it opens nothing. */
  onClick?: () => void;
  /** The one control under it. */
  control?: ReactNode;
  /** It shares its spool with a box not beside it: a chain on its corner, saying so. */
  linked?: string | null;
  /** It shares its spool with the box after it: a chain between the two, saying so. */
  joinNext?: string | null;
  /** A small × on its corner while hovered or focused (panel only): removes it, or says why it can't (`why`). */
  remove?: { label: string; why: string | null; onRemove: () => void };
};

/** One filament: its box, and the control under it. */
export function Slot({ n, colourHex, empty = false, title, caption, on = false, blocked = null, wrong = false, popover, popoverLabel, onClick, control, linked = null, joinNext = null, remove }: SlotProps) {
  const size = useContext(SizeOf);
  const [open, setOpen] = useState(false);
  const off = Boolean(blocked);
  const said = blocked ? `${title}. ${blocked}` : title;
  const opens = Boolean(popover) && !off;
  const bar = size === "bar";

  const look = on
    ? "bg-link-wash [--px-b:2.5px] [--px-c:var(--color-link)]"
    : off
      ? "cursor-not-allowed bg-(--ui-off) [--px-c:var(--ui-off-edge)]"
      : wrong
        ? "bg-back-wash [--px-c:var(--color-back)]"
        : empty
          ? "bg-transparent [--px-c:var(--ui-off-edge)]"
          : "bg-well [--px-c:var(--color-ink)]";
  const press = opens || (onClick && !off) ? "cursor-pointer hover:-translate-y-px hover:[--px-d:2px] hover:[--px-dc:var(--color-ink)] data-[state=open]:[--px-c:var(--color-link)] data-[state=open]:[--px-d:2px] data-[state=open]:[--px-dc:var(--color-link)]" : "";

  const box = (
    <button
      type="button"
      title={said}
      aria-label={said}
      aria-pressed={onClick ? on : undefined}
      aria-disabled={off || undefined}
      onClick={opens ? undefined : () => !off && onClick?.()}
      className={`px group/slot relative flex min-w-0 items-center outline-none [--px-b:1.5px] [--px-r:8px] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-link ${look} ${press} ${
        bar ? "h-10 gap-1.5 pl-5 pr-2.5" : caption ? "h-12 w-full gap-2 pl-5 pr-2" : size === "panel" ? "h-9 w-full justify-center" : "h-12 w-full justify-center"
      }`}
    >
      <Tab n={n} colourHex={colourHex} empty={empty} />
      <Spool3D colour={empty ? null : colourHex} empty={empty} size={bar ? 30 : size === "panel" ? 26 : 34} className={off ? "opacity-45 grayscale" : ""} />
      {caption && <span className={`flex min-w-0 flex-col text-left leading-tight ${off ? "text-faint" : ""}`}>{caption}</span>}
      {opens && <PixelIcon name="down" size={9} className="absolute bottom-1 right-1 text-quiet transition-transform group-data-[state=open]/slot:rotate-180" />}
      {linked && <Chain words={linked} corner />}
    </button>
  );

  return (
    <div className={`group/box relative flex min-w-0 flex-col gap-1.5 ${bar ? "flex-none" : ""}`}>
      {opens ? (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>{box}</Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={6}
              collisionPadding={12}
              aria-label={popoverLabel ?? title}
              className="px px-card z-[60] flex max-w-[min(92vw,19rem)] flex-col gap-2.5 p-3 outline-none [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-ink)] motion-safe:animate-[px-rise_140ms_ease-out]"
            >
              {popover!(() => setOpen(false))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : (
        box
      )}
      {joinNext && <Chain words={joinNext} />}
      {remove && size === "panel" && <RemoveX {...remove} />}
      {control && !bar && <div className="min-w-0">{control}</div>}
    </div>
  );
}

/** The × on a box's corner: shown while the box is hovered or the × focused; greyed with the reason when it can't. */
function RemoveX({ label, why, onRemove }: { label: string; why: string | null; onRemove: () => void }) {
  const said = why ? `${label}: ${why}` : label;
  return (
    <button
      type="button"
      title={said}
      aria-label={said}
      aria-disabled={Boolean(why) || undefined}
      onClick={() => !why && onRemove()}
      className={`pointer-events-none absolute -right-1.5 -top-1.5 z-[3] grid size-[18px] place-items-center rounded-full border-[1.5px] bg-card opacity-0 outline-none transition-opacity group-hover/box:pointer-events-auto group-hover/box:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-link ${
        why ? "cursor-not-allowed border-(--ui-off-edge) text-faint" : "cursor-pointer border-ink text-text hover:border-back hover:bg-back-wash hover:text-back-deep"
      }`}
    >
      <PixelIcon name="x" size={9} />
    </button>
  );
}

/** The chain between two boxes on one spool (in the gap after this one), or on a box's corner. */
function Chain({ words, corner = false }: { words: string; corner?: boolean }) {
  return (
    <span
      title={words}
      className={`absolute z-[2] grid size-[18px] place-items-center rounded-full border-[1.5px] border-ink bg-card text-text ${corner ? "-right-1.5 -top-1.5" : "top-[15px] right-[-13px]"}`}
    >
      <PixelIcon name="link" size={10} />
      <span className="sr-only">{words}</span>
    </span>
  );
}

/** A small heading in a slot's popover. */
export const SlotHeading = ({ children }: { children: ReactNode }) => <span className="text-[0.72rem] font-semibold uppercase tracking-[0.06em] text-faint">{children}</span>;

/** The reasons some choices in a popover are greyed, once each, under them. */
export function Reasons({ reasons }: { reasons: readonly string[] }) {
  if (reasons.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 border-t-2 border-dashed border-rule p-0 pt-2.5">
      {reasons.map((r) => (
        <li key={r} className="flex items-start gap-1.5 text-[0.76rem] leading-snug text-quiet">
          <PixelIcon name="warning" size={11} className="mt-[2px] flex-none" />
          {r}
        </li>
      ))}
    </ul>
  );
}
