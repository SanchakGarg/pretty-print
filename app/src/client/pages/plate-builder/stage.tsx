import { useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BufferAttribute, BufferGeometry, Vector3, type Group, type Mesh } from "three";

import { Button } from "@client/ui/button";
import { useMenu, type MenuEntry } from "@client/ui/context-menu";
import { anchorFor, isMenuKey, movedFar, type Point } from "@client/ui/context-menu-logic";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Select } from "@client/ui/select";
import { regionAt, type FlatRegion } from "@shared/geometry/coplanar";
import { PAINT_BLOCK, PAINT_ENFORCE, brushValue, fillRegion, maskToPaint, paintFill, paintSphere, paintToMask, paintedPositions, type PaintBrush, type PaintShape, type SupportPaint } from "@shared/geometry/paint";
import { layFlatRotation, placeModel } from "@shared/geometry/placement";
import type { PrinterBed } from "@shared/geometry/printers";
import { plateReach } from "@shared/geometry/reach";
import type { Quat, Vec2 } from "@shared/geometry/types";

import { BedCanvas } from "./bed-canvas";
import { keepOnBed, troubles, type Placed, type Trouble } from "./layout";
import { Rings } from "./rings";
import { Thing, type Hit } from "./thing";
import type { Tool } from "./tools";

const SIZES = { small: 1.5, medium: 4, big: 10 };
type BrushSize = keyof typeof SIZES;
/** How far a fill may bend from one triangle to the next, in degrees. */
const BENDS = { flat: 5, gentle: 15, medium: 30, curvy: 60 };
type Bend = keyof typeof BENDS;

type Props = {
  bed: PrinterBed;
  placed: Placed[];
  trouble: Map<string, Trouble>;
  /** What to do about it. */
  advice: string | null;
  colour: string;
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
  onPaint: (partId: string, paint: SupportPaint) => void;
  /** The right-click menu for these objects, or for the empty bed (null). */
  menuFor?: (ids: string[] | null) => MenuEntry[];
};

/** The strips to draw stronger: those of the nozzles that alone can print the plate; all of them when no one nozzle can. */
export function hotZonesOf(reach: readonly number[] | null, bed: Pick<PrinterBed, "extruderAreas">): number[] {
  if (reach == null) return [];
  return reach.length ? [...reach] : (bed.extruderAreas ?? []).map((a) => a.index);
}

/** The bed with everything on it. Hold an object and drag it; click one for more. */
export function Stage({ bed, placed, trouble, advice, colour, nameOf, selected, onPick, tool, onTool, onMove, onTurn, onPaint, menuFor }: Props) {
  // The tools work on one object at a time: the only one picked.
  const chosen = selected.size === 1 ? (placed.find((p) => selected.has(p.copy.id)) ?? null) : null;
  // Painting supports: only that object, on its own, with nothing else to touch.
  const painting = tool === "paint" && chosen ? chosen : null;
  const [held, setHeld] = useState(false);
  const [angle, setAngle] = useState<number | null>(null);
  const [brush, setBrush] = useState<PaintBrush>("enforce");
  const [brushSize, setBrushSize] = useState<BrushSize>("medium");
  const [shape, setShape] = useState<PaintShape>("circle");
  const [bend, setBend] = useState<Bend>("medium");

  // While an object is in hand, what it bumps into right now.
  const [bumps, setBumps] = useState<Map<string, Trouble> | null>(null);
  // Which nozzles reach it all while an object is in hand, so a strip only one nozzle reaches lights up as it goes in.
  const [heldReach, setHeldReach] = useState<string | null>(null);
  const drag = (item: Placed) => (wanted: Vec2) => {
    const at = keepOnBed(wanted, item.transform.world.size, bed);
    const moved = placed.map((p) => (p === item ? { ...p, transform: placeModel(p.model, { rotation: p.pose.rotation, position: at }) } : p));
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
            selected={selected}
            wrong={painting ? NO_TROUBLE : wrong}
            tool={tool}
            brush={brush}
            radius={SIZES[brushSize]}
            shape={shape}
            fillAngle={BENDS[bend]}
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
          />
        ))}
        {chosen && tool === "turn" && <Rings key={chosen.copy.id} placed={chosen} pivot={pivot} turning={turning} onAngle={setAngle} onTurned={(rotation) => onTurn(chosen.copy.id, rotation)} />}
      </BedCanvas>

      {tool && (
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex justify-center">
          <div className="px px-card px-rise pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-2 px-3 py-2 [--px-c:var(--color-text)] [--px-dc:var(--color-text)]">
            {tool === "flat" && <p className="px-1 text-[0.92rem] font-semibold">Click the side that should face down</p>}
            {tool === "turn" && <p className="tnum min-w-[11rem] px-1 text-[0.92rem] font-semibold">{angle === null ? "Pull a ring to turn it. Shift for any angle." : `${angle}°`}</p>}
            {tool === "paint" && (
              <>
                <Select
                  label="Paint tool"
                  hideLabel
                  size="s"
                  className="w-[13rem]"
                  value={shape}
                  onChange={setShape}
                  options={[
                    { value: "circle", label: "Circle", hint: "Paints the side you see", lead: <Tip kind="circle" /> },
                    { value: "sphere", label: "Sphere", hint: "Paints right through, back sides too", lead: <Tip kind="sphere" /> },
                    { value: "fill", label: "Fill a face", hint: "Click a face to fill it", lead: <Tip kind="fill" /> },
                  ]}
                />
                <Select
                  label="Brush"
                  hideLabel
                  size="s"
                  className="w-[13.5rem]"
                  value={brush}
                  onChange={setBrush}
                  options={[
                    { value: "enforce", label: "Add supports", lead: <Dab colour={MARKS.enforce} /> },
                    { value: "block", label: "Keep supports off", lead: <Dab colour={MARKS.block} /> },
                    { value: "erase", label: "Rub out", lead: <Dab colour="#ffffff" /> },
                  ]}
                />
                {shape === "fill" ? (
                  <Select
                    label="How far a fill bends"
                    hideLabel
                    size="s"
                    className="w-[9.5rem]"
                    value={bend}
                    onChange={setBend}
                    options={[
                      { value: "flat", label: "Flat face", hint: "Stops at any edge" },
                      { value: "gentle", label: "Gentle", hint: "Crosses slight bends" },
                      { value: "medium", label: "Medium", hint: "Follows soft curves" },
                      { value: "curvy", label: "Curvy", hint: "Goes round most curves" },
                    ]}
                  />
                ) : (
                <Select
                  label="Brush size"
                  hideLabel
                  size="s"
                  className="w-[8.5rem]"
                  value={brushSize}
                  onChange={setBrushSize}
                  options={[
                    { value: "small", label: "Small", lead: <Dab colour="var(--color-ink)" size={6} /> },
                    { value: "medium", label: "Medium", lead: <Dab colour="var(--color-ink)" size={10} /> },
                    { value: "big", label: "Big", lead: <Dab colour="var(--color-ink)" size={14} /> },
                  ]}
                />
                )}
              </>
            )}
            <Button size="s" onClick={() => onTool(null)}>
              {tool === "flat" ? "Never mind" : "Done"}
            </Button>
          </div>
        </div>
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

/** A small picture of each paint tool, for the tool menu. */
const Tip = ({ kind }: { kind: PaintShape }) => (
  <span aria-hidden className="grid size-4 flex-none place-items-center">
    {kind === "circle" && <span className="size-3 rounded-full border-2 border-ink" />}
    {kind === "sphere" && <span className="size-3 rounded-full bg-ink/60 ring-2 ring-ink" />}
    {kind === "fill" && <span className="px size-3 bg-ink [--px-c:var(--color-text)]" />}
  </span>
);

/** What painted supports look like on a model. */
const MARKS = { enforce: "#00c2a0", block: "#ff3d7f", under: "#ffd23f" };

/** All copies of one part. They share a shape and their paint; each is turned as it likes. */
function PartCopies({
  copies,
  colour,
  selected,
  chosen,
  wrong,
  tool,
  brush,
  radius,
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
}: {
  copies: Placed[];
  colour: string;
  selected: ReadonlySet<string>;
  /** The one object the tools work on. */
  chosen: string | null;
  wrong: Map<string, Trouble>;
  tool: Tool | null;
  brush: PaintBrush;
  radius: number;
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

  const mask = useMemo(() => paintToMask(pose.paint, triangleCount), [pose.paint, triangleCount]);
  const [strokes, setStrokes] = useState(0);
  // `strokes` says the mask changed in place.
  const enforced = useTriangles(useMemo(() => paintedPositions(geometry, mask, PAINT_ENFORCE), [geometry, mask, strokes]));
  const blocked = useTriangles(useMemo(() => paintedPositions(geometry, mask, PAINT_BLOCK), [geometry, mask, strokes]));

  const painting = useRef(false);
  const tip = useRef<Mesh>(null);
  const finish = useCallback(() => {
    if (!painting.current) return;
    painting.current = false;
    const controls = get().controls as { enabled: boolean } | null;
    if (controls) controls.enabled = true;
    onPaint(maskToPaint(mask));
  }, [get, mask, onPaint]);
  useEffect(() => {
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [finish]);

  const paintAt = ({ event, body, triangle }: Hit) => {
    const value = brushValue(brush);
    if (shape === "fill") {
      if (paintFill(geometry, mask, value, triangle, fillAngle)) setStrokes((n) => n + 1);
      return;
    }
    const at = body.worldToLocal(event.point.clone());
    // The circle only paints faces turned towards you; the sphere paints everything inside it.
    const eye = shape === "circle" ? body.worldToLocal(get().camera.position.clone()).toArray() : null;
    if (paintSphere(geometry, mask, value, triangle, at.toArray(), radius, eye)) setStrokes((n) => n + 1);
  };

  /* ----- fill: the face under the pointer lights up ----- */

  const [fillAt, setFillAt] = useState<{ id: string; triangle: number } | null>(null);
  useEffect(() => {
    if (tool !== "paint" || shape !== "fill") setFillAt(null);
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
      if (kind === "click" && region) onFlat(item.copy.id, layFlatRotation(region.normal, item.pose.rotation));
      else if (region !== side?.region) setSide(region ? { id: item.copy.id, region } : null);
    }
    if (tool === "paint") {
      if (kind === "out") {
        if (tip.current) tip.current.visible = false;
        setFillAt(null);
        invalidate();
        return;
      }
      if (shape === "fill") {
        setFillAt((now) => (now?.id === item.copy.id && now.triangle === hit.triangle ? now : { id: item.copy.id, triangle: hit.triangle }));
        // One click, one fill; a drag after it turns the view as usual.
        if (kind === "down" && hit.event.button === 0) {
          painting.current = true;
          paintAt(hit);
          finish();
        }
        return;
      }
      showTip(hit);
      if (kind === "down" && hit.event.button === 0) {
        painting.current = true;
        (get().controls as { enabled: boolean } | null)!.enabled = false;
      }
      if (kind !== "click" && painting.current) paintAt(hit);
    }
  };

  const paint = [
    ...(enforced ? [{ geometry: enforced, colour: MARKS.enforce }] : []),
    ...(blocked ? [{ geometry: blocked, colour: MARKS.block }] : []),
  ];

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
            colour={colour}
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
              ...(fillAt?.id === id && fillShape ? [{ geometry: fillShape, colour: MARKS.under }] : []),
            ]}
            pivotRef={isChosen ? pivot : undefined}
            turning={isChosen ? turning : undefined}
          />
        );
      })}
      {tool === "paint" && shape === "circle" && (
        <mesh ref={tip} visible={false} raycast={() => null} renderOrder={5}>
          <ringGeometry args={[radius * 0.9, radius, 40]} />
          <meshBasicMaterial color="#17172b" depthTest={false} transparent side={2} toneMapped={false} />
        </mesh>
      )}
      {tool === "paint" && shape === "sphere" && (
        <mesh ref={tip} visible={false} raycast={() => null} renderOrder={5}>
          <sphereGeometry args={[radius, 24, 16]} />
          <meshBasicMaterial color="#17172b" depthTest={false} transparent opacity={0.25} toneMapped={false} />
        </mesh>
      )}
    </>
  );
}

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
