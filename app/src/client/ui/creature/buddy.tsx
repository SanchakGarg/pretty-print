import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal, flushSync } from "react-dom";

import { Sprite } from "../pixel/sprite";

import { BIN_BODY, BIN_COLOURS, BIN_LID, BIN_SCALE, BIN_W, LID_UP, startBin } from "./bin";
import { startBrain, startStill, type Brain, type Fx as FxKind, type View } from "./brain";
import { Creature, creatureName, useReducedMotion } from "./creature";
import { framesOf, genomeOf, type Pose } from "./genome";
import type { Body } from "./ledges";
import "./creature.css";

import { buddyBin } from "./senses";

export { buddyBin, buddyLook, buddyVisit, cheerBuddy, sadBuddy, type BinItem } from "./senses";

/*
 * Your own creature, out and about on the page.
 *
 * Put <Buddy seed={me.id} /> anywhere: it draws its own playground, a fixed
 * layer over the main area (beside the sidebar, between the phone bars). It
 * strolls along the bottom and the tops of the cards, climbs, naps after 30 s
 * with nothing happening, goes to see what you are doing, hops and shows a
 * heart when clicked, and can be picked up and dropped. cheerBuddy(),
 * sadBuddy(), buddyVisit(el) and buddyLook(el) from anywhere make it react,
 * and buddyBin(rows) has it take out a bin for deleted rows to fly into.
 * With reduced motion it sits still in the bottom-right corner.
 */

type Fx = { id: number; kind: FxKind; x: number; y: number; style?: CSSProperties };

const HEART = [".rr.rr.", "rErrrrr", "rrrrrrr", ".rrrrr.", "..rrr..", "...r..."];
const HEART_COLOURS = { r: "#ff5c8a", E: "#ffd1e0" };
const ZED = ["zzzz", "..z.", ".z..", "zzzz"];
const ZED_COLOURS = { z: "#7b7a99" };
const CONFETTI = ["#f2552c", "#ffd23f", "#23a26d", "#3b5bdb", "#ff8fab", "#7c5cff"];

/** Where the paint is in its frames, so feet meet edges and hands meet walls. */
function bodyOf(seed: string, size: number): Body {
  const frames = framesOf(genomeOf(seed));
  const rest = frames.idle0;
  const cols = rest[0]?.length ?? 24;
  const px = size / cols;
  let left = cols;
  let right = 0;
  let top = rest.length;
  let bottom = 0;
  // Standing and walking: arms flung out to cheer do not count toward its width.
  for (const grid of [rest, frames.idle1, frames.walk0, frames.walk1, frames.walk2, frames.walk3]) {
    grid.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        const ch = row[x];
        if (ch === "." || ch === " ") continue;
        left = Math.min(left, x);
        right = Math.max(right, x + 1);
        top = Math.min(top, y);
        if (grid === rest) bottom = Math.max(bottom, y + 1);
      }
    });
  }
  // Mirrored when it faces left, so keep the bounds even on both sides.
  const side = Math.min(left, cols - right);
  const foot = (rest.length - bottom) * px;
  const head = top * px;
  return { size, left: side * px, right: (cols - side) * px, foot, head, tall: size - foot - head };
}

export function Buddy({ seed, size = 72 }: { seed: string; size?: number }) {
  const reduced = useReducedMotion();
  const ground = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLSpanElement>(null);
  const brain = useRef<Brain | null>(null);
  const press = useRef<null | { x: number; y: number; moved: boolean }>(null);
  const [pose, setPose] = useState<Pose>("idle");
  const [facing, setFacing] = useState<1 | -1>(1);
  const [dragging, setDragging] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [fx, setFx] = useState<Fx[]>([]);
  const [binOut, setBinOut] = useState(false);
  const facingRef = useRef<1 | -1>(1);
  const bin = useRef<HTMLSpanElement>(null);
  const binSquash = useRef<HTMLSpanElement>(null);
  const binLid = useRef<HTMLSpanElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const fxId = useRef(0);
  const body = useMemo(() => bodyOf(seed, size), [seed, size]);

  useEffect(() => {
    const spawn = (kind: FxKind, x: number, y: number) => {
      const count = kind === "confetti" ? 8 : 1;
      const items: Fx[] = Array.from({ length: count }, (_, i) => {
        fxId.current += 1;
        const id = fxId.current;
        if (kind === "confetti") {
          const angle = -Math.PI / 2 + (i / (count - 1) - 0.5) * 2.4;
          const reach = 34 + (i % 3) * 12;
          return {
            id,
            kind,
            x: x + size / 2,
            y: y - size * 0.6,
            style: {
              background: CONFETTI[i % CONFETTI.length],
              "--dx": `${Math.cos(angle) * reach}px`,
              "--dy": `${Math.sin(angle) * reach}px`,
              "--rot": `${(i % 2 ? 1 : -1) * 200}deg`,
            } as CSSProperties,
          };
        }
        return kind === "z"
          ? { id, kind, x: x + size * 0.68, y: y - size * 0.62 - 12, style: { "--dx": "12px" } as CSSProperties }
          : { id, kind, x: x + size * 0.42, y: y - size * 0.86 - 18, style: { "--dx": "0px" } as CSSProperties };
      });
      setFx((list) => [...list, ...items]);
      const life = kind === "z" ? 1700 : 1000;
      window.setTimeout(() => setFx((list) => list.filter((f) => !items.some((i) => i.id === f.id))), life);
    };

    const view: View = {
      ground: () => ground.current,
      box: () => box.current,
      pose: setPose,
      face: (f) => {
        facingRef.current = f;
        setFacing(f);
      },
      think: setThinking,
      fx: spawn,
      place: (x, y, gap) => {
        if (box.current) box.current.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y - size + body.foot)}px, 0)`;
        const s = shadow.current;
        if (!s) return;
        if (gap < 0) {
          s.style.opacity = "0";
          return;
        }
        s.style.opacity = "";
        s.style.transform = `translateY(${Math.round(gap)}px) scaleX(${Math.max(0.45, 1 - gap / 160)})`;
      },
      shy: (on) => {
        const el = box.current;
        if (!el) return;
        el.style.pointerEvents = on ? "none" : "auto";
        el.dataset.shy = String(on);
      },
      mode: (mode) => {
        if (box.current) box.current.dataset.mode = mode;
      },
    };
    const b = reduced ? startStill(view, body) : startBrain(view, body);
    brain.current = b;
    if (reduced) {
      setPose("idle");
      setThinking(false);
    }
    // Reduced motion: nobody listens for buddyBin(), so rows just go.
    const stopBin = reduced
      ? null
      : startBin(
          {
            box: () => box.current,
            bin: () => bin.current,
            squash: () => binSquash.current,
            lid: () => binLid.current,
            layer: () => ghosts.current,
            side: () => facingRef.current,
            show: (on) =>
              flushSync(() => {
                setFacing(facingRef.current);
                setBinOut(on);
              }),
          },
          b,
        );
    return () => {
      stopBin?.();
      b.stop();
      brain.current = null;
    };
  }, [reduced, body, size]);

  /* ----- clicking and carrying ----- */

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (reduced || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x: e.clientX, y: e.clientY, moved: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return;
    if (!p.moved) {
      p.moved = true;
      setDragging(true);
      brain.current?.grab();
    }
    brain.current?.hold(e.clientX, e.clientY);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    press.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!p) return;
    if (p.moved) {
      setDragging(false);
      brain.current?.letGo();
    } else brain.current?.pet();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (reduced || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    brain.current?.pet();
  };

  const name = creatureName(seed);
  const groundLayer = (
    <div ref={ground} className="buddy-ground">
      <div
        ref={box}
        className="buddy"
        style={{ width: size, height: size, pointerEvents: "auto" }}
        data-dragging={dragging}
        role="button"
        tabIndex={0}
        aria-label={`${name}, your buddy. Press to make ${name} hop.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <span ref={shadow} className="buddy-shadow" style={{ bottom: body.foot - 3 }} aria-hidden />
        <Creature seed={seed} size={size} pose={pose} flip={facing < 0} still={reduced} />
        {thinking && (
          <span aria-hidden className="buddy-think" style={{ top: body.head - 26, ...(facing > 0 ? { left: size * 0.62 } : { right: size * 0.62 }) }} data-side={facing > 0 ? "right" : "left"}>
            <i />
            <i />
            <i />
          </span>
        )}
        {binOut && (
          <span ref={bin} aria-hidden className="buddy-bin" style={{ bottom: body.foot, left: facing > 0 ? body.right - 5 : body.left - BIN_W + 5 }}>
            <span ref={binSquash} className="buddy-bin-squash">
              <span className="buddy-bin-flip" style={facing < 0 ? { transform: "scaleX(-1)" } : undefined}>
                <Sprite grid={BIN_BODY} palette={BIN_COLOURS} scale={BIN_SCALE} />
                <span ref={binLid} className="buddy-bin-lid" style={{ top: -LID_UP }}>
                  <Sprite grid={BIN_LID} palette={BIN_COLOURS} scale={BIN_SCALE} />
                </span>
              </span>
            </span>
          </span>
        )}
      </div>
      {fx.map((f) => (
        <span key={f.id} aria-hidden className={`buddy-fx buddy-${f.kind}`} style={{ left: f.x, top: f.y, ...f.style }}>
          {f.kind === "heart" && <Sprite grid={HEART} palette={HEART_COLOURS} scale={3} />}
          {f.kind === "z" && <Sprite grid={ZED} palette={ZED_COLOURS} scale={3} />}
        </span>
      ))}
    </div>
  );
  return (
    <>
      {createPortal(groundLayer, document.body)}
      {/* Deleted rows on their way to the bin: over the page and its drawers, under dialogs. */}
      {createPortal(<div ref={ghosts} className="buddy-ghosts" aria-hidden />, document.body)}
    </>
  );
}

/* In development, window.__buddyBinDemo() throws up to three list rows (or made-up ones) in the bin. */
if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as { __buddyBinDemo?: (selector?: string) => boolean }).__buddyBinDemo = (selector = "li, tr") => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>(selector))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
      })
      .slice(0, 3);
    const items = rows.length
      ? rows.map((el) => ({ node: el.cloneNode(true) as HTMLElement, rect: el.getBoundingClientRect() }))
      : [0, 1, 2].map((i) => {
          const node = document.createElement("div");
          node.textContent = `Object ${i + 1}.stl`;
          node.style.cssText = "display:flex;align-items:center;padding:0 12px;font:600 14px system-ui;color:#1d1a33;background:#fff";
          return { node, rect: new DOMRect(window.innerWidth / 2 - 130, 140 + i * 48, 260, 40) };
        });
    return buddyBin(items);
  };
}
