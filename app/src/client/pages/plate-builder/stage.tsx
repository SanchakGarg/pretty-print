import { useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BufferAttribute, BufferGeometry, Vector3, type Group, type Mesh } from "three";

import { Button } from "@client/ui/button";
import { boxClass } from "@client/ui/fields";
import { useMenu, type MenuEntry } from "@client/ui/context-menu";
import { anchorFor, isMenuKey, movedFar, type Point } from "@client/ui/context-menu-logic";
import { PixelIcon } from "@client/ui/pixel/icons";
import { regionAt, type FlatRegion } from "@shared/geometry/coplanar";
import { PAINT_BLOCK, PAINT_ENFORCE, PAINT_NONE, colourToMask, colourValue, fillRegion, maskToColour, maskToPaint, paintFill, paintSphere, paintToMask, paintedPositions, paintedSlots, type PaintShape, type SupportPaint } from "@shared/geometry/paint";
import { maskedTriangles } from "@client/three/ink";
import type { ColourPaint } from "@shared/api";
import { IDENTITY_QUAT, eulerDegToQuat, layFlatRotation, placeModel, quatToEulerDeg, rotateBy } from "@shared/geometry/placement";
import type { PrinterBed } from "@shared/geometry/printers";
import { plateReach } from "@shared/geometry/reach";
import type { Quat, Vec2, Vec3 } from "@shared/geometry/types";

import { BedCanvas } from "./bed-canvas";
import { keepOnBed, troubles, type Placed, type Trouble } from "./layout";
import { ScaleHandles } from "./handles";
import { Rings } from "./rings";
import { Thing, type Hit } from "./thing";
import { isPaintTool, type Tool } from "./tools";
import type { TowerBox } from "./prime-tower";
import { PrimeTower } from "./tower";

/** Brush radius, mm. */
const SIZE = { min: 0.5, max: 20, step: 0.5, start: 4 };
/** How far a fill may bend from one triangle to the next, in degrees. */
const BEND = { min: 0, max: 90, step: 5, start: 30 };
const bendWord = (deg: number) => (deg < 10 ? "Flat face" : deg < 25 ? "Gentle" : deg < 50 ? "Medium" : "Curvy");

/** What a one-finger drag or a left-drag paints. The right button always removes and Shift always keeps off, whatever is picked. */
type Brush = "add" | "remove" | "block";
const BRUSHES: { brush: Brush; label: string; colour: string; value: number }[] = [
  { brush: "add", label: "Add", colour: "#00c2a0", value: PAINT_ENFORCE },
  { brush: "remove", label: "Remove", colour: "#ffffff", value: PAINT_NONE },
  { brush: "block", label: "Keep off", colour: "#ff3d7f", value: PAINT_BLOCK },
];

const PAINT_TOOLS: { shape: PaintShape; label: string; icon: "paint-circle" | "paint-sphere" | "paint-fill"; key: string; hint: string }[] = [
  { shape: "circle", label: "Circle", icon: "paint-circle", key: "1", hint: "Paints the side you see" },
  { shape: "sphere", label: "Sphere", icon: "paint-sphere", key: "2", hint: "Paints right through, back sides too" },
  { shape: "fill", label: "Fill a face", icon: "paint-fill", key: "3", hint: "Click a face to fill it" },
];

type Props = {
  bed: PrinterBed;
  /** A plate of several colours: its prime tower, to drag where it should print. */
  tower?: {
    box: TowerBox;
    clash: boolean;
    onDrag: (at: { x: number; y: number }) => { x: number; y: number };
    onMove: (at: { x: number; y: number }) => void;
  } | null;
  placed: Placed[];
  trouble: Map<string, Trouble>;
  /** What to do about it. */
  advice: string | null;
  /** The colour a part is drawn in when it has no colour of its own (a one-colour plate). */
  colour: string;
  /** Each filament slot's colour, slot 1 first: a part is drawn in its base slot's, with painted slots on top. */
  slotColours?: readonly string[];
  /** Painting colour: the slot a left-drag paints, and what it is called. */
  brush?: { slot: number; name: string };
  /** "motor_mount_v3.stl, J-7K3QX-2 copy 3", for reading aloud. */
  nameOf: (copyId: string) => string;
  selected: ReadonlySet<string>;
  /** Null: nothing. `adding`: shift, cmd or ctrl was held. */
  onPick: (id: string | null, adding?: boolean) => void;
  tool: Tool | null;
  onTool: (tool: Tool | null) => void;
  /** `nudged`: with the arrow keys, a step at a time. */
  onMove: (id: string, at: Vec2, nudged?: boolean) => void;
  /** Turn one copy. */
  onTurn: (copyId: string, rotation: Quat) => void;
  /** Make one copy bigger or smaller, along its own axes. */
  onScale: (copyId: string, scale: Vec3) => void;
  onPaint: (partId: string, paint: SupportPaint) => void;
  /** Colour painted on a part (for all its copies). */
  onColour?: (partId: string, colour: ColourPaint) => void;
  /** The right-click menu for these objects, or for the empty bed (null). */
  menuFor?: (ids: string[] | null) => MenuEntry[];
};

/** The strips to draw stronger: those of the nozzles that alone can print the plate; all of them when no one nozzle can. */
export function hotZonesOf(reach: readonly number[] | null, bed: Pick<PrinterBed, "extruderAreas">): number[] {
  if (reach == null) return [];
  return reach.length ? [...reach] : (bed.extruderAreas ?? []).map((a) => a.index);
}

/** The bed with everything on it. Hold an object and drag it; click one for more. */
export function Stage({ bed, placed, trouble, advice, colour, slotColours = [], brush: colourBrush, nameOf, selected, onPick, tool, onTool, onMove, onTurn, onScale, onPaint, onColour, menuFor, tower }: Props) {
  // The tools work on one object at a time: the only one picked.
  const chosen = selected.size === 1 ? (placed.find((p) => selected.has(p.copy.id)) ?? null) : null;
  // Painting supports or colour: only that object, on its own, with nothing else to touch.
  const painting = isPaintTool(tool) && chosen ? chosen : null;
  const [held, setHeld] = useState(false);
  // While a ring is pulled: how far, and the turn it has reached.
  const [angle, setAngle] = useState<{ degrees: number; rotation: Quat | null } | null>(null);
  const [size, setSize] = useState(SIZE.start);
  const [shape, setShape] = useState<PaintShape>("circle");
  const [brush, setBrush] = useState<Brush>("add");
  const [bend, setBend] = useState(BEND.start);
  // Scale keeps its proportions until unlocked; it stays as you left it from one object to the next.
  const [even, setEven] = useState(true);
  // While a scale handle is pulled: the size it has reached.
  const [liveScale, setLiveScale] = useState<Vec3 | null>(null);
  // While painting: 1, 2, 3 pick the tool; [ and ] make the brush (or the bend) smaller or bigger.
  useEffect(() => {
    if (!painting) return;
    const listen = (e: globalThis.KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest?.('input:not([type="range"]), textarea, [role="dialog"], [role="listbox"], [role="menu"]')) return;
      const tool = PAINT_TOOLS.find((t) => t.key === e.key);
      if (tool) setShape(tool.shape);
      else if (e.key === "[" || e.key === "]") {
        const by = e.key === "]" ? 1 : -1;
        if (shape === "fill") setBend((b) => Math.min(BEND.max, Math.max(BEND.min, b + by * BEND.step)));
        else setSize((r) => Math.min(SIZE.max, Math.max(SIZE.min, r + by * (r < 4 ? SIZE.step : 1))));
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [painting, shape]);

  // While an object is in hand, what it bumps into right now.
  const [bumps, setBumps] = useState<Map<string, Trouble> | null>(null);
  // Which nozzles reach it all while an object is in hand, so a strip only one nozzle reaches lights up as it goes in.
  const [heldReach, setHeldReach] = useState<string | null>(null);
  const drag = (item: Placed) => (wanted: Vec2) => {
    const at = keepOnBed(wanted, item.transform.world.size, bed);
    const moved = placed.map((p) => (p === item ? { ...p, transform: placeModel(p.model, { rotation: p.pose.rotation, scale: p.pose.scale, position: at }) } : p));
    const now = troubles(moved, bed);
    setHeld(true);
    setBumps((before) => (before && same(before, now) ? before : now));
    if (bed.extruderAreas) {
      const key = JSON.stringify(plateReach(moved.map((p) => p.transform.world), bed));
      setHeldReach((before) => (before === key ? before : key));
    }
    return at;
  };
  const drop = (item: Placed) => (at: Vec2 | null) => {
    setHeld(false);
    setBumps(null);
    setHeldReach(null);
    if (at) onMove(item.copy.id, at);
  };
  const wrong = bumps ?? trouble;

  const pivot = useRef<Group>(null);
  const turning = useRef(false);

  /* ----- right-click menus ----- */

  // A right-drag turns the view round, so the menu waits for the button to come up without having moved.
  const menu = useMenu();
  const box = useRef<HTMLDivElement>(null);
  const right = useRef<{ at: Point; id: string | null; up: boolean; moved: boolean; waiting: boolean } | null>(null);
  const openMenu = (at: Point, ids: string[] | null, keyboard = false) => {
    if (!menuFor || painting) return;
    const label = ids ? (ids.length === 1 ? nameOf(ids[0]!) : `${ids.length} objects`) : "The bed";
    menu.open(at, menuFor(ids), { label, keyboard, from: box.current });
  };
  /** Right-clicked on an object: it, or everything picked if it is one of them. */
  const menuOn = (at: Point, id: string | null) => {
    if (!id) return openMenu(at, null);
    if (!selected.has(id)) onPick(id);
    openMenu(at, selected.has(id) ? [...selected] : [id]);
  };
  const rightClick = {
    onPointerDownCapture: (e: React.PointerEvent) => {
      right.current = e.button === 2 && e.pointerType !== "touch" ? { at: { x: e.clientX, y: e.clientY }, id: null, up: false, moved: false, waiting: false } : null;
    },
    onPointerMoveCapture: (e: React.PointerEvent) => {
      const r = right.current;
      if (r && !r.up && !r.moved && movedFar(r.at, { x: e.clientX, y: e.clientY })) r.moved = true;
    },
    onPointerUpCapture: (e: React.PointerEvent) => {
      const r = right.current;
      if (!r || e.button !== 2) return;
      r.up = true;
      if (movedFar(r.at, { x: e.clientX, y: e.clientY })) r.moved = true;
      // The menu event came first (a Mac sends it on the press): open now, if it was a click.
      if (r.waiting) {
        right.current = null;
        if (!r.moved) menuOn({ x: e.clientX, y: e.clientY }, r.id);
      }
    },
    onContextMenu: (e: React.MouseEvent) => {
      const target = e.target as Element;
      // The bars over the bed (the brush, the warning) get the page menu; a long press on a phone moves things instead.
      if (e.shiftKey || !(target instanceof HTMLCanvasElement) || (e.nativeEvent as PointerEvent).pointerType === "touch") return;
      menu.take(e.nativeEvent);
      e.preventDefault();
      const r = right.current;
      const id = r?.id ?? null;
      if (r && !r.up) {
        r.waiting = true;
        r.id = id;
        return;
      }
      right.current = null;
      if (!r?.moved) menuOn({ x: e.clientX, y: e.clientY }, id);
    },
  };

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    // The page's keys (undo, redo, Escape) are all there is while painting.
    if (painting) return;
    if (isMenuKey(event)) {
      event.preventDefault();
      openMenu(anchorFor(event.currentTarget.getBoundingClientRect()), selected.size ? [...selected] : null, true);
      return;
    }
    const step = event.shiftKey ? 10 : 1;
    const nudge: Record<string, Vec2> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const by = nudge[event.key];
    if (by && chosen) {
      const [x, y] = chosen.copy.at!;
      onMove(chosen.copy.id, keepOnBed([x + by[0], y + by[1]], chosen.transform.world.size, bed), true);
    } else if ((event.key === "Enter" || event.key === " ") && placed.length) {
      const now = chosen ? placed.findIndex((p) => p === chosen) : -1;
      onPick(placed[(now + 1) % placed.length]!.copy.id);
    } else if (event.key === "Escape" && (tool || selected.size)) {
      if (tool) onTool(null);
      else onPick(null);
    } else return;
    event.preventDefault();
  };

  const roomOnRight = Math.max(0, ...placed.map((p) => Math.ceil(p.transform.world.max[0] - bed.width)));
  const reach = heldReach !== null ? (JSON.parse(heldReach) as number[] | null) : bed.extruderAreas ? plateReach(placed.map((p) => p.transform.world), bed) : null;
  const hotZones = painting ? [] : hotZonesOf(reach, bed);
  const shown = painting ? [painting] : placed;
  const parts = [...new Set(shown.map((p) => p.copy.partId))];
  const focus = painting ? { min: painting.transform.world.min, max: painting.transform.world.max } : null;

  return (
    <div
      ref={box}
      tabIndex={0}
      role="application"
      aria-label="The printer bed. Press Enter to pick an object, arrow keys to slide it, Delete to remove it. The menu key or Shift F10 opens its menu."
      onKeyDown={keys}
      {...rightClick}
      className="relative size-full outline-none focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-link"
    >
      <BedCanvas bed={bed} hotZones={hotZones} roomOnRight={painting ? 0 : roomOnRight} focus={focus} onEmptyClick={() => !tool && onPick(null)}>
        {parts.map((partId) => (
          <PartCopies
            key={partId}
            copies={shown.filter((p) => p.copy.partId === partId)}
            colour={colour}
            slotColours={slotColours}
            brushSlot={colourBrush?.slot ?? 1}
            selected={selected}
            wrong={painting ? NO_TROUBLE : wrong}
            tool={tool}
            radius={size}
            brush={brush}
            shape={shape}
            fillAngle={bend}
            pivot={pivot}
            turning={turning}
            chosen={chosen?.copy.id ?? null}
            onPick={onPick}
            onRightPress={(id) => {
              if (right.current && !right.current.up) right.current.id = id;
            }}
            drag={drag}
            drop={drop}
            onFlat={(id, rotation) => {
              onTurn(id, rotation);
              onTool(null);
            }}
            onPaint={(paint) => onPaint(partId, paint)}
            onColour={(paint) => onColour?.(partId, paint)}
          />
        ))}
        {tower && !painting && <PrimeTower {...tower} />}
        {chosen && tool === "scale" && (
          <ScaleHandles key={chosen.copy.id} placed={chosen} pivot={pivot} even={even} onLive={setLiveScale} onScaled={(scale) => onScale(chosen.copy.id, scale)} />
        )}
        {chosen && tool === "turn" && <Rings key={chosen.copy.id} placed={chosen} pivot={pivot} turning={turning} onAngle={(degrees, rotation) => setAngle(degrees === null ? null : { degrees, rotation: rotation ?? null })} onTurned={(rotation) => onTurn(chosen.copy.id, rotation)} />}
      </BedCanvas>

      {tool === "flat" && (
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex justify-center">
          <div className="px px-card px-rise pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-2 px-3 py-2 [--px-c:var(--color-text)] [--px-dc:var(--color-text)]">
            <p className="px-1 text-[0.92rem] font-semibold">Click the side that should face down</p>
            <Button size="s" onClick={() => onTool(null)}>
              Never mind
            </Button>
          </div>
        </div>
      )}

      {tool === "turn" && chosen && (
        <TurnPanel
          rotation={angle?.rotation ?? chosen.pose.rotation}
          pulled={angle?.degrees ?? null}
          onTurn={(rotation) => onTurn(chosen.copy.id, rotation)}
          onDone={() => onTool(null)}
        />
      )}

      {tool === "scale" && chosen && (
        <ScalePanel placed={chosen} live={liveScale} bed={bed} even={even} onEven={setEven} onScale={(scale) => onScale(chosen.copy.id, scale)} onDone={() => onTool(null)} />
      )}

      {isPaintTool(tool) && (
        <PaintPanel
          colour={tool === "colour" ? { hex: slotColours[(colourBrush?.slot ?? 1) - 1] ?? colour, name: colourBrush?.name ?? "" } : null}
          shape={shape}
          onShape={setShape}
          size={size}
          onSize={setSize}
          bend={bend}
          onBend={setBend}
          brush={brush}
          onBrush={setBrush}
          onDone={() => onTool(null)}
        />
      )}

      {advice && !held && !painting && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
          <p role="status" className="px px-rise flex items-center gap-2 bg-back-wash px-3.5 py-2 text-[0.9rem] font-semibold text-back-deep [--px-c:var(--color-back)]">
            <PixelIcon name="warning" size={18} />
            {advice}
          </p>
        </div>
      )}

      <p aria-live="polite" className="sr-only">
        {chosen &&
          `${nameOf(chosen.copy.id)}, ${Math.round(chosen.copy.at![0])} millimetres from the left and ${Math.round(chosen.copy.at![1])} from the front.${trouble.has(chosen.copy.id) ? " It does not fit there." : ""}`}
        {selected.size > 1 && `${selected.size} objects picked.`}
      </p>
    </div>
  );
}

const NO_TROUBLE = new Map<string, Trouble>();

const same = (a: Map<string, Trouble>, b: Map<string, Trouble>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

const Dab = ({ colour, size = 12 }: { colour: string; size?: number }) => (
  <span aria-hidden className="grid size-4 flex-none place-items-center">
    <span className="px [--px-c:var(--color-text)]" style={{ width: size, height: size, background: colour }} />
  </span>
);

/**
 * The paint tools, in the bed's top-left corner: three tool buttons, what a
 * drag paints, a slider, and what each mouse button does. On a phone it is a
 * short strip along the bottom instead, so the object stays in sight.
 */
function PaintPanel({
  shape,
  onShape,
  size,
  onSize,
  bend,
  onBend,
  brush,
  onBrush,
  onDone,
  colour,
}: {
  /** Painting colour: the brush's colour, picked in the strip over the bed. Null: painting supports. */
  colour: { hex: string; name: string } | null;
  shape: PaintShape;
  onShape: (shape: PaintShape) => void;
  size: number;
  onSize: (mm: number) => void;
  bend: number;
  onBend: (deg: number) => void;
  brush: Brush;
  onBrush: (brush: Brush) => void;
  onDone: () => void;
}) {
  const fill = shape === "fill";
  const slider = fill
    ? { label: "Bend", value: bend, ...BEND, shown: `${bendWord(bend)} · ${bend}°`, onChange: onBend, hint: "How far a fill may turn from one face to the next" }
    : { label: "Size", value: size, ...SIZE, shown: `${size} mm`, onChange: onSize, hint: "The brush's radius" };
  return (
    <div className={CORNER}>
      <div className="flex items-stretch gap-2">
      <div role="radiogroup" aria-label="Paint tool" className="grid flex-1 grid-cols-3 gap-1.5">
        {PAINT_TOOLS.map((t) => {
          const on = t.shape === shape;
          return (
            <button
              key={t.shape}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={t.label}
              title={`${t.label} (${t.key}). ${t.hint}`}
              onClick={() => onShape(t.shape)}
              className={`flex flex-col items-center gap-0.5 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-1 py-1.5 text-[0.7rem] leading-none font-semibold transition-colors ${on ? "bg-flame-wash shadow-[inset_0_-3px_0_var(--color-flame)]" : "hover:bg-text/[0.06]"}`}
            >
              <PixelIcon name={t.icon} size={24} />
              <span className="whitespace-nowrap max-sm:hidden">{t.label === "Fill a face" ? "Fill" : t.label}</span>
            </button>
          );
        })}
      </div>
      <Button size="s" onClick={onDone} className="sm:hidden">
        Done
      </Button>
      </div>

      {colour ? (
        <p className="flex items-center gap-2 rounded-[7px] bg-text/[0.06] px-2 py-1.5 text-[0.78rem] leading-tight">
          <Dab colour={colour.hex} size={12} />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-semibold">{colour.name}</span>
            <span className="text-quiet max-sm:hidden"> · pick another above</span>
          </span>
        </p>
      ) : (
      <div role="radiogroup" aria-label="What it paints" className="grid grid-cols-3 gap-0.5 rounded-[7px] bg-text/[0.06] p-0.5">
        {BRUSHES.map((b) => {
          const on = b.brush === brush;
          return (
            <button
              key={b.brush}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onBrush(b.brush)}
              className={`flex items-center justify-center gap-1 rounded-[6px] px-1 py-1.5 text-[0.74rem] leading-none font-semibold whitespace-nowrap transition-colors ${on ? "bg-card shadow-[0_1px_0_var(--color-text)]" : "text-quiet hover:text-text"}`}
            >
              <Dab colour={b.colour} size={9} />
              {b.label}
            </button>
          );
        })}
      </div>
      )}

      <label className="flex flex-col gap-1 max-sm:flex-row max-sm:items-center max-sm:gap-2" title={slider.hint}>
        <span className="flex items-baseline justify-between gap-2 text-[0.8rem] max-sm:order-last max-sm:flex-none">
          <span className="font-semibold max-sm:hidden">{slider.label}</span>
          <span className="tnum text-quiet">{slider.shown}</span>
        </span>
        <input
          type="range"
          min={slider.min}
          max={slider.max}
          step={slider.step}
          value={slider.value}
          onChange={(e) => slider.onChange(Number(e.target.value))}
          aria-label={slider.label}
          className="w-full accent-[var(--color-flame)] max-sm:min-w-0 max-sm:flex-1"
        />
        <span className="text-[0.72rem] text-quiet pointer-coarse:hidden max-sm:hidden">
          <kbd>[</kbd> and <kbd>]</kbd> change it
        </span>
      </label>

      {/* With a mouse, the buttons are quicker than the switch; on a touch screen the switch is all there is. */}
      <ul className="flex flex-col gap-1 border-t border-rule pt-2 text-[0.78rem] pointer-coarse:hidden max-sm:hidden">
        {colour ? (
          <>
            <li className="flex items-center gap-1.5">
              <Dab colour={colour.hex} size={10} /> <span><b>Left</b> {fill ? "click" : "drag"}: paint</span>
            </li>
            <li className="flex items-center gap-1.5">
              <Dab colour="#ffffff" size={10} /> <span><b>Right</b> {fill ? "click" : "drag"}: back to its own colour</span>
            </li>
          </>
        ) : (
          <>
            <li className="flex items-center gap-1.5">
              <Dab colour="#ffffff" size={10} /> <span><b>Right</b> {fill ? "click" : "drag"}: remove</span>
            </li>
            <li className="flex items-center gap-1.5">
              <Dab colour={MARKS.block} size={10} /> <span><b>Shift</b> + left: keep supports off</span>
            </li>
          </>
        )}
      </ul>
      <p className="hidden border-t border-rule pt-2 text-[0.78rem] text-quiet pointer-coarse:block max-sm:hidden!">
        {fill ? "Tap a face to fill it." : "Drag on the object to paint."} Drag beside it to turn it; pinch to zoom.
      </p>

      <Button size="s" onClick={onDone} className="max-sm:hidden">
        Done
      </Button>
    </div>
  );
}

/** The bed's corner panel: in the top-left, or a strip along the bottom on a phone. */
const CORNER =
  "px px-card px-rise absolute top-3 left-3 z-20 flex w-[15rem] flex-col gap-3 p-3 [--px-c:var(--color-text)] [--px-dc:var(--color-text)] max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-2 max-sm:w-auto max-sm:gap-2 max-sm:p-2";

/** A number to two places, without trailing zeros. */
const short = (n: number) => String(Math.round(n * 100) / 100);

/**
 * A box for a number with decimals. What you type is kept as typed until
 * Enter or leaving the box; Escape puts it back. The arrow keys step it.
 */
function Decimal({
  label,
  value,
  unit,
  colour,
  hideLabel,
  wide,
  step = 1,
  min = -Infinity,
  max = Infinity,
  onCommit,
}: {
  label: string;
  value: number;
  unit: string;
  colour?: string;
  /** The label is read aloud but not shown (it is on the box beside). */
  hideLabel?: boolean;
  /** A word for a label, not a letter. */
  wide?: boolean;
  step?: number;
  min?: number;
  max?: number;
  onCommit: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const commit = () => {
    if (draft === null) return;
    const n = Number(draft.replace(",", "."));
    setDraft(null);
    if (draft.trim() !== "" && Number.isFinite(n) && clamp(n) !== value) onCommit(clamp(n));
  };
  return (
    <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[0.82rem]">
      {colour && !hideLabel && <Dab colour={colour} size={9} />}
      {!hideLabel && <span className={`${wide ? "" : "w-4"} flex-none font-semibold`}>{label}</span>}
      <input
        inputMode="decimal"
        aria-label={`${label} in ${unit === "°" ? "degrees" : unit === "%" ? "percent" : "millimetres"}`}
        value={draft ?? short(value)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") setDraft(null);
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            const by = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? step * 10 : step);
            setDraft(null);
            onCommit(clamp(Math.round((value + by) * 100) / 100));
          } else return;
          e.preventDefault();
        }}
        className={`${boxClass()} tnum h-8 w-full min-w-0 px-2 text-right font-semibold`}
      />
      <span className="min-w-3 flex-none text-quiet">{unit}</span>
    </label>
  );
}

/** A row of small buttons on a grey strip, like the brush switch. */
const Chips = ({ children, cols }: { children: React.ReactNode; cols: number }) => (
  <div className="grid gap-0.5 rounded-[7px] bg-text/[0.06] p-0.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
    {children}
  </div>
);
const Chip = ({ children, title, onClick, disabled }: { children: React.ReactNode; title: string; onClick: () => void; disabled?: boolean }) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    onClick={onClick}
    disabled={disabled}
    className="flex items-center justify-center gap-1 rounded-[6px] px-1 py-1.5 text-[0.76rem] leading-none font-semibold whitespace-nowrap transition-colors hover:bg-card hover:shadow-[0_1px_0_var(--color-text)] disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:shadow-none"
  >
    {children}
  </button>
);

/** The ring colours, so a box matches its hoop. */
const AXES = [
  { label: "X", colour: "#ff3d7f" },
  { label: "Y", colour: "#ffd23f" },
  { label: "Z", colour: "#8fa0ff" },
] as const;

/**
 * Rotate, in the bed's corner: the turn as three angles to type, a quarter
 * turn either way, and back to how it came. The rings still work alongside.
 */
function TurnPanel({ rotation, pulled, onTurn, onDone }: { rotation: Quat; pulled: number | null; onTurn: (rotation: Quat) => void; onDone: () => void }) {
  const angles = quatToEulerDeg(rotation);
  const set = (axis: number, deg: number) => {
    const next = [...angles] as [number, number, number];
    next[axis] = deg;
    onTurn(eulerDegToQuat(next));
  };
  return (
    <div className={CORNER}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[0.86rem] font-semibold">Rotate</p>
        <p aria-live="polite" className="tnum text-[0.8rem] text-quiet">
          {pulled === null ? "" : `${pulled > 0 ? "+" : ""}${pulled}°`}
        </p>
      </div>
      <div className="flex flex-col gap-1.5 max-sm:grid max-sm:grid-cols-3 max-sm:gap-2">
        {AXES.map((a, i) => (
          <Decimal key={a.label} label={a.label} colour={a.colour} unit="°" step={15} min={-360} max={360} value={angles[i]!} onCommit={(deg) => set(i, deg)} />
        ))}
      </div>
      <Chips cols={3}>
        <Chip onClick={() => onTurn(rotateBy(rotation, eulerDegToQuat([0, 0, 90])))} title="A quarter turn to the left">
          <PixelIcon name="rotate" size={14} className="-scale-x-100" /> 90°
        </Chip>
        <Chip onClick={() => onTurn(rotateBy(rotation, eulerDegToQuat([0, 0, -90])))} title="A quarter turn to the right">
          <PixelIcon name="rotate" size={14} /> 90°
        </Chip>
        <Chip onClick={() => onTurn(IDENTITY_QUAT)} title="Back to how the file has it">
          Reset
        </Chip>
      </Chips>
      <p className="text-[0.76rem] text-quiet max-sm:hidden">Or pull a ring. It stops every 15°; hold Shift for any angle.</p>
      <Button size="s" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

/** Scale, as a fraction: 1% to 1000%. */
const SCALE = { min: 0.01, max: 10 };
const fitScale = (k: number) => Math.min(SCALE.max, Math.max(SCALE.min, Math.round(k * 10000) / 10000));

/**
 * Scale, in the bed's corner. Locked, every side grows together: type a
 * percentage or any one size in mm. Unlocked, each of the object's own axes
 * has its own. Sizes are along the object's axes, before it is turned; the
 * footprint on the bed is shown underneath.
 */
function ScalePanel({
  placed,
  live,
  bed,
  even,
  onEven,
  onScale,
  onDone,
}: {
  placed: Placed;
  /** The size while a handle is pulled. */
  live: Vec3 | null;
  bed: PrinterBed;
  even: boolean;
  onEven: (even: boolean) => void;
  onScale: (scale: Vec3) => void;
  onDone: () => void;
}) {
  const scale = live ?? placed.pose.scale ?? ([1, 1, 1] as Vec3);
  const raw = placed.model.bounds.size;
  const sizes = raw.map((n, i) => n * scale[i]!) as Vec3;
  const onBed = placed.transform.world.size;
  /** Everything times `by`, proportions kept. */
  const times = (by: number) => onScale(scale.map((k) => fitScale(k * by)) as Vec3);
  const axis = (i: number, k: number) => onScale(scale.map((v, j) => (j === i ? fitScale(k) : v)) as Vec3);
  // The biggest it can be, as it is shaped now, and still stand on the bed (1 mm spare each way).
  const fit = Math.min((bed.width - 2) / onBed[0], (bed.depth - 2) / onBed[1], (bed.height - 1) / onBed[2]);
  const same = (k: number) => scale.every((v) => Math.abs(v - k) < 1e-4);
  return (
    <div className={`${CORNER} sm:w-[17.5rem]`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[0.86rem] font-semibold">Scale</p>
        <button
          type="button"
          aria-pressed={even}
          onClick={() => onEven(!even)}
          title={even ? "Uniform: every side grows together. Click to unlock and size each side on its own." : "Unlocked: each side on its own. Click to lock the proportions."}
          className={`flex items-center gap-1.5 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-2 py-1 text-[0.78rem] font-semibold transition-colors ${even ? "bg-flame-wash shadow-[inset_0_-3px_0_var(--color-flame)]" : "text-quiet shadow-[inset_0_0_0_1.5px_var(--color-rule)] hover:bg-text/[0.06] hover:text-text"}`}
        >
          <LockGlyph shut={even} />
          Uniform
        </button>
      </div>

      {even ? (
        <div className="flex flex-col gap-1.5">
          <Decimal label="All" wide unit="%" step={5} min={1} max={1000} value={scale[0] * 100} onCommit={(pct) => times(pct / 100 / scale[0])} />
          <div className="flex flex-col gap-1.5 max-sm:hidden">
            {AXES.map((a, i) => (
              <Decimal key={a.label} label={a.label} colour={a.colour} unit="mm" step={1} min={0.1} max={10000} value={sizes[i]!} onCommit={(mm) => times(mm / sizes[i]!)} />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {AXES.map((a, i) => (
            <div key={a.label} className="flex items-center gap-1.5 text-[0.82rem]">
              <Dab colour={a.colour} size={9} />
              <span className="w-4 flex-none font-semibold">{a.label}</span>
              <Decimal label={a.label} hideLabel unit="%" step={5} min={1} max={1000} value={scale[i]! * 100} onCommit={(pct) => axis(i, pct / 100)} />
              <Decimal label={a.label} hideLabel unit="mm" step={1} min={0.1} max={10000} value={sizes[i]!} onCommit={(mm) => axis(i, (mm / raw[i]!) || 1)} />
            </div>
          ))}
        </div>
      )}

      <p className="text-[0.76rem] text-quiet max-sm:hidden">
        Or pull a handle: white sizes every side. Steps of 5%; hold Shift for 1%.
      </p>

      <p className="tnum text-[0.76rem] text-quiet">
        On the bed: {Math.round(onBed[0])} × {Math.round(onBed[1])} × {Math.round(onBed[2])} mm
      </p>

      <Chips cols={4}>
        {[0.5, 1, 2].map((k) => (
          <Chip key={k} disabled={same(k)} onClick={() => onScale([k, k, k])} title={k === 1 ? "Back to the size the file has" : `${k * 100}% of the file's size, every side`}>
            {k * 100}%
          </Chip>
        ))}
        <Chip onClick={() => times(fit)} disabled={Math.abs(fit - 1) < 1e-3} title="As big as fits on the bed, proportions kept">
          Fit
        </Chip>
      </Chips>
      <Button size="s" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

/**
 * The Uniform padlock, drawn like the lock icon but with its shackle apart so
 * it can move: it swings up and open when unlocked, and drops shut with a
 * little clack of the body when locked.
 */
function LockGlyph({ shut }: { shut: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2.45} strokeLinecap="round" strokeLinejoin="round" className="flex-none overflow-visible" aria-hidden>
      <path
        d="M8 10.4Q7.7 7.4 8.2 6.2Q9.2 3.6 12 3.6Q14.8 3.7 15.8 6.2Q16.3 7.6 16 10.4"
        className="lock-shackle"
        style={{ transform: shut ? "none" : "translateY(-2.4px) rotate(-24deg)" }}
      />
      <g key={String(shut)} className={shut ? "lock-clack" : undefined}>
        <path d="M4.6 10.6Q12 10 19.4 10.5Q19.8 15.6 19.3 20.6Q12 21.2 4.8 20.5Q4.2 15.6 4.6 10.6ZM12 14.2Q11.8 15.8 12.1 17.2" />
      </g>
    </svg>
  );
}

/** What painted supports look like on a model. */
const MARKS = { enforce: "#00c2a0", block: "#ff3d7f", under: "#ffd23f" };

/** All copies of one part. They share a shape and their paint; each is turned as it likes. */
function PartCopies({
  copies,
  colour,
  slotColours,
  brushSlot,
  selected,
  chosen,
  wrong,
  tool,
  radius,
  brush,
  shape,
  fillAngle,
  pivot,
  turning,
  onPick,
  onRightPress,
  drag,
  drop,
  onFlat,
  onPaint,
  onColour,
}: {
  copies: Placed[];
  colour: string;
  slotColours: readonly string[];
  brushSlot: number;
  selected: ReadonlySet<string>;
  /** The one object the tools work on. */
  chosen: string | null;
  wrong: Map<string, Trouble>;
  tool: Tool | null;
  radius: number;
  brush: Brush;
  shape: PaintShape;
  fillAngle: number;
  pivot: React.RefObject<Group | null>;
  turning: React.RefObject<boolean>;
  onPick: (id: string, adding: boolean) => void;
  onRightPress: (id: string) => void;
  drag: (item: Placed) => (at: Vec2) => Vec2;
  drop: (item: Placed) => (at: Vec2 | null) => void;
  onFlat: (copyId: string, rotation: Quat) => void;
  onPaint: (paint: SupportPaint) => void;
  onColour: (colour: ColourPaint) => void;
}) {
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const { model, pose } = copies[0]!;
  const { geometry, triangleCount } = model;

  /* ----- lay flat: the side under the pointer lights up ----- */

  const [side, setSide] = useState<{ id: string; region: FlatRegion } | null>(null);
  useEffect(() => {
    if (tool !== "flat") setSide(null);
  }, [tool]);
  const sideShape = useTriangles(
    useMemo(() => {
      if (!side) return null;
      const from = geometry.getAttribute("position").array;
      const out = new Float32Array(side.region.triangles.length * 9);
      side.region.triangles.forEach((t, i) => {
        for (let k = 0; k < 9; k += 1) out[i * 9 + k] = from[t * 9 + k]!;
      });
      return out;
    }, [side, geometry]),
  );

  /* ----- painting supports ----- */

  const supportPaint = useMemo(() => ({ enforce: pose.paint.enforce, block: pose.paint.block }), [pose.paint.enforce, pose.paint.block]);
  const mask = useMemo(() => paintToMask(supportPaint, triangleCount), [supportPaint, triangleCount]);
  const [strokes, setStrokes] = useState(0);
  // `strokes` says the mask changed in place.
  const enforced = useTriangles(useMemo(() => paintedPositions(geometry, mask, PAINT_ENFORCE), [geometry, mask, strokes]));
  const blocked = useTriangles(useMemo(() => paintedPositions(geometry, mask, PAINT_BLOCK), [geometry, mask, strokes]));

  /* ----- colour: the base slot, and a byte per triangle for the slots painted over it ----- */

  const base = pose.paint.colour?.base ?? 1;
  const colourMask = useMemo(() => colourToMask(pose.paint.colour, triangleCount), [pose.paint.colour, triangleCount]);
  const bodyColour = slotColours[base - 1] ?? colour;
  const patches = useMemo(
    () => paintedSlots(colourMask).flatMap((slot) => {
      const shape = maskedTriangles(geometry, colourMask, slot);
      return shape ? [{ slot, shape }] : [];
    }),
    [geometry, colourMask, strokes],
  );
  useEffect(() => () => patches.forEach((p) => p.shape.dispose()), [patches]);

  const painting = useRef(false);
  // Which mask the stroke under way paints on.
  const stroking = useRef<"paint" | "colour">("paint");
  const tip = useRef<Mesh>(null);
  const finish = useCallback(() => {
    if (!painting.current) return;
    painting.current = false;
    const controls = get().controls as { enabled: boolean } | null;
    if (controls) controls.enabled = true;
    if (stroking.current === "colour") onColour(maskToColour(colourMask, base));
    else onPaint(maskToPaint(mask));
  }, [get, mask, colourMask, base, onPaint, onColour]);
  useEffect(() => {
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [finish]);

  // What this stroke paints, from the button that started it: left adds, Shift + left keeps off, right removes.
  // Painting colour, left paints the brush's slot and right goes back to the part's own.
  const strokeValue = useRef(PAINT_ENFORCE);
  const startStroke = (event: { button: number; shiftKey: boolean }) => {
    stroking.current = tool === "colour" ? "colour" : "paint";
    strokeValue.current = tool === "colour" ? (event.button === 2 ? PAINT_NONE : colourValue(brushSlot, base)) : valueFor(event, brush);
  };
  const paintAt = ({ event, body, triangle }: Hit, item: Placed) => {
    const value = strokeValue.current;
    const target = stroking.current === "colour" ? colourMask : mask;
    if (shape === "fill") {
      if (paintFill(geometry, target, value, triangle, fillAngle)) setStrokes((n) => n + 1);
      return;
    }
    const at = body.worldToLocal(event.point.clone());
    // The circle only paints faces turned towards you; the sphere paints everything inside it.
    const eye = shape === "circle" ? body.worldToLocal(get().camera.position.clone()).toArray() : null;
    // The brush is in mm on the bed; the model's own units are stretched by its scale.
    const [kx, ky, kz] = item.pose.scale ?? [1, 1, 1];
    if (paintSphere(geometry, target, value, triangle, at.toArray(), (radius * 3) / (kx + ky + kz), eye)) setStrokes((n) => n + 1);
  };

  /* ----- fill: the face under the pointer lights up ----- */

  const [fillAt, setFillAt] = useState<{ id: string; triangle: number } | null>(null);
  useEffect(() => {
    if (!isPaintTool(tool) || shape !== "fill") setFillAt(null);
  }, [tool, shape]);
  const fillShape = useTriangles(
    useMemo(() => {
      if (!fillAt) return null;
      const from = geometry.getAttribute("position").array;
      const region = fillRegion(geometry, fillAt.triangle, fillAngle);
      const out = new Float32Array(region.length * 9);
      region.forEach((t, i) => {
        for (let k = 0; k < 9; k += 1) out[i * 9 + k] = from[t * 9 + k]!;
      });
      return out;
    }, [fillAt, geometry, fillAngle]),
  );

  const showTip = ({ event, body }: Hit) => {
    if (!tip.current || !event.face) return;
    const out = event.face.normal.clone().transformDirection(body.matrixWorld);
    tip.current.visible = true;
    tip.current.position.copy(event.point).addScaledVector(out, 0.15);
    tip.current.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), out);
    invalidate();
  };

  const onHit = (item: Placed) => (kind: "down" | "move" | "out" | "click", hit: Hit) => {
    // Laying flat is done to the picked copy only, not its twins.
    if (tool === "flat" && item.copy.id === chosen) {
      const region = kind === "out" ? undefined : regionAt(geometry, hit.triangle);
      if (kind === "click" && region) onFlat(item.copy.id, layFlatRotation(region.normal, item.pose.rotation, item.pose.scale));
      else if (region !== side?.region) setSide(region ? { id: item.copy.id, region } : null);
    }
    if (isPaintTool(tool)) {
      if (kind === "out") {
        if (tip.current) tip.current.visible = false;
        setFillAt(null);
        invalidate();
        return;
      }
      if (shape === "fill") {
        setFillAt((now) => (now?.id === item.copy.id && now.triangle === hit.triangle ? now : { id: item.copy.id, triangle: hit.triangle }));
        // One click, one fill; a drag after it turns the view as usual.
        if (kind === "down" && (hit.event.button === 0 || hit.event.button === 2)) {
          startStroke(hit.event);
          painting.current = true;
          paintAt(hit, item);
          finish();
        }
        return;
      }
      showTip(hit);
      if (kind === "down" && (hit.event.button === 0 || hit.event.button === 2)) {
        startStroke(hit.event);
        painting.current = true;
        (get().controls as { enabled: boolean } | null)!.enabled = false;
      }
      if (kind !== "click" && painting.current) paintAt(hit, item);
    }
  };

  // Painting colour, the support marks step aside so the colours show.
  const paint =
    tool === "colour"
      ? []
      : [...(enforced ? [{ geometry: enforced, colour: MARKS.enforce }] : []), ...(blocked ? [{ geometry: blocked, colour: MARKS.block }] : [])];

  return (
    <>
      {copies.map((item) => {
        const { id } = item.copy;
        const isPicked = selected.has(id);
        const isChosen = id === chosen;
        return (
          <Thing
            key={id}
            placed={item}
            colour={bodyColour}
            patches={patches.map((p) => ({ geometry: p.shape, colour: slotColours[p.slot - 1] ?? colour }))}
            look={wrong.has(id) ? "wrong" : isPicked ? "picked" : "plain"}
            mode={tool ? "tool" : "drag"}
            onPick={(adding) => onPick(id, adding)}
            onRightPress={() => onRightPress(id)}
            onDrag={drag(item)}
            onDrop={drop(item)}
            onHit={onHit(item)}
            overlays={[
              ...paint,
              ...(side?.id === id && sideShape ? [{ geometry: sideShape, colour: MARKS.under }] : []),
              ...(fillAt?.id === id && fillShape ? [{ geometry: fillShape, colour: MARKS.under, opacity: 0.45 }] : []),
            ]}
            pivotRef={isChosen ? pivot : undefined}
            turning={isChosen ? turning : undefined}
          />
        );
      })}
      {isPaintTool(tool) && shape === "circle" && (
        <mesh ref={tip} visible={false} raycast={() => null} renderOrder={5}>
          <ringGeometry args={[radius * 0.9, radius, 40]} />
          <meshBasicMaterial color="#17172b" depthTest={false} transparent side={2} toneMapped={false} />
        </mesh>
      )}
      {isPaintTool(tool) && shape === "sphere" && (
        <mesh ref={tip} visible={false} raycast={() => null} renderOrder={5}>
          <sphereGeometry args={[radius, 24, 16]} />
          <meshBasicMaterial color="#17172b" depthTest={false} transparent opacity={0.25} toneMapped={false} />
        </mesh>
      )}
    </>
  );
}

const valueFor = (event: { button: number; shiftKey: boolean }, brush: Brush) =>
  event.button === 2 ? PAINT_NONE : event.shiftKey ? PAINT_BLOCK : BRUSHES.find((b) => b.brush === brush)!.value;

/** Loose triangles as a shape to draw, freed when they change. */
function useTriangles(positions: Float32Array | null): BufferGeometry | null {
  const shape = useMemo(() => {
    if (!positions?.length) return null;
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(positions, 3));
    return g;
  }, [positions]);
  useEffect(() => () => shape?.dispose(), [shape]);
  return shape;
}
