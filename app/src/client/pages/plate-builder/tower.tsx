import { useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { BoxGeometry, EdgesGeometry, Plane, Vector3 } from "three";

import type { TowerBox } from "./prime-tower";

/** How tall the shadow is drawn, mm: enough to see, not the real height (that is the plate's). */
const HEIGHT = 18;
const INK = "#17172b";

/**
 * The prime tower's shadow on the bed: a see-through block with its brim round it. Hold it and drag it to
 * where it should print; it lands where you let go. Red when it overlaps an object.
 */
export function PrimeTower({ box, clash, onDrag, onMove }: { box: TowerBox; clash: boolean; onDrag: (at: { x: number; y: number }) => { x: number; y: number }; onMove: (at: { x: number; y: number }) => void }) {
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  // Where it is while in hand (the corner), else null: it sits where the plate says.
  const [held, setHeld] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ id: number; plane: Plane; grip: [number, number]; start: [number, number]; moved: boolean } | null>(null);
  const at = held ?? { x: box.x, y: box.y };

  const block = useMemo(() => new BoxGeometry(box.width, box.depth, HEIGHT), [box.width, box.depth]);
  const edges = useMemo(() => new EdgesGeometry(block), [block]);
  useEffect(
    () => () => {
      block.dispose();
      edges.dispose();
    },
    [block, edges],
  );
  useEffect(() => invalidate(), [at.x, at.y, clash, invalidate]);

  const controls = (free: boolean) => {
    const c = get().controls as { enabled: boolean } | null;
    if (c) c.enabled = free;
  };
  const cursor = (name: string) => {
    get().gl.domElement.style.cursor = name;
  };
  useEffect(() => () => cursor(""), []);

  const down = (e: ThreeEvent<PointerEvent>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    controls(false);
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId,
      plane: new Plane(new Vector3(0, 0, 1), -e.point.z),
      grip: [box.x - e.point.x, box.y - e.point.y],
      start: [e.nativeEvent.clientX, e.nativeEvent.clientY],
      moved: false,
    };
    cursor("grabbing");
  };
  const move = (e: ThreeEvent<PointerEvent>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    e.stopPropagation();
    if (!d.moved && Math.hypot(e.nativeEvent.clientX - d.start[0], e.nativeEvent.clientY - d.start[1]) < 4) return;
    const point = e.ray.intersectPlane(d.plane, new Vector3());
    if (!point) return;
    d.moved = true;
    setHeld(onDrag({ x: point.x + d.grip[0], y: point.y + d.grip[1] }));
  };
  const up = (e: ThreeEvent<PointerEvent>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    e.stopPropagation();
    drag.current = null;
    controls(true);
    cursor("grab");
    if (d.moved && held) onMove(held);
    setHeld(null);
  };

  const fill = clash ? "#e5383b" : "#8f8fb0";
  const cx = at.x + box.width / 2;
  const cy = at.y + box.depth / 2;
  return (
    <group>
      {box.brim > 0 && (
        <mesh position={[cx, cy, 0.05]} raycast={() => null} renderOrder={1}>
          <planeGeometry args={[box.width + box.brim * 2, box.depth + box.brim * 2]} />
          <meshBasicMaterial color={fill} transparent opacity={0.22} depthWrite={false} toneMapped={false} />
        </mesh>
      )}
      <mesh
        geometry={block}
        position={[cx, cy, HEIGHT / 2]}
        renderOrder={2}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerOver={(e) => {
          e.stopPropagation();
          if (!drag.current) cursor("grab");
        }}
        onPointerOut={() => !drag.current && cursor("")}
      >
        <meshBasicMaterial color={fill} transparent opacity={held ? 0.55 : 0.4} depthWrite={false} toneMapped={false} />
      </mesh>
      <lineSegments geometry={edges} position={[cx, cy, HEIGHT / 2]} raycast={() => null} renderOrder={3}>
        <lineBasicMaterial color={INK} transparent opacity={0.8} toneMapped={false} />
      </lineSegments>
    </group>
  );
}
