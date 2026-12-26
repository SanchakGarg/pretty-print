import type { Brain } from "./brain";
import { BIN, type BinItem } from "./senses";

/*
 * The buddy's bin. When things are deleted (buddyBin(items) from anywhere),
 * it takes a little red pixel bin out of its pocket, opens the lid, and the
 * deleted rows pop out of the list and fly in, one after another. More
 * deletes while the bin is out, or while rows are still flying, go into the
 * same bin: it is taken out once per burst, and put away ~600 ms after the
 * last one lands. Nothing here can be pressed: the bin and the flying rows
 * let every click through.
 */

/* ---------- the drawing: dark outline, red body with ribs, a lighter shine, a separate lid ---------- */

export const BIN_SCALE = 3;
export const BIN_LID = [
  "...oooo...", //
  "...o..o...",
  "oooooooooo",
  "oHHHHRRRRo",
  "oooooooooo",
];
export const BIN_BODY = [
  "oooooooooo", //
  "okkkkkkkko",
  "oHRRDRRDRo",
  "oHRRDRRDRo",
  ".oHRDRRDo.",
  ".oHRDRRDo.",
  ".oHRDRRDo.",
  ".oRRDRRDo.",
  ".oRRRRRRo.",
  ".oooooooo.",
];
export const BIN_COLOURS = { o: "#1d1a33", R: "#e5383b", H: "#ff8a80", D: "#b3202a", k: "#3a1016" };
export const BIN_W = BIN_BODY[0]!.length * BIN_SCALE;
export const BIN_H = BIN_BODY.length * BIN_SCALE;
/** The lid sits this far up, so its plate covers the rim and the dark mouth when shut. */
export const LID_UP = (BIN_LID.length - 2) * BIN_SCALE;

/* ---------- timing ---------- */

const POP_OUT = 200;
const PUT_AWAY = 240;
const LID_OPEN_AFTER = 110;
const AWAY_AFTER = 600;
const STAGGER = 90;
/** A row popping out of its list, before it flies. */
const LIFT = 150;
const FLY_MIN = 650;
const FLY_MAX = 1300;

export type BinParts = {
  box: () => HTMLElement | null;
  /** The bin, positioned beside the buddy (where its lid is open or shut, and what pops out and shrinks away). */
  bin: () => HTMLElement | null;
  /** Inside the bin: what squashes on each catch. */
  squash: () => HTMLElement | null;
  lid: () => HTMLElement | null;
  /** A fixed layer over the page for the flying rows. */
  layer: () => HTMLElement | null;
  /** Which way the buddy faces: the bin is on that side. */
  side: () => 1 | -1;
  /** Put the bin in the buddy's box, or take it out. Must render at once (flushSync). */
  show: (on: boolean) => void;
};

/** Listen for buddyBin(). Returns a function that stops, and tidies up every row still flying. */
export function startBin(parts: BinParts, brain: Brain): () => void {
  let phase: "gone" | "out" | "away" = "gone";
  let flying = 0;
  let awayTimer = 0;
  let away: Animation | null = null;
  const timers = new Set<number>();
  const ghosts = new Set<HTMLElement>();

  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
    return id;
  };
  const open = (on: boolean) => {
    const el = parts.bin();
    if (el) el.dataset.open = String(on);
  };

  /** Out of its pocket: a quick pop from its hands, then the lid opens. */
  const takeOut = () => {
    parts.show(true);
    phase = "out";
    const el = parts.bin();
    if (!el) return;
    const from = `translate(${-parts.side() * 14}px, -4px) scale(0.2)`;
    el.animate(
      [
        { transform: from, opacity: 0 },
        { transform: "scale(1.14, 0.9)", opacity: 1, offset: 0.62 },
        { transform: "scale(0.96, 1.05)", offset: 0.82 },
        { transform: "none", opacity: 1 },
      ],
      { duration: POP_OUT, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" },
    );
    later(() => open(true), LID_OPEN_AFTER);
  };

  /** Shut, and back into its pocket. */
  const putAway = () => {
    const el = parts.bin();
    if (!el || phase !== "out") return;
    phase = "away";
    open(false);
    const to = `translate(${-parts.side() * 14}px, -4px) scale(0.2)`;
    const a = el.animate(
      [
        { transform: "none", opacity: 1 },
        { transform: "scale(1.08, 0.92)", opacity: 1, offset: 0.3 },
        { transform: to, opacity: 0 },
      ],
      { duration: PUT_AWAY, delay: 90, easing: "cubic-bezier(0.5, 0, 0.8, 0.4)", fill: "both" },
    );
    away = a;
    a.onfinish = () => {
      if (away !== a) return;
      away = null;
      if (phase === "away") {
        phase = "gone";
        parts.show(false);
      } else a.cancel();
    };
  };

  /** Deletes while it is shrinking away: it comes straight back out, no fresh take-out. */
  const comeBack = () => {
    phase = "out";
    if (away && away.playState !== "finished") away.reverse();
    else away?.cancel();
    later(() => open(true), 60);
  };

  /** A catch: the lid bounces, the bin squashes. */
  const gulp = () => {
    parts.lid()?.animate(
      [{ transform: "rotate(-58deg)" }, { transform: "rotate(-14deg)", offset: 0.35 }, { transform: "rotate(-66deg)", offset: 0.7 }, { transform: "rotate(-58deg)" }],
      { duration: 280, easing: "ease-out" },
    );
    parts.squash()?.animate(
      [{ transform: "none" }, { transform: "scale(1.14, 0.84)", offset: 0.3 }, { transform: "scale(0.95, 1.06)", offset: 0.65 }, { transform: "none" }],
      { duration: 260, easing: "ease-out" },
    );
  };

  /** Where things go in, on screen: the middle of the bin's mouth. */
  const mouth = (): { x: number; y: number } | null => {
    const box = parts.box();
    const el = parts.bin();
    if (!box || !el) return null;
    const r = box.getBoundingClientRect();
    // The bin's own layout box, not its (popping, squashing) transform.
    return { x: r.left + el.offsetLeft + BIN_W / 2, y: r.top + el.offsetTop + BIN_SCALE * 1.5 };
  };

  const landed = () => {
    flying -= 1;
    gulp();
    if (flying > 0) return;
    brain.glad();
    brain.holdBin(performance.now() + AWAY_AFTER + PUT_AWAY + 300, mouth()?.x ?? 0);
    window.clearTimeout(awayTimer);
    timers.delete(awayTimer);
    awayTimer = later(putAway, AWAY_AFTER);
  };

  const done = (ghost: HTMLElement) => {
    ghost.remove();
    ghosts.delete(ghost);
  };

  /** One row: out of the list, an arc to the bin, and in. */
  const fly = (item: BinItem, i: number) => {
    const layer = parts.layer();
    const { rect } = item;
    if (!layer) return;
    const ghost = document.createElement("div");
    ghost.className = "buddy-ghost";
    Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    Object.assign(item.node.style, { width: "100%", height: "100%", margin: "0", boxSizing: "border-box" });
    item.node.inert = true;
    ghost.append(item.node);
    layer.append(ghost);
    ghosts.add(ghost);
    flying += 1;

    const lifted = "translate(0px, -10px) rotate(0deg) scale(1.06)";
    const lift = ghost.animate([{ transform: "none" }, { transform: lifted }], {
      duration: LIFT,
      delay: i * STAGGER,
      easing: "cubic-bezier(0.3, 1.6, 0.5, 1)",
      fill: "both",
    });
    lift.onfinish = () => {
      if (!ghost.isConnected) return;
      const to = mouth();
      if (!to) {
        ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" }).onfinish = () => {
          done(ghost);
          landed();
        };
        return;
      }
      // From the row's middle, lifted, to just above the mouth, then down in.
      const dx = to.x - (rect.left + rect.width / 2);
      const dy = to.y - (rect.top + rect.height / 2);
      const dist = Math.hypot(dx, dy);
      const time = Math.min(FLY_MAX, FLY_MIN + dist * 0.4) - LIFT;
      const end = Math.max(0.08, Math.min(0.7, (BIN_W * 0.9) / Math.max(1, rect.width)));
      const turn = (dx >= 0 ? 1 : -1) * (8 + Math.min(10, dist / 80));
      const y0 = -10;
      const y2 = dy - 18;
      const apex = Math.min(y0, y2) - (36 + Math.min(90, dist * 0.12));
      // A curve whose middle passes through the apex.
      const cx = dx / 2;
      const cy = 2 * apex - (y0 + y2) / 2;
      const frames: Keyframe[] = [];
      const N = 8;
      for (let k = 0; k <= N; k += 1) {
        const u = k / N;
        const t = 0.5 - Math.cos(Math.PI * u) / 2;
        const x = 2 * (1 - t) * t * cx + t * t * dx;
        const y = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy + t * t * y2;
        const sc = 1.06 + (end - 1.06) * t;
        frames.push({ offset: 0.8 * u, transform: `translate(${x}px, ${y}px) rotate(${turn * t}deg) scale(${sc})`, opacity: 1 });
      }
      frames.push({ offset: 0.9, transform: `translate(${dx}px, ${dy - 4}px) rotate(${turn}deg) scale(${end * 0.85})`, opacity: 1 });
      frames.push({ offset: 1, transform: `translate(${dx}px, ${dy + 10}px) rotate(${turn * 1.2}deg) scale(${end * 0.4})`, opacity: 0 });
      const arc = ghost.animate(frames, { duration: time, easing: "linear", fill: "forwards" });
      lift.cancel();
      arc.onfinish = () => {
        done(ghost);
        landed();
      };
    };
  };

  const onBin = (e: Event) => {
    const items = (e as CustomEvent<BinItem[]>).detail ?? [];
    if (!items.length) return;
    const now = performance.now();
    const rows = items.reduce((sum, it) => sum + it.rect.left + it.rect.width / 2, 0) / items.length;
    // Until the last of these lands, at the latest; the landing pushes it on to after the put-away.
    if (!brain.holdBin(now + (items.length - 1) * STAGGER + FLY_MAX + 200, rows)) return;
    e.preventDefault();
    window.clearTimeout(awayTimer);
    timers.delete(awayTimer);
    // One take-out per burst: if it is out (or on its way back in), these go in the same bin.
    if (phase === "gone") takeOut();
    else if (phase === "away") comeBack();
    items.forEach((item, i) => fly(item, i));
  };

  window.addEventListener(BIN, onBin);
  return () => {
    window.removeEventListener(BIN, onBin);
    timers.forEach((id) => window.clearTimeout(id));
    timers.clear();
    ghosts.forEach((g) => {
      g.getAnimations().forEach((a) => a.cancel());
      g.remove();
    });
    ghosts.clear();
    away = null;
    flying = 0;
    if (phase !== "gone") parts.show(false);
    phase = "gone";
  };
}
