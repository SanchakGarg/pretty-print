import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { MathUtils, Plane, Quaternion, Vector3, type BufferGeometry, type Group, type Mesh } from "three";

import { makeInkModel, makePatch, makeShadow, setPatchColour } from "@client/three/ink";
import { ensureBvh, fastRaycast } from "@shared/geometry/bvh";
import type { Vec2 } from "@shared/geometry/types";

import type { Placed } from "./layout";

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How high a model hops when you pick it up, mm. */
const LIFT = 7;

export type Hit = { event: ThreeEvent<PointerEvent>; body: Mesh; triangle: number };

type Props = {
  placed: Placed;
  colour: string;
  look: "plain" | "picked" | "wrong";
  /** What the pointer does here: slide it, or hand every touch to a tool. */
  mode: "drag" | "tool";
  /** Where the middle of the footprint goes while dragging: keeps it on the bed, checks for bumps. */
  onDrag: (at: Vec2) => Vec2;
  onDrop: (at: Vec2 | null) => void;
  /** `adding`: shift, cmd or ctrl was held, so it joins (or leaves) the selection instead of replacing it. */
  onPick: (adding: boolean) => void;
  onHit?: (kind: "down" | "move" | "out" | "click", hit: Hit) => void;
  /** Pressed with the right button: the stage opens this object's menu if the press does not drag. */
  onRightPress?: () => void;
  /** Colours painted on it, drawn with the same marker shading as the model. In the model's own coordinates. */
  patches?: Array<{ geometry: BufferGeometry; colour: string }>;
  /** Paint and highlights, in the model's own coordinates. */
  overlays?: Array<{ geometry: BufferGeometry; colour: string; /** See-through, to show what lies under it. */ opacity?: number }>;
  /** The Turn rings take over this group while they are in use. */
  pivotRef?: RefObject<Group | null>;
  turning?: RefObject<boolean>;
};

/**
 * One copy on the bed. Press and hold to pick it up: it hops, follows the
 * pointer across the bed, and lands where you let go. Whenever its spot
 * changes for another reason it glides there.
 */
export function Thing({ placed, colour, look, mode, onDrag, onDrop, onPick, onHit, onRightPress, patches, overlays, pivotRef, turning }: Props) {
  const { model, transform } = placed;
  const { geometry } = model;
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);

  const pivot = useRef<Group>(null);
  const [ink, shadow] = useMemo(() => {
    ensureBvh(geometry);
    const drawn = makeInkModel(geometry, "#ffffff");
    drawn.body.raycast = fastRaycast;
    return [drawn, makeShadow(geometry)] as const;
  }, [geometry]);
  useEffect(
    () => () => {
      ink.dispose();
      shadow.material.dispose();
    },
    [ink, shadow],
  );
  useLayoutEffect(() => {
    ink.setColour(colour);
    ink.setLook(look);
    invalidate();
  }, [ink, colour, look, invalidate]);

  /* ----- gliding to where it belongs ----- */

  const goal = useRef({ at: new Vector3(), turn: new Quaternion(), lift: 0 });
  const landed = useRef(false);
  const lift = useRef(0);
  const [tx, ty, tz] = transform.translation;
  const [qx, qy, qz, qw] = transform.rotation;
  // A new size snaps in; only moves and turns glide.
  const [kx, ky, kz] = transform.scale ?? [1, 1, 1];
  useLayoutEffect(() => {
    pivot.current?.scale.set(kx, ky, kz);
    invalidate();
  }, [kx, ky, kz, invalidate]);
  useLayoutEffect(() => {
    goal.current.at.set(tx, ty, tz);
    goal.current.turn.set(qx, qy, qz, qw);
    if (!landed.current && pivot.current) {
      // The first time, it drops in from above.
      landed.current = true;
      pivot.current.position.set(tx, ty, tz);
      pivot.current.quaternion.set(qx, qy, qz, qw);
      lift.current = calm() ? 0 : 60;
    }
    invalidate();
  }, [tx, ty, tz, qx, qy, qz, qw, invalidate]);

  useFrame((_, delta) => {
    const group = pivot.current;
    if (!group || turning?.current) return;
    const { at, turn, lift: up } = goal.current;
    const speed = calm() ? 1000 : 16;
    const step = Math.min(delta, 0.05);
    lift.current = MathUtils.damp(lift.current, up, speed, step);
    // In hand it sticks to the pointer; otherwise it glides.
    const follow = drag.current ? 1000 : speed;
    group.position.x = MathUtils.damp(group.position.x, at.x, follow, step);
    group.position.y = MathUtils.damp(group.position.y, at.y, follow, step);
    group.position.z = at.z + lift.current;
    group.quaternion.slerp(turn, 1 - Math.exp(-speed * step));
    const still =
      Math.abs(lift.current - up) < 0.02 && Math.hypot(group.position.x - at.x, group.position.y - at.y) < 0.02 && group.quaternion.angleTo(turn) < 0.002;
    if (still) {
      group.position.set(at.x, at.y, at.z + up);
      group.quaternion.copy(turn);
      lift.current = up;
    } else invalidate();
  });

  /* ----- hold and drag ----- */

  const drag = useRef<{ id: number; plane: Plane; grip: Vec2; start: Vec2; last: Vec2; moved: boolean } | null>(null);
  const hold = (free: boolean) => {
    const controls = get().controls as { enabled: boolean } | null;
    if (controls) controls.enabled = free;
  };
  const cursor = (name: string) => {
    get().gl.domElement.style.cursor = name;
  };
  useEffect(() => () => cursor(""), []);

  const middle = (): Vec2 => [transform.world.center[0], transform.world.center[1]];

  const pressed = (event: ThreeEvent<PointerEvent>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    // A tool keeps to the one object (Shift there means something to the tool, not "pick more").
    const adding = mode !== "tool" && (event.shiftKey || event.metaKey || event.ctrlKey);
    onPick(adding);
    if (mode === "tool" || adding) return;
    hold(false);
    (event.target as Element).setPointerCapture(event.pointerId);
    const at = middle();
    drag.current = {
      id: event.pointerId,
      // Slide in the flat plane through the point that was grabbed, so it stays under the pointer.
      plane: new Plane(new Vector3(0, 0, 1), -event.point.z),
      grip: [at[0] - event.point.x, at[1] - event.point.y],
      start: [event.nativeEvent.clientX, event.nativeEvent.clientY],
      last: at,
      moved: false,
    };
    cursor("grabbing");
  };

  const slid = (event: ThreeEvent<PointerEvent>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    event.stopPropagation();
    // A shaky click is still a click.
    if (!d.moved && Math.hypot(event.nativeEvent.clientX - d.start[0], event.nativeEvent.clientY - d.start[1]) < 4) return;
    const point = event.ray.intersectPlane(d.plane, new Vector3());
    if (!point) return;
    d.moved = true;
    goal.current.lift = LIFT;
    d.last = onDrag([point.x + d.grip[0], point.y + d.grip[1]]);
    const [x, y] = middle();
    goal.current.at.set(tx + d.last[0] - x, ty + d.last[1] - y, tz);
    invalidate();
  };

  const letGo = (event: ThreeEvent<PointerEvent>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    event.stopPropagation();
    drag.current = null;
    goal.current.lift = 0;
    hold(true);
    cursor("grab");
    onDrop(d.moved ? d.last : null);
    invalidate();
  };

  const hit = (kind: "down" | "move" | "click", event: ThreeEvent<PointerEvent>) => {
    if (mode !== "tool" || !onHit || event.faceIndex == null) return;
    event.stopPropagation();
    onHit(kind, { event, body: ink.body, triangle: event.faceIndex });
  };

  return (
    <group
      ref={(group) => {
        pivot.current = group;
        if (pivotRef) pivotRef.current = group;
      }}
      onPointerDown={(e) => {
        if (e.button === 2) {
          // Only the nearest object answers; the view still turns on a right-drag (the controls are not ours to stop).
          e.stopPropagation();
          // A tool (painting) takes the right button too: it rubs out.
          if (mode === "tool") hit("down", e);
          onRightPress?.();
          return;
        }
        pressed(e);
        hit("down", e);
      }}
      onPointerMove={(e) => {
        slid(e);
        hit("move", e);
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onClick={(e) => {
        e.stopPropagation();
        if (e.delta < 5) hit("click", e as unknown as ThreeEvent<PointerEvent>);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        if (!drag.current) cursor(mode === "drag" ? "grab" : "crosshair");
      }}
      onPointerOut={(e) => {
        if (!drag.current) cursor("");
        if (mode === "tool") onHit?.("out", { event: e, body: ink.body, triangle: -1 });
      }}
    >
      <group position={transform.meshOffset}>
        <primitive object={ink.object} dispose={null} />
        <primitive object={shadow} dispose={null} />
        {patches?.map((p) => <Patch key={p.geometry.uuid} shape={p.geometry} colour={p.colour} />)}
        {overlays?.map((o, i) => (
          <mesh key={i} geometry={o.geometry} dispose={null} raycast={() => null} renderOrder={2}>
            <meshBasicMaterial
              color={o.colour}
              transparent={o.opacity !== undefined}
              opacity={o.opacity ?? 1}
              depthWrite={o.opacity === undefined}
              polygonOffset
              polygonOffsetFactor={o.opacity === undefined ? -1 : -2}
              polygonOffsetUnits={o.opacity === undefined ? -1 : -2}
              toneMapped={false}
              side={2}
            />
          </mesh>
        ))}
      </group>
    </group>
  );
}

/** One colour painted on a model, shaded like the model under it. */
function Patch({ shape, colour }: { shape: BufferGeometry; colour: string }) {
  const invalidate = useThree((s) => s.invalidate);
  const mesh = useMemo(() => makePatch(shape, colour), [shape]);
  useEffect(() => () => mesh.material.dispose(), [mesh]);
  useLayoutEffect(() => {
    setPatchColour(mesh.material, colour);
    invalidate();
  }, [mesh, colour, invalidate]);
  return <primitive object={mesh} dispose={null} />;
}
