import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AlwaysStencilFunc, EqualStencilFunc, KeepStencilOp, Quaternion, ReplaceStencilOp, Vector3, type Group, type Object3D, type WebGLRenderer } from "three";

import type { Vec3 } from "@shared/geometry/types";

import type { Placed } from "./layout";

/** Sizes stop every 5%; hold shift for every 1%. */
const STOP = 5;
/** How big a knob looks, and how thick a stalk, as a share of its distance from the eye: the same on screen at any zoom. */
const KNOB = 0.016;
const STALK = 0.0022;
/**
 * The stencil bit a stalk sets where it is seen. Knobs show through the model,
 * but not through a stalk in front of them: after the model, the depth is
 * wiped and only the seen bits of the stalks are put back, for the knobs to
 * be tested against. (The bed's shadow uses bit 1.)
 */
const SEEN = 4;
/** 1% to 1000%. */
const MIN = 0.01;
const MAX = 10;

type Kind = 0 | 1 | 2 | "all";

const HANDLES: { kind: Kind; colour: string }[] = [
  { kind: 0, colour: "#ff3d7f" },
  { kind: 1, colour: "#ffd23f" },
  { kind: 2, colour: "#8fa0ff" },
  { kind: "all", colour: "#ffffff" },
];

/**
 * Handles round a model for Scale: one on each of its own axes (the ring
 * colours) and a white one on the corner. Pull one out or in and the model
 * grows or shrinks about its middle. The corner handle, and every handle
 * while the proportions are locked, sizes all sides together. The model
 * changes while you pull; the new scale is handed over when you let go.
 */
export function ScaleHandles({
  placed,
  pivot,
  even,
  onLive,
  onScaled,
}: {
  placed: Placed;
  pivot: RefObject<Group | null>;
  even: boolean;
  onLive: (scale: Vec3 | null) => void;
  onScaled: (scale: Vec3) => void;
}) {
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const [over, setOver] = useState<Kind | null>(null);
  const start = placed.pose.scale ?? ([1, 1, 1] as Vec3);
  const [live, setLive] = useState<Vec3 | null>(null);
  const scale = live ?? start;
  const raw = placed.model.bounds.size;
  const half = new Vector3(raw[0] * scale[0], raw[1] * scale[1], raw[2] * scale[2]).multiplyScalar(0.5);
  const gap = Math.max(8, half.length() * 0.15);
  const centre = useMemo(() => new Vector3(...placed.transform.translation), [placed.transform]);
  const turn = useMemo(() => new Quaternion(...placed.transform.rotation), [placed.transform]);
  const pull = useRef<{ kind: Kind; from: [number, number]; along: [number, number]; reach: number; start: Vec3; now: Vec3 } | null>(null);

  useEffect(() => invalidate(), [over, live, invalidate]);

  // Knobs and stalks keep their size on screen as the view zooms.
  const knobs = useRef<(Object3D | null)[]>([]);
  const stalks = useRef<(Object3D | null)[]>([]);
  const at = useMemo(() => new Vector3(), []);
  useFrame(({ camera }) => {
    knobs.current.forEach((k) => k && k.scale.setScalar(k.getWorldPosition(at).distanceTo(camera.position) * KNOB));
    stalks.current.forEach((k) => {
      if (!k) return;
      const t = k.getWorldPosition(at).distanceTo(camera.position) * STALK;
      k.scale.set(t, 1, t);
    });
  });
  useEffect(
    () => () => {
      get().gl.domElement.style.cursor = "";
      const controls = get().controls as { enabled: boolean } | null;
      if (controls) controls.enabled = true;
    },
    [get],
  );

  /** Where a handle sits, in the model's own (turned, not stretched) axes. */
  const spot = (kind: Kind): Vector3 => {
    if (kind === "all") {
      const corner = half.clone();
      return corner.add(corner.clone().normalize().multiplyScalar(gap));
    }
    const at = new Vector3();
    at.setComponent(kind, half.getComponent(kind) + gap);
    return at;
  };

  const grab = (event: ThreeEvent<PointerEvent>, kind: Kind) => {
    if (event.button !== 0 || !pivot.current) return;
    event.stopPropagation();
    (event.target as Element).setPointerCapture(event.pointerId);
    (get().controls as { enabled: boolean } | null)!.enabled = false;
    // Which way the handle runs on the screen, in pixels per millimetre.
    const { camera, size: canvas } = get();
    const toScreen = (v: Vector3) => {
      const p = v.clone().project(camera);
      return [(p.x * canvas.width) / 2, (-p.y * canvas.height) / 2] as const;
    };
    const dir = (kind === "all" ? half.clone() : new Vector3().setComponent(kind, 1)).normalize().applyQuaternion(turn);
    const reach = kind === "all" ? half.length() : half.getComponent(kind);
    const a = toScreen(centre);
    const b = toScreen(centre.clone().addScaledVector(dir, reach));
    let along: [number, number] = [(b[0] - a[0]) / reach, (b[1] - a[1]) / reach];
    // A handle pointing straight at you: do not let a pixel blow it up.
    const length = Math.hypot(...along) || 1;
    if (length < 0.4) along = [(along[0] / length) * 0.4, (along[1] / length) * 0.4];
    pull.current = { kind, from: [event.nativeEvent.clientX, event.nativeEvent.clientY], along, reach: Math.max(reach, 0.5), start, now: start };
    get().gl.domElement.style.cursor = "grabbing";
    onLive(start);
  };

  const drag = (event: ThreeEvent<PointerEvent>) => {
    const p = pull.current;
    if (!p || !pivot.current) return;
    event.stopPropagation();
    const dx = event.nativeEvent.clientX - p.from[0];
    const dy = event.nativeEvent.clientY - p.from[1];
    const mm = (dx * p.along[0] + dy * p.along[1]) / (p.along[0] ** 2 + p.along[1] ** 2);
    const factor = Math.max(0.001, (p.reach + mm) / p.reach);
    const step = (event.nativeEvent.shiftKey ? 1 : STOP) / 100;
    const snap = (k: number) => Math.min(MAX, Math.max(MIN, Math.round(k / step) * step));
    let next: Vec3;
    if (p.kind === "all" || even) {
      // All sides together: the axis pulled (X for the corner) lands on a step, the others keep their proportion.
      const ref = p.kind === "all" ? 0 : p.kind;
      const by = snap(p.start[ref] * factor) / p.start[ref];
      next = p.start.map((k) => Math.min(MAX, Math.max(MIN, Math.round(k * by * 10000) / 10000))) as Vec3;
    } else {
      next = p.start.map((k, i) => (i === p.kind ? snap(k * factor) : k)) as Vec3;
    }
    p.now = next;
    pivot.current.scale.set(...next);
    setLive(next);
    onLive(next);
  };

  const release = (event: ThreeEvent<PointerEvent>) => {
    const p = pull.current;
    if (!p) return;
    event.stopPropagation();
    pull.current = null;
    (get().controls as { enabled: boolean } | null)!.enabled = true;
    get().gl.domElement.style.cursor = "";
    setLive(null);
    onLive(null);
    if (p.now.some((k, i) => Math.abs(k - p.start[i]!) > 1e-6)) onScaled(p.now);
    else pivot.current?.scale.set(...p.start);
    invalidate();
  };

  return (
    <group position={centre} quaternion={turn}>
      {/* Wipes the depth just before the knobs, so the model no longer hides them. */}
      <mesh raycast={() => null} frustumCulled={false} renderOrder={38} onBeforeRender={(gl: WebGLRenderer) => gl.clearDepth()}>
        <bufferGeometry />
        <meshBasicMaterial transparent colorWrite={false} depthWrite={false} depthTest={false} />
      </mesh>
      {HANDLES.map(({ kind, colour }, n) => {
        const at = spot(kind);
        const s = over === kind || pull.current?.kind === kind ? 1.35 : 1;
        return (
          <group key={String(kind)}>
            {/* A thin ink stalk from the model's middle out to the knob. */}
            <Stalk to={at} colour={colour} grip={(g) => (stalks.current[n] = g)} />
            <group position={at} ref={(g) => void (knobs.current[n] = g)}>
              <mesh
                onPointerDown={(e) => grab(e, kind)}
                onPointerMove={drag}
                onPointerUp={release}
                onPointerCancel={release}
                onPointerOver={(e) => {
                  e.stopPropagation();
                  if (!pull.current) {
                    setOver(kind);
                    get().gl.domElement.style.cursor = "grab";
                  }
                }}
                onPointerOut={() => {
                  if (!pull.current) get().gl.domElement.style.cursor = "";
                  setOver(null);
                }}
              >
                <boxGeometry args={[s * 3, s * 3, s * 3]} />
                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
              </mesh>
              {/* An ink cube with a coloured one inside it, seen through the model so it can always be grabbed,
                  but behind any stalk in front of it. They test against the stalks' depth only and write none,
                  so the ink cube never hides the colour one; they go last of all (the see-through pass, high order). */}
              <mesh raycast={() => null} renderOrder={40}>
                <boxGeometry args={[s * 1.45, s * 1.45, s * 1.45]} />
                <meshBasicMaterial color="#17172b" transparent depthWrite={false} toneMapped={false} />
              </mesh>
              <mesh raycast={() => null} renderOrder={41}>
                <boxGeometry args={[s, s, s]} />
                <meshBasicMaterial color={colour} transparent depthWrite={false} toneMapped={false} />
              </mesh>
            </group>
          </group>
        );
      })}
    </group>
  );
}

/** A line from the middle of the model out to a knob, seen only where the model does not hide it. Its thickness is set per frame. */
function Stalk({ to, colour, grip }: { to: Vector3; colour: string; grip: (g: Object3D | null) => void }) {
  const length = to.length();
  const mid = to.clone().multiplyScalar(0.5);
  const turn = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), to.clone().normalize());
  const thick = 1;
  return (
    <group position={mid} quaternion={turn} ref={(g) => void grip(g)}>
      <mesh raycast={() => null} renderOrder={4}>
        <cylinderGeometry args={[thick * 2.2, thick * 2.2, length, 8]} />
        <meshBasicMaterial
          color="#17172b"
          toneMapped={false}
          stencilWrite
          stencilRef={SEEN}
          stencilWriteMask={SEEN}
          stencilFunc={AlwaysStencilFunc}
          stencilZPass={ReplaceStencilOp}
        />
      </mesh>
      {/* Its depth again after the wipe, only where it was seen: the knobs behind it hide. */}
      <mesh raycast={() => null} renderOrder={39}>
        <cylinderGeometry args={[thick * 2.2, thick * 2.2, length, 8]} />
        <meshBasicMaterial
          transparent
          colorWrite={false}
          stencilWrite
          stencilRef={SEEN}
          stencilFuncMask={SEEN}
          stencilWriteMask={0}
          stencilFunc={EqualStencilFunc}
          stencilFail={KeepStencilOp}
          stencilZFail={KeepStencilOp}
          stencilZPass={KeepStencilOp}
        />
      </mesh>
      <mesh raycast={() => null} renderOrder={5}>
        <cylinderGeometry args={[thick, thick, length, 8]} />
        <meshBasicMaterial color={colour} toneMapped={false} />
      </mesh>
    </group>
  );
}
