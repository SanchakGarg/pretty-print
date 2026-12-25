import { useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { DoubleSide, MathUtils, Quaternion, Vector3, type Group } from "three";

import { quatFrom, sameRotation } from "@shared/geometry/placement";
import type { Quat } from "@shared/geometry/types";

import type { Placed } from "./layout";

/** Turns stop every 15 degrees; hold shift for anything in between. */
const STOP = 15;

const RINGS = [
  { name: "tip", axis: new Vector3(1, 0, 0), lie: [0, Math.PI / 2, 0], colour: "#ff3d7f" },
  { name: "roll", axis: new Vector3(0, 1, 0), lie: [Math.PI / 2, 0, 0], colour: "#ffd23f" },
  { name: "spin", axis: new Vector3(0, 0, 1), lie: [0, 0, 0], colour: "#8fa0ff" },
] as const;

/**
 * Three fat hoops round a model. Pull one along and the model turns that way.
 * The model itself turns while you pull; the new pose is handed over when you
 * let go.
 */
export function Rings({ placed, pivot, turning, onAngle, onTurned }: { placed: Placed; pivot: RefObject<Group | null>; turning: RefObject<boolean>; onAngle: (degrees: number | null, rotation?: Quat) => void; onTurned: (rotation: Quat) => void }) {
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const [over, setOver] = useState<string | null>(null);
  const { size } = placed.model.bounds;
  const [kx, ky, kz] = placed.pose.scale ?? [1, 1, 1];
  const radius = Math.hypot(size[0] * kx, size[1] * ky, size[2] * kz) / 2 + 6;
  const tube = Math.max(1.3, radius * 0.028);
  const pull = useRef<{ axis: Vector3; start: Quaternion; from: [number, number]; along: [number, number]; degrees: number } | null>(null);
  const centre = useMemo(() => new Vector3(...placed.transform.translation), [placed.transform]);

  useEffect(() => invalidate(), [over, invalidate]);
  useEffect(
    () => () => {
      turning.current = false;
      get().gl.domElement.style.cursor = "";
      const controls = get().controls as { enabled: boolean } | null;
      if (controls) controls.enabled = true;
    },
    [get, turning],
  );

  const grab = (event: ThreeEvent<PointerEvent>, axis: Vector3) => {
    if (event.button !== 0 || !pivot.current) return;
    event.stopPropagation();
    (event.target as Element).setPointerCapture(event.pointerId);
    (get().controls as { enabled: boolean } | null)!.enabled = false;
    // Which way the hoop runs on the screen where it was grabbed, in pixels per radian.
    const { camera, size: canvas } = get();
    const toScreen = (v: Vector3) => {
      const p = v.clone().project(camera);
      return [(p.x * canvas.width) / 2, (-p.y * canvas.height) / 2] as const;
    };
    const arm = event.point.clone().sub(centre);
    const step = 0.02;
    const a = toScreen(event.point);
    const b = toScreen(centre.clone().add(arm.applyAxisAngle(axis, step)));
    let along: [number, number] = [(b[0] - a[0]) / step, (b[1] - a[1]) / step];
    // Grabbed where the hoop points straight at you: do not let a pixel spin it round.
    const length = Math.hypot(...along) || 1;
    if (length < 60) along = [(along[0] / length) * 60, (along[1] / length) * 60];
    pull.current = { axis, start: pivot.current.quaternion.clone(), from: [event.nativeEvent.clientX, event.nativeEvent.clientY], along, degrees: 0 };
    turning.current = true;
    get().gl.domElement.style.cursor = "grabbing";
    onAngle(0);
  };

  const drag = (event: ThreeEvent<PointerEvent>) => {
    const p = pull.current;
    if (!p || !pivot.current) return;
    event.stopPropagation();
    const dx = event.nativeEvent.clientX - p.from[0];
    const dy = event.nativeEvent.clientY - p.from[1];
    const radians = (dx * p.along[0] + dy * p.along[1]) / (p.along[0] ** 2 + p.along[1] ** 2);
    const raw = MathUtils.radToDeg(radians);
    p.degrees = event.nativeEvent.shiftKey ? Math.round(raw) : Math.round(raw / STOP) * STOP;
    pivot.current.quaternion.setFromAxisAngle(p.axis, MathUtils.degToRad(p.degrees)).multiply(p.start);
    onAngle(p.degrees, quatFrom(pivot.current.quaternion));
    invalidate();
  };

  const release = (event: ThreeEvent<PointerEvent>) => {
    const p = pull.current;
    if (!p || !pivot.current) return;
    event.stopPropagation();
    pull.current = null;
    turning.current = false;
    (get().controls as { enabled: boolean } | null)!.enabled = true;
    get().gl.domElement.style.cursor = "";
    onAngle(null);
    const rotation = quatFrom(pivot.current.quaternion);
    if (!sameRotation(rotation, placed.pose.rotation)) onTurned(rotation);
    invalidate();
  };

  return (
    <group position={centre}>
      {RINGS.map(({ name, axis, lie, colour }) => {
        const fat = over === name ? 1.5 : 1;
        return (
          <group key={name} rotation={lie as unknown as [number, number, number]}>
            <mesh
              onPointerDown={(e) => grab(e, axis)}
              onPointerMove={drag}
              onPointerUp={release}
              onPointerCancel={release}
              onPointerOver={(e) => {
                e.stopPropagation();
                if (!pull.current) {
                  setOver(name);
                  get().gl.domElement.style.cursor = "grab";
                }
              }}
              onPointerOut={() => {
                if (!pull.current) get().gl.domElement.style.cursor = "";
                setOver(null);
              }}
            >
              <torusGeometry args={[radius, tube * 4, 8, 64]} />
              <meshBasicMaterial transparent opacity={0} depthWrite={false} side={DoubleSide} />
            </mesh>
            {/* An ink hoop with a coloured one laid over it. */}
            <mesh raycast={() => null} renderOrder={3}>
              <torusGeometry args={[radius, tube * 1.55 * fat, 10, 96]} />
              <meshBasicMaterial color="#17172b" side={1} toneMapped={false} />
            </mesh>
            <mesh raycast={() => null} renderOrder={4}>
              <torusGeometry args={[radius, tube * fat, 10, 96]} />
              <meshBasicMaterial color={colour} toneMapped={false} />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}
