import { useRef, useState } from "react";
import { Link } from "react-router";

import { PlateBadge } from "@client/ui/badge";
import { IconButton } from "@client/ui/button";
import { useContextMenu } from "@client/ui/context-menu";
import { FilamentChips } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { PercentBar } from "@client/ui/progress";
import { Skeleton } from "@client/ui/surface";
import type { PlateView, PrinterView } from "@shared/api";

import { minutesLeft, objects } from "../plate/words";
import { PRINT_WORDS, plateCardMenu } from "./menu";
import { PlatePicture } from "./plate-picture";
import { printActionOf } from "./print-action";
import { PlatePrintButton, printBlocked } from "./print-button";
import { CAN_TAKE_APART, TakeApartDialog } from "./take-apart-dialog";

/**
 * One plate: its picture, name over its code, status, what it prints in and
 * on, how far along it is, and its one print button. The name is the link,
 * stretched over the whole card, so the button sits on top of it, never in it.
 */
export function PlateCard({
  plate,
  printer,
  printersLoading = false,
}: {
  plate: PlateView;
  printer?: PrinterView;
  printersLoading?: boolean;
}) {
  const titles = [...new Set(plate.items.map((i) => i.jobTitle))];
  const prints = titles.length;
  const progress = plate.progress;
  const printing = plate.status === "printing" || plate.status === "sending";
  const left = minutesLeft(progress?.remainingMinutes);
  const faded = plate.status === "cancelled";
  // Right-click: open it, press its print button, edit it, copy its code.
  const press = useRef<(() => void) | null>(null);
  const [asking, setAsking] = useState(false);
  const menu = useContextMenu(
    () => {
      const action = printActionOf(plate);
      return plateCardMenu(
        plate,
        action
          ? {
              ...PRINT_WORDS[action],
              run: () => press.current?.(),
              blocked: printBlocked(plate, printer, printersLoading),
            }
          : null,
      );
    },
    { label: plate.name },
  );

  return (
    <div
      {...menu}
      className={`px px-card px-card-hover group relative flex h-full flex-col text-text max-sm:flex-row has-[a:focus-visible]:[--px-b:2px] has-[a:focus-visible]:[--px-c:var(--color-link)] ${faded ? "opacity-75" : ""}`}
    >
      <div className="relative aspect-[4/3] overflow-hidden border-b border-rule bg-well max-sm:aspect-auto max-sm:min-h-[8rem] max-sm:w-[36%] max-sm:flex-none max-sm:border-b-0 max-sm:border-r">
        <PlatePicture plate={plate} />
      </div>
      {/* Above the stretched link, a sibling of it, so it never opens the plate. */}
      {CAN_TAKE_APART.has(plate.status) && (
        <>
          <span className="absolute right-2 top-2 z-20 opacity-0 transition-opacity group-hover:opacity-100 has-[:focus-visible]:opacity-100 [@media(hover:none)]:opacity-100">
            <IconButton
              icon="x"
              label={`Delete ${plate.name}`}
              title="Delete plate"
              size="s"
              kind="plain"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setAsking(true);
              }}
            />
          </span>
          <TakeApartDialog
            plate={plate}
            open={asking}
            onClose={() => setAsking(false)}
          />
        </>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 max-sm:gap-2.5 max-sm:p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link
              to={`/plates/${plate.code}`}
              className="block truncate text-[1.02rem] font-bold leading-tight text-text no-underline outline-none after:absolute after:inset-0 after:content-[''] group-hover:text-link"
              title={plate.name}
            >
              {plate.name}
            </Link>
            <div className="mt-0.5 font-mono text-[0.8rem] text-faint">
              {plate.code}
            </div>
            <div
              className="mt-1 truncate text-[0.88rem] text-quiet"
              title={titles.join(", ")}
            >
              {titles.length
                ? prints > 2
                  ? `${titles.slice(0, 2).join(", ")} and ${prints - 2} more`
                  : titles.join(", ")
                : "Nothing on it"}
            </div>
          </div>
          <PlateBadge status={plate.status} size="s" />
        </div>

        <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-rule/70 pt-3 text-[0.86rem] max-sm:gap-x-3 max-sm:pt-2.5">
          <FilamentChips filaments={plate.filaments} />
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <PixelIcon name="printer" size={12} className="text-quiet" />
            <span className="truncate font-semibold">{plate.printer.name}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 text-quiet">
            <PixelIcon name="cube" size={12} />
            <span className="tnum">{objects(plate.objectCount)}</span>
          </span>
        </div>

        {printing && (
          <div className="flex flex-col gap-1.5">
            <PercentBar percent={progress?.percent ?? 0} />
            <div className="tnum flex justify-between gap-3 text-[0.8rem] text-quiet">
              <span className="font-semibold text-text">
                {progress?.percent != null
                  ? `${Math.round(progress.percent)}%`
                  : plate.status === "sending"
                    ? "Sending"
                    : "Starting"}
              </span>
              {left && <span>{left}</span>}
            </div>
          </div>
        )}
        {plate.status === "failed" && (
          <p className="flex items-start gap-1.5 text-[0.84rem] leading-snug text-back-deep">
            <PixelIcon
              name="warning"
              size={12}
              className="mt-[3px] flex-none"
            />
            <span className="line-clamp-2">
              {plate.printError ??
                (plate.error ? "Slicing failed." : "It failed.")}
            </span>
          </p>
        )}
        {plate.status === "ready" && plate.sendError && (
          <p className="flex items-start gap-1.5 text-[0.84rem] leading-snug text-back-deep">
            <PixelIcon
              name="warning"
              size={12}
              className="mt-[3px] flex-none"
            />
            <span className="line-clamp-2">Not sent: {plate.sendError}</span>
          </p>
        )}
        {plate.sendQueued &&
          (plate.status === "slicing" || plate.status === "ready") && (
            <p className="flex items-start gap-1.5 text-[0.84rem] leading-snug text-quiet">
              <PixelIcon name="send" size={12} className="mt-[3px] flex-none" />
              <span>Goes to the {plate.printer.name} once sliced</span>
            </p>
          )}
        {/* Above the stretched link, so it presses itself and does not open the plate. */}
        <div className="pointer-events-none relative z-10 flex justify-end empty:hidden *:pointer-events-auto">
          <PlatePrintButton
            plate={plate}
            printer={printer}
            printersLoading={printersLoading}
            press={press}
          />
        </div>
      </div>
    </div>
  );
}

/** The same shape, grey, while the plates load. */
export function PlateCardSkeleton() {
  return (
    <div className="px px-card flex flex-col" aria-hidden>
      <div className="aspect-[4/3] border-b border-rule bg-well" />
      <div className="flex flex-col gap-3 p-4">
        <div className="flex justify-between gap-3">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-5 w-16" />
        </div>
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="mt-2 h-4 w-full" />
      </div>
    </div>
  );
}
