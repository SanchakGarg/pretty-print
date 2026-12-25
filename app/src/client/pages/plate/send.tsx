import { useEffect, useState, type ReactNode } from "react";

import { useMe, useSendPlate, useSlicePlate } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { Dialog } from "@client/ui/overlay";
import { FilamentChip } from "@client/ui/part-thumb";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Select, Swatch } from "@client/ui/select";
import { useToast } from "@client/ui/toast";
import type { PlateFilament, PlateView, PrinterView, SendInput, SendResult } from "@shared/api";
import { formatDuration, formatGrams } from "@shared/format";
import { H2_NOZZLE_NAMES, nozzleChoices, plateSize, sendProblem } from "@shared/nozzles";
import { mixupWords, nozzleMixup } from "@shared/plate-filaments";
import { family } from "@shared/tray-match";

import { ensurePrinterPicture } from "../plates/printer-picture";
import { SyncButton } from "../printers/sync-button";
import { filamentLines, hotendOptions, movesSide, sendInputFor, startHotend, zoneWords, type FilamentLine, type HotendOption } from "./send-rows";
import { loadStartChecks, saveStartChecks, type StartChecks } from "./start-checks";
import { printerProblem } from "./words";

export type SendFor = {
  /** What is being sent, shown before "needs": the plate's code, or its name before it has one. */
  what: ReactNode;
  filament: string;
  colourName: string;
  colourHex: string;
  /** The saved plate's code. */
  code?: string;
  /** The nozzle or toolhead it is sliced for (null: none chosen). Undefined for a plate not saved yet. */
  extruder?: number | null;
  /** The nozzle size it is for, when not the printer's own. */
  nozzle?: string | null;
  /** The nozzles that reach every part of it (null or missing: any); see plateReach. */
  reach?: number[] | null;
  /** Its picture, for the strip at the top. */
  pictureUrl?: string | null;
  /** Every filament it prints with, slot 1 first, as the plate builder decided (missing: its one filament). */
  filaments?: PlateFilament[];
  /** What the slicer predicted, once sliced. */
  grams?: number | null;
  seconds?: number | null;
};

const familyOf = (type: string) => family(type) ?? type;

/**
 * How a print starts, asked just before it goes. From the top: the plate
 * (picture, name, weight and time); the filaments it prints with, as decided
 * in the plate builder (the colour strip there picks the spools), each with
 * where it prints from and a line when that has changed since (a tray now
 * empty, or holding something else: change it on the plate); the start-up
 * checks, folded away; and the one big button. Nothing is picked here, but
 * on an H2C: like Bambu Studio, each filament gets a dropdown of the hotends
 * it can print with, the two on the carriages and the ones in the rack.
 * Moving a filament to the other side means slicing it again first, which
 * the server does. Used for a ready plate (send it now) and for "Send to
 * print" on one not sliced yet (slice it, then send it). The caller does the
 * sending; `error` is what the server said, shown in the box.
 */
export function SendOptionsDialog({
  open,
  onClose,
  title,
  plate,
  printer,
  confirm,
  icon = "send",
  busy,
  error,
  problem,
  footnote = "Check that the bed is empty before you start.",
  onSend,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  plate: SendFor;
  printer: PrinterView | undefined;
  confirm: string;
  icon?: IconName;
  busy: string | false;
  error: Error | null;
  /** A heads-up about the printer (busy, still connecting). */
  problem: string | null;
  footnote?: ReactNode;
  onSend: (options: SendInput) => void;
}) {
  // H2C: the hotend picked per filament slot, until someone picks the best stands.
  const [picked, setPicked] = useState<Record<number, number>>({});
  // The start-up checks come back as the person last left them.
  const me = useMe().data;
  const [checks, setChecks] = useState<StartChecks>(() => loadStartChecks(me?.id));
  const { bedLevelling, flowCali, timelapse } = checks;
  const check = (patch: Partial<StartChecks>) =>
    setChecks((now) => {
      const next = { ...now, ...patch };
      saveStartChecks(me?.id, next);
      return next;
    });

  useEffect(() => {
    if (!open) return;
    setPicked({});
    setChecks(loadStartChecks(me?.id));
  }, [open, me?.id]);

  const live = printer?.live?.connection === "online" ? printer.live : null;
  const view = printer && live ? printer : undefined;
  const bambu = printer?.link === "bambu";
  const choices = view ? nozzleChoices(view, live) : [];
  const many = choices.length >= 2;
  const filaments = filamentsFor(plate);
  const lines = printer ? filamentLines(printer, live, filaments) : filaments.map((f, i): FilamentLine => ({ slot: i + 1, filament: f, tray: f.tray, feeds: f.extruder, place: "", nearest: false, problem: null, warning: null }));
  // An H2C (a Bambu with two nozzles): each filament picks its hotend, as Bambu Studio has it.
  const h2c = Boolean(view && bambu && many);
  const needs = { size: view ? plateSize(view, plate) : "", reach: many ? plate.reach : null };
  const rows = lines.map((line) => {
    const options = h2c ? hotendOptions(live, needs, line.feeds, choices) : [];
    const id = options.some((o) => o.id === picked[line.slot] && !o.blocked) ? picked[line.slot]! : startHotend(options, line);
    const chosen = options.find((o) => o.id === id);
    return { line, options, chosen, moves: movesSide(line, chosen) };
  });
  const reslice = rows.some((r) => r.moves);
  const hotends = h2c ? rows.map((r) => (r.chosen ? { side: r.chosen.side, hotend: r.chosen.id } : null)) : undefined;
  const options = sendInputFor(lines, { bedLevelling, flowCali, timelapse }, plate.extruder, hotends);
  const noHotend = h2c && rows.some((r) => r.options.length > 0 && !r.chosen);
  // The server's own check, word for word, for the nozzle it will print with.
  // Kinds of filament may mix on a plate, but never on one nozzle.
  // One nozzle fed by an AMS: any colours, but one kind of filament.
  const oneNozzle = Boolean(printer) && !many && lines.length > 1;
  const mixup = h2c && hotends ? nozzleMixup(lines.map((l) => l.filament), hotends.map((h) => h?.side ?? null)) : oneNozzle ? nozzleMixup(lines.map((l) => l.filament), lines.map(() => 0)) : null;
  const blocker =
    (mixup ? mixupWords(mixup, oneNozzle ? "one nozzle" : `the ${H2_NOZZLE_NAMES[mixup.extruder]?.toLowerCase() ?? "same nozzle"}`) : null) ??
    (printer && plate.extruder !== undefined && !reslice && !h2c
      ? sendProblem(printer, { extruder: options.extruder ?? plate.extruder, nozzle: plate.nozzle, reach: plate.reach }, lines[0]?.tray ?? null, live)
      : null);
  const zone = many && plate.reach ? zoneWords(plate.reach, choices) : null;
  const cannot = Boolean(blocker) || lines.some((l) => l.problem) || noHotend;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width="40rem"
      title={title}
      footer={
        <>
          <Button kind="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button kind="main" size="l" icon={reslice ? "layers" : icon} busy={busy} disabled={cannot} title={blocker ?? lines.find((l) => l.problem)?.problem ?? undefined} onClick={() => onSend(options)} className="max-sm:flex-1">
            {reslice ? "Slice and send" : confirm}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <PlateStrip plate={plate} printer={printer} />

        {zone && <ZoneNote>{zone}</ZoneNote>}

        {h2c ? <HotendTable rows={rows} onPick={(slot, id) => setPicked((all) => ({ ...all, [slot]: id }))} /> : <FilamentList lines={lines} />}

        <MoreOptions checks={checks} onChange={check} bambu={printer ? bambu : true} />

        {error ? (
          <Notice tone="back" title="It was not sent">
            {error.message}
          </Notice>
        ) : blocker ? (
          <Notice tone="back">{blocker}</Notice>
        ) : problem ? (
          <Notice tone="run">{problem}</Notice>
        ) : reslice ? (
          <p className="m-0 text-[0.9rem] text-quiet">It is sliced again for the nozzles picked first, then starts by itself. Check that the bed is empty.</p>
        ) : (
          footnote && <p className="m-0 text-[0.9rem] text-quiet">{footnote}</p>
        )}
      </div>
    </Dialog>
  );
}

/** A plate's filaments for the dialog: its own list, or one made from its single filament (an older caller). */
const filamentsFor = (plate: SendFor): PlateFilament[] =>
  plate.filaments?.length
    ? plate.filaments
    : [{ material: plate.filament, colourName: plate.colourName, colourHex: plate.colourHex, profile: "", spoolColourId: null, tray: null, extruder: plate.extruder ?? null }];

/** "PLA · Red", and where it prints from. */
function FilamentName({ line }: { line: FilamentLine }) {
  const { filament, place, nearest } = line;
  return (
    <span className="flex min-w-0 flex-col leading-tight">
      <span className="truncate text-[0.9rem] font-semibold">
        {familyOf(filament.material)} <span className="font-normal text-quiet">· {filament.colourName}</span>
      </span>
      {place && (
        <span className="truncate text-[0.78rem] text-quiet">
          {place}
          {nearest ? " · nearest match" : ""}
        </span>
      )}
    </span>
  );
}

/** A filament's problem or heads-up, under it. */
function LineNote({ line }: { line: FilamentLine }) {
  const words = line.problem ?? line.warning;
  if (!words) return null;
  return (
    <p className={`m-0 flex items-start gap-1.5 text-[0.8rem] font-semibold leading-snug ${line.problem ? "text-back-deep" : "text-run-deep"}`}>
      <PixelIcon name="warning" size={12} className="mt-[2px] flex-none" />
      {words}
    </p>
  );
}

/** The filaments as decided on the plate: read only. */
function FilamentList({ lines }: { lines: FilamentLine[] }) {
  return (
    <section aria-label="Prints with" className="flex flex-col gap-2">
      <h3 className="font-hand m-0 text-[1rem] leading-none">{lines.length > 1 ? "Prints with these colours" : "Prints with"}</h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {lines.map((line) => (
          <li key={line.slot} className={`px flex flex-col gap-1.5 p-2.5 ${line.problem ? "bg-back-wash/60 [--px-c:var(--color-back)]" : "bg-card [--px-c:var(--color-ink)]"}`}>
            <span className="flex items-center gap-2.5">
              {lines.length > 1 && <span className="tnum w-4 flex-none text-center text-[0.78rem] font-bold text-quiet">{line.slot}</span>}
              <Swatch hex={line.filament.colourHex} size={22} />
              <FilamentName line={line} />
            </span>
            <LineNote line={line} />
          </li>
        ))}
      </ul>
      <p className="m-0 text-[0.8rem] text-quiet">Pick other spools in the colour strip on the plate.</p>
    </section>
  );
}

type HotendRow = { line: FilamentLine; options: HotendOption[]; chosen: HotendOption | undefined; moves: boolean };

/** H2C: one row per filament, with the hotend to print it, as Bambu Studio has it. */
function HotendTable({ rows, onPick }: { rows: HotendRow[]; onPick: (slot: number, id: number) => void }) {
  return (
    <section aria-label="Filaments and nozzles" className="flex flex-col gap-2">
      <h3 className="font-hand m-0 text-[1rem] leading-none">Filaments and nozzles</h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map(({ line, options, chosen, moves }) => (
          <li key={line.slot} className={`px grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1.5 p-2.5 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,15rem)] ${line.problem ? "bg-back-wash/60 [--px-c:var(--color-back)]" : "bg-card [--px-c:var(--color-ink)]"}`}>
            <Swatch hex={line.filament.colourHex} size={22} />
            <FilamentName line={line} />
            <div className="col-span-2 sm:col-span-1">
              {options.length ? (
                <Select
                  label={`Nozzle for ${line.filament.material} · ${line.filament.colourName}`}
                  hideLabel
                  size="s"
                  value={chosen ? String(chosen.id) : null}
                  placeholder="No nozzle can print it"
                  onChange={(id) => onPick(line.slot, Number(id))}
                  options={options.map((o) => ({ value: String(o.id), label: o.label, hint: o.blocked ?? undefined, disabled: Boolean(o.blocked) }))}
                />
              ) : (
                <span className="text-[0.8rem] text-quiet">The printer has not said which nozzles are on.</span>
              )}
            </div>
            {(moves || line.problem || line.warning) && (
              <div className="col-span-2 flex flex-col gap-1 sm:col-span-3">
                <LineNote line={line} />
                {moves && <p className="m-0 text-[0.78rem] text-quiet">Sliced for the {line.filament.extruder === 0 ? "right" : "left"} nozzle: it is sliced again first.</p>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The plate at the top: its picture, name and code, filament, and what the slicer predicted. */
function PlateStrip({ plate, printer }: { plate: SendFor; printer: PrinterView | undefined }) {
  const sliced = plate.grams != null || plate.seconds != null;
  return (
    <div className="flex items-center gap-3.5 border-b-2 border-dashed border-rule pb-4">
      <div className="px grid size-16 flex-none place-items-center overflow-hidden bg-(--ui-picture) [--px-c:var(--color-ink)] [--px-b:1.5px] [--px-r:8px]">
        {plate.pictureUrl ? <img src={plate.pictureUrl} alt="" className="size-full object-contain" /> : <PixelIcon name="plate" size={28} className="text-faint" />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="min-w-0 truncate text-[1.02rem] font-semibold">{plate.what}</span>
          {plate.code && plate.what !== plate.code && <span className="font-mono text-[0.78rem] text-quiet">{plate.code}</span>}
        </div>
        {(plate.filaments?.length ?? 0) > 1 ? (
          <span className="inline-flex items-center gap-1.5 text-[0.88rem]">
            <span className="flex -space-x-1">
              {plate.filaments!.map((f, i) => (
                <Swatch key={i} hex={f.colourHex} size={12} />
              ))}
            </span>
            <span className="font-semibold">{plate.filament}</span>
            <span className="text-quiet">· {plate.filaments!.length} colours</span>
          </span>
        ) : (
          <FilamentChip material={plate.filament} colourName={plate.filaments?.[0]?.colourName ?? plate.colourName} colourHex={plate.filaments?.[0]?.colourHex ?? plate.colourHex} />
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.82rem] text-quiet">
          {sliced ? (
            <>
              <span className="tnum inline-flex items-center gap-1">
                <PixelIcon name="weight" size={12} />
                {formatGrams(plate.grams)}
              </span>
              <span className="tnum inline-flex items-center gap-1">
                <PixelIcon name="clock" size={12} />
                {formatDuration(plate.seconds)}
              </span>
            </>
          ) : (
            <span>Not sliced yet</span>
          )}
        </div>
      </div>
      {/* Spools changed, or it still says busy: ask the printer again. */}
      {printer && (
        <div className="flex-none self-start">
          <SyncButton printers={[printer]} label="Sync" quiet />
        </div>
      )}
    </div>
  );
}

/** The strip only one nozzle reaches, in words, with a little hatched patch like the one on the bed. */
function ZoneNote({ children }: { children: ReactNode }) {
  return (
    <div className="px flex items-start gap-2.5 bg-run-wash p-3 text-[0.88rem] leading-snug text-run-deep [--px-c:color-mix(in_srgb,var(--color-run)_45%,var(--color-run-wash))]">
      <span aria-hidden className="hatch mt-px size-4 flex-none rounded-[3px] shadow-[0_0_0_1.5px_var(--color-run-deep)] [--hatch:color-mix(in_srgb,var(--color-run-deep)_55%,transparent)]" />
      <span>{children}</span>
    </div>
  );
}

/** The start-up checks, folded into one row that says what is on. */
function MoreOptions({ checks, onChange, bambu }: { checks: StartChecks; onChange: (patch: Partial<StartChecks>) => void; bambu: boolean }) {
  const on = [checks.bedLevelling && "Bed levelling", checks.flowCali && "flow test", checks.timelapse && "timelapse"].filter((x): x is string => Boolean(x));
  const said = on.length > 1 ? `${on.slice(0, -1).join(", ")} and ${on.at(-1)}` : (on[0] ?? "");
  const summary = said ? `${said[0]!.toUpperCase()}${said.slice(1)} on` : "Everything off";
  if (!bambu) return null;
  return (
    <details className="group/more px bg-well [--px-c:var(--color-rule)] open:bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-[inherit] px-3 py-2.5 outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-link [&::-webkit-details-marker]:hidden">
        <PixelIcon name="gear" size={16} className="flex-none text-quiet" />
        <span className="text-[0.9rem] font-semibold">More options</span>
        <span className="min-w-0 flex-1 truncate text-[0.82rem] text-quiet">{summary}</span>
        <PixelIcon name="down" size={14} className="flex-none text-quiet transition-transform group-open/more:rotate-180" />
      </summary>
      <div className="flex flex-col gap-2.5 border-t border-dashed border-rule px-3 pb-3 pt-3">
        <Checkbox checked={checks.bedLevelling} onChange={(v) => onChange({ bedLevelling: v })} label="Level the bed first" showLabel />
        <Checkbox checked={checks.flowCali} onChange={(v) => onChange({ flowCali: v })} label="Test the filament flow first" showLabel />
        <Checkbox checked={checks.timelapse} onChange={(v) => onChange({ timelapse: v })} label="Record a timelapse" showLabel />
      </div>
    </details>
  );
}

/** What a plate's send dialog shows about it. */
export const sendFor = (
  plate: Pick<PlateView, "code" | "name" | "filament" | "colourName" | "colourHex" | "printer" | "extruder" | "nozzle" | "reach" | "pictureUrl" | "grams" | "seconds"> & Partial<Pick<PlateView, "filaments">>,
): SendFor => ({
  filaments: plate.filaments,
  what: plate.name,
  code: plate.code,
  extruder: plate.extruder,
  nozzle: plate.nozzle,
  reach: plate.reach,
  pictureUrl: plate.pictureUrl,
  grams: plate.grams,
  seconds: plate.seconds,
  filament: plate.filament,
  colourName: plate.colourName,
  colourHex: plate.colourHex,
});

/** "Send to print" on a plate not sliced yet: it is sliced first, then starts by itself. */
export const sliceAndSendWords = (printerName: string) => ({
  title: "Send to print",
  confirm: `Slice and send to the ${printerName}`,
  footnote: `It is sliced first, then starts on the ${printerName} by itself. Check that the bed is empty.`,
});

/**
 * After a send: the server may say the spool in the tray matched another
 * filament profile or colour than the plate was sliced with. The print has
 * gone; this offers to slice it again.
 */
export function useSendWarning() {
  const toast = useToast();
  const slice = useSlicePlate();
  return (result: Pick<SendResult, "code" | "name" | "warning">) => {
    if (!result.warning) return;
    toast.warn(result.warning, {
      label: "Slice again",
      run: () => slice.mutate({ code: result.code }, { onSuccess: () => toast.say(`Slicing ${result.name} again.`), onError: (e) => toast.oops(e) }),
    });
  };
}

/**
 * The last look before a ready plate goes to its printer. The server has
 * the final word (a demo plate was never sliced, a printer may be away),
 * and what it says shows here. A plate without its printer pictures gets
 * them drawn first, so the printer's screen shows what is printing.
 */
export function SendDialog({ plate, printer, open, onClose }: { plate: PlateView; printer: PrinterView | undefined; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const send = useSendPlate();
  const warn = useSendWarning();
  const [drawing, setDrawing] = useState(false);
  const name = plate.printer.name;

  useEffect(() => {
    if (open) send.reset();
  }, [open]);

  const start = async (options: SendInput) => {
    setDrawing(true);
    await ensurePrinterPicture(plate);
    setDrawing(false);
    // A promise, not mutate's callbacks: once the plate turns to "sending" this dialog goes away.
    return send.mutateAsync({ code: plate.code, ...options }).then(
      (result) => {
        cheerBuddy();
        toast.say(`${plate.code} is on its way to the ${name}.`);
        warn(result);
        onClose();
      },
      (error: unknown) => {
        sadBuddy();
        toast.oops(error);
      },
    );
  };

  return (
    <SendOptionsDialog
      open={open}
      onClose={onClose}
      title="Send to print"
      plate={sendFor(plate)}
      printer={printer}
      confirm={`Send to the ${name}`}
      busy={(drawing || send.isPending) && "Sending"}
      error={send.error}
      problem={printerProblem(printer, name)}
      onSend={(options) => void start(options)}
    />
  );
}

/** A boxed line that needs reading: amber for a heads-up, red for what went wrong. */
export function Notice({ tone, title, children }: { tone: "run" | "back"; title?: string; children: ReactNode }) {
  const look = tone === "back" ? "bg-back-wash text-back-deep [--px-c:var(--color-back)]" : "bg-run-wash text-run-deep [--px-c:color-mix(in_srgb,var(--color-part)_50%,var(--color-run-wash))]";
  return (
    <div role={tone === "back" ? "alert" : undefined} className={`px flex gap-2.5 p-3 text-[0.9rem] leading-snug ${look}`}>
      <PixelIcon name="warning" size={18} className="mt-px flex-none" />
      <div className="min-w-0">
        {title && <div className="font-semibold">{title}</div>}
        <div className={title ? "text-text/80" : ""}>{children}</div>
      </div>
    </div>
  );
}
