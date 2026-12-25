import { OrbitControls } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { EventDispatcher, Mesh, PerspectiveCamera, Vector3 } from "three";

import { BED_MARGIN, makeBed } from "@client/three/bed";
import { BED_VIEW, FOV, MODEL_VIEW, frame } from "@client/three/framing";
import { disposeTree } from "@client/three/ink";
import { LetScroll } from "@client/three/let-scroll";
import type { PrinterBed } from "@shared/geometry/printers";
import type { Vec3 } from "@shared/geometry/types";

/**
 * A printer's bed, drawn on paper (moved from v1), that you can turn round and zoom into.
 * Put models inside it in slicer space: millimetres, Z up, front-left corner
 * at the origin.
 */
export function BedCanvas({
  bed,
  roomOnRight = 0,
  onEmptyClick,
  justLooking,
  onReady,
  hotZones,
  focus,
  children,
}: {
  bed: PrinterBed;
  /** Nozzles whose own strip (only they reach it) has a part of the plate in it: drawn stronger. */
  hotZones?: readonly number[];
  /** Extra millimetres to keep in view beside the bed, for things that do not fit on it. */
  roomOnRight?: number;
  onEmptyClick?: () => void;
  /** Only for turning round: the page still scrolls past it. */
  justLooking?: boolean;
  /** The bed is drawn. */
  onReady?: () => void;
  /** Look at only this box, with no bed, and turn all the way round it (painting supports). */
  focus?: { min: Vec3; max: Vec3 } | null;
  children: ReactNode;
}) {
  return (
    <Canvas flat gl={{ stencil: true }} dpr={[1, 2]} frameloop="demand" camera={{ fov: FOV, up: [0, 0, 1] }} onPointerMissed={onEmptyClick}>
      {/* Kept while hidden, so coming back does not draw the bed again. */}
      <group visible={!focus}>
        <Bed bed={bed} hot={hotZones ?? NONE} onReady={onReady} />
      </group>
      <View bed={bed} roomOnRight={roomOnRight} justLooking={justLooking} focus={focus ?? null} />
      {justLooking && <LetScroll />}
      {children}
    </Canvas>
  );
}

const NONE: readonly number[] = [];

function Bed({ bed, hot, onReady }: { bed: PrinterBed; hot: readonly number[]; onReady?: () => void }) {
  const [mesh, setMesh] = useState<Mesh | null>(null);
  const invalidate = useThree((s) => s.invalidate);
  const hotKey = hot.join();
  useEffect(() => {
    let live = true;
    let made: Mesh | null = null;
    void makeBed(bed, hotKey ? hotKey.split(",").map(Number) : []).then((m) => {
      made = m;
      if (live) {
        setMesh(m);
        invalidate();
        onReady?.();
      } else disposeTree(m);
    });
    return () => {
      live = false;
      if (made) disposeTree(made);
    };
  }, [bed, hotKey, invalidate]);
  return mesh && <primitive object={mesh} dispose={null} />;
}

function View({ bed, roomOnRight, justLooking, focus }: { bed: PrinterBed; roomOnRight: number; justLooking?: boolean; focus: { min: Vec3; max: Vec3 } | null }) {
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  // Null at first: the controls only turn up once they have drawn, and they look where we say from then on.
  const controls = useThree((s) => s.controls) as ({ target?: Vector3; update?: () => void } & Partial<EventDispatcher<{ start: object }>>) | null;
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  // Once the person has turned or zoomed the view, a resize keeps it; until then the bed is fitted to the canvas.
  const moved = useRef(false);
  useEffect(() => {
    const touched = () => {
      moved.current = true;
    };
    controls?.addEventListener?.("start", touched);
    return () => controls?.removeEventListener?.("start", touched);
  }, [controls]);
  const tall = width < height;
  const size = moved.current ? (tall ? "tall" : "wide") : `${width}x${height}`;

  // The box looked at, as a key: a new one (or none) frames again.
  const focusKey = focus ? [...focus.min, ...focus.max].map((n) => n.toFixed(2)).join() : "";
  useLayoutEffect(() => {
    const { camera } = get();
    if (focus) {
      const at = frame(camera as PerspectiveCamera, focus, MODEL_VIEW, 1.4, true);
      controls?.target?.copy(at);
      controls?.update?.();
      invalidate();
      return;
    }
    const at = frame(camera as PerspectiveCamera, { min: [-BED_MARGIN, -BED_MARGIN, 0], max: [bed.width + BED_MARGIN + roomOnRight, bed.depth + BED_MARGIN, 10] }, BED_VIEW, 1.05);
    // Turn round a point on the bed itself, not one floating over it.
    const sight = at.clone().sub(camera.position);
    at.addScaledVector(sight, -at.z / sight.z);
    controls?.target?.copy(at);
    controls?.update?.();
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `focusKey` stands for `focus`
  }, [bed, roomOnRight, size, get, invalidate, controls, focusKey]);

  return (
    <OrbitControls
      makeDefault
      enableZoom={!justLooking}
      enablePan={!justLooking}
      enableDamping
      dampingFactor={0.16}
      minDistance={focus ? 5 : 60}
      maxDistance={2400}
      // With no bed in the way, the underside (where supports go) can be turned up to face you.
      maxPolarAngle={focus ? Math.PI : Math.PI * 0.46}
    />
  );
}
