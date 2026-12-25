import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import {
  RequestError,
  arrangePlate,
  keys,
  request,
  savePlatePicture,
  savePrinterPicture,
  uploadFile,
  useAddParts,
  useCreateJob,
  useCreatePlates,
  useMe,
  usePrinters,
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
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { NumberField, TextField } from "@client/ui/fields";
import type { MenuEntry } from "@client/ui/context-menu";
import { Dialog } from "@client/ui/overlay";
import { FilamentChip, type Thumbable } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { EmptyState } from "@client/ui/scene";
import { Page } from "@client/ui/shell";
import { Card } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import { slicerName, type AfterSave, type ArrangeInput, type NewPlateInput, type PartView, type PlateDetail, type PrintOptions, type SendInput } from "@shared/api";
import { colourOf } from "@shared/filaments";
import { canSlice } from "@shared/roles";
import { DEFAULT_PLATE_NAME, PLATE_NAME_MAX, tidyPlateName } from "@shared/plate-name";
import type { SupportPaint } from "@shared/geometry/paint";
import { matrixOf } from "@shared/geometry/placement";
import { plateReach } from "@shared/geometry/reach";
import type { Quat, Vec2, Vec3 } from "@shared/geometry/types";

import { loadRemembered, modelColour, mustPickFilament, saveRemembered, startChoices, type Choices } from "./choices";
import { cloneNumber, isExtra, orderCopies, waitingNumbers } from "./copies";
import { useHistory } from "./use-history";
import { bedMenu, keyWords, objectMenu } from "./menus";
import { TROUBLE_WORD, addCopies, arranged, cloneCopies, copyId, misfits, moveTo, placeAll, refit, removeCopies, rescale, setPaint, settle, startLayout, tidy, troubles, turn, whyNot, type Models, type StartPart } from "./layout";
import { ObjectList, type ObjectRow } from "./objects";
import { Panel } from "./panel";
import { Picker, type Offer, type Pick } from "./picker";
import { stepFor } from "./save-plan";
import { PlateNews, SlicedPane, newsOf } from "./sliced-pane";
import { Stage } from "./stage";
import { Toolbar } from "./toolbar";
import { toolForKey, toolInfo, type Tool } from "./tools";
import { SendOptionsDialog, sliceAndSendWords, useSendWarning } from "../plate/send";
import { cannotSend, printerProblem } from "../plate/words";
import { SliceWord } from "../sliced/slicing-card";

/** A part the builder can place, and the copy numbers it may use: waiting ones, plus the plate's own when editing. */
export type Known = { part: PartView; jobTitle: string; tab: string; pool: number[] };

export type TabStart = { key: string; material: string; colourName: string; colourHex: string; parts: StartPart[]; choices?: Choices };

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

  const tabs = start.tabs;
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
  /** The models are drawn in the filament it will print with (see modelColour), not the colour the print asked for. */
  const colourOn = (key: string) => {
    const t = tabs.find((x) => x.key === key) ?? here;
    const c = choices[key];
    return c ? modelColour(printerOf(key), c, colourOf(t.material, t.colourName)?.id ?? null, t.colourHex) : t.colourHex;
  };
  const bedOf = (key: string) => printerOf(key).bed;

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

  const { layouts, change, replace, replaceAll, undo, redo, canUndo, canRedo, depth } = useHistory(() => Object.fromEntries(tabs.map((t) => [t.key, startLayout(t.parts)])));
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
    [layouts, loaded, choices],
  );

  // What each tab's plate was when last saved, to tell when it has changed since (and its slice is out of date).
  const [savedAs, setSavedAs] = useState<Record<string, { layout: (typeof layouts)[string]; choices: Choices }>>({});
  const changedSince = (key: string) => {
    const was = savedAs[key];
    return !was || was.layout !== layouts[key] || was.choices !== choices[key];
  };
  // Editing: the plate as it arrived counts as saved, once its models have loaded and settled into place.
  useEffect(() => {
    if (!editing) return;
    const key = tabs[0]!.key;
    const l = layouts[key]!;
    if (savedAs[key] || l.copies.some((c) => !models[c.partId]) || settle(l, models, bedOf(key)) !== l) return;
    setSavedAs((all) => ({ ...all, [key]: { layout: l, choices: choices[key]! } }));
  }, [layouts, loaded]);

  const layout = layouts[tab]!;
  const { placed, trouble, advice } = checks[tab]!;
  const bed = bedOf(tab);
  const printer = printerOf(tab);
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

  // Painting supports undoes only its own strokes: it remembers how far back the history went when it began.
  const paintFrom = useRef(0);
  useEffect(() => {
    if (tool === "paint") paintFrom.current = depth(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when painting starts
  }, [tool, tab]);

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

  const remove = (gone: string[]) => {
    if (!gone.length) return;
    change(tab, (l) => removeCopies(l, gone));
    setSelected(new Set());
    setTool(null);
    const one = gone.length === 1;
    toast.note(
      `${plural(gone.length, "object")} off the plate. ${codes[tab] ? `${one ? "It goes" : "They go"} back to waiting when you save.` : `${one ? "It stays" : "They stay"} waiting in the queue.`} Undo brings ${one ? "it" : "them"} back.`,
    );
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
    toast.note(`${wanted.length === 1 ? "Cloned it" : `Cloned ${wanted.length} objects`}.${extra ? ` ${extra === 1 ? "It is an extra copy" : "They are extra copies"}, on top of what the job asked for.` : ""}`);
  };

  /* ----- auto-arrange ----- */

  // The space Arrange leaves between objects, kept on this computer.
  const [spacing, setSpacing] = useState(() => {
    try {
      const n = Number(localStorage.getItem(SPACING_KEY));
      return n >= 2 && n <= 40 ? n : SPACING;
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
      change(key, (l) => arranged(l, matrices, result.left, models, bedOf(key)));
      // More room than asked: its supports or brim need it.
      const roomier = result.spacing !== undefined && result.spacing > spacing ? ` ${result.spacing} mm apart, as its supports and brim need.` : "";
      toast.note(
        result.left.length
          ? `Arranged what fits.${roomier} ${plural(result.left.length, "object")} did not fit on the bed and ${result.left.length === 1 ? "waits" : "wait"} beside it. Undo puts everything back.`
          : `Arranged ${plural(items.length, "object")}.${roomier} Undo puts them back.`,
      );
    } catch (error) {
      change(key, (l) => settle(tidy(l), models, bedOf(key)));
      const why = error instanceof Error && error.message ? ` (${error.message.replace(/\.$/, "")})` : "";
      toast.note(`${slicer}'s arranger could not run${why}, so the objects were tidied here instead. Undo puts them back.`);
    }
  };

  const choose = (next: Choices) => {
    const now = choices[tab]!;
    if (next.printerCode !== now.printerCode) {
      const other = (options.find((p) => p.code === next.printerCode) ?? printer).bed;
      replace(tab, (l) => refit(l, models, other));
    }
    setChoices((all) => ({ ...all, [tab]: next }));
  };

  const onBuilder = useCallback(
    (partId: string) => new Set(Object.values(layouts).flatMap((l) => l.copies.filter((c) => c.partId === partId).map((c) => c.n))),
    [layouts],
  );

  const [adding, setAdding] = useState(false);
  const offers: Offer[] = [...known.values()]
    .filter((k) => k.tab === tab)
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
    change(tab, (l) => settle(picks.reduce((acc, p) => addCopies(acc, p.part.id, p.numbers), l), models, bed));
    const count = picks.reduce((sum, p) => sum + p.numbers.length, 0);
    toast.note(`${plural(count, "copy", "copies")} added to the plate.`);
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
    const painting = tool === "paint";
    if (e.defaultPrevented || adding || viewOf(tab) !== "edit" || busyElsewhere(e.target, painting)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    // Painting supports: undo and redo its strokes, Escape or P to leave; nothing else.
    if (painting) {
      if (mod && key === "z" && !e.shiftKey) {
        if (depth(tab) > paintFrom.current) undo(tab);
      } else if (mod && ((key === "z" && e.shiftKey) || key === "y")) redo(tab);
      // P on a dropdown picks from it by its first letter; only Escape leaves from there.
      else if (e.key === "Escape" || (!mod && !e.altKey && !e.shiftKey && key === "p" && !busyElsewhere(e.target))) setTool(null);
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
    else if (e.key === "Escape" && tool) setTool(null);
    else if (e.key === "Escape" && picked.size) setSelected(new Set());
    else if (!mod && !e.altKey && !e.shiftKey && toolForKey(key)) {
      const wanted = toolForKey(key)!;
      if (wanted === "clone") {
        if (!picked.size) return;
        askClone([...picked]);
      } else if (picked.size === 1) setTool(tool === wanted ? null : wanted);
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
    return `${t.material} · ${t.colourName}`;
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
    for (const t of list) if (checks[t.key]!.advice) return `${on(t.key)}${checks[t.key]!.advice}`;
    for (const t of list) {
      const p = printerOf(t.key);
      if (!choices[t.key]!.processPreset || p.processes.length === 0) return `${on(t.key)}The ${p.name} has no process profile yet: add one on its page.`;
    }
    for (const t of list) {
      if (choices[t.key]!.filamentPreset) continue;
      const p = printerOf(t.key);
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

  const printers = usePrinters();
  const printerView = printers.data?.find((p) => p.code === printer.code);
  const locked = lockedOf(tab);
  const plate = plateOf(tab);
  const view = viewOf(tab);
  // Painting supports takes over the bed; everything else waits.
  const painting = tool === "paint" && view === "edit";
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

  const inputOf = (key: string): NewPlateInput => {
    const t = tabs.find((x) => x.key === key)!;
    const l = layouts[key]!;
    const c = choices[key]!;
    const { placed: items } = checks[key]!;
    return {
      printerCode: c.printerCode,
      processPreset: c.processPreset,
      filamentPreset: c.filamentPreset,
      spoolColourId: c.spoolColourId ?? null,
      extruder: c.extruder,
      nozzle: c.nozzle,
      filament: t.material,
      colourName: t.colourName,
      bedType: c.bedType,
      settings: c.settings,
      notes: c.notes,
      // The job's own copies first, then the extra ones (numbered past the quantity), and how many are extra.
      parts: Object.keys(l.paint).map((partId) => {
        const mine = items.filter((p) => p.copy.partId === partId).map((p) => ({ n: p.copy.n, matrix: matrixOf(p.transform) }));
        const { ordered, extras } = orderCopies(mine, partOf(partId)?.quantity ?? Infinity);
        return { partId, paint: l.paint[partId]!, matrices: ordered.map((c) => c.matrix), extras };
      }),
    };
  };

  /** The plates list shows this drawing. The plate is made either way. */
  const keepPicture = (code: string, key: string) => {
    const t = tabs.find((x) => x.key === key)!;
    const items = checks[key]!.placed.map((p) => ({ model: p.model, colour: colourOn(key), matrix: matrixOf(p.transform) }));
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
    const asked = new Map(list.map((key) => [key, { layout: layouts[key]!, choices: choices[key]!, name: names[key] ?? "" }]));
    const body = (key: string): NewPlateInput => ({ ...inputOf(key), name: asked.get(key)!.name, after, send: after === "send" ? send : undefined });
    const out = new Map<string, PlateDetail>();
    const done = (key: string, plate: PlateDetail, wrote: boolean) => {
      out.set(key, plate);
      setCodes((all) => ({ ...all, [key]: plate.code }));
      // The server may have numbered the name ("Untitled (2)"): show it, unless someone typed over it meanwhile.
      setNames((all) => (all[key] === asked.get(key)!.name ? { ...all, [key]: plate.name } : all));
      if (wrote) setSavedAs((all) => ({ ...all, [key]: { layout: asked.get(key)!.layout, choices: asked.get(key)!.choices } }));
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
      const made = await saving(create.mutateAsync({ plates: fresh.map(body) }));
      fresh.forEach((key, i) => {
        const t = tabs.find((x) => x.key === key)!;
        done(key, made.find((p) => p.filament === t.material && p.colourName === t.colourName) ?? made[i]!, true);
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
    return part ? [{ id: c.id, name: part.modelName, partCode: part.code, n: c.n, wanted: part.quantity, material: part.material, colourName: part.colourName, colourHex: part.colourHex, thumb: thumbOf(part) }] : [];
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

  const cloneWhyOf = (copyIds: string[]) => {
    const plan = planClone(copyIds);
    return "why" in plan ? plan.why : null;
  };
  const arrangeOff = waitingHere ? "Loading the models" : unreadable.length > 0 ? "A model would not open" : layout.copies.length === 0 ? "Nothing on the plate yet" : null;
  const barStatus =
    picked.size === 0
      ? "Pick an object on the bed or in the list to use these tools."
      : picked.size === 1
        ? tool
          ? toolInfo(tool).hint
          : `Picked ${nameOf([...picked][0]!)}.`
        : `${picked.size} objects picked. Clone and Remove work on all of them; the other tools need just one.`;

  /** Right-click menus: on objects (on the bed or in the list), or on the empty bed (null). */
  const menuFor = (ids: string[] | null): MenuEntry[] =>
    ids
      ? objectMenu(ids.length, { tools: view === "edit", keys: KEYS, onTool: setTool, onClone: () => askClone(ids), cloneWhy: cloneWhyOf(ids), onRemove: () => remove(ids) })
      : bedMenu(
          {
            objects: layout.copies.length,
            canUndo: canUndo(tab),
            canRedo: canRedo(tab),
            arrangeOff,
          },
          KEYS,
          { selectAll: () => setSelected(new Set(layout.copies.map((c) => c.id))), arrange: () => void arrange(), undo: () => undo(tab), redo: () => redo(tab), add: () => setAdding(true) },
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
          {!several && <FilamentChip material={here.material} colourName={here.colourName} colourHex={here.colourHex} />}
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
              lead: <FilamentChip material={t.material} colourName={t.colourName} colourHex={t.colourHex} />,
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
            <div className="flex flex-wrap items-center gap-2 border-b border-rule px-3 py-2">
              <PixelIcon name="brush" size={20} />
              <p className="min-w-0 flex-1 truncate text-[0.92rem]">
                Painting supports on <span className="font-semibold">{chosenName}</span>
              </p>
              <Button size="s" kind="ghost" icon="undo" disabled={depth(tab) <= paintFrom.current} onClick={() => depth(tab) > paintFrom.current && undo(tab)} title="Undo the last stroke (⌘Z or Ctrl Z)">
                Undo
              </Button>
              <Button size="s" kind="ghost" icon="redo" disabled={!canRedo(tab)} onClick={() => redo(tab)} title="Redo (⇧⌘Z or Ctrl Shift Z)">
                Redo
              </Button>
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
              status={barStatus}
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
                nameOf={nameOf}
                selected={picked}
                onPick={pick}
                tool={tool}
                onTool={setTool}
                onMove={(id, at: Vec2, nudged) => change(tab, (l) => moveTo(l, id, at), nudged ? `nudge ${id}` : undefined)}
                onTurn={(id, rotation: Quat) => change(tab, (l) => turn(l, { [id]: rotation }, models, bed))}
                onScale={(id, scale: Vec3) => change(tab, (l) => rescale(l, { [id]: scale }, models, bed))}
                onPaint={(partId, paint: SupportPaint) => {
                  change(tab, (l) => setPaint(l, partId, paint));
                  // Paint does nothing while supports are off.
                  const c = choices[tab]!;
                  if (paint.enforce.length && c.settings.support === "off") setChoices((all) => ({ ...all, [tab]: { ...c, settings: { ...c.settings, support: "painted" } } }));
                }}
                menuFor={menuFor}
              />
            )}
          </div>
          {view === "edit" && (
            <p className="hidden border-t border-rule px-3 py-2 text-[0.8rem] text-quiet lg:block">
              {painting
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
              <div className="max-h-[min(24rem,40dvh)] overflow-y-auto">
                <ObjectList rows={rows} selected={picked} problems={problems} onPick={(id, how) => pickInList(id, how, rows.map((r) => r.id))} draw={draw} menuFor={menuFor} />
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
              material={here.material}
              colourHex={here.colourHex}
              colourName={here.colourName}
              printerView={printerView}
              printerViews={printers.data}
              // An edited plate keeps "no nozzle picked" until it moves printer; a new one gets the best.
              pickNozzle={!editing || choices[tab]!.printerCode !== editing.printer.code}
              reach={checks[tab]!.reach}
              choices={choices[tab]!}
              onChoose={choose}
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
          filament: here.material,
          colourName: here.colourName,
          colourHex: here.colourHex,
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
