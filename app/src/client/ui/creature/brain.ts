import type { Pose } from "./genome";
import { below, cardOf, centre, firstMove, floorOf, ledgeOf, measure, movesFrom, reach, same, topAt, track, xMax, xMin, type Body, type Ground, type Ledge, type Move } from "./ledges";
import { listen, type Mood, type Senses } from "./senses";

/*
 * What the buddy does, frame by frame. It lives on ledges (the floor and the
 * tops of cards), strolls along them, hops off the ends, jumps across gaps,
 * climbs up the sides of taller cards, and rides along when the page
 * scrolls. It goes where the person is busy: the card of the field they
 * type in, the drop zone when files are dragged in, the upload that is
 * running. It never blocks a control: anything clickable under it gets the
 * click, and it walks off.
 *
 * One rAF loop, paused while the tab is hidden. Ledges are measured a few
 * times a second; between those it reads one box per frame, the ledge it is
 * on or heading for.
 */

/** px per second along a ledge. */
const SPEED = 40;
/** px per second up a wall. */
const CLIMB = 46;
/** px per second². */
const GRAVITY = 1900;
const SLEEP_AFTER = 30_000;
const MOOD_FOR = 2000;
/** How often it checks whether it is standing on a control. */
const LOOK_EVERY = 350;
/** How often it looks again for ledges (and sooner while the page scrolls). */
const MEASURE_EVERY = 400;
/** Things it must never cover: it lets clicks through and walks off. */
export const CONTROLS =
  "button, a[href], input, select, textarea, label, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=switch], [role=combobox], [role=slider], [contenteditable=''], [contenteditable='true'], [tabindex]:not([tabindex='-1'])";

type Mode = "idle" | "walk" | "sleep" | "air" | "climb" | "mantle" | "drag" | "watch" | "busy";
const POSE: Record<Mode, Pose> = { idle: "idle", walk: "walk", sleep: "sleep", air: "hop", climb: "walk", mantle: "hop", drag: "hop", watch: "idle", busy: "walk" };
const ON_FOOT = new Set<Mode>(["idle", "walk", "sleep", "watch", "busy"]);

type Step = { kind: "walk"; x: number } | { kind: "pause"; ms: number } | { kind: "move"; move: Move };

/** Something it is doing for the person, most important first. */
type Duty = { kind: "drop" | "field" | "busy" | "visit"; el: Element | null; cx: number | null };
/** Where it is heading: a ledge (null: the floor), near a point on screen. */
type Goal = { el: Element | null; cx: number | null; tries: number; done: boolean };

export type Fx = "z" | "heart" | "confetti";

/** How the brain shows itself. Coordinates are playground px: the box's left, and the feet. */
export type View = {
  ground: () => HTMLElement | null;
  box: () => HTMLElement | null;
  pose: (pose: Pose) => void;
  face: (facing: 1 | -1) => void;
  think: (on: boolean) => void;
  fx: (kind: Fx, x: number, y: number) => void;
  /** `shadow`: how far below the feet the ground is, or -1 to hide it. */
  place: (x: number, y: number, shadow: number) => void;
  shy: (on: boolean) => void;
  /** What it is doing, for devtools and tests. */
  mode: (mode: string) => void;
};

export type Brain = {
  stop: () => void;
  /** Pressed or clicked: a hop and a heart. */
  pet: () => void;
  grab: () => void;
  hold: (clientX: number, clientY: number) => void;
  letGo: () => void;
  /**
   * The bin chore: stop where it is until `until` (performance.now() ms),
   * facing `towardClientX`, standing quietly. Calling again only pushes the
   * end later. Planned steps are kept and carried on with afterwards.
   * False when it cannot (being carried, or sitting still for reduced motion).
   */
  holdBin: (until: number, towardClientX: number) => boolean;
  /** A small happy hop with a heart: the last thing went in the bin. */
  glad: () => void;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function readGround(view: View, g: Ground) {
  const el = view.ground();
  if (!el) return;
  const r = el.getBoundingClientRect();
  g.left = r.left;
  g.top = r.top;
  g.width = r.width;
  g.height = r.height;
}

/** The first control under a 3 × 3 grid over its box, if any. */
function blocker(view: View, g: Ground, b: Body, x: number, y: number): Element | null {
  const left = g.left + x;
  const top = g.top + y - b.size + b.foot;
  for (const fy of [0.25, 0.55, 0.85]) {
    for (const fx of [0.25, 0.5, 0.75]) {
      const px = left + b.size * fx;
      const py = top + b.size * fy;
      if (px < 0 || py < 0 || px > window.innerWidth || py > window.innerHeight) continue;
      const control = topAt(px, py, view.box())?.closest(CONTROLS);
      if (control && !view.box()?.contains(control)) return control;
    }
  }
  return null;
}

function visible(selector: string): Element | null {
  for (const el of document.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight) return el;
  }
  return null;
}

const middleX = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.left + r.width / 2;
};

/* ---------- reduced motion: it sits still, and still never blocks ---------- */

export function startStill(view: View, b: Body): Brain {
  const g: Ground = { left: 0, top: 0, width: 0, height: 0 };
  let x = 0;
  let shy = false;
  const put = () => {
    readGround(view, g);
    x = g.width - b.right - 8;
    view.place(x, g.height, 0);
  };
  const look = () => {
    const now = Boolean(blocker(view, g, b, x, g.height));
    if (now !== shy) view.shy((shy = now));
  };
  put();
  view.mode("still");
  const timer = window.setInterval(look, LOOK_EVERY * 2);
  const ground = view.ground();
  const watch = new ResizeObserver(put);
  if (ground) watch.observe(ground);
  const nothing = () => {};
  return {
    stop: () => {
      window.clearInterval(timer);
      watch.disconnect();
    },
    pet: nothing,
    grab: nothing,
    hold: nothing,
    letGo: nothing,
    holdBin: () => false,
    glad: nothing,
  };
}

/* ---------- the walking, climbing, noticing buddy ---------- */

export function startBrain(view: View, b: Body): Brain {
  const g: Ground = { left: 0, top: 0, width: 0, height: 0 };
  readGround(view, g);
  const floor = floorOf(g);
  const half = (b.right - b.left) / 2;
  const mid = (b.left + b.right) / 2;
  const start = performance.now();

  const s = {
    x: 0,
    /** Feet, in playground px from the top. */
    y: floor.y,
    vx: 0,
    vy: 0,
    /** What it stands on, or is jumping or climbing to. */
    ledge: floor,
    mode: "idle" as Mode,
    pose: "idle" as Pose,
    facing: 1 as 1 | -1,
    mood: null as Mood | null,
    moodUntil: 0,
    nextHop: 0,
    steps: [] as Step[],
    walkTo: 0,
    /** Walking speed: quicker when it is needed somewhere. */
    pace: 1,
    goal: null as Goal | null,
    duty: null as Duty | null,
    /** After a little hop, go back to this. */
    then: null as Mode | null,
    climb: null as null | { wall: number; face: 1 | -1; leap?: number },
    mantle: null as null | { x0: number; t0: number; face: 1 | -1 },
    bounced: false,
    /** Falling off a ledge that went: it does not move with the page on the way down. */
    falling: false,
    /** Whether the stroll it is on ends at the end of a ledge, where it decides what next. */
    endChoice: false,
    /** Busy: pacing around this x. */
    paceAround: 0,
    next: start + 1500,
    nextZ: 0,
    nextLook: 0,
    nextMeasure: 0,
    stuckUntil: 0,
    lastActive: start,
    shy: false,
    ledges: [floor] as Ledge[],
    pointer: null as null | { x: number; y: number },
    click: null as null | { x: number; y: number; t: number },
    lookAt: null as null | { x: number; until: number },
    field: null as Element | null,
    /** Where to sit while they type in it: the field's card, or a ledge near it. */
    perch: null as Element | null,
    typingUntil: 0,
    thinking: false,
    files: null as null | { x: number; y: number; until: number },
    dropped: 0,
    visit: null as null | { el: Element; until: number },
    lastTick: 0,
    /** Holding the bin out until then: it stands still, facing binX (client px). */
    binUntil: 0,
    binX: 0,
  };
  // Start somewhere along the right of the floor, out of the way of most content.
  s.x = xMin(floor, b) + (xMax(floor, b) - xMin(floor, b)) * (0.55 + Math.random() * 0.35);

  /* ----- small helpers ----- */

  const cx = () => centre(s.x, b);
  const onFoot = () => ON_FOOT.has(s.mode);
  const clampX = (l: Ledge, x: number) => {
    const lo = xMin(l, b);
    const hi = xMax(l, b);
    return hi < lo ? (lo + hi) / 2 : clamp(x, lo, hi);
  };
  const restFor = () => (Math.random() < 0.3 ? 7000 + Math.random() * 6000 : 2000 + Math.random() * 3500);

  const showPose = () => {
    const moody = s.mood && (s.mode === "idle" || s.mode === "air" || s.mode === "watch" || s.mode === "busy");
    const pose = moody ? s.mood! : POSE[s.mode];
    if (pose !== s.pose) view.pose((s.pose = pose));
  };
  const setMode = (mode: Mode) => {
    if (mode !== s.mode) view.mode(mode);
    s.mode = mode;
    showPose();
  };
  const face = (f: 1 | -1) => {
    if (f !== s.facing) view.face((s.facing = f));
  };
  const faceToward = (x: number) => {
    if (Math.abs(x - s.x) > 2) face(x > s.x ? 1 : -1);
  };
  const binning = (now = performance.now()) => now < s.binUntil;
  /** Turn to the rows going in the bin. */
  const faceBin = () => {
    const c = g.left + centre(s.x, b);
    if (Math.abs(s.binX - c) > 6) face(s.binX > c ? 1 : -1);
  };
  /** Holding the bin: stop walking (keeping where it was going) and stand still. */
  const standForBin = () => {
    if (s.mode === "walk") {
      s.steps.unshift({ kind: "walk", x: s.walkTo });
      setMode("idle");
    } else if (s.mode === "busy" || s.mode === "sleep") setMode("idle");
    s.next = Math.max(s.next, s.binUntil + 250);
    if (s.mode === "idle" || s.mode === "watch") faceBin();
  };

  /** Would its box cover a control, at box x on feet y? */
  const covers = (x: number, y: number) => Boolean(blocker(view, g, b, x, y));
  /** A spot on a ledge near `want` where it covers nothing clickable, if there is one. */
  const clearSpot = (l: Ledge, want: number): number | null => {
    const lo = xMin(l, b);
    const hi = xMax(l, b);
    const x0 = clampX(l, want);
    for (const d of [0, 36, -36, 72, -72, 120, -120, 180, -180, 260, -260, 360, -360, 480, -480]) {
      const x = x0 + d;
      if (x >= lo && x <= hi && !covers(x, l.y)) return x;
    }
    return null;
  };
  /** The clear spot nearest `want`, or `want` itself when nowhere on the ledge is clear. */
  const spotOn = (l: Ledge, want: number) => clearSpot(l, want) ?? clampX(l, want);

  /** Would a climb take it over something clickable on the way up? */
  const climbCovers = (m: Move) => {
    if (m.kind !== "climb") return false;
    const from = s.ledge.y;
    const span = from - m.to.y;
    for (let k = 0.2; k < 1; k += Math.min(0.8, b.size / Math.max(1, span))) if (covers(m.wall, from - span * k)) return true;
    return false;
  };
  /** Which of several ways is better: near, and not climbing over buttons. */
  const costOf = (m: Move) => Math.abs(m.from - s.x) + (climbCovers(m) ? 900 : 0) + (m.kind === "climb" && m.leap != null ? 250 : 0);

  /**
   * Where to sit while someone types in a field: on top of its card. A field
   * with no card gets the nearest ledge with a clear spot close to it, or
   * the floor underneath.
   */
  const perchFor = (field: Element): Element | null => {
    const card = cardOf(field.parentElement);
    if (card) return card;
    const r = field.getBoundingClientRect();
    const fx = r.left + r.width / 2 - g.left;
    const fy = r.top - g.top;
    let best: Element | null = null;
    let bestD = 360;
    for (const l of s.ledges) {
      if (!l.el) continue;
      const d = Math.hypot(Math.max(l.left - fx, 0, fx - l.right), l.y - fy);
      if (d >= bestD) continue;
      const x = clearSpot(l, fx - mid);
      if (x == null || Math.abs(centre(x, b) - fx) > 420) continue;
      best = l.el;
      bestD = d;
    }
    return best;
  };

  /* ----- measuring ----- */

  const remeasure = (now: number) => {
    readGround(view, g);
    floorOf(g, floor);
    s.ledges = measure(g, b, floor, view.box());
    s.nextMeasure = now + MEASURE_EVERY;
    checkDuties(now);
  };

  /* ----- moving ----- */

  const rest = (now: number) => {
    s.pace = 1;
    s.next = now + restFor();
    setMode("idle");
  };

  const walk = (x: number) => {
    s.walkTo = x;
    faceToward(x);
    setMode("walk");
  };

  /** A believable arc to a spot on a ledge: up and over, or a little hop off an end. */
  const jumpTo = (to: Ledge, land: number) => {
    const x0 = s.x;
    const y0 = s.y;
    const x1 = land;
    const y1 = to.y;
    const dist = Math.abs(x1 - x0);
    const apex = Math.min(y0, y1) - (y1 > y0 + 30 ? 16 : 22 + dist * 0.12);
    const up = Math.sqrt((2 * Math.max(0, y0 - apex)) / GRAVITY);
    const down = Math.sqrt((2 * Math.max(0, y1 - apex)) / GRAVITY);
    s.vx = (x1 - x0) / Math.max(0.12, up + down);
    s.vy = -GRAVITY * up;
    s.ledge = to;
    s.bounced = false;
    s.falling = false;
    s.then = null;
    if (dist > 4) face(x1 > x0 ? 1 : -1);
    setMode("air");
  };

  /** A little hop on the spot, then back to what it was doing. */
  const hop = (speed: number) => {
    if (!onFoot()) return;
    s.then = s.mode === "sleep" ? "idle" : s.mode;
    s.vx = 0;
    s.vy = -speed;
    s.bounced = true;
    setMode("air");
  };

  /** Its ledge went away: drop to whatever is underneath. */
  const fall = (now: number, lift = 120) => {
    s.climb = null;
    s.mantle = null;
    s.then = null;
    s.steps = [];
    // Never from above the top of the screen.
    s.y = Math.max(s.y, b.tall);
    s.ledge = below(s.ledges, cx(), s.y + 1, floor, s.ledge);
    s.vx = 0;
    s.vy = -lift;
    s.bounced = false;
    s.falling = true;
    if (s.duty) s.goal = goalFor(s.duty);
    setMode("air");
    s.next = now;
  };

  const land = (now: number) => {
    const l = s.ledge;
    s.falling = false;
    s.y = l.y;
    s.vx = 0;
    s.vy = 0;
    const c = cx();
    if (c < l.left || c > l.right) s.x = clampX(l, s.x);
    const then = s.then;
    s.then = null;
    if (then) {
      setMode(then);
      return;
    }
    setMode("idle");
    s.next = now + (s.pace > 1 ? 120 : 450);
  };

  const expand = (m: Move): Step[] => [
    { kind: "walk", x: m.from },
    { kind: "pause", ms: s.pace > 1 ? 90 : 260 + Math.random() * 260 },
    { kind: "move", move: m },
  ];

  const advance = (now: number): void => {
    const step = s.steps.shift();
    if (!step) return arrived(now);
    if (step.kind === "walk") {
      const x = clampX(s.ledge, step.x);
      if (Math.abs(x - s.x) < 2) return advance(now);
      return walk(x);
    }
    if (step.kind === "pause") {
      setMode("idle");
      s.next = now + step.ms;
      return;
    }
    // A move planned a moment ago: check where its ledge is now.
    const m = step.move;
    const moved = track(m.to, g);
    if (!moved || (m.to.el && m.to.y < b.tall + 2)) {
      s.steps = [];
      return arrived(now);
    }
    if (m.kind === "jump") return jumpTo(m.to, m.land + moved.dx);
    s.climb = { wall: m.wall, face: m.face, leap: m.leap == null ? undefined : m.leap + moved.dx };
    if (m.leap == null) s.climb.wall += moved.dx;
    s.ledge = m.to;
    face(m.face);
    setMode("climb");
  };

  /* ----- going places ----- */

  const goalFor = (d: Duty): Goal => ({ el: d.el, cx: d.cx, tries: 0, done: false });

  const plan = (now: number): void => {
    const goal = s.goal;
    if (!goal) return rest(now);
    goal.tries += 1;
    if (goal.tries > 12) {
      s.goal = null;
      return rest(now);
    }
    let target: Ledge | null = goal.el ? (s.ledges.find((l) => l.el === goal.el) ?? ledgeOf(goal.el, g, b, view.box())) : floor;
    if (!target) {
      // Its top is off screen: wait on the floor underneath, looking up at it.
      const el = goal.el;
      target = floor;
      goal.el = null;
      if (goal.cx == null && el) goal.cx = middleX(el);
    }
    const want = goal.cx == null ? null : goal.cx - g.left - mid;
    if (same(target, s.ledge)) {
      goal.done = true;
      s.steps = [{ kind: "walk", x: spotOn(s.ledge, want ?? s.x) }];
      return advance(now);
    }
    const all = s.ledges.some((l) => same(l, target)) ? s.ledges : [...s.ledges, target];
    const move = firstMove(s.ledge, target, s.x, all, b, g, floor, costOf);
    if (move) {
      s.steps = expand(move);
      return advance(now);
    }
    // No way up there from here: get as close as it can.
    const tx = want != null ? want + mid : (target.left + target.right) / 2;
    let best = { d: Infinity, first: null as Move | null, ledge: s.ledge };
    for (const t of reach(s.ledge, all, b, g, floor)) {
      const l = t.ledge;
      const d = Math.hypot(Math.max(l.left - tx, 0, tx - l.right), l.y - target.y);
      if (d < best.d) best = { d, first: t.first, ledge: l };
    }
    goal.el = best.ledge.el;
    goal.cx = tx + g.left;
    const toward = best.first && (firstMove(s.ledge, best.ledge, s.x, all, b, g, floor, costOf) ?? best.first);
    if (toward) s.steps = expand(toward);
    else {
      goal.done = true;
      s.steps = [{ kind: "walk", x: spotOn(s.ledge, tx - mid) }];
    }
    advance(now);
  };

  const startDuty = (now: number) => {
    const d = s.duty!;
    if (d.kind === "field") setMode("watch");
    else if (d.kind === "busy") {
      s.paceAround = s.x;
      s.walkTo = clampX(s.ledge, s.x + 26);
      setMode("busy");
    } else if (d.kind === "drop") {
      s.mood = "cheer";
      s.moodUntil = Infinity;
      setMode("idle");
    } else {
      // Sit there a little while, from when it gets there.
      if (s.visit) s.visit.until = now + 6000;
      setMode("idle");
      s.next = now + 6000;
    }
  };

  const arrived = (now: number): void => {
    const goal = s.goal;
    if (goal && !goal.done) return plan(now);
    s.goal = null;
    if (s.duty) return startDuty(now);
    if (s.endChoice) {
      s.endChoice = false;
      if (atEnd(now)) return;
    }
    rest(now);
  };

  /** At the end of a ledge: turn back, hop down, jump across or up, or climb. */
  const atEnd = (now: number) => {
    const here = s.ledge;
    const moves = movesFrom(here, s.ledges, b, g, floor).filter((m) => Math.abs(m.from - s.x) < 56);
    if (!moves.length || Math.random() < 0.3) {
      const lo = xMin(here, b);
      const hi = xMax(here, b);
      const back = s.x - lo < hi - s.x ? 1 : -1;
      s.steps = [{ kind: "pause", ms: 900 + Math.random() * 900 }, { kind: "walk", x: spotOn(here, s.x + back * (80 + Math.random() * 160)) }];
      advance(now);
      return true;
    }
    s.steps = expand(moves[Math.floor(Math.random() * moves.length)]!);
    advance(now);
    return true;
  };

  /** Nothing to do: a stroll, a trip to another ledge, or a look at where you clicked. */
  const wander = (now: number) => {
    s.pace = 1;
    const click = s.click;
    if (click && now - click.t < 12_000 && Math.random() < 0.4) {
      s.click = null;
      const card = cardOf(topAt(click.x, click.y, view.box()));
      const there = (card && ledgeOf(card, g, b, view.box())) || below(s.ledges, click.x - g.left, click.y - g.top, floor);
      s.goal = { el: there.el, cx: click.x, tries: 0, done: false };
      return plan(now);
    }
    const here = s.ledge;
    const lo = xMin(here, b);
    const hi = xMax(here, b);
    const trails = reach(here, s.ledges, b, g, floor).filter((t) => t.first);
    if ((Math.random() < 0.5 || !trails.length) && hi - lo >= 60) {
      // A stroll along this ledge: sometimes right to the end, to decide there what next.
      const end = s.x - lo > hi - s.x ? lo : hi;
      const toEnd = Math.random() < (here.el ? 0.45 : 0.15) && !covers(end, here.y);
      let want = lo + Math.random() * (hi - lo);
      if (Math.abs(want - s.x) < 60) want = s.x > (lo + hi) / 2 ? s.x - 80 - Math.random() * 120 : s.x + 80 + Math.random() * 120;
      const x = toEnd ? end : clearSpot(here, want);
      if (x != null) {
        s.endChoice = toEnd;
        s.steps = [{ kind: "walk", x }];
        return advance(now);
      }
    }
    if (!trails.length) return rest(now);
    // Off to another ledge: near ones more often, the floor less.
    const weights = trails.map((t) => {
      const l = t.ledge;
      const d = Math.hypot(Math.max(l.left - cx(), 0, cx() - l.right), l.y - s.y);
      return (l.el ? 1 : 0.45) / (1 + d / 260) / t.steps;
    });
    // Somewhere it can sit without covering anything clickable.
    for (let tries = 0; tries < 3; tries += 1) {
      let r = Math.random() * weights.reduce((a, w) => a + w, 0);
      const i = Math.max(0, weights.findIndex((w) => (r -= w) <= 0));
      const l = trails[i]!.ledge;
      const want = xMin(l, b) + Math.random() * Math.max(0, xMax(l, b) - xMin(l, b));
      let x = clearSpot(l, want);
      // Nowhere to sit up there: now and then it goes for a look anyway (and hops back down).
      if (x == null && Math.random() < 0.1) x = want;
      if (x == null) {
        weights[i] = 0;
        if (!weights.some((w) => w > 0)) break;
        continue;
      }
      s.goal = { el: l.el, cx: g.left + centre(x, b), tries: 0, done: false };
      return plan(now);
    }
    rest(now);
  };

  /* ----- what it is doing for the person ----- */

  const setDuty = (want: Duty | null, now: number) => {
    const cur = s.duty;
    if (!want && !cur) return;
    if (want && cur && want.kind === cur.kind && want.el === cur.el) {
      cur.cx = want.cx;
      return;
    }
    s.duty = want;
    if (cur?.kind === "drop" && want?.kind !== "drop") {
      // The files went: dropped, or taken away again.
      if (now - s.dropped < 1500) feel("cheer", now);
      else feel("sad", now);
    }
    if (!want) {
      s.goal = null;
      s.steps = [];
      if (s.mode === "watch" || s.mode === "busy" || s.mode === "walk") {
        setMode("idle");
        s.next = now + 1500;
      }
      return;
    }
    s.goal = goalFor(want);
    // Files are only held over the page for a moment: it runs for those.
    s.pace = want.kind === "drop" ? 5 : want.kind === "field" ? 1.8 : 1.4;
    s.steps = [];
    s.endChoice = false;
    if (s.mood === "cheer" && s.moodUntil === Infinity) s.mood = null;
    // Holding the bin: it sets off once that is done.
    if (onFoot() && !binning(now)) plan(now);
  };

  const checkDuties = (now: number) => {
    if (s.files && now > s.files.until) s.files = null;
    let want: Duty | null = null;
    const busy = visible('[data-buddy="busy"]');
    if (s.files) {
      const drop = visible('[data-buddy="drop"]');
      const card = drop ?? cardOf(topAt(s.files.x, s.files.y, view.box()));
      want = { kind: "drop", el: card, cx: drop ? null : s.files.x };
    } else if (s.field?.isConnected && document.activeElement === s.field) {
      want = { kind: "field", el: s.perch, cx: middleX(s.field) };
    } else if (busy) {
      want = { kind: "busy", el: busy, cx: null };
    } else if (s.visit && now < s.visit.until && s.visit.el.isConnected) {
      want = { kind: "visit", el: s.visit.el, cx: null };
    } else s.visit = null;
    setDuty(want, now);
  };

  /** Cheer (with confetti) or sulk for a moment. */
  const feel = (kind: Mood, now: number) => {
    if (s.mode === "drag") return;
    s.mood = kind;
    s.moodUntil = now + MOOD_FOR;
    s.nextHop = now;
    if (kind === "cheer") view.fx("confetti", s.x, s.y);
    if (s.mode === "walk") {
      // Stop to react, then carry on.
      s.steps.unshift({ kind: "walk", x: s.walkTo });
      setMode("idle");
      s.next = s.moodUntil + 300;
    } else if (s.mode === "sleep") setMode("idle");
    showPose();
  };

  /** Turn toward what it is looking at, or the pointer if it is close. */
  const lookAbout = () => {
    if (binning()) return faceBin();
    const c = g.left + cx();
    let tx: number | null = null;
    if (s.lookAt) tx = s.lookAt.x;
    else if (s.mode === "watch" && s.field) tx = middleX(s.field);
    else if (s.pointer && Math.hypot(s.pointer.x - c, s.pointer.y - (g.top + s.y - b.tall / 2)) < 220) tx = s.pointer.x;
    if (tx != null && Math.abs(tx - c) > 14) face(tx > c ? 1 : -1);
  };

  /** Never block the page: if a control is under it, let clicks through and walk off. */
  const lookAround = (now: number) => {
    if (s.mode === "drag") return;
    const control = blocker(view, g, b, s.x, s.y);
    const shy = Boolean(control);
    if (shy !== s.shy) view.shy((s.shy = shy));
    // Holding the bin: clicks already go through it (and the bin); it moves on after.
    if (!control || now < s.stuckUntil || binning(now)) return;
    if (s.mode === "air" || s.mode === "climb" || s.mode === "mantle") return;
    // Already on its way somewhere (a pause before a jump counts): let it go.
    if (s.steps.length) return;
    if (s.mode === "walk" && (s.goal || !covers(s.walkTo, s.ledge.y))) return;
    const here = s.ledge;
    const lo = xMin(here, b);
    const hi = xMax(here, b);
    const c = control.getBoundingClientRect();
    const sides = [c.left - g.left - b.size - 6, c.right - g.left + 6].filter((x) => x >= lo && x <= hi);
    sides.sort((p, q) => Math.abs(p - s.x) - Math.abs(q - s.x));
    for (const want of sides) {
      const x = clearSpot(here, want);
      if (x != null) {
        s.steps = [{ kind: "walk", x }];
        s.endChoice = false;
        if (s.goal) s.goal.done = true;
        return advance(now);
      }
    }
    // Nowhere clear on this ledge: hop down off the nearest end.
    const down = movesFrom(here, s.ledges, b, g, floor)
      .filter((m) => m.kind === "jump" && m.to.y > here.y)
      .sort((p, q) => Math.abs(p.from - s.x) - Math.abs(q.from - s.x))[0];
    if (down) {
      s.steps = expand(down);
      return advance(now);
    }
    // No way down either (a floor covered in link cards): off to the nearest
    // ledge it can reach that has room to stand without covering anything.
    let best: { l: Ledge; x: number; d: number } | null = null;
    for (const t of reach(here, s.ledges, b, g, floor)) {
      if (!t.first || same(t.ledge, here)) continue;
      const x = clearSpot(t.ledge, clampX(t.ledge, s.x));
      if (x == null) continue;
      const d = Math.abs(x - s.x) + Math.abs(t.ledge.y - s.y) + t.steps * 80;
      if (!best || d < best.d) best = { l: t.ledge, x, d };
    }
    s.stuckUntil = now + 4000;
    if (best) {
      s.goal = { el: best.l.el, cx: g.left + centre(best.x, b), tries: 0, done: false };
      s.pace = 1.4;
      plan(now);
    }
  };

  /* ----- the loop ----- */

  /** Keep its feet on its ledge as the page scrolls; fall if the ledge goes. */
  const ride = (now: number) => {
    if (s.mode === "drag") return;
    const l = s.ledge;
    const moved = track(l, g);
    if (!moved) {
      if (s.mode === "air") s.ledge = below(s.ledges, cx(), s.y, floor, l);
      else fall(now);
      return;
    }
    if (!s.falling) {
      s.x += moved.dx;
      s.y += moved.dy;
    }
    if (s.mantle) s.mantle.x0 += moved.dx;
    if (!onFoot()) return;
    s.y = l.y;
    if (!l.el) return;
    if (l.y >= g.height - 2) {
      // Its card sank to the floor: step off onto the floor.
      s.ledge = floor;
      s.y = floor.y;
      return;
    }
    const c = cx();
    // Its card is going off the top (its head would be next), or slid out from under it.
    if (l.y < b.tall + 2 || c < l.left - 8 || c > l.right + 8) fall(now);
  };

  const think = (now: number, dt: number) => {
    const sleepy = now - s.lastActive > SLEEP_AFTER;
    if (s.mood && now > s.moodUntil) {
      s.mood = null;
      showPose();
    }
    if (s.lookAt && now > s.lookAt.until) s.lookAt = null;
    const typing = s.mode === "watch" && now < s.typingUntil;
    if (typing !== s.thinking) view.think((s.thinking = typing));

    if (binning(now)) standForBin();

    switch (s.mode) {
      case "idle":
        lookAbout();
        if (binning(now)) break;
        if (s.mood === "cheer") {
          if (now >= s.nextHop) {
            s.nextHop = now + 560;
            hop(300);
          }
          break;
        }
        if (s.mood || now < s.next) break;
        if (s.steps.length) advance(now);
        else if (s.goal) arrived(now);
        else if (s.duty) {
          if (s.duty.kind !== "visit") startDuty(now);
        } else if (sleepy) {
          setMode("sleep");
          s.nextZ = now + 600;
        } else wander(now);
        break;
      case "watch":
        if (s.duty?.kind !== "field") {
          setMode("idle");
          s.next = now + 1200;
          break;
        }
        lookAbout();
        if (sleepy) {
          setMode("sleep");
          s.nextZ = now + 600;
        }
        break;
      case "walk": {
        const to = clampX(s.ledge, s.walkTo);
        const step = SPEED * s.pace * dt;
        const gap = to - s.x;
        if (Math.abs(gap) <= step) {
          s.x = to;
          advance(now);
        } else {
          s.x += Math.sign(gap) * step;
          face(gap > 0 ? 1 : -1);
        }
        break;
      }
      case "busy": {
        if (s.mood) break;
        const to = clampX(s.ledge, s.walkTo);
        const step = SPEED * 0.8 * dt;
        const gap = to - s.x;
        if (Math.abs(gap) <= step) {
          s.x = to;
          s.walkTo = clampX(s.ledge, s.walkTo > s.paceAround ? s.paceAround - 26 : s.paceAround + 26);
          faceToward(s.walkTo);
        } else s.x += Math.sign(gap) * step;
        break;
      }
      case "sleep":
        if (now > s.nextZ) {
          view.fx("z", s.x, s.y);
          s.nextZ = now + 1300;
        }
        break;
      case "air": {
        s.vy += GRAVITY * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        if (s.y < b.tall) {
          // Bumped its head on the top of the screen.
          s.y = b.tall;
          s.vy = Math.max(0, s.vy);
        }
        const t = s.ledge;
        if (s.vy > 0 && s.y >= t.y) {
          const c = cx();
          if (!t.el || (c >= t.left - 12 && c <= t.right + 12)) {
            if (s.vy > 720 && !s.bounced) {
              // One small bounce after a long fall.
              s.y = t.y;
              s.vy = -s.vy * 0.26;
              s.vx *= 0.5;
              s.bounced = true;
            } else land(now);
          } else if (s.y > t.y + 24) s.ledge = below(s.ledges, c, s.y - 24, floor, t);
        }
        if (s.y > floor.y && s.ledge !== floor) {
          s.ledge = floor;
          land(now);
        }
        break;
      }
      case "climb": {
        const t = s.ledge;
        const c = s.climb!;
        if (t.y < b.tall + 2) {
          // The top is going off the screen: let go.
          fall(now, 0);
          break;
        }
        s.x += clamp(c.wall - s.x, -90 * dt, 90 * dt);
        s.y -= CLIMB * Math.min(s.pace, 4) * dt;
        if (c.leap != null && s.y <= t.y - 8) {
          // Up the edge far enough: leap across onto the card.
          s.climb = null;
          jumpTo(t, clampX(t, c.leap));
        } else if (c.leap == null && s.y <= t.y) {
          s.y = t.y;
          s.mantle = { x0: s.x, t0: now, face: c.face };
          s.climb = null;
          setMode("mantle");
        }
        break;
      }
      case "mantle": {
        // Over the top and onto the card.
        const t = s.ledge;
        const m = s.mantle!;
        const k = Math.min(1, (now - m.t0) / 420);
        const x1 = m.face > 0 ? xMin(t, b) + 6 : xMax(t, b) - 6;
        const e = k * k * (3 - 2 * k);
        s.x = m.x0 + (x1 - m.x0) * e;
        s.y = t.y - Math.sin(Math.PI * k) * 12;
        if (k >= 1) {
          s.mantle = null;
          land(now);
        }
        break;
      }
      case "drag":
        break;
    }
    s.x = clamp(s.x, -b.left, g.width - b.right);
  };

  const paint = (now: number) => {
    let shadow = 0;
    if (s.mode === "air" || s.mode === "mantle") shadow = Math.max(0, s.ledge.y - s.y);
    else if (s.mode === "drag") shadow = Math.max(0, below(s.ledges, cx(), s.y - 1, floor).y - s.y);
    if (s.mode === "climb") {
      // Hand over hand: a bob, and a nudge toward the wall.
      const bob = Math.sin(now / 70) * 1.6;
      const nudge = Math.sin(now / 140) > 0 ? s.facing : 0;
      view.place(s.x + nudge, s.y + bob, -1);
    } else view.place(s.x, s.y, shadow);
  };

  let raf = 0;
  let last = performance.now();
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (now >= s.nextMeasure) remeasure(now);
    ride(now);
    think(now, dt);
    if (now >= s.nextLook) {
      s.nextLook = now + LOOK_EVERY;
      lookAround(now);
    }
    paint(now);
    raf = requestAnimationFrame(frame);
  };
  const run = () => {
    cancelAnimationFrame(raf);
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  const shown = () => (document.hidden ? cancelAnimationFrame(raf) : run());

  /* ----- noticing the person ----- */

  const senses: Senses = {
    active: () => {
      const now = performance.now();
      s.lastActive = now;
      if (s.mode === "sleep") {
        // Waking up with a start.
        s.next = now + 1500;
        hop(300);
      }
    },
    pointer: (x, y) => {
      s.pointer = { x, y };
    },
    press: (x, y) => {
      s.click = { x, y, t: performance.now() };
    },
    field: (el) => {
      s.field = el;
      s.perch = perchFor(el);
      checkDuties(performance.now());
    },
    fieldOut: (el) => {
      if (s.field !== el) return;
      s.field = null;
      // Focus may be moving to another field; look once it has landed.
      window.setTimeout(() => checkDuties(performance.now()), 0);
    },
    typing: (el) => {
      if (el === s.field) s.typingUntil = performance.now() + 1400;
    },
    mainButton: (el) => {
      s.lookAt = { x: middleX(el), until: performance.now() + 2500 };
      lookAbout();
      hop(260);
    },
    tick: () => {
      const now = performance.now();
      if (now - s.lastTick < 250) return;
      s.lastTick = now;
      hop(320);
    },
    files: (x, y) => {
      const now = performance.now();
      const fresh = !s.files;
      s.files = { x, y, until: now + 900 };
      if (fresh) checkDuties(now);
    },
    filesLeft: () => {
      if (!s.files) return;
      s.files = null;
      checkDuties(performance.now());
    },
    filesDropped: () => {
      s.files = null;
      s.dropped = performance.now();
      checkDuties(s.dropped);
    },
    mood: (kind) => {
      const now = performance.now();
      s.lastActive = now;
      feel(kind, now);
    },
    visit: (el) => {
      const now = performance.now();
      // Time to get there; it stays a little while once it has.
      s.visit = { el, until: now + 45_000 };
      checkDuties(now);
    },
    look: (el) => {
      s.lookAt = { x: middleX(el), until: performance.now() + 3000 };
    },
    moved: () => {
      s.nextMeasure = Math.min(s.nextMeasure, performance.now() + 120);
    },
  };

  const unlisten = listen(senses, view.box);
  const ground = view.ground();
  const watch = new ResizeObserver(() => {
    s.nextMeasure = 0;
  });
  if (ground) watch.observe(ground);
  document.addEventListener("visibilitychange", shown);
  run();

  return {
    stop: () => {
      cancelAnimationFrame(raf);
      unlisten();
      watch.disconnect();
      document.removeEventListener("visibilitychange", shown);
    },
    pet: () => {
      if (!onFoot()) return;
      s.lastActive = performance.now();
      view.fx("heart", s.x, s.y);
      hop(430);
    },
    grab: () => {
      s.steps = [];
      s.goal = null;
      // Forget the duty so it is taken up again, from wherever it is put down.
      s.duty = null;
      s.climb = null;
      s.mantle = null;
      s.then = null;
      s.mood = null;
      s.endChoice = false;
      setMode("drag");
    },
    hold: (clientX, clientY) => {
      // Held by the scruff of the neck.
      s.x = clamp(clientX - g.left - b.size / 2, -b.left, g.width - b.right);
      s.y = clamp(clientY - g.top - b.size * 0.2 + b.size - b.foot, b.tall, floor.y);
    },
    letGo: () => {
      const now = performance.now();
      s.lastActive = now;
      s.pace = 1;
      // Over a card (by its middle, or else its feet): up onto its top edge. Otherwise down to whatever is below.
      const box = view.box();
      const card = cardOf(topAt(g.left + cx(), g.top + s.y - b.tall / 2, box)) ?? cardOf(topAt(g.left + cx(), g.top + s.y - 4, box));
      const top = card && ledgeOf(card, g, b, box);
      if (top && top.y < s.y) jumpTo(top, clampX(top, s.x));
      else {
        s.ledge = below(s.ledges, cx(), s.y - 1, floor);
        s.vx = 0;
        s.vy = 0;
        s.bounced = false;
        setMode("air");
      }
      s.next = now;
    },
    holdBin: (until, towardClientX) => {
      if (s.mode === "drag") return false;
      const now = performance.now();
      s.lastActive = now;
      s.binUntil = Math.max(s.binUntil, until);
      s.binX = towardClientX;
      standForBin();
      return true;
    },
    glad: () => {
      if (!onFoot()) return;
      view.fx("heart", s.x, s.y);
      hop(300);
    },
  };
}
