import { useId } from "react";

import { Tag } from "@client/ui/badge";
import { INK_CSS, InkScope, useBoil, type Pt } from "@client/ui/scene/ink";
import type { AmsTray } from "@shared/printer-state";

import { CSS } from "./art/common";
import { SpoolFace } from "./art/parts";
import { slotName } from "./words";

const SLIP: Pt = [1.2, 1];
const SIZE = 40;

/** One slot's spool, face on, in the printer drawing's hand: wound as thick as what is left, turning while it feeds. */
function TraySpool({ tray, turning }: { tray: AmsTray; turning: boolean }) {
  const id = `pps${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const boil = useBoil(id, true);
  const spool = tray.type ? { colour: tray.colour, remain: tray.remain ?? null } : null;
  return (
    <svg aria-hidden viewBox={`0 0 ${SIZE} ${SIZE}`} className="ppsc ppsc-spot ppsc-live block size-16 flex-none overflow-visible">
      <style>{INK_CSS + CSS}</style>
      {boil.defs && <defs>{boil.defs}</defs>}
      <InkScope id={id} slip={SLIP}>
        <g filter={boil.filter}>
          <SpoolFace cx={SIZE / 2} cy={SIZE / 2} r={17} spool={spool} turning={turning} />
        </g>
      </InkScope>
    </svg>
  );
}

/** What is in each slot of the filament box, drawn as spools. */
export function Trays({ trays, using }: { trays: AmsTray[]; using: number | null }) {
  return (
    <div>
      <div className="mb-2 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">Loaded filament</div>
      <ul aria-label="Loaded filament" className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4">
        {trays.map((tray) => {
          const inUse = tray.index === using;
          return (
            <li
              key={tray.index}
              aria-label={`${slotName(tray, trays)}: ${tray.type ?? "empty"}${tray.type && tray.remain != null ? `, ${tray.remain}% left` : ""}${inUse ? ", in use" : ""}`}
              className={`px flex min-w-0 items-center gap-2.5 bg-well p-2.5 ${inUse ? "[--px-b:2px] [--px-c:var(--color-run)]" : "[--px-c:var(--color-rule)]"}`}
            >
              <TraySpool tray={tray} turning={inUse} />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center gap-1">
                  <span className="font-mono text-[0.76rem] font-semibold text-quiet">{slotName(tray, trays)}</span>
                  {inUse && <Tag className="!h-4 !px-1 !text-[0.66rem]">In use</Tag>}
                </span>
                <span className={`truncate text-[0.88rem] font-semibold ${tray.type ? "" : "text-faint"}`}>{tray.type ?? "Empty"}</span>
                {tray.type && tray.remain != null ? (
                  <span className="tnum text-[0.78rem] text-quiet">{tray.remain}% left</span>
                ) : tray.type ? (
                  <span className="text-[0.78rem] text-faint">—</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
