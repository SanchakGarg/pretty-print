import { useState } from "react";
import { Link } from "react-router";

import { IdChip } from "@client/ui/badge";
import { Card } from "@client/ui/surface";
import type { PrinterView } from "@shared/api";

import { PrinterAlerts } from "./alerts";
import { ArtFloor, PrinterArt } from "./art";
import { usePrinterMenu } from "./printer-menu";
import { EStop } from "./controls";
import { SetUp } from "./set-up";
import { PrinterTag, StatusLamp, drawingOf } from "./status";

/** One printer on the Printers page: its drawing, its name and one tag. The whole card opens its page. */
export function PrinterCard({ printer }: { printer: PrinterView }) {
  const [settingUp, setSettingUp] = useState(false);
  const menu = usePrinterMenu(printer, { onSetUp: () => setSettingUp(true) });
  return (
    <Card
      as="article"
      hover
      className="group relative flex h-full flex-col text-text has-[a:focus-visible]:[--px-b:2px] has-[a:focus-visible]:[--px-c:var(--color-link)]"
      {...menu}
    >
      <div className="ground relative flex h-[235px] flex-none items-end justify-center overflow-hidden lg:h-[304px]">
        <ArtFloor className="absolute inset-x-0 bottom-0 h-[24px] w-full" />
        <PrinterArt {...drawingOf(printer)} className="relative mb-[24px]" />
        <StatusLamp printer={printer} className="absolute left-3 top-3" />
      </div>
      <PrinterAlerts printer={printer} compact />
      <div className="flex items-start justify-between gap-4 border-t border-rule p-5">
        <div className="min-w-0">
          <h2 className="m-0 font-hand text-[1.7rem] leading-none">
            <Link to={`/printers/${printer.code}`} className="text-text no-underline outline-none after:absolute after:inset-0 after:content-[''] group-hover:text-link">
              {printer.name}
            </Link>
          </h2>
          <p className="mb-0 mt-1.5 text-[0.9rem] leading-snug text-quiet">{printer.model}</p>
          <IdChip code={printer.code} copy={false} className="mt-2" />
        </div>
        <div className="flex flex-none flex-col items-end gap-2">
          <PrinterTag printer={printer} calm />
          {/* Above the card's own link, so it stops rather than opens. */}
          <div className="relative z-10 flex items-center gap-1.5">
            <EStop printer={printer} />
          </div>
        </div>
      </div>
      <SetUp printer={printer} open={settingUp} onClose={() => setSettingUp(false)} />
    </Card>
  );
}
