import { useState, type DragEvent } from "react";

import { useArrangePrinters, usePrinters } from "@client/lib/api";
import { Button, ButtonLink } from "@client/ui/button";
import { EmptyState } from "@client/ui/scene";
import { Page } from "@client/ui/shell";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Card, Skeleton } from "@client/ui/surface";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";

import { PrinterCard } from "./printer-card";
import { onPrinter, onlineOf, summaryOf } from "./words";

/** The printers, what each is doing right now, and how Pretty Print reaches them. */
export default function Printers() {
  const printers = usePrinters();
  const [arranging, setArranging] = useState(false);

  const busy = (p: PrinterView) => {
    const live = onlineOf(p.live);
    return live ? ["RUNNING", "PREPARE", "SLICING", "PAUSE"].includes(live.gcodeState ?? "") : onPrinter(p.job);
  };

  const list = printers.data;
  return (
    <Page
      title="Printers"
      scene="printers"
      lead={list ? summaryOf(list, busy) : "\u00a0"}
      actions={
        <>
          {list && list.length > 1 && (
            <Button icon={arranging ? "check" : "grip"} kind={arranging ? "main" : "plain"} onClick={() => setArranging((on) => !on)}>
              {arranging ? "Done" : "Arrange"}
            </Button>
          )}
          <ButtonLink to="/printers/settings" icon="gear">
            Settings
          </ButtonLink>
        </>
      }
    >
      {printers.error && !list ? (
        <Card className="p-6">
          <EmptyState
            art="error"
            title="Could not get the printers"
            action={
              <Button icon="refresh" onClick={() => void printers.refetch()} busy={printers.isFetching && "Trying"}>
                Try again
              </Button>
            }
          >
            {printers.error.message}
          </EmptyState>
        </Card>
      ) : !list ? (
        <ul className="m-0 grid list-none gap-5 p-0 lg:grid-cols-2" aria-busy aria-label="Loading the printers">
          {[0, 1].map((i) => (
            <li key={i} className="px px-card flex flex-col">
              <Skeleton className="h-[235px] lg:h-[304px]" />
              <div className="flex flex-col gap-3 p-6">
                <Skeleton className="h-7 w-32" />
                <Skeleton className="h-4 w-56" />
                <Skeleton className="mt-3 h-16 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            </li>
          ))}
        </ul>
      ) : list.length === 0 ? (
        <Card className="p-6">
          <EmptyState
            art="no-results"
            title="No printers yet"
            action={
              <ButtonLink to="/printers/settings" kind="main" icon="plus">
                Add printers
              </ButtonLink>
            }
          >
            Add the printers your makerspace has in Settings.
          </EmptyState>
        </Card>
      ) : (
        <>
          {arranging && (
            <p className="mb-4 flex items-center gap-2 text-[0.92rem] text-quiet">
              <PixelIcon name="info" size={14} />
              Drag the printers, or use the arrows, into the order you want. Everyone sees this order.
            </p>
          )}
          <ul className="m-0 grid list-none items-start gap-5 p-0 lg:grid-cols-2 xl:grid-cols-3">
            {list.map((printer, index) =>
              arranging ? (
                <ArrangeItem key={printer.id} list={list} printer={printer} index={index} />
              ) : (
                <li key={printer.id} className="min-w-0 self-start">
                  <PrinterCard printer={printer} />
                </li>
              ),
            )}
          </ul>
        </>
      )}
    </Page>
  );
}

/** One printer while arranging: dragged onto another to take its place, or moved one step with the arrows. */
function ArrangeItem({ list, printer, index }: { list: PrinterView[]; printer: PrinterView; index: number }) {
  const arrange = useArrangePrinters();
  const toast = useToast();
  const [over, setOver] = useState(false);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= list.length || from === to) return;
    const codes = list.map((p) => p.code);
    const [code] = codes.splice(from, 1);
    codes.splice(to, 0, code!);
    arrange.mutate(codes, { onError: (error) => toast.oops(error) });
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const from = list.findIndex((p) => p.code === e.dataTransfer.getData("text/plain"));
    if (from >= 0) move(from, index);
  };
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", printer.code);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={`relative min-w-0 cursor-grab self-start active:cursor-grabbing ${over ? "outline-dashed outline-2 outline-offset-4 outline-text" : ""}`}
    >
      {/* The card stays as it is, but under a cover, so a click does not open it. */}
      <div aria-hidden className="pointer-events-none">
        <PrinterCard printer={printer} />
      </div>
      <div className="absolute inset-0 z-20 flex items-start justify-between gap-2 p-3">
        <span className="px flex items-center gap-1.5 bg-card px-2.5 py-1.5 text-[0.86rem] font-semibold">
          <PixelIcon name="grip" size={14} />
          {index + 1}. {printer.name}
        </span>
        <span className="flex gap-1.5">
          <Button size="s" icon="left" title={`Move ${printer.name} earlier`} disabled={index === 0 || arrange.isPending} onClick={() => move(index, index - 1)}>
            <span className="sr-only">Earlier</span>
          </Button>
          <Button size="s" icon="right" title={`Move ${printer.name} later`} disabled={index === list.length - 1 || arrange.isPending} onClick={() => move(index, index + 1)}>
            <span className="sr-only">Later</span>
          </Button>
        </span>
      </div>
    </li>
  );
}
