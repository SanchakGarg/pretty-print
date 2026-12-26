import { useEffect, useState, type ReactNode } from "react";

import { useMe, useSendPlate, useSlicePlate } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { Dialog } from "@client/ui/overlay";
import { FilamentSlots, Reasons, Slot, SlotHeading } from "@client/ui/filament-slots";
import { FilamentChip } from "@client/ui/part-thumb";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Swatch } from "@client/ui/select";
import { Spool3D } from "@client/ui/spool";
import { useToast } from "@client/ui/toast";
import type { PlateFilament, PlateView, PrinterView, SendInput, SendResult } from "@shared/api";
import { formatDuration, formatGrams } from "@shared/format";
import { isToolchanger, nozzleChoices, nozzleLabel, plateSize, sendProblem } from "@shared/nozzles";

import { family } from "@shared/tray-match";

import { HotendPicker } from "./hotend-picker";
import { ensurePrinterPicture } from "../plates/printer-picture";
import { SyncButton } from "../printers/sync-button";
import {
  defaultSource,
  filamentLines,
  hotendOptions,
  linkedSlots,
  movesSide,
  rowWords,
  sendInputFor,
  sourceBlock,
  sourcesFor,
  startHotend,
  zoneWords,
  type FilamentLine,
  type HotendOption,
  type SendSource,
} from "./send-rows";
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
 * (picture, name, weight and time); its filaments, one box for each it
 * really uses, as the plate builder decided them; the start-up checks,
 * folded away; and the one big button. A click on a box picks the spool on
 * the printer it prints from (greyed where the spool holds another kind, or
 * would put two kinds on one nozzle), and under each box is where it prints:
 * on an H2C its hotend, as in Bambu Studio (the two on the carriages and the
 * ones in the rack); on a toolchanger its toolhead; elsewhere its AMS slot.
 * Several boxes may print from one spool: on an H2C they then share one
 * hotend. Moving a filament to another side or toolhead means slicing it
 * again first, which the server does. Used for a ready plate (send it now)
 * and for "Send to print" on one not sliced yet (slice it, then send it).
 * The caller does the sending; `error` is what the server said, shown in
 * the box.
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
  // The spool picked for each box (by slot, a source key), until someone picks: then its own.
  const [spools, setSpools] = useState<Record<number, string>>({});
  // H2C: the hotend picked per box, until someone picks the best stands.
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
    setSpools({});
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
  const toolchanger = Boolean(view && isToolchanger(view, live));
  const needs = { size: view ? plateSize(view, plate) : "", reach: many ? plate.reach : null };

  // What each box prints from: the spool picked for it, else its own.
  const sources = view ? sourcesFor(view, live) : [];
  const chosen: Record<number, SendSource | undefined> = Object.fromEntries(lines.map((l) => [l.slot, sources.find((s) => s.key === spools[l.slot]) ?? defaultSource(l, sources)]));
  const links = linkedSlots(chosen);
  const groupOf = (slot: number) => links.find((g) => g.includes(slot));
  const blockOf = (line: FilamentLine, source: SendSource) => sourceBlock(line, source, chosen, lines, !many);

  const base = lines.map((line) => {
    const source = chosen[line.slot];
    const feeds = source ? (source.feeds ?? line.feeds) : line.feeds;
    return { line, source, own: source !== undefined && source.key === defaultSource(line, sources)?.key, blocked: source ? blockOf(line, source) : null, feeds, options: h2c ? hotendOptions(live, needs, feeds, choices) : [] };
  });
  // H2C: boxes on one spool print with one hotend, the first box's.
  const hotendId = (row: (typeof base)[number]) => {
    const lead = base.find((r) => r.line.slot === (groupOf(row.line.slot)?.[0] ?? row.line.slot)) ?? row;
    const wanted = picked[lead.line.slot];
    return lead.options.some((o) => o.id === wanted && !o.blocked) ? wanted! : startHotend(lead.options, { filament: lead.line.filament, feeds: lead.feeds });
  };
  const rows: SendRow[] = base.map((row) => {
    const hotend = h2c ? row.options.find((o) => o.id === hotendId(row)) : undefined;
    // Sliced for another nozzle or toolhead than it prints with now: sliced again first.
    const moves = h2c ? movesSide(row.line, hotend) : toolchanger && row.source?.toolhead != null && row.source.toolhead !== row.line.feeds;
    // Nothing to print from, or a spool it can't use. A printer that reports no spools holds nothing up.
    const stuck = sources.length > 0 ? (!row.source ? (row.line.problem ?? "Pick a spool for it.") : row.blocked) : row.line.problem;
    return { ...row, hotend, moves, stuck };
  });
  const reslice = rows.some((r) => r.moves);
  const hotends = h2c ? rows.map((r) => (r.hotend ? { side: r.hotend.side, hotend: r.hotend.id } : null)) : undefined;
  const options = sendInputFor(lines, { bedLevelling, flowCali, timelapse }, plate.extruder, hotends, chosen);
  const noHotend = h2c && rows.some((r) => r.options.length > 0 && !r.hotend);
  // The plate as a whole (its nozzle size, its reach): on a toolchanger, held to the toolhead its first box prints with.
  const sliced = toolchanger ? (rows[0]?.source?.toolhead ?? plate.extruder) : (options.extruder ?? plate.extruder);
  const blocker = printer && plate.extruder !== undefined && !reslice && !h2c ? sendProblem(printer, { extruder: sliced ?? null, nozzle: plate.nozzle, reach: plate.reach }, options.amsTray, live) : null;
  const zone = many && plate.reach ? zoneWords(plate.reach, choices) : null;
  const stuck = rows.find((r) => r.stuck);
  const cannot = Boolean(blocker) || Boolean(stuck) || noHotend;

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
          <Button
            kind="main"
            size="l"
            icon={reslice ? "layers" : icon}
            busy={busy}
            disabled={cannot}
            title={blocker ?? (stuck ? `${stuck.line.slot}: ${stuck.stuck}` : undefined)}
            onClick={() => onSend(options)}
            className="max-sm:flex-1"
          >
            {reslice ? "Slice and send" : confirm}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <PlateStrip plate={plate} printer={printer} />

        {zone && <ZoneNote>{zone}</ZoneNote>}

        <Boxes
          rows={rows}
          sources={sources}
          h2c={h2c}
          toolchanger={toolchanger}
          printer={view}
          groupOf={groupOf}
          blockOf={blockOf}
          onSpool={(slot, key) => setSpools((all) => ({ ...all, [slot]: key }))}
          onHotend={(slot, id) => setPicked((all) => ({ ...all, ...Object.fromEntries((groupOf(slot) ?? [slot]).map((s) => [s, id])) }))}
        />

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
          <p className="m-0 text-[0.9rem] text-quiet">It is sliced again for the {h2c ? "nozzles" : "toolheads"} picked first, then starts by itself. Check that the bed is empty.</p>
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

/** One box in the dialog: its filament, the spool it prints from and whether it can, and on an H2C its hotend. */
type SendRow = {
  line: FilamentLine;
  source: SendSource | undefined;
  /** It prints from its own spool, as the plate has it. */
  own: boolean;
  blocked: string | null;
  feeds: number | null;
  options: HotendOption[];
  hotend: HotendOption | undefined;
  /** It is sliced again first, for the nozzle or toolhead it prints with now. */
  moves: boolean;
  /** Why it can't print like this, or null. */
  stuck: string | null;
};

/** "AMS 1 · 3", "T2", "Left external": where a spool sits, short enough for under a box. */
const placeWords = (source: SendSource) =>
  source.toolhead != null && !source.place ? `T${source.toolhead + 1}` : source.place.replace(/ · slot /, " · ").replace(/ spool$/, "").replace(/^External$/, "External spool");

/** A filament's problem or heads-up, under the boxes. */
function LineNote({ words, tone, slot }: { words: string; tone: "back" | "run"; slot?: number }) {
  return (
    <p className={`m-0 flex items-start gap-1.5 text-[0.8rem] font-semibold leading-snug ${tone === "back" ? "text-back-deep" : "text-run-deep"}`}>
      <PixelIcon name="warning" size={12} className="mt-[2px] flex-none" />
      <span>
        {slot != null && <span className="text-text">{slot}: </span>}
        {words}
      </span>
    </p>
  );
}

/**
 * The plate's filaments as boxes: a click on one picks its spool. Under each, on an H2C its hotend; on a
 * toolchanger its toolhead and colour; elsewhere its AMS slot and colour. Then what needs saying about them.
 */
function Boxes({
  rows,
  sources,
  h2c,
  toolchanger,
  printer,
  groupOf,
  blockOf,
  onSpool,
  onHotend,
}: {
  rows: SendRow[];
  sources: SendSource[];
  h2c: boolean;
  toolchanger: boolean;
  printer: PrinterView | undefined;
  groupOf: (slot: number) => number[] | undefined;
  blockOf: (line: FilamentLine, source: SendSource) => string | null;
  onSpool: (slot: number, key: string) => void;
  onHotend: (slot: number, id: number) => void;
}) {
  const several = rows.length > 1;
  const notes = rows.flatMap(({ line, source, own, moves, stuck }) => {
    const out: Array<{ key: string; node: ReactNode }> = [];
    const slot = several ? line.slot : undefined;
    if (stuck) out.push({ key: `${line.slot}-stuck`, node: <LineNote slot={slot} tone="back" words={stuck} /> });
    else if (own && line.warning) out.push({ key: `${line.slot}-warn`, node: <LineNote slot={slot} tone="run" words={line.warning} /> });
    if (moves)
      out.push({
        key: `${line.slot}-moves`,
        node: (
          <p className="m-0 text-[0.78rem] text-quiet">
            {slot != null && <span className="font-semibold text-text">{slot}: </span>}
            {h2c ? `sliced for the ${line.filament.extruder === 0 ? "right" : "left"} nozzle, so it is sliced again first.` : `sliced again for ${source ? placeWords(source) : "its toolhead"} first.`}
          </p>
        ),
      });
    return out;
  });
  // Two boxes on one spool: "Same spool as 3", and on an H2C, the same hotend too.
  const linkWords = (slot: number) => {
    const others = (groupOf(slot) ?? []).filter((s) => s !== slot);
    return others.length ? `Same spool as ${others.join(" and ")}${h2c ? ": they print with the same nozzle" : ""}.` : null;
  };
  return (
    <section aria-label="Prints with" className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="font-hand m-0 text-[1rem] leading-none">{h2c ? "Filaments and nozzles" : several ? "Prints with these colours" : "Prints with"}</h3>
        {sources.length > 0 && <span className="text-[0.78rem] text-quiet">Click a box to print it from another spool.</span>}
      </div>
      <FilamentSlots size="send" label="Filaments">
        {rows.map((row, i) => {
          const { line, source, options, hotend, stuck } = row;
          const fam = familyOf(line.filament.material);
          const group = groupOf(line.slot);
          const next = rows[i + 1]?.line.slot;
          const prev = rows[i - 1]?.line.slot;
          const joinNext = group && next != null && group.includes(next) ? linkWords(line.slot) : null;
          const joinPrev = group && prev != null && group.includes(prev);
          return (
            <Slot
              key={line.slot}
              n={line.slot}
              colourHex={line.filament.colourHex}
              title={`${line.slot}: ${fam} · ${line.filament.colourName}${source ? `, from ${source.place || placeWords(source)}` : ""}`}
              caption={
                <>
                  <span className="truncate text-[0.84rem] font-semibold">{fam}</span>
                  <span className="truncate text-[0.72rem] text-quiet">{line.filament.colourName}</span>
                </>
              }
              wrong={Boolean(stuck)}
              popoverLabel={`Spool for ${line.slot}`}
              popover={sources.length ? (close) => <SourceList row={row} sources={sources} printer={printer} blockOf={blockOf} onPick={(key) => (onSpool(line.slot, key), close())} /> : undefined}
              joinNext={joinNext}
              linked={group && !joinNext && !joinPrev ? linkWords(line.slot) : null}
              control={
                h2c ? (
                  options.length ? (
                    <HotendPicker label={`Nozzle for ${line.slot}: ${line.filament.material} · ${line.filament.colourName}`} options={options} chosen={hotend} onPick={(id) => onHotend(line.slot, id)} />
                  ) : (
                    <span className="text-[0.74rem] leading-snug text-quiet">The printer has not said which nozzles are on.</span>
                  )
                ) : (
                  <Where source={source} toolchanger={toolchanger} known={sources.length > 0} />
                )
              }
            />
          );
        })}
      </FilamentSlots>
      {notes.length > 0 && <div className="flex flex-col gap-1">{notes.map((n) => <div key={n.key}>{n.node}</div>)}</div>}
    </section>
  );
}

/** Under a box off an H2C: where it prints from ("AMS 1 · 3", "T2") and what colour is loaded there. */
function Where({ source, toolchanger, known }: { source: SendSource | undefined; toolchanger: boolean; known: boolean }) {
  if (!source) return <span className={`block px-1 text-[0.8rem] ${known ? "font-semibold text-back-deep" : "text-quiet"}`}>{known ? (toolchanger ? "No toolhead" : "No spool") : "Not known yet"}</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5 px-1 text-[0.82rem] font-semibold" title={`Loaded there: ${[source.type, source.name].filter(Boolean).join(" ") || "filament"}`}>
      <Swatch hex={source.colour} size={13} />
      <span className="truncate">{placeWords(source)}</span>
    </span>
  );
}

/**
 * What opens from a box: every spool loaded on the printer, by the nozzle it feeds on an H2C. One that holds
 * another kind, or would put two kinds on one nozzle, is greyed, with the reason.
 */
function SourceList({ row, sources, printer, blockOf, onPick }: { row: SendRow; sources: SendSource[]; printer: PrinterView | undefined; blockOf: (line: FilamentLine, source: SendSource) => string | null; onPick: (key: string) => void }) {
  const sides = printer && printer.link === "bambu" ? [...new Set(sources.map((s) => s.feeds))] : [null];
  const reasons = [...new Set(sources.map((s) => blockOf(row.line, s)).filter((r): r is string => Boolean(r)))];
  return (
    <>
      <SlotHeading>Print {row.line.slot} from</SlotHeading>
      <div role="radiogroup" aria-label={`Spool for ${row.line.slot}`} className="flex w-[15.5rem] max-w-full flex-col gap-2">
        {sides.map((side) => (
          <div key={String(side)} className="flex flex-col gap-0.5">
            {side != null && sides.length > 1 && printer && <span className="px-1 text-[0.72rem] text-faint">{nozzleLabel(printer, side, 2)}</span>}
            {sources
              .filter((s) => side === null || s.feeds === side)
              .map((s) => {
                const why = blockOf(row.line, s);
                const on = row.source?.key === s.key;
                const words = rowWords({ ...s, remain: null, loaded: true });
                return (
                  <button
                    key={s.key}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={Boolean(why)}
                    title={why ?? undefined}
                    onClick={() => onPick(s.key)}
                    className={`flex min-w-0 items-center gap-2 rounded-[7px_3px_6px_4px/4px_6px_3px_7px] px-1.5 py-1 text-left outline-none transition-colors focus-visible:outline-3 focus-visible:outline-link ${
                      on ? "bg-link-wash" : why ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:bg-text/[0.06]"
                    }`}
                  >
                    <Spool3D colour={s.colour} size={26} className={why ? "grayscale" : ""} />
                    <span className="flex min-w-0 flex-1 flex-col leading-tight">
                      <span className={`truncate text-[0.84rem] font-semibold ${on ? "text-link" : ""}`}>{words.title}</span>
                      <span className="truncate text-[0.72rem] text-quiet">{s.place || placeWords(s)}</span>
                    </span>
                    {on && <PixelIcon name="check" size={11} className="flex-none text-link" />}
                    {why && <span className="sr-only">, can't be used: {why}</span>}
                  </button>
                );
              })}
          </div>
        ))}
      </div>
      <Reasons reasons={reasons} />
    </>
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
