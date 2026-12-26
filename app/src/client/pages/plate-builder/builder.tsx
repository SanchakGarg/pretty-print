import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import {
  RequestError,
  arrangePlate,
  orientPlate,
  joinPart,
  keys,
  piecesQuery,
  request,
  savePlatePicture,
  savePrinterPicture,
  splitPart,
  uploadFile,
  useAddParts,
  useCreateJob,
  useCreatePlates,
  useMe,
  usePrinters,
  usePrintOptions,
  useRenamePlate,
  useSendPlate,
  useSlicePlate,
  useUpdatePlate,
} from "@client/lib/api";
import { useHomes } from "@client/lib/home";
import { nameFrom } from "../print/words";
import { drawMissingPart } from "@client/lib/pictures";
import { drawPlate, drawPrinterPicture } from "@client/three/picture";
import { useModels } from "@client/three/use-model";
import { PlateBadge } from "@client/ui/badge";
import { Button, IconButton } from "@client/ui/button";
import { buddyBin, cheerBuddy, sadBuddy } from "@client/ui/creature";
import { NumberField, TextField } from "@client/ui/fields";
import type { MenuEntry } from "@client/ui/context-menu";
import { Dialog } from "@client/ui/overlay";
import { FilamentChip, FilamentChips, type Thumbable } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { FilamentSlots, Slot } from "@client/ui/filament-slots";
import { EmptyState } from "@client/ui/scene";
import { Page } from "@client/ui/shell";
import { Card } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import { slicerName, type AfterSave, type ArrangeInput, type ColourPaint, type NewPlateInput, type PartView, type PlateDetail, type PlateFilament, type PrintOptions, type SendInput } from "@shared/api";
import { colourOf, filamentById, type Colour } from "@shared/filaments";
import { COLOUR_PAINT_OFF, MAX_SLOTS, nozzleLabel } from "@shared/nozzles";
import { colourDistance, family } from "@shared/tray-match";
import { NO_COLOUR_SETTINGS, hexOfColourId } from "@shared/profile-colours";
import { groupByFilament } from "@shared/progress";
import { canSlice } from "@shared/roles";
import { DEFAULT_PLATE_NAME, PLATE_NAME_MAX, tidyPlateName } from "@shared/plate-name";
import { plateSlotsUsed, slotsUsed } from "@shared/plate-filaments";
import { FEATURE_FILAMENTS, type PrintSettings } from "@shared/print-settings";
import { loadModel } from "@shared/geometry/load";
import { EMPTY_PAINT, type SupportPaint } from "@shared/geometry/paint";
import { matrixOf } from "@shared/geometry/placement";
import { plateReach } from "@shared/geometry/reach";
import type { Quat, Vec2, Vec3 } from "@shared/geometry/types";

import { bestFilament, loadRemembered, modelColour, mustPickFilament, saveRemembered, startChoices, type Choices, type Printer } from "./choices";
import { keepTowerOnBed, towerBox, towerHits } from "./prime-tower";
import {
  boxBlock,
  boxForPart,
  canPaintColour,
  capacityOf,
  emptyBox,
  fromSpool,
  isEmptyBox,
  lookOf,
  looseExtruder,
  looseFilament,
  materialOfSpool,
  NEAR,
  nearestSpool,
  orderPalette,
  packFilaments,
  paletteName,
  placesToPick,
  rebind,
  renumberFeatures,
  renumberPaint,
  removeBox,
  removeInto,
  reopenPalette,
  singleNozzleOf,
  spoolClash,
  spoolFilament,
  spoolsOf,
  startOneFilament,
  startPalette,
  withBase,
  type Spool,
} from "./filaments";
import { cloneNumber, isExtra, orderCopies, waitingNumbers } from "./copies";
import { useHistory } from "./use-history";
import { bedMenu, keyWords, objectMenu } from "./menus";
import { TROUBLE_WORD, addCopies, arranged, cloneCopies, copyId, fromMatrix, mapPaint, misfits, moveTo, offBed, partsOn, patchPaint, placeAll, refit, removeCopies, rescale, setPaint, settle, splitLayout, startLayout, tidy, troubles, turn, whyNot, type Layout, type Models, type StartPart } from "./layout";
import { ObjectList, rowGhosts, type ObjectRow } from "./objects";
import { Panel, type BoxSpool } from "./panel";
import { Picker, type Offer, type Pick } from "./picker";
import { stepFor } from "./save-plan";
import { PlateNews, SlicedPane, newsOf } from "./sliced-pane";
import { Stage } from "./stage";
import { Toolbar } from "./toolbar";
import { isPaintTool, toolForKey, toolInfo, type Tool } from "./tools";
import { SendOptionsDialog, sliceAndSendWords, useSendWarning } from "../plate/send";
import { cannotSend, printerProblem } from "../plate/words";
import { SliceWord } from "../sliced/slicing-card";

/** A part the builder can place, and the copy numbers it may use: waiting ones, plus the plate's own when editing. */
export type Known = { part: PartView; jobTitle: string; tab: string; pool: number[] };

/**
 * One plate to build. `merged`: every colour of its material shares it (a printer with several nozzles or
 * toolheads), so it is named by its material alone. `filaments`: an edited plate's own.
 */
export type TabStart = { key: string; material: string; colourName: string; colourHex: string; parts: StartPart[]; choices?: Choices; merged?: boolean; filaments?: PlateFilament[] };

export type Start = { plate?: PlateDetail; tabs: TabStart[]; known: Known[]; skipped: string[] };

export { waitingNumbers } from "./copies";

/** A ghost button that cannot be pressed just fades, without the grey box. */
const QUIET_OFF = "disabled:bg-transparent! disabled:shadow-none! disabled:opacity-60";

const TURN_KEY = "pp-arrange-turn";
const SPACING_KEY = "pp-arrange-spacing";
const SPACING = 8;

const thumbOf = (part: PartView): Thumbable => ({ id: part.id, title: part.modelName, pictureUrl: part.pictureUrl, colourHex: part.colourHex });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How the menus write the keys. */
const KEYS = keyWords(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));

/** Typing somewhere, or in a dialog or menu: leave the keys alone. */
function busyElsewhere(target: EventTarget | null, closedPickers = false) {
  const el = target as HTMLElement | null;
  // A closed dropdown keeps the focus after a choice; while painting, the keys still work there.
  const picker = closedPickers ? "" : ', [role="combobox"]';
  // Likewise a slider: it keeps the focus after a drag.
  const inputs = closedPickers ? 'input:not([type="range"])' : "input";
  return Boolean(el?.closest?.(`${inputs}, textarea, select, [contenteditable="true"], [role="dialog"], [role="listbox"], [role="menu"]${picker}`));
}

/** The slots walls, infill, supports or the tower are printed in, when not each object's own. */
const featureSlots = (settings: PrintSettings) => Object.values(settings.featureFilaments ?? {}).filter((n): n is number => typeof n === "number" && n > 0);

/** A save turned away because some copies went onto another plate meanwhile: the "Someone got there first" dialog. */
class Conflict extends Error {}

/** The middle of the builder: the plate to edit, or its slice in the same place. */
type View = "edit" | "sliced";

export function Builder({ start, options, live, onReload }: { start: Start; options: PrintOptions; live: Map<string, PartView>; onReload: () => void }) {
  const editing = start.plate ?? null;
  const homes = useHomes();
  const toast = useToast();
  const client = useQueryClient();
  const create = useCreatePlates();
  const update = useUpdatePlate();

  // Plates can split once made: a plate of several colours moved to a one-nozzle printer becomes one per colour.
  const [tabs, setTabs] = useState(start.tabs);
  const [tab, setTab] = useState(tabs[0]!.key);
  const here = tabs.find((t) => t.key === tab) ?? tabs[0]!;
  const [known, setKnown] = useState(() => new Map(start.known.map((k) => [k.part.id, k])));
  const partOf = (id: string) => live.get(id) ?? known.get(id)?.part;

  /* ----- each tab's plate, once saved ----- */

  // Later saves change that plate rather than make another. Editing starts with the plate's own code and name.
  const [codes, setCodes] = useState<Record<string, string>>(() => (editing ? { [tabs[0]!.key]: editing.code } : {}));
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(tabs.map((t) => [t.key, editing?.name ?? DEFAULT_PLATE_NAME])));
  const [views, setViews] = useState<Record<string, View>>({});
  const plateQueries = useQueries({
    queries: tabs.map((t) => ({
      queryKey: keys.plate(codes[t.key] ?? ""),
      queryFn: () => request<PlateDetail>(`/plates/${encodeURIComponent(codes[t.key]!)}`),
      enabled: Boolean(codes[t.key]),
    })),
  });
  const plateOf = (key: string): PlateDetail | undefined => (codes[key] ? plateQueries[tabs.findIndex((t) => t.key === key)]?.data : undefined);
  // Sent from here (or taken apart): nothing more to change or send from here. A plate opened while it
  // was on a print stays open until it is sent again.
  const lockedOf = (key: string) => {
    const plate = plateOf(key);
    if (!plate) return false;
    if (!plate.editable) return true;
    const sent = plate.status === "sending" || plate.status === "printing" || plate.status === "printed";
    return sent && !(editing?.code === plate.code && plate.sentAt === editing.sentAt);
  };
  const viewOf = (key: string): View => (lockedOf(key) ? "sliced" : (views[key] ?? "edit"));
  const showAs = (list: string[], view: View) => setViews((all) => ({ ...all, ...Object.fromEntries(list.map((key) => [key, view])) }));

  /* ----- each tab's printer and settings ----- */

  const me = useMe().data;
  const userId = me?.id;
  const [choices, setChoices] = useState<Record<string, Choices>>(() => {
    // A new plate starts from what this person used last; an edited one keeps its own.
    const remembered = loadRemembered(userId);
    return Object.fromEntries(
      tabs.map((t) => [
        t.key,
        t.choices ??
          startChoices(
            options,
            t.material,
            t.parts.map((p) => ({ size: known.get(p.id)?.part.size ?? null, copies: typeof p.copies === "number" ? p.copies : p.copies.length })),
            remembered,
            colourOf(t.material, t.colourName)?.id ?? null,
          ),
      ]),
    );
  });
  // Remember the choices for next time (and for a reload): always on a new plate, on an edited one only once changed.
  const firstChoices = useRef(choices);
  const unwritten = useRef<(() => void) | null>(null);
  const tabMaterial = tabs.find((t) => t.key === tab)?.material;
  useEffect(() => {
    const now = choices[tab];
    if (!now || !tabMaterial || (editing && now === firstChoices.current[tab])) return;
    const write = () => {
      saveRemembered(userId, now, tabMaterial);
      unwritten.current = null;
    };
    unwritten.current = write;
    const timer = setTimeout(write, 300);
    return () => clearTimeout(timer);
  }, [choices, tab, tabMaterial, editing, userId]);
  // Leaving straight after a change (Save goes to the plate's page) still remembers it.
  useEffect(() => () => unwritten.current?.(), []);
  const printerOf = (key: string) => options.find((p) => p.code === choices[key]?.printerCode) ?? options[0]!;
  /**
   * The models are drawn in the filament it will print with, not the colour the print asked for: a colour
   * picked in its settings, else the spool picked in the colour strip, else the loaded one its profile follows (modelColour).
   */
  const colourOn = (key: string) => {
    const t = tabs.find((x) => x.key === key) ?? here;
    const c = choices[key];
    const picked = c?.spoolColourId && c.spoolColourId !== NO_COLOUR_SETTINGS ? hexOfColourId(c.spoolColourId) : null;
    if (picked) return picked;
    const first = filaments[key]?.find((f) => !isEmptyBox(f));
    if (first && spoolsHere(key).some((s) => fromSpool(first, s))) return first.colourHex;
    return c ? modelColour(printerOf(key), c, colourOf(t.material, t.colourName)?.id ?? null, first?.colourHex ?? t.colourHex) : t.colourHex;
  };
  const bedOf = (key: string) => printerOf(key).bed;

  /* ----- each tab's filaments: the spools loaded, and the colours the plate prints in ----- */

  const printers = usePrinters();
  const viewFor = (code: string) => printers.data?.find((p) => p.code === code);
  // What is loaded changes while you build: the latest list, over the one the builder opened with.
  const freshOptions = usePrintOptions().data;
  const spoolsHere = (key: string): Spool[] => spoolsOf(freshOptions?.find((p) => p.code === printerOf(key).code) ?? printerOf(key));
  /** Colour can be painted on this tab's plate: its printer has several nozzles or toolheads. */
  const paintsColour = (key: string) => canPaintColour(printerOf(key), viewFor(printerOf(key).code));
  // Where each plate starts: an edited one keeps its own boxes, then the printer's other loaded places; a new one
  // gets a box per filament the printer holds, each part on the one nearest its colour.
  const [opening] = useState<Record<string, { filaments: PlateFilament[]; base: Record<string, number>; slotMap?: Map<number, number> }>>(() =>
    Object.fromEntries(
      tabs.map((t) => {
        if (t.filaments?.length) {
          const printer = printerOf(t.key);
          const view = viewFor(printer.code);
          if (!canPaintColour(printer, view)) return [t.key, { filaments: t.filaments, base: {} as Record<string, number> }];
          // In the printer's order: its parts' colours, walls' and supports' slots and box 1's profile follow (see below).
          const { filaments, slotMap, moved } = orderPalette(reopenPalette(t.filaments, printer, view), printer, view);
          return [t.key, { filaments, base: {} as Record<string, number>, slotMap: moved ? slotMap : undefined }];
        }
        const printer = printerOf(t.key);
        const profile = choices[t.key]?.filamentPreset ?? "";
        if (!canPaintColour(printer)) return [t.key, { filaments: [startOneFilament(printer, t.material, t.colourName, t.colourHex, profile)], base: {} as Record<string, number> }];
        const asked = t.parts.flatMap((p) => {
          const part = known.get(p.id)?.part;
          return part ? [{ id: p.id, material: part.material, colourName: part.colourName, colourHex: part.colourHex }] : [];
        });
        return [t.key, startPalette(printer, viewFor(printer.code), asked, t.material, profile)];
      }),
    ),
  );
  const [filaments, setFilaments] = useState<Record<string, PlateFilament[]>>(() => Object.fromEntries(Object.entries(opening).map(([key, o]) => [key, o.filaments])));
  const setFilamentsOf = (key: string, list: PlateFilament[]) => setFilaments((all) => ({ ...all, [key]: list }));
  /** The colour each slot is drawn in on this tab, slot 1 first; a one-colour plate's as its settings say (see drawColour). */
  const slotColoursOf = (key: string) => (filaments[key] ?? []).map((f) => f.colourHex);

  /* ----- the models ----- */

  const sources = useMemo(() => [...known.values()].map((k) => ({ url: k.part.meshUrl, format: "stl" as const })), [known]);
  const states = useModels(sources);
  const models: Models = {};
  const broken = new Set<string>();
  for (const k of known.values()) {
    const state = states[`stl:${k.part.meshUrl}`];
    if (state?.status === "ready") models[k.part.id] = state.model;
    if (state?.status === "error") broken.add(k.part.id);
  }
  const loaded = Object.keys(models).sort().join();

  /* ----- what is on each plate ----- */

  const { layouts, change, replace, replaceAll, remap, put, undo: undoStep, redo: redoStep, canUndo, canRedo, depth, peekUndo, peekRedo } = useHistory(() =>
    Object.fromEntries(
      tabs.map((t) => {
        // Each part of a new plate starts on the slot of the spool nearest its colour.
        const base = opening[t.key]?.base ?? {};
        const moved = opening[t.key]?.slotMap;
        return [t.key, startLayout(t.parts.map((p) => (base[p.id] && !p.paint ? { ...p, paint: { ...EMPTY_PAINT, colour: { base: base[p.id]!, slots: {} } } } : moved ? { ...p, paint: renumberPaint(p.paint ?? EMPTY_PAINT, moved) } : p)))];
      }),
    ),
  );
  // Spots for copies without one, once a tab's models have all loaded (or the one holding it up is removed).
  useEffect(() => replaceAll((l, key) => settle(l, models, bedOf(key))), [loaded, layouts, replaceAll]);

  const checks = useMemo(
    () =>
      Object.fromEntries(
        tabs.map((t) => {
          const placed = placeAll(layouts[t.key]!, models);
          const trouble = troubles(placed, bedOf(t.key));
          // Which nozzles reach every object (an H2C's left-only strip); null when any can.
          const reach = plateReach(placed.map((p) => p.transform.world), bedOf(t.key));
          return [t.key, { placed, trouble, reach, advice: whyNot(trouble, printerOf(t.key).name) }];
        }),
      ),
    [layouts, loaded, choices, tabs],
  );

  /** What is saved and sliced: the copies wholly on the bed. The ones off it stay in the builder, beside the plate. */
  const onBed = (key: string) => {
    const off = offBed(checks[key]!.trouble);
    return checks[key]!.placed.filter((p) => !off.has(p.copy.id));
  };
  /** The paint of each part with a copy on the bed. */
  const paintOnBed = (key: string) => {
    const parts = new Set(onBed(key).map((p) => p.copy.partId));
    return Object.fromEntries(Object.entries(layouts[key]!.paint).filter(([id]) => parts.has(id)));
  };

  // What each tab's plate was when last saved, to tell when it has changed since (and its slice is out of date).
  const [savedAs, setSavedAs] = useState<Record<string, { layout: (typeof layouts)[string]; choices: Choices; filaments?: PlateFilament[] }>>({});
  const changedSince = (key: string) => {
    const was = savedAs[key];
    return !was || was.layout !== layouts[key] || was.choices !== choices[key] || (was.filaments !== undefined && was.filaments !== filaments[key]);
  };
  // Editing: the plate as it arrived counts as saved, once its models have loaded and settled into place.
  useEffect(() => {
    if (!editing) return;
    const key = tabs[0]!.key;
    const l = layouts[key]!;
    if (savedAs[key] || l.copies.some((c) => !models[c.partId]) || settle(l, models, bedOf(key)) !== l) return;
    setSavedAs((all) => ({ ...all, [key]: { layout: l, choices: choices[key]!, filaments: filaments[key] } }));
  }, [layouts, loaded]);

  const layout = layouts[tab]!;
  const { placed, trouble, advice } = checks[tab]!;
  const bed = bedOf(tab);
  const printer = printerOf(tab);
  // Several nozzles or toolheads: one plate holds several colours, and colour can be painted on.
  const colourHere = paintsColour(tab);
  // The copies of the first part whose file would not open: the plate cannot be laid out round them.
  const unreadable = layout.copies.filter((c) => c.partId === layout.copies.find((x) => broken.has(x.partId))?.partId);
  const waitingHere = !unreadable.length && placed.length < layout.copies.length;

  /* ----- picking ----- */

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [tool, setTool] = useState<Tool | null>(null);
  const ids = useMemo(() => new Set(layout.copies.map((c) => c.id)), [layout]);
  // Undo can take a picked object away.
  const picked = useMemo(() => new Set([...selected].filter((id) => ids.has(id))), [selected, ids]);
  useEffect(() => {
    if (picked.size !== 1) setTool(null);
  }, [picked.size]);

  // Painting undoes only its own strokes: it remembers how far back the history went when it began.
  const paintFrom = useRef(0);
  useEffect(() => {
    if (isPaintTool(tool)) paintFrom.current = depth(tab);
    // Painting colour starts with a brush of another colour than the object's own, if the plate has one.
    if (tool === "colour") {
      const partId = layout.copies.find((c) => picked.has(c.id))?.partId;
      const base = (partId && layout.paint[partId]?.colour?.base) || 1;
      const other = (filaments[tab] ?? []).findIndex((_, i) => i + 1 !== base && !boxWhy(i + 1)) + 1;
      setBrush(other || base);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when painting starts
  }, [tool, tab]);

  /* ----- colours: the strip under the tools ----- */

  // The slot a left-drag paints, while painting colour.
  const [brush, setBrush] = useState(1);
  const brushName = (slot: number) => {
    const f = filaments[tab]?.[slot - 1];
    if (!f) return `Colour ${slot}`;
    const spool = spoolsHere(tab).find((sp) => fromSpool(f, sp));
    return `${f.material} · ${f.colourName}${spool ? ` (${spool.place})` : ""}`;
  };
  /** The parts of the objects picked. */
  const pickedParts = () => [...new Set(layout.copies.filter((c) => picked.has(c.id)).map((c) => c.partId))];

  /** A slot of the plate clicked in the strip: the brush's colour, or the picked objects' own. */
  const applySlot = (slot: number) => {
    if (tool === "colour") return setBrush(slot);
    const parts = pickedParts();
    if (parts.length === 0) return toast.note("Pick objects first, then click a colour for them.");
    change(tab, (l) => parts.reduce((acc, id) => (acc.paint[id] ? setPaint(acc, id, withBase(acc.paint[id]!, slot)) : acc), l));
    // Copies share their part's colours, picked or not.
    const twins = layout.copies.filter((c) => parts.includes(c.partId) && !picked.has(c.id)).length;
    if (twins) toast.note(`${twins === 1 ? "Another copy" : `${twins} other copies`} of ${parts.length === 1 ? "that part" : "those parts"} changed too: copies share their colours.`);
  };

  /* ----- the filament boxes: the colours a plate prints and paints in ----- */

  /** "the left nozzle", "T2": where a nozzle of this printer is, in words. */
  const whereOn = (p: Printer) => (index: number) => {
    const name = nozzleLabel(lookOf(p, viewFor(p.code)), index, 2);
    return /^T\d/.test(name) ? name : `the ${name.toLowerCase()}`;
  };
  /** "left nozzle", "T2". */
  const nozzleName = (index: number) => whereOn(printer)(index).replace(/^the /, "");
  /** One nozzle takes every filament on this tab's printer (a P2S): one kind of filament per plate. */
  const singleHere = singleNozzleOf(printer, viewFor(printer.code));
  /** This tab's printer as it is now, with what is loaded on it. */
  const loadedHere = () => freshOptions?.find((p) => p.code === printer.code) ?? printer;
  /** The boxes a tab's plate uses now (from 1): its objects' colours, and its walls', supports' or tower's. */
  const usedOf = (key: string) => [...new Set([...plateSlotsUsed(Object.values(layouts[key]!.paint)), ...featureSlots(choices[key]!.settings)])].sort((a, b) => a - b);

  /**
   * Why a box can't be painted with or given to objects now, or null when it can: nothing is chosen for it yet,
   * or its kind would share a nozzle with another kind in use. One in use already is never refused.
   */
  const boxWhy = (slot: number): string | null => {
    const list = filaments[tab] ?? [];
    const used = usedOf(tab);
    if (used.includes(slot) && list[slot - 1] && !isEmptyBox(list[slot - 1]!)) return null;
    return boxBlock(list, used, slot, singleHere, whereOn(printer));
  };
  /** A box clicked in the paint bar. */
  const pickBox = (slot: number) => {
    const why = boxWhy(slot);
    if (why) return toast.note(why);
    applySlot(slot);
  };
  /** Where a box prints from ("AMS 1 · 3", "T2"), or "" when it is tied to no spool. */
  const placeOfBox = (slot: number) => {
    const f = filaments[tab]?.[slot - 1];
    return (f && !isEmptyBox(f) && spoolsHere(tab).find((sp) => fromSpool(f, sp))?.place) || "";
  };

  /**
   * Box `slot` in another material: from the loaded spool of it nearest the box's colour that no other box
   * prints from and that keeps one kind per nozzle; else in that colour (an empty box: the material's first),
   * tied to no spool.
   */
  const boxAs = (slot: number, material: string): PlateFilament => {
    const list = filaments[tab] ?? [];
    const box = list[slot - 1];
    const own = box && !isEmptyBox(box) ? box : null;
    const others = list.filter((_, i) => i !== slot - 1);
    const inUse = usedOf(tab).flatMap((s) => (s !== slot && list[s - 1] && !isEmptyBox(list[s - 1]!) ? [list[s - 1]!] : []));
    const hex = own?.colourHex ?? filamentById(material)?.colours[0]?.hex ?? "#2b2b2b";
    const loaded = loadedHere();
    const spool = nearestSpool(spoolsHere(tab), material, hex, (sp) => !others.some((f) => fromSpool(f, sp)) && !spoolClash(inUse, sp, nozzleName, singleHere));
    if (spool) return spoolFilament(loaded, spool, material);
    const name = own && colourOf(material, own.colourName) ? own.colourName : paletteName(material, hex);
    const profile = bestFilament(loaded, material, colourOf(material, name)?.id ?? null);
    return { ...looseFilament(material, name, hex, profile), extruder: looseExtruder(inUse, material, hex, spoolsHere(tab), singleHere) };
  };
  /** Why box `slot` can't print in this material: it would put two kinds on one nozzle with a box in use. */
  const refuseBox = (slot: number, material: string): string | null => {
    const list = [...(filaments[tab] ?? [])];
    const box = list[slot - 1];
    if (box && !isEmptyBox(box) && box.material === material) return null;
    list[slot - 1] = boxAs(slot, material);
    return boxBlock(list, usedOf(tab), slot, singleHere, whereOn(printer));
  };
  /**
   * Sets a tab's boxes, in the printer's order (see orderPalette). When that moves boxes, the objects' colours
   * in every step of the plate's history (so undo stays in step), the walls' and supports' slots and the brush
   * move with them. Box 1 is the plate's own filament: its profile and colour settings are the plate's, so they
   * go with that box when it moves, and the box now first gives the plate its own; on a plate of one filament
   * (or when box 1 is in use) the tab takes its material and colour too. `first`: box 1 was just written, with
   * its own profile. Returns where each old slot went.
   */
  const commitBoxes = (key: string, list: PlateFilament[], { first = false, on = printerOf(key), choice = choices[key]! }: { first?: boolean; on?: Printer; choice?: Choices } = {}) => {
    const { filaments: ordered, slotMap, moved } = orderPalette(list, on, viewFor(on.code));
    const out = [...ordered];
    const firstMoved = moved && (slotMap.get(1) ?? 1) !== 1;
    if (firstMoved && !first && list[0] && !isEmptyBox(list[0])) {
      const at = slotMap.get(1)! - 1;
      out[at] = { ...out[at]!, profile: choice.filamentPreset || out[at]!.profile, spoolColourId: choice.spoolColourId ?? null };
    }
    setFilamentsOf(key, out);
    if (moved) {
      remap(key, (l) => mapPaint(l, (p) => renumberPaint(p, slotMap)));
      if (key === tab) setBrush((b) => slotMap.get(b) ?? b);
    }
    const head = out[0];
    const newHead = (first || firstMoved) && head && !isEmptyBox(head) ? head : null;
    if (!moved && !newHead) return slotMap;
    setChoices((all) => {
      const c = all[key]!;
      const features = moved ? renumberFeatures(c.settings.featureFilaments, slotMap) : undefined;
      return { ...all, [key]: { ...c, ...(features ? { settings: { ...c.settings, featureFilaments: features } } : {}), ...(newHead ? { filamentPreset: newHead.profile, spoolColourId: newHead.spoolColourId ?? null } : {}) } };
    });
    const t = tabs.find((x) => x.key === key);
    const headWas = [...slotMap].find(([, now]) => now === 1)?.[0] ?? 1;
    if (newHead && t && (!t.merged || usedOf(key).includes(headWas))) setTabs((all) => all.map((x) => (x.key === key ? { ...x, material: newHead.material, colourName: newHead.colourName, colourHex: newHead.colourHex } : x)));
    return slotMap;
  };
  /** Writes one box (see commitBoxes). */
  const putBox = (slot: number, box: PlateFilament) => {
    const list = [...(filaments[tab] ?? [])];
    list[slot - 1] = box;
    commitBoxes(tab, list, { first: slot === 1 });
  };
  /**
   * A profile picked under a box. Its own material's: the box keeps its colour (and that colour's settings, if
   * the profile has them). Another material's: the box becomes that material (see boxAs), unless that would mix
   * kinds on a nozzle.
   */
  const setBoxProfile = (slot: number, profile: string) => {
    const box = (filaments[tab] ?? [])[slot - 1];
    const chosen = printer.filaments.find((p) => p.name === profile);
    const material = chosen ? materialOfSpool({ type: chosen.type }) : null;
    if (!box || !chosen || !material) return;
    if (!isEmptyBox(box) && box.material === material) {
      const keep = box.spoolColourId && (chosen.colours ?? []).includes(box.spoolColourId);
      return putBox(slot, { ...box, profile, spoolColourId: keep ? box.spoolColourId : null });
    }
    if (locked && !isEmptyBox(box)) return;
    const why = refuseBox(slot, material);
    if (why) return toast.note(why);
    putBox(slot, { ...boxAs(slot, material), profile });
  };
  /** The AMS spool a box prints from, when it is tied to one (a toolhead's box always prints from its toolhead). */
  const traySpoolOf = (box: PlateFilament) => (box.tray === null ? undefined : spoolsHere(tab).find((sp) => fromSpool(box, sp)));
  /**
   * A colour picked for a box: it prints in it, with its settings. A box on an AMS spool keeps it while the
   * colour passes for the spool's; else it lets go of it (Send finds the nearest).
   */
  const setBoxColour = (slot: number, colour: Colour) => {
    const box = (filaments[tab] ?? [])[slot - 1];
    if (!box || isEmptyBox(box)) return;
    const spool = traySpoolOf(box);
    const keep = box.tray !== null && (!spool?.colourHex || colourDistance(spool.colourHex, colour.hex) <= NEAR);
    putBox(slot, { ...box, colourName: colour.name, colourHex: colour.hex, spoolColourId: colour.id, tray: keep ? box.tray : null });
  };
  /** Why a box can't print from this loaded spool, or null when it can (see Boxes.spools). */
  const spoolWhy = (slot: number, spool: Spool): string | null => {
    const list = [...(filaments[tab] ?? [])];
    const box = list[slot - 1];
    if (!box || !spool.type) return null;
    const material = materialOfSpool(spool);
    if (!material) return `${spool.place} holds ${spool.type}, which plates can't print with.`;
    if (locked && !isEmptyBox(box) && family(material) !== family(box.material)) return `This box stays ${box.material} now the plate is with its printer.`;
    list[slot - 1] = spoolFilament(loadedHere(), spool, material);
    return boxBlock(list, usedOf(tab), slot, singleHere, whereOn(printer));
  };
  /** Every place on the printer, for box `slot`'s popover: what it holds, whether the box may print from it, and which other boxes do. */
  const spoolsForBox = (slot: number): BoxSpool[] => {
    const list = filaments[tab] ?? [];
    return placesToPick(loadedHere(), printerView).map((spool) => ({
      spool,
      on: Boolean(list[slot - 1] && !isEmptyBox(list[slot - 1]!) && fromSpool(list[slot - 1]!, spool)),
      also: spool.type ? list.flatMap((f, i) => (i !== slot - 1 && !isEmptyBox(f) && fromSpool(f, spool) ? [i + 1] : [])) : [],
      why: spoolWhy(slot, spool),
    }));
  };
  /** A loaded spool picked for a box: the box prints from it, in its material, colour and matched profile. */
  const setBoxSpool = (slot: number, key: string) => {
    const spool = placesToPick(loadedHere(), printerView).find((sp) => sp.key === key);
    const material = spool && materialOfSpool(spool);
    if (!spool || !material || spoolWhy(slot, spool)) return;
    putBox(slot, spoolFilament(loadedHere(), spool, material));
  };
  /** One more box, empty, at the end. */
  const addBox = () => setFilamentsOf(tab, [...(filaments[tab] ?? []), emptyBox()]);

  /** Why box `slot` can't be removed, or null when it can: it is the only one, or the plate is with its printer. */
  const removeWhy = (slot: number): string | null => {
    const list = filaments[tab] ?? [];
    if (list.length <= 1) return "The plate needs at least one filament box.";
    if (locked) return "The boxes stay as they are now the plate is with its printer.";
    if (usedOf(tab).includes(slot) && removeInto(list, usedOf(tab), slot, singleHere) === 0) return "Objects print in this box: pick a filament for another box first.";
    return null;
  };
  /** What prints in box `slot` ("2 objects", "the supports"), or [] when nothing does. */
  const usesOfBox = (slot: number): string[] => {
    const parts = new Set(Object.entries(layout.paint).flatMap(([id, p]) => (slotsUsed(p.colour).includes(slot) ? [id] : [])));
    const objects = layout.copies.filter((c) => parts.has(c.partId)).length;
    const features = FEATURE_FILAMENTS.filter((f) => choices[tab]!.settings.featureFilaments?.[f.key] === slot).map((f) => `the ${f.label.toLowerCase()}`);
    return [...(objects ? [objects === 1 ? "1 object" : `${objects} objects`] : []), ...features];
  };
  /**
   * Removes box `slot`: what printed in it prints in box `into`, in every step of the plate's history (so undo
   * stays in step), the walls' and supports' slots and the brush too; the boxes after it move up one. The box
   * list itself is not in the history: undo doesn't bring a box back.
   */
  const removeBoxAt = (slot: number, into: number) => {
    const list = filaments[tab] ?? [];
    if (removeWhy(slot) || into === slot || !list[into - 1]) return;
    const { filaments: rest, slotMap } = removeBox(list, slot, into);
    remap(tab, (l) => mapPaint(l, (p) => renumberPaint(p, slotMap)));
    setBrush((b) => slotMap.get(b) ?? 1);
    setChoices((all) => {
      const c = all[tab]!;
      const features = renumberFeatures(c.settings.featureFilaments, slotMap);
      return features ? { ...all, [tab]: { ...c, settings: { ...c.settings, featureFilaments: features } } } : all;
    });
    // Box 1 gone: the box now first gives the plate its own profile.
    commitBoxes(tab, rest, { first: slot === 1 });
  };

  const pick = useCallback((id: string | null, adding = false) => {
    setSelected((before) => {
      if (!id) return new Set();
      if (!adding) return new Set([id]);
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** Shift-click in the list: everything between the last one clicked and this one. */
  const anchor = useRef<string | null>(null);
  const pickInList = (id: string, how: "only" | "toggle" | "range", order: string[]) => {
    if (how === "range" && anchor.current && order.includes(anchor.current)) {
      const [a, b] = [order.indexOf(anchor.current), order.indexOf(id)].sort((x, y) => x - y);
      setSelected(new Set(order.slice(a!, b! + 1)));
      return;
    }
    anchor.current = id;
    pick(id, how === "toggle");
  };

  const switchTab = (key: string) => {
    setTab(key);
    setSelected(new Set());
    setTool(null);
  };

  /* ----- changing the plate ----- */

  /** The list's scroll area: rows seen there when removed fly into the buddy's bin. */
  const listBox = useRef<HTMLDivElement>(null);
  /** Every removal goes through here. */
  const remove = (gone: string[]) => {
    if (!gone.length) return;
    // Before the rows go: copies of the ones in sight, for the buddy to catch. Nobody listening: they just go.
    const ghosts = rowGhosts(listBox.current, gone);
    if (ghosts.length) buddyBin(ghosts);
    change(tab, (l) => removeCopies(l, gone));
    setSelected(new Set());
    setTool(null);
  };

  /* ----- clone ----- */

  /** The copy numbers for clones of these objects, or why not. Taken from the waiting copies first, then extras. */
  const planClone = (copyIds: string[], times = 1): { wanted: Array<{ of: string; n: number }> } | { why: string } => {
    const wanted: Array<{ of: string; n: number }> = [];
    const added = new Map<string, number[]>();
    for (const id of Array.from({ length: times }, () => copyIds).flat()) {
      const copy = layout.copies.find((c) => c.id === id);
      const part = copy && partOf(copy.partId);
      if (!copy || !part) return { why: "That object is not on the plate." };
      const got = cloneNumber(part, known.get(part.id)?.pool ?? [], onBuilder(part.id), added.get(part.id));
      if ("why" in got) return got;
      added.set(part.id, [...(added.get(part.id) ?? []), got.n]);
      wanted.push({ of: id, n: got.n });
    }
    return { wanted };
  };
  /** What Ctrl/Cmd+C copied: pasting clones these. */
  const copied = useRef<string[]>([]);
  /** Clone asks how many first. */
  const [cloning, setCloning] = useState<string[] | null>(null);
  const [cloneCount, setCloneCount] = useState(1);
  const askClone = (copyIds: string[]) => {
    const plan = planClone(copyIds);
    if ("why" in plan) return toast.note(plan.why);
    setCloneCount(1);
    setCloning(copyIds);
  };
  const cloneOf = (copyIds: string[], times = 1) => {
    const plan = planClone(copyIds, times);
    if ("why" in plan) return toast.note(plan.why);
    const { wanted } = plan;
    setKnown((before) => {
      const next = new Map(before);
      for (const w of wanted) {
        const partId = layout.copies.find((c) => c.id === w.of)!.partId;
        const had = next.get(partId);
        if (had) next.set(partId, { ...had, pool: [...new Set([...had.pool, w.n])] });
      }
      return next;
    });
    change(tab, (l) => cloneCopies(l, wanted, models, bed));
    setSelected(new Set(wanted.map((w) => copyId(layout.copies.find((c) => c.id === w.of)!.partId, w.n))));
    setTool(null);
    const extra = wanted.filter((w) => isExtra(w.n, partOf(layout.copies.find((c) => c.id === w.of)!.partId)?.quantity ?? Infinity)).length;
    // Only worth saying when it is past what the job asked for.
    if (extra) toast.note(`${extra === 1 ? "That is an extra copy" : `${extra} are extra copies`}, on top of what the job asked for.`);
  };

  /* ----- auto-arrange ----- */

  // The space Arrange leaves between objects, kept on this computer.
  const [spacing, setSpacing] = useState(() => {
    try {
      const n = Number(localStorage.getItem(SPACING_KEY));
      return n >= 0.1 && n <= 40 ? n : SPACING;
    } catch {
      return SPACING;
    }
  });
  const rememberSpacing = (mm: number) => {
    setSpacing(mm);
    try {
      localStorage.setItem(SPACING_KEY, String(mm));
    } catch {}
  };
  const [turnToFit, setTurnToFit] = useState(() => {
    try {
      return sessionStorage.getItem(TURN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const rememberTurn = (on: boolean) => {
    setTurnToFit(on);
    try {
      sessionStorage.setItem(TURN_KEY, on ? "1" : "0");
    } catch {}
  };

  /** One auto-arrange at a time from the A key. */
  const arranging = useRef(false);
  /** The printer's slicer's arranger through the server; if it can't, the arranger here does it. One undoable change either way. */
  const arrange = async () => {
    const key = tab;
    const slicer = slicerName(printerOf(key).engine);
    const items = checks[key]!.placed;
    try {
      const input: ArrangeInput = {
        printerCode: choices[key]!.printerCode,
        rotate: turnToFit,
        spacing,
        settings: choices[key]!.settings,
        objects: items.map((p) => ({ key: p.copy.id, partId: p.copy.partId, matrix: matrixOf(p.transform) })),
      };
      const result = await arrangePlate(input);
      const matrices = Object.fromEntries(result.placements.map((p) => [p.key, p.matrix]));
      change(key, (l) => arranged(l, matrices, result.left, models, bedOf(key), Math.max(spacing, result.spacing ?? 0)));
      // More room than asked: its supports or brim need it.
      const roomier = result.spacing !== undefined && result.spacing > spacing ? ` ${result.spacing} mm apart, as its supports and brim need.` : "";
      // Said only when something is not as asked: objects left over, or more room than set.
      if (result.left.length) toast.note(`${plural(result.left.length, "object")} did not fit on the bed and ${result.left.length === 1 ? "waits" : "wait"} beside it.${roomier}`);
      else if (roomier) toast.note(roomier.trim());
    } catch (error) {
      change(key, (l) => settle(tidy(l), models, bedOf(key)));
      const why = error instanceof Error && error.message ? ` (${error.message.replace(/\.$/, "")})` : "";
      toast.note(`${slicer}'s arranger could not run${why}, so the objects were tidied here instead. Undo puts them back.`);
    }
  };

  /* ----- auto-orient ----- */

  /** One auto-orient at a time. */
  const orienting = useRef(false);
  /**
   * The printer's slicer's Auto orient on these objects (the picked ones, else everything on the bed): each is
   * turned the way it thinks prints best, and stays where it stands. One undoable change.
   */
  const orient = async (ids?: string[]) => {
    if (orienting.current) return;
    const key = tab;
    const slicer = slicerName(printerOf(key).engine);
    const wanted = new Set(ids ?? (picked.size ? [...picked] : []));
    const items = checks[key]!.placed.filter((p) => wanted.size === 0 || wanted.has(p.copy.id));
    if (items.length === 0) return void toast.note("Nothing on the bed to orient.");
    orienting.current = true;
    try {
      const result = await orientPlate({ printerCode: choices[key]!.printerCode, objects: items.map((p) => ({ key: p.copy.id, partId: p.copy.partId, matrix: matrixOf(p.transform) })) });
      const turns = new Map(result.placements.map((p) => [p.key, p.matrix]));
      // Only the turn: where each one stands, and its size, stay as they were.
      change(key, (l) => ({
        ...l,
        copies: l.copies.map((c) => {
          const matrix = turns.get(c.id);
          const model = models[c.partId];
          return matrix && model ? { ...c, rotation: fromMatrix(model, matrix).rotation } : c;
        }),
      }));
    } catch (error) {
      const why = error instanceof Error && error.message ? ` (${error.message.replace(/\.$/, "")})` : "";
      toast.note(`${slicer} could not orient${why}. Nothing was turned.`);
    } finally {
      orienting.current = false;
    }
  };

  /* ----- pieces: a file's separate bodies, and Split to objects ----- */

  /**
   * Wholes split here, and their pieces. `live` is what the server has now: the pieces (split), or the
   * whole (joined again by an undo). Undo and redo across a split ask the server first.
   */
  const [split, setSplit] = useState<ReadonlyMap<string, { pieces: string[]; live: "whole" | "pieces" }>>(new Map());
  /** Parts the server has retired for now: split wholes, and the pieces of ones joined again. */
  const retired = useMemo(() => new Set([...split].flatMap(([whole, s]) => (s.live === "pieces" ? [whole] : s.pieces))), [split]);
  // What each file on this plate is made of. Pieces made here are one piece each: no need to ask.
  const madeHere = useMemo(() => new Set([...split.values()].flatMap((s) => s.pieces)), [split]);
  const piecesWanted = [...partsOn(layout)].filter((id) => !madeHere.has(id));
  const pieceAnswers = useQueries({ queries: piecesWanted.map((id) => piecesQuery(id)) });
  const piecesOf = (partId: string) => pieceAnswers[piecesWanted.indexOf(partId)]?.data ?? null;
  const pieceCount = (partId: string) => {
    const p = piecesOf(partId);
    return p ? p.pieces.length + p.more : 0;
  };

  /** Asking the server to split or join: one at a time, and nothing else undoes meanwhile. */
  const [working, setWorking] = useState<string | null>(null);
  const workingNow = useRef(false);
  const withServer = async (words: string, work: () => Promise<void>) => {
    if (workingNow.current) return;
    workingNow.current = true;
    setWorking(words);
    try {
      await work();
    } catch (error) {
      sadBuddy();
      toast.oops(error);
    } finally {
      workingNow.current = false;
      setWorking(null);
    }
  };

  /** The pieces join the builder's parts, on the whole's tab and with its copy numbers; the whole stays known, for undo. */
  const learnPieces = (whole: PartView, pieces: PartView[]) =>
    setKnown((before) => {
      const next = new Map(before);
      const w = before.get(whole.id);
      if (w) next.set(whole.id, { ...w, part: whole });
      for (const p of pieces) next.set(p.id, { part: p, jobTitle: w?.jobTitle ?? "", tab: w?.tab ?? tab, pool: w?.pool ?? waitingNumbers(p) });
      return next;
    });
  /** Their meshes, read before the plate changes, so they stand in place at once. One that won't read shows as such later. */
  const readPieces = (pieces: PartView[]) => Promise.allSettled(pieces.map((p) => loadModel(p.meshUrl, "stl")));

  /** Split to objects: every copy of this object's file becomes one object per piece, where it stood. One undoable step. */
  const splitObject = (id: string) => {
    const key = tab;
    const copy = layouts[key]!.copies.find((c) => c.id === id);
    if (!copy) return;
    const whole = copy.partId;
    // Where each copy stands now: the pieces take its place exactly.
    const matrices = Object.fromEntries(checks[key]!.placed.filter((p) => p.copy.partId === whole).map((p) => [p.copy.id, matrixOf(p.transform)]));
    void withServer("Splitting it into pieces…", async () => {
      const result = await splitPart(client, whole);
      await readPieces(result.pieces);
      const ids = result.pieces.map((p) => p.id);
      learnPieces(result.whole, result.pieces);
      setSplit((before) => new Map(before).set(whole, { pieces: ids, live: "pieces" }));
      change(key, (l) => splitLayout(l, whole, ids, matrices));
      setSelected(new Set(ids.map((p) => copyId(p, copy.n))));
      setTool(null);
      cheerBuddy();
    });
  };

  /** The split that this step of the history crosses, if any: a whole the step brings back, or pieces it brings back. */
  const crossing = (from: Layout, to: Layout) => {
    const [had, will] = [partsOn(from), partsOn(to)];
    for (const [whole, s] of split) {
      if (s.live === "pieces" && will.has(whole) && !had.has(whole)) return { whole, to: "whole" as const };
      if (s.live === "whole" && s.pieces.some((p) => will.has(p) && !had.has(p))) return { whole, to: "pieces" as const };
    }
    return null;
  };
  /** Step back or forward; across a split the server joins or splits first, and only once it agrees does the plate change. */
  const step = (key: string, back: boolean) => {
    if (workingNow.current) return;
    const target = back ? peekUndo(key) : peekRedo(key);
    const cross = target && crossing(layouts[key]!, target);
    const move = () => (back ? undoStep(key) : redoStep(key));
    if (!cross) return move();
    void withServer(cross.to === "whole" ? "Joining the pieces again…" : "Splitting it into pieces again…", async () => {
      if (cross.to === "whole") {
        const result = await joinPart(client, cross.whole);
        await readPieces([result.whole]);
        learnPieces(result.whole, result.pieces);
      } else {
        const result = await splitPart(client, cross.whole);
        await readPieces(result.pieces);
        learnPieces(result.whole, result.pieces);
      }
      setSplit((before) => new Map(before).set(cross.whole, { ...before.get(cross.whole)!, live: cross.to }));
      move();
      setSelected(new Set());
      setTool(null);
    });
  };
  const undo = (key: string) => step(key, true);
  const redo = (key: string) => step(key, false);

  const choose = (next: Choices) => {
    const now = choices[tab]!;
    setChoices((all) => ({ ...all, [tab]: next }));
    if (next.printerCode === now.printerCode) return;
    const to = options.find((p) => p.code === next.printerCode) ?? printer;
    replace(tab, (l) => refit(l, models, to.bed));
    if (canPaintColour(to, viewFor(to.code))) {
      // The same boxes, each on the new printer's spool nearest it; then its other loaded places.
      const loaded = freshOptions?.find((p) => p.code === to.code) ?? to;
      const kept = rebind(filaments[tab] ?? [], loaded);
      while (kept.length > 1 && isEmptyBox(kept.at(-1)!)) kept.pop();
      commitBoxes(tab, reopenPalette(kept, loaded, viewFor(to.code)), { on: to, choice: next });
    } else toOneColour(tab, to, next);
  };

  /**
   * A plate moved to a printer with one nozzle prints one colour: its colour paint goes, and a plate holding
   * parts of several colours becomes one plate per colour, each on a tab of its own.
   */
  const toOneColour = (key: string, to: Printer, next: Choices, quiet = false) => {
    const t = tabs.find((x) => x.key === key)!;
    const l = layouts[key]!;
    const painted = Object.values(l.paint).some((p) => p.colour && (p.colour.base !== 1 || Object.values(p.colour.slots).some((tris) => tris.length > 0)));
    const plain = (layout: Layout) => mapPaint(layout, (p) => (p.colour ? { enforce: p.enforce, block: p.block } : p));
    const loaded = freshOptions?.find((p) => p.code === to.code) ?? to;
    const partIds = Object.keys(l.paint);
    const groups = groupByFilament(partIds.flatMap((id) => {
      const part = partOf(id);
      return part ? [{ id, material: part.material, colourName: part.colourName, colourHex: part.colourHex }] : [];
    }));
    const one = (g: { material: string; colourName: string; colourHex?: string }) =>
      startOneFilament(loaded, g.material, g.colourName, colourOf(g.material, g.colourName)?.hex ?? g.colourHex ?? t.colourHex, next.filamentPreset);
    if (groups.length <= 1) {
      const g = groups[0] ?? { material: t.material, colourName: t.colourName };
      // Not a step to undo, like the bed changing with the printer.
      replace(key, plain);
      setTabs((all) => all.map((x) => (x.key === key ? { ...x, merged: false, colourName: g.colourName, colourHex: colourOf(g.material, g.colourName)?.hex ?? x.colourHex } : x)));
      setFilamentsOf(key, [one(g)]);
      if (painted && !quiet) toast.note(`The ${to.name} prints one colour per plate, so the colours painted on this plate were dropped.`);
      return;
    }
    // The first colour stays on this tab; every other colour gets a plate of its own, its copies where they were.
    const taken = new Set(tabs.map((x) => x.key));
    const made = groups.map((g, i) => {
      let newKey = i === 0 ? key : g.key;
      for (let n = 2; i > 0 && taken.has(newKey); n += 1) newKey = `${g.key} (${n})`;
      taken.add(newKey);
      const ids = new Set(g.parts.map((p) => p.id));
      const layout: Layout = plain({ paint: Object.fromEntries(Object.entries(l.paint).filter(([id]) => ids.has(id))), copies: l.copies.filter((c) => ids.has(c.partId)) });
      return { key: newKey, group: g, layout, ids };
    });
    for (const m of made) put(m.key, m.layout);
    setTabs((all) =>
      all.flatMap((x) =>
        x.key !== key
          ? [x]
          : made.map((m): TabStart => ({ key: m.key, material: m.group.material, colourName: m.group.colourName, colourHex: colourOf(m.group.material, m.group.colourName)?.hex ?? x.colourHex, parts: [], merged: false })),
      ),
    );
    setFilaments((all) => ({ ...all, ...Object.fromEntries(made.map((m) => [m.key, [one(m.group)]])) }));
    setChoices((all) => ({ ...all, ...Object.fromEntries(made.map((m) => [m.key, next])) }));
    setNames((all) => ({ ...all, ...Object.fromEntries(made.slice(1).map((m) => [m.key, DEFAULT_PLATE_NAME])) }));
    setKnown((before) => {
      const out = new Map(before);
      for (const m of made) for (const id of m.ids) {
        const had = out.get(id);
        if (had) out.set(id, { ...had, tab: m.key });
      }
      return out;
    });
    setSelected(new Set());
    setTool(null);
    if (!quiet) toast.note(`The ${to.name} prints one colour per plate, so this is ${groups.length} plates now, one per colour, each on its own tab.${painted ? " The colours painted on it were dropped." : ""}`);
  };
  // A reopened plate's boxes were put in the printer's order: its walls' and supports' slots follow, and the box
  // now first gives the plate its own profile. Not a change to the plate, so it counts as the plate's own choices.
  useEffect(() => {
    const next = { ...choices };
    let changed = false;
    for (const t of start.tabs) {
      const map = opening[t.key]?.slotMap;
      const c = choices[t.key];
      if (!map || !c) continue;
      const head = opening[t.key]!.filaments[0];
      const features = renumberFeatures(c.settings.featureFilaments, map);
      next[t.key] = { ...c, ...(features ? { settings: { ...c.settings, featureFilaments: features } } : {}), ...(map.get(1) !== 1 && head && !isEmptyBox(head) ? { filamentPreset: head.profile, spoolColourId: head.spoolColourId ?? null } : {}) };
      changed = true;
    }
    if (!changed) return;
    firstChoices.current = { ...firstChoices.current, ...next };
    setChoices(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the builder opens
  }, []);
  // Parts of every colour were put on one plate for a printer with several nozzles, but this plate starts on
  // one with a single nozzle after all (another fitted better): one plate per colour, as ever.
  useEffect(() => {
    for (const t of start.tabs) if (t.merged && !t.filaments?.length && !canPaintColour(printerOf(t.key))) toOneColour(t.key, printerOf(t.key), choices[t.key]!, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the builder opens
  }, []);

  const onBuilder = useCallback(
    (partId: string) => new Set(Object.values(layouts).flatMap((l) => l.copies.filter((c) => c.partId === partId).map((c) => c.n))),
    [layouts],
  );

  const [adding, setAdding] = useState(false);
  const offers: Offer[] = [...known.values()]
    .filter((k) => k.tab === tab && !retired.has(k.part.id))
    .map((k) => {
      const taken = onBuilder(k.part.id);
      return { part: partOf(k.part.id)!, jobTitle: k.jobTitle, free: k.pool.filter((n) => !taken.has(n)) };
    });

  const add = (picks: Pick[]) => {
    if (!picks.length) return;
    setKnown((before) => {
      const next = new Map(before);
      for (const p of picks) {
        const had = next.get(p.part.id);
        // Extra copies (numbered past the quantity) join the pool too, so undo and the picker know them.
        next.set(p.part.id, { ...(had ?? { part: p.part, jobTitle: p.jobTitle, tab }), pool: [...new Set([...(had?.pool ?? []), ...p.pool, ...p.numbers])] });
      }
      return next;
    });
    // On a plate of several colours, a part new to it starts in the box nearest its colour (or one of its own).
    let list = filaments[tab] ?? [];
    const paintFor = new Map<string, typeof EMPTY_PAINT & { colour?: ColourPaint }>();
    if (colourHere) {
      const used = new Set(usedOf(tab));
      const plateProfile = choices[tab]!.filamentPreset;
      for (const p of picks) {
        if (layout.paint[p.part.id]) continue;
        const own = p.part.material === here.material && plateProfile ? plateProfile : bestFilament(printer, p.part.material, colourOf(p.part.material, p.part.colourName)?.id ?? null) || plateProfile;
        const got = boxForPart(loadedHere(), list, used, p.part, singleHere, own);
        list = got.filaments;
        used.add(got.slot);
        paintFor.set(p.part.id, { ...EMPTY_PAINT, colour: { base: got.slot, slots: {} } });
      }
      if (list !== filaments[tab]) {
        // A new box takes its place in the printer's order, and the new parts' colours with it.
        const moved = commitBoxes(tab, list);
        for (const [id, paint] of paintFor) paintFor.set(id, renumberPaint(paint, moved) as typeof paint);
      }
    }
    change(tab, (l) => settle(picks.reduce((acc, p) => addCopies(acc, p.part.id, p.numbers, paintFor.get(p.part.id)), l), models, bed));
  };

  /*
   * Makers and admins: files from this computer, straight onto this tab in its filament. The first
   * upload makes a print of your own (no review, in the queue at once); later ones add to it.
   */
  const createJob = useCreateJob();
  const addParts = useAddParts();
  const [uploadJob, setUploadJob] = useState<string | null>(null);
  const uploadHere = async (files: File[]): Promise<boolean> => {
    try {
      const uploads = await Promise.all(files.map((file) => uploadFile(file, () => {})));
      const parts = uploads.map((upload) => ({ upload, quantity: 1, material: here.material, colourName: here.colourName }));
      const job = uploadJob
        ? await addParts.mutateAsync({ code: uploadJob, parts })
        : await createJob.mutateAsync({ title: nameFrom(files[0]!.name) || "Slicer print", note: "", direct: true, parts });
      setUploadJob(job.code);
      // The parts just made: the last ones, as parts are numbered on.
      const fresh = job.parts.filter((p) => p.n > job.parts.length - uploads.length);
      add(fresh.map((part) => ({ part, jobTitle: job.title, numbers: waitingNumbers(part), pool: waitingNumbers(part) })));
      cheerBuddy();
      return true;
    } catch (error) {
      sadBuddy();
      toast.oops(error);
      return false;
    }
  };

  /* ----- keys: Delete, select all, undo ----- */

  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    // Looking at the slice, there is nothing here to pick or move.
    const painting = isPaintTool(tool);
    if (e.defaultPrevented || adding || viewOf(tab) !== "edit" || busyElsewhere(e.target, painting)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    // Painting: undo and redo its strokes, Escape or its own key (P or K) to leave; nothing else.
    if (painting) {
      if (mod && key === "z" && !e.shiftKey) {
        if (depth(tab) > paintFrom.current) undo(tab);
      } else if (mod && ((key === "z" && e.shiftKey) || key === "y")) redo(tab);
      // P on a dropdown picks from it by its first letter; only Escape leaves from there.
      else if (e.key === "Escape" || (!mod && !e.altKey && !e.shiftKey && key === toolInfo(tool).shortcut.toLowerCase() && !busyElsewhere(e.target))) setTool(null);
      // The rest (delete, arrange, the other tools) waits until painting is done.
      else return;
      e.preventDefault();
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && !mod && picked.size) remove([...picked]);
    else if (mod && key === "a") setSelected(new Set(layout.copies.map((c) => c.id)));
    // Copy what is picked, then paste to add a clone of each, as many times as you like.
    else if (mod && key === "c" && picked.size) {
      copied.current = [...picked];
      toast.note(picked.size === 1 ? "Copied. Paste to add a clone." : `Copied ${picked.size} objects. Paste to add a clone of each.`);
    } else if (mod && key === "v" && copied.current.length) {
      const here = copied.current.filter((id) => layout.copies.some((c) => c.id === id));
      if (here.length) cloneOf(here);
    }
    else if (mod && key === "z" && !e.shiftKey) undo(tab);
    else if (mod && ((key === "z" && e.shiftKey) || key === "y")) redo(tab);
    // A: auto-arrange with the spacing and turning set in its popup.
    else if (!mod && !e.altKey && !e.shiftKey && key === "a") {
      if (arrangeOff) toast.note(`Can't auto-arrange: ${arrangeOff.toLowerCase()}.`);
      else if (!arranging.current) {
        arranging.current = true;
        void arrange().finally(() => (arranging.current = false));
      }
    }
    // O: Auto orient the picked objects, or everything on the bed.
    else if (!mod && !e.altKey && !e.shiftKey && key === "o") {
      if (arrangeOff) toast.note(`Can't auto-orient: ${arrangeOff.toLowerCase()}.`);
      else void orient();
    }
    else if (e.key === "Escape" && tool) setTool(null);
    else if (e.key === "Escape" && picked.size) setSelected(new Set());
    else if (!mod && !e.altKey && !e.shiftKey && toolForKey(key)) {
      const wanted = toolForKey(key)!;
      if (wanted === "clone") {
        if (!picked.size) return;
        askClone([...picked]);
      } else if (wanted === "colour" && !colourHere) toast.note(`Paint colour: ${COLOUR_PAINT_OFF}`);
      else if (picked.size === 1) setTool(tool === wanted ? null : wanted);
      else return;
    }
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  /* ----- off to the slicer ----- */

  const label = (key: string) => {
    const t = tabs.find((x) => x.key === key)!;
    if (!t.merged) return `${t.material} · ${t.colourName}`;
    // A plate of several kinds of filament names them all (the kinds its objects use).
    const boxes = filaments[key] ?? [];
    return [...new Set([t.material, ...usedOf(key).flatMap((s) => (boxes[s - 1] && !isEmptyBox(boxes[s - 1]!) ? [boxes[s - 1]!.material] : []))])].join(" + ");
  };
  const filled = tabs.filter((t) => layouts[t.key]!.copies.length > 0);
  const several = tabs.length > 1;
  const on = (key: string) => (several ? `${label(key)}: ` : "");
  // Save and Slice take every plate that can still change; Send to print, the one on this tab.
  const open = filled.filter((t) => !lockedOf(t.key));

  /** What stops these plates being saved as they are, or null. */
  const problemOf = (list: TabStart[]): string | null => {
    for (const t of list) {
      const bad = layouts[t.key]!.copies.find((c) => broken.has(c.partId));
      if (bad) return `${on(t.key)}Could not read ${known.get(bad.partId)?.part.modelName ?? "a model"}. Remove it from the plate.`;
    }
    for (const t of list) {
      const l = layouts[t.key]!;
      if (l.copies.some((c) => !models[c.partId]) || checks[t.key]!.placed.length < l.copies.length) return "Loading the models.";
    }
    for (const t of list) if (checks[t.key]!.placed.length > 0 && onBed(t.key).length === 0) return `${on(t.key)}Nothing is on the bed. Move an object onto it, or auto-arrange.`;
    for (const t of list) if (checks[t.key]!.advice) return `${on(t.key)}${checks[t.key]!.advice}`;
    for (const t of list) {
      const p = printerOf(t.key);
      if (!choices[t.key]!.processPreset || p.processes.length === 0) return `${on(t.key)}The ${p.name} has no process profile yet: add one on its page.`;
    }
    for (const t of list) {
      const p = printerOf(t.key);
      if (paintsColour(t.key)) {
        // Every box in use needs a profile of this printer's, and one kind of filament per nozzle.
        const boxes = filaments[t.key] ?? [];
        const used = usedOf(t.key).filter((s) => boxes[s - 1] && !isEmptyBox(boxes[s - 1]!));
        const profileOf = (s: number) => (s === 1 ? choices[t.key]!.filamentPreset || boxes[0]!.profile : boxes[s - 1]!.profile);
        const missing = used.find((s) => !p.filaments.some((f) => f.name === profileOf(s)));
        if (missing) return `${on(t.key)}Pick a filament profile for ${missing}.`;
        const clash = used.length ? boxBlock(boxes, used, used[0]!, singleNozzleOf(p, viewFor(p.code)), whereOn(p)) : null;
        if (clash) return `${on(t.key)}${clash}`;
        continue;
      }
      if (choices[t.key]!.filamentPreset) continue;
      return `${on(t.key)}${mustPickFilament(p) ? `The ${p.name} can't tell what is loaded: pick its filament profile.` : "Pick a filament profile."}`;
    }
    return null;
  };

  const reason =
    filled.length === 0
      ? editing
        ? "A plate needs at least one object. To empty it, take it apart from its page."
        : "Every object is off the plates. Undo, or add parts."
      : open.length === 0
        ? `${several ? "These plates are" : "This plate is"} with the printer now. Open ${several ? "their pages" : "its page"} to follow along.`
        : problemOf(open);

  const printerView = viewFor(printer.code);
  const locked = lockedOf(tab);
  const plate = plateOf(tab);
  const view = viewOf(tab);
  // Painting supports or colour takes over the bed; everything else waits.
  const painting = isPaintTool(tool) && view === "edit";
  const sendReason = locked
    ? `It is with the ${plate?.printer.name ?? printer.name} now.`
    : plate?.sendQueued
      ? `It goes to the ${plate.printer.name} as soon as it is sliced.`
      : layout.copies.length === 0
        ? "There is nothing on this plate to print."
        : (problemOf([here]) ?? (editing?.demo ? "A demo plate is never sent to a printer." : cannotSend(printerView, printer.name)));

  // Looking at a slice of an older version of what is on screen: say so.
  const news = newsOf(plate, view === "sliced" && savedAs[tab] !== undefined && changedSince(tab));

  const [busy, setBusy] = useState<AfterSave | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [sendFailed, setSendFailed] = useState<Error | null>(null);

  /**
   * What a tab's plate prints with, as saved: only the filaments some part uses, numbered from 1, and each
   * part's paint to match. Slot 1 takes the profile and colour settings picked in the panel.
   */
  /** The filaments a plate really prints with, as it would be saved: the ones its parts on the bed use. */
  const usedFilaments = (key: string) => (layouts[key]!.copies.length ? packedOf(key).filaments : []);
  const packedOf = (key: string) => {
    const t = tabs.find((x) => x.key === key)!;
    const c = choices[key]!;
    const list = filaments[key]?.length ? filaments[key]! : [startOneFilament(printerOf(key), t.material, t.colourName, t.colourHex, c.filamentPreset)];
    const synced = list.map((f, i) => (i === 0 ? { ...f, profile: c.filamentPreset || f.profile, spoolColourId: c.spoolColourId ?? null } : f));
    return packFilaments(synced, paintOnBed(key), paintsColour(key), featureSlots(c.settings));
  };
  /** How many colours a tab's plate prints in: what its parts use, and what its walls, supports or tower use. */
  const coloursOf = (key: string) =>
    paintsColour(key) ? new Set([...plateSlotsUsed(Object.values(layouts[key]!.paint)), ...featureSlots(choices[key]!.settings)].filter((n) => n <= (filaments[key]?.length ?? 1))).size : 1;
  /** The prime tower of a tab's plate, when it prints in several colours. */
  const towerOf = (key: string) => towerBox(choices[key]!.settings, bedOf(key), coloursOf(key), choices[key]!.processPreset);
  /**
   * The settings as saved: each part's slot renumbered as the colours were packed (a slot no longer there is
   * each object's own again), and the prime tower's spot as the bed shows it.
   */
  const savedSettings = (key: string, slotMap: ReadonlyMap<number, number>): PrintSettings => {
    const settings = choices[key]!.settings;
    const box = towerOf(key);
    const features = settings.featureFilaments && Object.fromEntries(Object.entries(settings.featureFilaments).map(([k, n]) => [k, n ? (slotMap.get(n) ?? 0) : 0]));
    return { ...settings, ...(features ? { featureFilaments: features } : {}), ...(box ? { primeTowerX: box.x, primeTowerY: box.y } : {}) };
  };

  const inputOf = (key: string): NewPlateInput => {
    const t = tabs.find((x) => x.key === key)!;
    const l = layouts[key]!;
    const c = choices[key]!;
    const items = onBed(key);
    const packed = packedOf(key);
    const first = packed.filaments[0]!;
    return {
      printerCode: c.printerCode,
      processPreset: c.processPreset,
      filamentPreset: first.profile,
      spoolColourId: first.spoolColourId ?? null,
      extruder: c.extruder,
      nozzle: c.nozzle,
      filament: first.material,
      colourName: first.colourName,
      filaments: packed.filaments,
      bedType: c.bedType,
      settings: savedSettings(key, packed.slotMap),
      notes: c.notes,
      // The job's own copies first, then the extra ones (numbered past the quantity), and how many are extra.
      parts: Object.keys(paintOnBed(key)).map((partId) => {
        const mine = items.filter((p) => p.copy.partId === partId).map((p) => ({ n: p.copy.n, matrix: matrixOf(p.transform) }));
        const { ordered, extras } = orderCopies(mine, partOf(partId)?.quantity ?? Infinity);
        return { partId, paint: packed.paints[partId] ?? l.paint[partId]!, matrices: ordered.map((c) => c.matrix), extras };
      }),
    };
  };

  /** The plates list shows this drawing. The plate is made either way. */
  const keepPicture = (code: string, key: string) => {
    const slots = paintsColour(key) ? slotColoursOf(key) : [];
    const items = onBed(key).map((p) => {
      const colour = p.pose.paint.colour;
      return { model: p.model, colour: (colour && slots[colour.base - 1]) || colourOn(key), matrix: matrixOf(p.transform), ...(colour && slots.length ? { painted: { slots, colour } } : {}) };
    });
    return Promise.all([
      drawPlate(printerOf(key).bed, items)
        .then((png) => savePlatePicture(code, png))
        .catch((e) => console.warn("Could not keep the plate's picture:", e)),
      // What the printer shows on its screen while it prints this plate.
      drawPrinterPicture(items)
        .then((pictures) => savePrinterPicture(code, pictures))
        .catch((e) => console.warn("Could not keep the printer's picture:", e)),
    ]);
  };

  /* ----- save, slice, send to print ----- */

  const slicePlate = useSlicePlate();
  const sendPlate = useSendPlate();
  const warnAfterSend = useSendWarning();
  const renamePlate = useRenamePlate();

  /**
   * Save, slice or send the plates on these tabs, each the least way it can
   * (save-plan.ts): made the first time, replaced once changed, otherwise
   * sliced or sent as they are. Their pictures are drawn on every save.
   * Answers each tab's plate as the server has it now.
   */
  async function act(list: string[], after: AfterSave, send?: SendInput): Promise<PlateDetail[]> {
    const steps = new Map(list.map((key) => [key, stepFor({ code: codes[key] ?? null, plate: plateOf(key) ?? null, changed: changedSince(key), name: names[key] ?? "" }, after)]));
    // As they are now: the layout and settings saved, and the name asked for.
    const asked = new Map(list.map((key) => [key, { layout: layouts[key]!, choices: choices[key]!, filaments: filaments[key], name: names[key] ?? "" }]));
    const body = (key: string): NewPlateInput => ({ ...inputOf(key), name: asked.get(key)!.name, after, send: after === "send" ? send : undefined });
    const out = new Map<string, PlateDetail>();
    const done = (key: string, plate: PlateDetail, wrote: boolean) => {
      out.set(key, plate);
      setCodes((all) => ({ ...all, [key]: plate.code }));
      // The server may have numbered the name ("Untitled (2)"): show it, unless someone typed over it meanwhile.
      setNames((all) => (all[key] === asked.get(key)!.name ? { ...all, [key]: plate.name } : all));
      if (wrote) setSavedAs((all) => ({ ...all, [key]: { layout: asked.get(key)!.layout, choices: asked.get(key)!.choices, filaments: asked.get(key)!.filaments } }));
    };
    const saving = async <T,>(work: Promise<T>) => {
      try {
        return await work;
      } catch (error) {
        throw error instanceof RequestError && error.status === 409 ? new Conflict(error.message) : error;
      }
    };

    const fresh = list.filter((key) => steps.get(key)!.do === "create");
    if (fresh.length) {
      const bodies = fresh.map(body);
      const made = await saving(create.mutateAsync({ plates: bodies }));
      const claimed = new Set<string>();
      fresh.forEach((key, i) => {
        const b = bodies[i]!;
        const plate = made.find((p) => !claimed.has(p.code) && p.filament === b.filament && p.colourName === b.colourName) ?? made[i]!;
        claimed.add(plate.code);
        done(key, plate, true);
      });
    }
    for (const key of list) {
      const step = steps.get(key)!;
      const code = codes[key];
      if (step.do === "create" || !code) continue;
      if (step.do === "update") {
        done(key, await saving(update.mutateAsync({ code, plate: body(key) })), true);
        continue;
      }
      let plate = plateOf(key)!;
      if (step.rename) plate = await renamePlate.mutateAsync({ code, name: asked.get(key)!.name });
      // The printer gets its pictures from here, so they are drawn before anything goes to it.
      if (step.do !== "keep") await keepPicture(code, key);
      if (step.do === "slice") plate = await slicePlate.mutateAsync({ code, send: after === "send" ? send : undefined });
      if (step.do === "send") {
        const sent = await sendPlate.mutateAsync({ code, ...send! });
        // Gone already; the spool may have matched another profile or colour than it was sliced with.
        warnAfterSend(sent);
        plate = sent;
      }
      done(key, plate, false);
    }
    await Promise.allSettled([...out].filter(([key]) => ["create", "update"].includes(steps.get(key)!.do)).map(([key, plate]) => keepPicture(plate.code, key)));
    return list.map((key) => out.get(key)!);
  }

  /** One press at a time. A conflict opens its dialog; other errors show in the send dialog, or as a toast. */
  async function run(action: AfterSave, work: () => Promise<void>) {
    if (busy) return;
    setBusy(action);
    setSendFailed(null);
    try {
      await work();
    } catch (error) {
      sadBuddy();
      if (error instanceof Conflict) {
        setAsking(false);
        setConflict(error.message);
      } else if (action === "send") setSendFailed(error instanceof Error ? error : new Error(String(error)));
      else toast.oops(error);
    } finally {
      setBusy(null);
    }
  }

  /** Keep the plates as they are, not sliced, and stay here. */
  const save = () =>
    run("save", async () => {
      const plates = await act(open.map((t) => t.key), "save");
      cheerBuddy();
      const one = plates.length === 1 ? plates[0]! : null;
      toast.say(one ? `${one.name} is saved${one.status === "draft" ? ", not sliced yet" : ""}.` : `${plates.length} plates are saved.`);
    });

  /** Slice the plates and stay: each one's slice takes the editor's place as it is made. */
  const slice = () =>
    run("slice", async () => {
      const list = open.map((t) => t.key);
      const plates = await act(list, "slice");
      showAs(list, "sliced");
      const started = plates.filter((p) => p.status === "slicing");
      if (started.length === 0) toast.note(plates.length === 1 ? "It is sliced already. Change something to slice it again." : "They are sliced already.");
      else {
        cheerBuddy();
        toast.say(started.length === 1 ? `Slicing ${started[0]!.name}.` : `Slicing ${started.length} plates.`);
      }
    });

  // Sliced and unchanged: Send to print sends it as it is, with no slicing first.
  const directSend = stepFor({ code: codes[tab] ?? null, plate: plate ?? null, changed: changedSince(tab), name: names[tab] ?? "" }, "send").do === "send";

  /** Send to print, with the options asked for: sliced first if need be, then off to its printer. */
  const sendToPrint = (options: SendInput) =>
    run("send", async () => {
      const [plate] = await act([tab], "send", options);
      setAsking(false);
      showAs([tab], "sliced");
      cheerBuddy();
      toast.say(plate!.status === "slicing" ? `Slicing ${plate!.name}. It goes to the ${plate!.printer.name} as soon as it is done.` : `${plate!.name} is on its way to the ${plate!.printer.name}.`);
    });

  // News from the server while you watch: sliced, failed, not sent, printing.
  const seen = useRef(new Map<string, string>());
  useEffect(() => {
    for (const t of tabs) {
      const plate = plateOf(t.key);
      if (!plate) continue;
      const now = `${plate.status}|${plate.sendError ?? ""}`;
      const before = seen.current.get(plate.code);
      seen.current.set(plate.code, now);
      if (!before || before === now) continue;
      const was = before.split("|")[0];
      if (was === "slicing" && plate.status === "ready" && !plate.sendQueued) {
        cheerBuddy();
        toast.say(`${plate.name} is sliced. Have a look round it.`);
      } else if (was === "slicing" && plate.status === "failed") {
        sadBuddy();
        toast.oops(`${plate.name} could not be sliced.`);
      } else if (plate.status === "ready" && plate.sendError && !before.endsWith(`|${plate.sendError}`)) {
        sadBuddy();
        toast.oops(`${plate.name} is sliced, but it was not sent: ${plate.sendError}`);
      } else if (was !== "printing" && plate.status === "printing") {
        cheerBuddy();
        toast.say(`${plate.name} is printing on the ${plate.printer.name}.`);
      }
    }
  });

  /* ----- the page ----- */

  const nameOf = (id: string) => {
    const copy = layout.copies.find((c) => c.id === id);
    const part = copy && partOf(copy.partId);
    return part ? `${part.modelName}, ${part.code} copy ${copy.n}` : "An object";
  };
  const chosenName = painting && picked.size === 1 ? nameOf([...picked][0]!) : null;
  const rows: ObjectRow[] = layout.copies.flatMap((c) => {
    const part = partOf(c.partId);
    // On a plate of several colours, the colour it prints in; else the one it asked for.
    const base = colourHere ? filaments[tab]?.[(layout.paint[c.partId]?.colour?.base ?? 1) - 1] : undefined;
    return part
      ? [{ id: c.id, name: part.modelName, partCode: part.code, n: c.n, wanted: part.quantity, material: part.material, colourName: base?.colourName ?? part.colourName, colourHex: base?.colourHex ?? part.colourHex, thumb: thumbOf(part), pieces: piecesOf(c.partId) }]
      : [];
  });
  const draw = useCallback(
    (thumb: Thumbable) => {
      const part = live.get(thumb.id) ?? known.get(thumb.id)?.part;
      if (part) drawMissingPart(part, () => void client.invalidateQueries({ queryKey: ["jobs"] }));
    },
    [live, known, client],
  );
  const notFit = misfits(trouble);
  const problems = new Map<string, string>([
    ...[...trouble].map(([id, t]): [string, string] => [id, TROUBLE_WORD[t]]),
    ...layout.copies.filter((c) => broken.has(c.partId)).map((c): [string, string] => [c.id, "Can't open"]),
  ]);
  const copies = filled.reduce((sum, t) => sum + layouts[t.key]!.copies.length, 0);

  /** Why a tool is off on this printer, whatever is picked: colour needs several nozzles or toolheads. */
  const toolWhy = (t: Tool) => (t === "colour" && !colourHere ? COLOUR_PAINT_OFF : null);
  // The prime tower: a plate in several colours has one, standing on the bed beside its objects.
  const towerHere = towerOf(tab);
  // While painting colour, the plate's boxes are the brush's palette: empty ones, and ones of a kind that would
  // share a nozzle with another kind in use, greyed.
  const strip = colourHere && (filaments[tab]?.length ?? 0) > 0 && (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-rule/60 px-2 py-1.5 sm:px-3">
      <FilamentSlots size="bar" label="Colours to paint with">
        {(filaments[tab] ?? []).map((f, i) => {
          const slot = i + 1;
          const empty = isEmptyBox(f);
          return (
            <Slot
              key={slot}
              n={slot}
              colourHex={f.colourHex}
              empty={empty}
              on={brush === slot}
              blocked={boxWhy(slot)}
              title={empty ? `${slot}: empty` : `${slot}: ${brushName(slot)}`}
              caption={
                empty ? (
                  <span className="text-[0.72rem] text-faint">Empty</span>
                ) : (
                  <>
                    <span className="whitespace-nowrap text-[0.72rem] font-semibold">{f.material}</span>
                    <span className="whitespace-nowrap text-[0.66rem] text-quiet">{f.colourName}</span>
                  </>
                )
              }
              onClick={() => pickBox(slot)}
            />
          );
        })}
      </FilamentSlots>
      <span className="ml-auto hidden px-1 text-[0.78rem] leading-snug text-quiet @lg:inline">Click a colour to paint with it.</span>
    </div>
  );
  const cloneWhyOf = (copyIds: string[]) => {
    const plan = planClone(copyIds);
    return "why" in plan ? plan.why : null;
  };
  const arrangeOff = waitingHere ? "Loading the models" : unreadable.length > 0 ? "A model would not open" : layout.copies.length === 0 ? "Nothing on the plate yet" : null;
  /** Why Split to objects is off right now, if it is. */
  const splitOff = working ? "Busy with the last split" : arrangeOff;
  const barStatus = working
    ? working
    : picked.size === 0
      ? "Pick an object on the bed or in the list to use these tools."
      : picked.size === 1
        ? tool
          ? toolInfo(tool).hint
          : `Picked ${nameOf([...picked][0]!)}.`
        : `${picked.size} objects picked. Clone and Remove work on all of them; the other tools need just one.`;

  /** One object whose file has two pieces or more (and not too many to split). */
  const splittable = (id: string) => {
    const partId = layout.copies.find((c) => c.id === id)?.partId;
    return Boolean(partId) && pieceCount(partId!) >= 2;
  };

  /** Right-click menus: on objects (on the bed or in the list), or on the empty bed (null). */
  const menuFor = (ids: string[] | null): MenuEntry[] =>
    ids
      ? objectMenu(ids.length, {
          tools: view === "edit",
          keys: KEYS,
          onTool: setTool,
          onClone: () => askClone(ids),
          cloneWhy: cloneWhyOf(ids),
          onRemove: () => remove(ids),
          toolWhy,
          onOrient: () => void orient(ids),
          orientOff: arrangeOff,
          // Only a file of several pieces, and only one object at a time.
          ...(ids.length === 1 && splittable(ids[0]!) ? { onSplit: () => splitObject(ids[0]!), splitOff } : {}),
        })
      : bedMenu(
          {
            objects: layout.copies.length,
            canUndo: canUndo(tab),
            canRedo: canRedo(tab),
            arrangeOff,
          },
          KEYS,
          { selectAll: () => setSelected(new Set(layout.copies.map((c) => c.id))), arrange: () => void arrange(), orient: () => void orient(), undo: () => undo(tab), redo: () => redo(tab), add: () => setAdding(true) },
        );

  const kicker = editing ? (
    <BackLink to={`/plates/${editing.code}`}>
      <span className="font-mono">{editing.code}</span>
    </BackLink>
  ) : (
    <BackLink to={homes.prints.to}>{homes.prints.label}</BackLink>
  );

  return (
    <Page
      wide
      kicker={kicker}
      title={plateOf(tab)?.name ?? editing?.name ?? (several ? "New plates" : "New plate")}
      lead={
        editing
          ? "Move, add or remove objects, then save it, slice it here, or send it to print."
          : several
            ? "One plate per filament, each on its own tab. Save and Slice do them all; Send to print sends the one you are looking at."
            : "Drag objects to move them. Pick one, then use the tools above the bed."
      }
      actions={
        <>
          <Button
            kind="ghost"
            size="l"
            icon="file"
            disabled={painting || Boolean(reason) || (busy !== null && busy !== "save")}
            busy={busy === "save" && "Saving"}
            onClick={() => void save()}
            title={reason ?? "Save it as it is, without slicing"}
          >
            {open.length > 1 ? "Save all" : "Save"}
          </Button>
          <Button
            size="l"
            icon="layers"
            disabled={painting || Boolean(reason) || (busy !== null && busy !== "slice")}
            busy={busy === "slice" && "Starting"}
            onClick={() => void slice()}
            title={reason ?? "Slice it and look through its layers here"}
          >
            {open.length > 1 ? "Slice all" : "Slice"}
          </Button>
          <Button
            kind="main"
            size="l"
            icon="send"
            disabled={painting || Boolean(sendReason) || busy !== null}
            onClick={() => {
              setSendFailed(null);
              setAsking(true);
            }}
            title={sendReason ?? `Slice it and start it on the ${printer.name}`}
          >
            Send to print
          </Button>
        </>
      }
    >
      <div inert={painting} className={painting ? "pointer-events-none opacity-50 transition-opacity" : "transition-opacity"}>
      <div className="mb-4 flex items-start gap-3 bg-link-wash p-3 text-[0.9rem] text-text sm:hidden">
        <PixelIcon name="info" size={18} className="mt-0.5 text-link" />
        <p>The plate builder works best on a bigger screen. You can look around here, but dragging is easier with a mouse.</p>
      </div>

      {start.skipped.length > 0 && (
        <p className="mb-4 flex items-start gap-2 text-[0.88rem] text-quiet">
          <PixelIcon name="info" size={18} className="mt-px flex-none" />
          <span>
            Left out because {start.skipped.length === 1 ? "it's" : "they're"} in review, rejected or cancelled: <span className="font-mono">{start.skipped.join(", ")}</span>
          </span>
        </p>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <TextField
            label={several ? `Name of the ${label(tab)} plate` : "Plate name"}
            value={names[tab] ?? ""}
            onChange={(e) => setNames((all) => ({ ...all, [tab]: e.target.value }))}
            // "Untitled" is only a start: one click picks it all, to type over.
            onFocus={(e) => tidyPlateName(e.currentTarget.value) === DEFAULT_PLATE_NAME && e.currentTarget.select()}
            placeholder={DEFAULT_PLATE_NAME}
            maxLength={PLATE_NAME_MAX}
            disabled={locked}
            hint={codes[tab] ? <span className="font-mono text-[0.8rem] text-text">{codes[tab]}</span> : "It gets its code when you save it."}
            className="w-[min(20rem,100%)]"
          />
          {!several && (here.merged && usedFilaments(tab).length > 1 ? <FilamentChips filaments={usedFilaments(tab)} /> : <FilamentChip material={here.material} colourName={here.merged ? null : (filaments[tab]?.[0]?.colourName ?? here.colourName)} colourHex={colourOn(tab)} />)}
        </div>
        <div className="flex flex-col items-end gap-1 max-sm:items-start">
          <p role="status" className={`flex items-center gap-2 text-[0.9rem] font-semibold ${reason ? (reason === "Loading the models." ? "text-quiet" : "text-back-deep") : "text-done-deep"}`}>
            <PixelIcon name={reason ? (reason === "Loading the models." ? "clock" : "warning") : "check"} size={18} />
            {reason ?? (filled.length > 1 ? `Ready: ${plural(copies, "object")} on ${filled.length} plates` : `Ready: ${plural(copies, "object")}`)}
          </p>
          {!reason && sendReason && !locked && (
            <p className="flex max-w-[34rem] items-start gap-1.5 text-[0.84rem] leading-snug text-quiet">
              <PixelIcon name="info" size={12} className="mt-[3px] flex-none" />
              <span>Send to print is off: {sendReason}</span>
            </p>
          )}
        </div>
      </div>

      {several && (
        <div className="mb-4 max-w-full overflow-x-auto pb-1">
          <Tabs
            label="Plates, one per filament"
            value={tab}
            onChange={switchTab}
            items={tabs.map((t) => ({
              value: t.key,
              lead: t.merged && usedFilaments(t.key).length > 1 ? <FilamentChips filaments={usedFilaments(t.key)} /> : <FilamentChip material={t.material} colourName={t.merged ? null : t.colourName} colourHex={t.colourHex} />,
              label: (
                <>
                  {checks[t.key]!.trouble.size > 0 && <PixelIcon name="warning" size={12} label="Needs attention" className="text-back" />}
                  {codes[t.key] && <SliceWord plate={plateOf(t.key)} />}
                </>
              ),
              count: layouts[t.key]!.copies.length,
            }))}
          />
        </div>
      )}

      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_23rem]">
        <Card className="flex flex-col lg:sticky lg:top-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-rule px-3 py-2">
            {/* Once it has been sliced (or is slicing), its slice can take the editor's place. */}
            {codes[tab] && !locked && plate?.status !== "draft" && (
              <Tabs
                label="Show the plate as"
                size="s"
                value={view}
                onChange={(next) => showAs([tab], next)}
                items={[
                  { value: "edit", label: "Edit" },
                  { value: "sliced", label: "Sliced" },
                ]}
              />
            )}
            {locked && plate && <PlateBadge status={plate.status} size="s" />}
            <span className="text-[0.86rem] text-quiet">
              <span className="font-semibold text-text">{printer.name}</span> · <span className="font-mono">{bed.width} × {bed.depth} mm</span>
            </span>
            <span className="flex-1" />
          </div>
          {painting && chosenName && (
            <div className="@container flex flex-wrap items-center gap-2 border-b border-rule px-3 py-2">
              <PixelIcon name={tool === "colour" ? "palette" : "brush"} size={20} />
              <p className="min-w-0 flex-1 truncate text-[0.92rem]">
                {tool === "colour" ? "Painting colour on" : "Painting supports on"} <span className="font-semibold">{chosenName}</span>
              </p>
              <Button size="s" kind="ghost" icon="undo" disabled={depth(tab) <= paintFrom.current} onClick={() => depth(tab) > paintFrom.current && undo(tab)} title="Undo the last stroke (⌘Z or Ctrl Z)">
                Undo
              </Button>
              <Button size="s" kind="ghost" icon="redo" disabled={!canRedo(tab)} onClick={() => redo(tab)} title="Redo (⇧⌘Z or Ctrl Shift Z)">
                Redo
              </Button>
              {tool === "colour" && strip && <div className="-mx-3 -mb-2 basis-full">{strip}</div>}
            </div>
          )}
          {view === "edit" && !painting && (
            <Toolbar
              count={picked.size}
              tool={tool}
              onTool={setTool}
              cloneWhy={picked.size ? cloneWhyOf([...picked]) : null}
              onClone={() => askClone([...picked])}
              onRemove={() => remove([...picked])}
              canUndo={canUndo(tab)}
              canRedo={canRedo(tab)}
              onUndo={() => undo(tab)}
              onRedo={() => redo(tab)}
              arrange={{ off: arrangeOff, slicer: slicerName(printer.engine), turn: turnToFit, onTurn: rememberTurn, spacing, onSpacing: rememberSpacing, run: arrange }}
              orient={{ off: arrangeOff, slicer: slicerName(printer.engine), run: () => void orient() }}
              status={barStatus}
              toolOff={toolWhy}
            />
          )}
          {plate && news && <PlateNews plate={plate} news={news} />}
          <div className={`relative h-[min(62dvh,100vw)] min-h-[20rem] bg-well lg:min-h-[28rem] ${several ? "lg:h-[calc(100dvh-26rem)]" : "lg:h-[calc(100dvh-23rem)]"}`}>
            {view === "sliced" ? (
              <SlicedPane plate={plate} onEdit={locked ? null : () => showAs([tab], "edit")} />
            ) : layout.copies.length === 0 ? (
              <div className="grid size-full place-items-center p-6">
                <EmptyState
                  art="queue-empty"
                  title="Nothing on this plate"
                  action={
                    <Button icon="plus" onClick={() => setAdding(true)}>
                      Add parts
                    </Button>
                  }
                >
                  {editing ? "Add parts, or undo to bring back what you removed." : "It is left out when you slice. Undo brings back what you removed."}
                </EmptyState>
              </div>
            ) : unreadable.length ? (
              <div className="grid size-full place-items-center p-6">
                <EmptyState
                  art="error"
                  title={`Could not read ${partOf(unreadable[0]!.partId)?.modelName ?? "a model"}`}
                  action={
                    <Button kind="danger" icon="trash" onClick={() => remove(unreadable.map((c) => c.id))}>
                      Remove {unreadable.length === 1 ? "it" : `its ${unreadable.length} copies`}
                    </Button>
                  }
                >
                  Its file would not open, so this plate can't be laid out. Remove it to carry on; {editing ? "its copies go back to waiting when you save." : "its copies stay waiting."}
                </EmptyState>
              </div>
            ) : waitingHere ? (
              <div className="grid size-full place-items-center">
                <EmptyState art="loading" title="Loading the models" />
              </div>
            ) : (
              <Stage
                key={tab}
                bed={bed}
                placed={placed}
                trouble={trouble}
                advice={advice}
                colour={colourOn(tab)}
                slotColours={colourHere ? slotColoursOf(tab) : undefined}
                brush={{ slot: brush, name: brushName(brush) }}
                nameOf={nameOf}
                selected={picked}
                onPick={pick}
                tool={tool}
                onTool={setTool}
                onMove={(id, at: Vec2, nudged) => change(tab, (l) => moveTo(l, id, at), nudged ? `nudge ${id}` : undefined)}
                onTurn={(id, rotation: Quat) => change(tab, (l) => turn(l, { [id]: rotation }, models, bed))}
                onScale={(id, scale: Vec3) => change(tab, (l) => rescale(l, { [id]: scale }, models, bed))}
                onColour={(partId, colour: ColourPaint) => change(tab, (l) => patchPaint(l, partId, { colour }))}
                onPaint={(partId, paint: SupportPaint) => {
                  change(tab, (l) => patchPaint(l, partId, paint));
                  // Paint does nothing while supports are off.
                  const c = choices[tab]!;
                  if (paint.enforce.length && c.settings.support === "off") setChoices((all) => ({ ...all, [tab]: { ...c, settings: { ...c.settings, support: "painted" } } }));
                }}
                menuFor={menuFor}
                tower={
                  towerHere && {
                    box: towerHere,
                    clash: towerHits(towerHere, placed.map((p) => p.transform.world)),
                    onDrag: (at) => keepTowerOnBed(at, bed, towerHere),
                    onMove: (at) => {
                      const c = choices[tab]!;
                      setChoices((all) => ({ ...all, [tab]: { ...c, settings: { ...c.settings, primeTowerX: at.x, primeTowerY: at.y } } }));
                    },
                  }
                }
              />
            )}
          </div>
          {view === "edit" && (
            <p className="hidden border-t border-rule px-3 py-2 text-[0.8rem] text-quiet lg:block">
              {painting && tool === "colour"
                ? "Left-drag paints the colour picked above, right-drag takes it back to the object's own. Drag beside the object to turn it; scroll to zoom. Esc or Done when you're finished."
                : painting
                ? "Left-drag paints supports, right-drag removes them, Shift for keep-off. Drag beside the object to turn it; scroll to zoom. Esc or Done when you're finished."
                : "Drag an object to move it, or pick it to use the tools. Drag the empty bed to look around; scroll to zoom."}
            </p>
          )}
        </Card>

        <div inert={painting} className={`flex min-w-0 flex-col gap-5 transition-opacity ${painting ? "pointer-events-none opacity-50" : ""}`}>
          <Card className="flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-rule px-4 py-2.5">
              <h2 className="text-[1rem] font-bold">
                Objects <span className="tnum ml-1 font-normal text-quiet">{layout.copies.length}</span>
              </h2>
              <Button size="s" icon="plus" onClick={() => setAdding(true)}>
                Add parts
              </Button>
            </div>
            {rows.length ? (
              <div ref={listBox} className="max-h-[min(24rem,40dvh)] overflow-y-auto">
                <ObjectList
                  key={tab}
                  rows={rows}
                  selected={picked}
                  problems={problems}
                  onPick={(id, how) => pickInList(id, how, rows.map((r) => r.id))}
                  onRemove={view === "edit" ? (id) => remove([id]) : undefined}
                  onSplit={view === "edit" ? splitObject : undefined}
                  splitOff={splitOff}
                  draw={draw}
                  menuFor={menuFor}
                />
              </div>
            ) : (
              <p className="px-4 py-6 text-center text-[0.9rem] text-quiet">No objects on this plate.</p>
            )}
            <div className="flex flex-wrap gap-2 border-t border-rule bg-well px-3 py-2.5">
              <Button size="s" kind="danger" icon="trash" disabled={!picked.size} onClick={() => remove([...picked])}>
                {picked.size ? `Remove ${picked.size} selected` : "Remove selected"}
              </Button>
              {notFit.length > 0 && (
                <Button size="s" kind="danger" icon="x" onClick={() => remove(notFit)}>
                  {notFit.length === 1 ? "Remove the one that doesn't fit" : `Remove all ${notFit.length} that don't fit`}
                </Button>
              )}
            </div>
            <p className="border-t border-rule px-4 py-2 text-[0.78rem] leading-snug text-quiet">
              <Kbd>Shift</Kbd> or <Kbd>⌘</Kbd>-click picks more, <Kbd>⌘ A</Kbd> picks all, <Kbd>Delete</Kbd> removes. {codes[tab] ? "Removed copies go back to waiting when you save." : "Removed copies stay waiting."}
            </p>
          </Card>

          <Card className="p-4">
            <h2 className="mb-3 text-[1rem] font-bold">{several ? `${label(tab)} plate` : "Print settings"}</h2>
            <Panel
              options={options}
              // Slot 1's material: on a plate of several kinds, the profile picked here is slot 1's.
              material={filaments[tab]?.[0]?.material || here.material}
              colourHex={here.colourHex}
              colourName={here.colourName}
              printerView={printerView}
              printerViews={printers.data}
              // An edited plate keeps "no nozzle picked" until it moves printer; a new one gets the best.
              pickNozzle={!editing || choices[tab]!.printerCode !== editing.printer.code}
              reach={checks[tab]!.reach}
              choices={choices[tab]!}
              onChoose={choose}
              boxes={{
                list: filaments[tab] ?? [],
                placeOf: placeOfBox,
                refuse: refuseBox,
                canSwitch: view === "edit" && !locked,
                onProfile: setBoxProfile,
                onColour: setBoxColour,
                spools: spoolsForBox,
                places: placesToPick(loadedHere(), printerView).length,
                onSpool: setBoxSpool,
                reports: printer.reportsFilament,
                // More boxes on a printer that holds several filaments, up to 10.
                onAdd: colourHere && capacityOf(printer, printerView) > 1 && (filaments[tab]?.length ?? 0) < MAX_SLOTS ? addBox : undefined,
                remove: {
                  why: removeWhy,
                  uses: usesOfBox,
                  into: (slot) => removeInto(filaments[tab] ?? [], usedOf(tab), slot, singleHere),
                  refuse: (slot, into) => boxBlock(filaments[tab] ?? [], usedOf(tab).filter((s) => s !== slot), into, singleHere, whereOn(printer)),
                  onRemove: removeBoxAt,
                },
              }}
              colourSlots={coloursOf(tab) > 1 ? filaments[tab] : undefined}
              tower={towerHere}
            />
          </Card>
        </div>
      </div>

      <Picker
        open={adding}
        onClose={() => setAdding(false)}
        material={here.material}
        colourName={here.colourName}
        colourHex={here.colourHex}
        anyColour={here.merged}
        known={offers}
        onBuilder={onBuilder}
        onAdd={add}
        onUpload={canSlice(me?.role) ? uploadHere : undefined}
        thumbOf={thumbOf}
        draw={draw}
      />

      <SendOptionsDialog
        open={asking}
        onClose={() => setAsking(false)}
        {...(directSend ? { title: "Send to print", confirm: `Send to the ${printer.name}` } : sliceAndSendWords(printer.name))}
        plate={{
          what: tidyPlateName(names[tab]),
          code: codes[tab],
          filament: packedOf(tab).filaments[0]?.material ?? here.material,
          colourName: here.colourName,
          colourHex: here.colourHex,
          filaments: packedOf(tab).filaments,
          extruder: choices[tab]!.extruder,
          nozzle: choices[tab]!.nozzle,
          reach: checks[tab]!.reach,
          pictureUrl: directSend ? plate?.pictureUrl : null,
          grams: directSend ? plate?.grams : null,
          seconds: directSend ? plate?.seconds : null,
        }}
        printer={printerView}
        busy={busy === "send" && (directSend ? "Sending" : "Starting")}
        error={sendFailed}
        problem={printerProblem(printerView, printer.name)}
        onSend={(options) => void sendToPrint(options)}
      />

      <Dialog
        open={cloning !== null}
        onClose={() => setCloning(null)}
        title={cloning && cloning.length > 1 ? `Clone ${cloning.length} objects` : "Clone it"}
        footer={
          <>
            <Button kind="ghost" onClick={() => setCloning(null)}>
              Cancel
            </Button>
            <Button
              kind="main"
              icon="clone"
              onClick={() => {
                const ids = cloning!;
                setCloning(null);
                cloneOf(ids, cloneCount);
              }}
            >
              {cloneCount * (cloning?.length ?? 1) === 1 ? "Add 1 clone" : `Add ${cloneCount * (cloning?.length ?? 1)} clones`}
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const ids = cloning!;
            setCloning(null);
            cloneOf(ids, cloneCount);
          }}
          className="flex flex-col gap-3"
        >
          <NumberField label={cloning && cloning.length > 1 ? "Clones of each" : "How many clones"} value={cloneCount} min={1} max={100} onChange={setCloneCount} />
          <p className="m-0 text-[0.86rem] leading-snug text-quiet">
            Copies still waiting to print are used first; past what the print asked for, they are extra copies. Ones that do not fit wait beside the bed.
          </p>
        </form>
      </Dialog>
      <Dialog
        open={conflict !== null}
        onClose={() => setConflict(null)}
        title="Someone got there first"
        footer={
          <>
            <Button kind="ghost" onClick={() => setConflict(null)}>
              Not now
            </Button>
            <Button icon="refresh" onClick={onReload}>
              Reload the parts
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-[0.94rem] text-quiet">
          <p>Some of these copies went onto another plate while you were working.</p>
          {conflict && <p className="bg-back-wash px-3 py-2 font-medium text-back-deep">{conflict}</p>}
          <p>Reload to start again from what is still waiting. What you arranged here will be lost.</p>
        </div>
      </Dialog>
    </Page>
  );
}

function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-quiet no-underline hover:text-text">
      <PixelIcon name="left" size={12} />
      {children}
    </Link>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="whitespace-nowrap bg-(--ui-key) px-1 font-mono text-[0.74rem] text-text">{children}</kbd>;
}
