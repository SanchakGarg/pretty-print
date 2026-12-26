import type { ComponentProps } from "react";

import { Badge, Tag } from "@client/ui/badge";
import { PercentBar } from "@client/ui/progress";
import type { PrinterView } from "@shared/api";

import type { PrinterArt, Spool } from "./art";
import { slotsOf } from "./art";
import { onPrinter, onlineOf, readingOf, type Doing } from "./words";

/** What the drawing of a printer is told, from what it says over the LAN (or, when it is silent, our record of the plate on it). */
export function drawingOf(printer: PrinterView): Pick<ComponentProps<typeof PrinterArt>, "look" | "accent" | "bed" | "doing" | "on" | "percent" | "thread" | "slots" | "spools" | "unplugged"> {
  const reading = readingOf(printer);
  const online = onlineOf(printer.live);
  const using = online?.trays.find((t) => t.index === online.trayNow);
  const plate = onPrinter(printer.job) ? printer.job : null;
  const printerBusy = reading.doing === "printing" || reading.doing === "paused";
  const doing: Doing = !online && plate ? (plate.status === "sending" ? "idle" : "printing") : reading.doing;
  const percent = (printerBusy ? online?.percent : plate?.progress?.percent) ?? 0;
  const spools: Array<Spool | null> | undefined = online?.toolheads?.map((t) => (t.filament ? { colour: t.filament.colour, remain: null } : null));
  return {
    look: printer.look,
    accent: printer.accent,
    bed: printer.bed,
    doing,
    on: reading.on,
    percent,
    thread: using?.colour ?? plate?.colourHex ?? null,
    slots: slotsOf(online?.trays, using),
    spools,
    unplugged: !printer.configured,
  };
}

/** The one word that says where a printer stands, and how far along a print is. */
export function tagOf(printer: PrinterView) {
  const online = onlineOf(printer.live);
  const state = online?.gcodeState ?? "";
  const plate = onPrinter(printer.job) ? printer.job : null;
  const percent = Math.round((online ? online.percent : plate?.progress?.percent) ?? 0);
  if (printer.maintenance.on) return { kind: "maintenance" as const, words: "Under maintenance" };
  if (["RUNNING", "PREPARE", "SLICING"].includes(state) || (!online && plate && plate.status === "printing")) return { kind: "printing" as const, words: `Printing ${percent}%`, percent };
  if (state === "PAUSE") return { kind: "paused" as const, words: `Paused ${percent}%`, percent };
  if (!printer.configured) return { kind: "unset" as const, words: "Not set up" };
  if (online) return { kind: "ready" as const, words: "Ready" };
  if (!printer.live || printer.live.connection === "connecting") return { kind: "connecting" as const, words: "Connecting" };
  return { kind: "offline" as const, words: "Offline" };
}

/**
 * A tiny lamp on top of a printer's drawing: green when it is ready, its
 * printing orange blinking while it prints, and a little pulled plug when it
 * is offline. Says nothing for a printer that is not set up.
 */
export function StatusLamp({ printer, className = "" }: { printer: PrinterView; className?: string }) {
  const tag = tagOf(printer);
  if (tag.kind === "unset") return null;
  const words = tag.words;
  const look = {
    ready: { colour: "var(--color-done)", blink: false },
    printing: { colour: "var(--color-run)", blink: true },
    paused: { colour: "var(--color-plan)", blink: false },
    connecting: { colour: "var(--color-wait)", blink: true },
    maintenance: { colour: "var(--color-part)", blink: false },
    offline: null,
  }[tag.kind];
  return (
    <span role="img" aria-label={words} title={words} className={`pointer-events-none inline-flex size-7 items-center justify-center ${className}`}>
      {look ? (
        <svg viewBox="0 0 24 24" className={`size-6 overflow-visible ${look.blink ? "motion-safe:animate-[pp-lamp_0.95s_ease-in-out_infinite_alternate]" : ""}`} aria-hidden>
          <circle cx="12" cy="12" r="10" fill={look.colour} opacity="0.28" />
          <circle cx="12" cy="12" r="5.6" fill={look.colour} stroke="var(--color-ink)" strokeWidth="1.8" />
          <circle cx="10.2" cy="10.2" r="1.5" fill="#fff" opacity="0.85" />
        </svg>
      ) : (
        // A pulled plug: the plug on the left, the socket on the right, a little spark of nothing between.
        <svg viewBox="0 0 28 24" className="h-6 w-7 overflow-visible" aria-hidden fill="none" stroke="var(--color-ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M1.5 17c3 0 3.5-5 6.5-5" />
          <rect x="7.5" y="8.5" width="5.5" height="7" rx="1.6" fill="var(--color-oops)" />
          <path d="M13 10.3h2.2M13 13.7h2.2" />
          <rect x="21" y="8.5" width="5.5" height="7" rx="1.6" fill="var(--color-card)" />
          <path d="M23 10.6v.1M23 13.3v.1" strokeWidth="2.2" />
          <path d="M17.6 5.5l.9 2M20.2 4.5l-.2 2.2M15.2 6.2l1.5 1.4" stroke="var(--color-oops)" strokeWidth="1.5" />
        </svg>
      )}
    </span>
  );
}

/** One tag for a printer, with a thin bar under it while it prints. `calm` hides the tags the lamp already says (ready, offline, connecting). */
export function PrinterTag({ printer, calm = false, className = "" }: { printer: PrinterView; calm?: boolean; className?: string }) {
  const tag = tagOf(printer);
  if (calm && (tag.kind === "ready" || tag.kind === "offline" || tag.kind === "connecting")) return null;
  const bar = tag.kind === "printing" || tag.kind === "paused" ? tag.percent : null;
  return (
    <span aria-live="polite" className={`flex min-w-0 flex-col items-start gap-1.5 ${bar !== null ? "w-full max-w-[11rem]" : ""} ${className}`}>
      {tag.kind === "maintenance" ? (
        <Badge tone="part" icon="warning">
          {tag.words}
        </Badge>
      ) : tag.kind === "printing" ? (
        <Badge tone="run" live>
          {tag.words}
        </Badge>
      ) : tag.kind === "paused" ? (
        <Badge tone="plan" icon="pause">
          {tag.words}
        </Badge>
      ) : tag.kind === "ready" ? (
        <Badge tone="done">{tag.words}</Badge>
      ) : tag.kind === "offline" ? (
        <Badge tone="off" icon="minus">
          {tag.words}
        </Badge>
      ) : tag.kind === "connecting" ? (
        <Badge tone="wait" live>
          {tag.words}
        </Badge>
      ) : (
        <Tag>{tag.words}</Tag>
      )}
      {bar !== null && <PercentBar percent={bar} className="!h-[8px] w-full" />}
    </span>
  );
}
