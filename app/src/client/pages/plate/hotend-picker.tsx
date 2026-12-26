import { Popover } from "radix-ui";
import { useState } from "react";

import { PixelIcon } from "@client/ui/pixel/icons";
import { Spool3D } from "@client/ui/spool";
import { mm } from "@shared/nozzles";

import type { HotendOption } from "./send-rows";

/*
 * The H2C send dialog's filaments, as Bambu Studio lays them out: each
 * filament a small box (its slot number and its colour as a spool), and under
 * it a dropdown that opens on the printer's hotends drawn as nozzles: the
 * ones on the carriages first, each on its own (the left nozzle is fixed; the
 * rack's swap onto the right), then the rack's six slots in a 3 × 2 grid. Each shows its size and
 * kind; one this filament cannot use is greyed, with the reason.
 */

/** How many slots the H2C's rack has: drawn even when empty, so the grid reads as the rack. */
const RACK_SLOTS = 6;

type Look = "on" | "off" | "free" | "empty";

/** A hotend from the side: heatsink fins, the heater block, the nozzle tip. */
export function HotendDrawing({ look, size = 28 }: { look: Look; size?: number }) {
  const fill = look === "on" ? "var(--color-link)" : look === "off" || look === "empty" ? "var(--ui-off)" : "var(--color-card)";
  const block = look === "on" ? "var(--color-link)" : look === "off" || look === "empty" ? "var(--ui-off)" : "var(--color-part)";
  const line = look === "empty" ? "var(--ui-off-edge)" : "var(--color-ink)";
  const ink = { stroke: line, strokeWidth: 1.5, strokeLinejoin: "round" as const, vectorEffect: "non-scaling-stroke" as const };
  return (
    <svg aria-hidden viewBox="0 0 24 32" width={(size * 24) / 32} height={size} className={`block flex-none ${look === "empty" ? "opacity-60" : ""}`}>
      {look === "empty" ? (
        <rect x="4" y="3" width="16" height="22" rx="2.5" fill="none" {...ink} strokeDasharray="2.5 2" />
      ) : (
        <>
          {/* Heatsink, with its fins. */}
          <rect x="6" y="2" width="12" height="11" rx="1.5" fill={fill} {...ink} />
          <path d="M6 5.5H18M6 9H18" {...ink} fill="none" />
          {/* Heater block. */}
          <rect x="4" y="13" width="16" height="8" rx="1.5" fill={block} {...ink} />
          {/* Nozzle tip. */}
          <path d="M8.5 21H15.5L13 27.5Q12 29 11 27.5Z" fill={fill} {...ink} />
        </>
      )}
    </svg>
  );
}

/** White or ink on a filament colour, whichever reads. */
function inkOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})/i.exec(hex);
  if (!m) return "var(--color-ink)";
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#2a2622" : "#fff";
}

/** The small box for one filament: its slot number on its colour, and the colour as a spool. */
export function FilamentBox({ slot, colourHex, size = 44 }: { slot: number; colourHex: string; size?: number }) {
  return (
    <span className="px relative grid flex-none place-items-center overflow-hidden bg-well [--px-c:var(--color-ink)] [--px-b:1.5px] [--px-r:8px]" style={{ width: size, height: size }}>
      <Spool3D colour={colourHex} size={size - 12} />
      <span
        className="tnum absolute left-0 top-0 grid h-[18px] min-w-[18px] place-items-center rounded-br-[6px] px-1 text-[0.72rem] font-bold leading-none shadow-[1.5px_1.5px_0_0_var(--color-ink)]"
        style={{ background: colourHex, color: inkOn(colourHex) }}
      >
        {slot}
      </span>
    </span>
  );
}

const sizeWords = (o: Pick<HotendOption, "diameter">) => (o.diameter != null ? mm(o.diameter) : "size ?");

/** One hotend in the grid: a radio-like button with its drawing, size, kind and place. */
function HotendTile({ option, on, onPick }: { option: HotendOption; on: boolean; onPick: () => void }) {
  const off = Boolean(option.blocked);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      disabled={off}
      title={option.blocked ?? undefined}
      onClick={onPick}
      className={`px flex min-w-0 flex-col items-center gap-1 px-1.5 pb-1.5 pt-2 text-center outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-link ${
        on
          ? "bg-link-wash [--px-b:2.5px] [--px-c:var(--color-link)] [--px-r:8px]"
          : off
            ? "cursor-not-allowed bg-(--ui-off) [--px-c:var(--ui-off-edge)] [--px-r:8px]"
            : "cursor-pointer bg-card [--px-c:var(--color-ink)] [--px-d:2px] [--px-dc:var(--color-ink)] [--px-r:8px] hover:-translate-y-px hover:[--px-d:3px]"
      }`}
    >
      <HotendDrawing look={on ? "on" : off ? "off" : "free"} />
      <span className={`font-mono text-[0.8rem] font-semibold leading-none ${on ? "text-link" : off ? "text-faint" : ""}`}>{sizeWords(option)}</span>
      <span className={`max-w-full truncate text-[0.7rem] leading-none ${off ? "text-faint" : "text-quiet"}`}>{[option.name, option.kind].filter(Boolean).join(" · ")}</span>
      <span className="sr-only">{option.blocked ? `, can't be used: ${option.blocked}` : ""}</span>
    </button>
  );
}

/** A rack slot with no hotend in it. */
function EmptySlot({ n }: { n: number }) {
  return (
    <span className="px flex min-w-0 flex-col items-center gap-1 bg-transparent px-1.5 pb-1.5 pt-2 text-center [--px-c:var(--ui-off-edge)] [--px-r:8px]">
      <HotendDrawing look="empty" />
      <span className="text-[0.74rem] leading-none text-faint">Empty</span>
      <span className="text-[0.7rem] leading-none text-faint">Rack {n}</span>
    </span>
  );
}

const Heading = ({ children }: { children: string }) => <span className="text-[0.72rem] font-semibold uppercase tracking-[0.06em] text-faint">{children}</span>;

/**
 * The dropdown under a filament: shows the hotend picked, opens on all of them. Left before right, as they sit
 * on the machine; then the rack.
 */
export function HotendPicker({ options, chosen, onPick, label }: { options: HotendOption[]; chosen: HotendOption | undefined; onPick: (id: number) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const mounted = options.filter((o) => !o.rack).sort((a, b) => b.side - a.side);
  const rack = options.filter((o) => o.rack);
  const slots = Math.max(RACK_SLOTS, Math.ceil(rack.length / 3) * 3);
  const reasons = [...new Set(options.map((o) => o.blocked).filter((r): r is string => Boolean(r)))];
  const pick = (id: number) => {
    onPick(id);
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${chosen ? chosen.label : "none picked"}`}
          className={`px flex h-9 w-full min-w-0 cursor-pointer items-center gap-1.5 bg-card px-2 text-left outline-none [--px-c:var(--color-ink)] [--px-r:8px] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-link data-[state=open]:[--px-d:3px] data-[state=open]:[--px-dc:var(--color-link)] ${chosen ? "" : "bg-back-wash [--px-c:var(--color-back)]"}`}
        >
          {chosen ? (
            <>
              <HotendDrawing look="free" size={20} />
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span className="truncate font-mono text-[0.8rem] font-semibold">{sizeWords(chosen)}</span>
                <span className="truncate text-[0.7rem] text-quiet">{chosen.name}</span>
              </span>
            </>
          ) : (
            <span className="min-w-0 flex-1 truncate text-[0.8rem] font-semibold text-back-deep">No nozzle fits</span>
          )}
          <PixelIcon name="down" size={12} className="flex-none text-quiet" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={label}
          className="px px-card z-[60] flex w-[17.5rem] flex-col gap-3 p-3 outline-none [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-ink)] motion-safe:animate-[px-rise_140ms_ease-out]"
        >
          <div role="radiogroup" aria-label={label} className="flex flex-col gap-3">
            {mounted.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <Heading>On the toolhead</Heading>
                <div className="grid grid-cols-3 gap-2">
                  {mounted.map((o) => (
                    <HotendTile key={o.id} option={o} on={chosen?.id === o.id} onPick={() => pick(o.id)} />
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-col gap-1.5 border-t-2 border-dashed border-rule pt-2.5">
              <Heading>Rack</Heading>
              <div className="grid grid-cols-3 gap-2">
                {Array.from({ length: slots }, (_, i) => {
                  const o = rack[i];
                  return o ? <HotendTile key={o.id} option={o} on={chosen?.id === o.id} onPick={() => pick(o.id)} /> : <EmptySlot key={`empty-${i}`} n={i + 1} />;
                })}
              </div>
            </div>
          </div>
          {reasons.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 border-t-2 border-dashed border-rule p-0 pt-2.5">
              {reasons.map((r) => (
                <li key={r} className="flex items-start gap-1.5 text-[0.76rem] leading-snug text-quiet">
                  <PixelIcon name="warning" size={11} className="mt-[2px] flex-none" />
                  {r}
                </li>
              ))}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
