import { Slot } from "radix-ui";
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

/*
 * The hover label for the whole site, drawn like a sticky note in marker:
 * a card with an ink edge, a hard marker shadow, a slight tilt and a little
 * ink tail pointing at what it is about.
 *
 * <TooltipLayer/> is mounted once (main.tsx) and takes over every `title`
 * attribute on the page, so a plain `title="…"` anywhere gets this look
 * instead of the browser's grey box. `data-tip="…"` does the same without a
 * native fallback (that is what <Tip> sets).
 *
 * - Pointer: shows after a short wait; once one has shown, the next comes at
 *   once while you sweep along a row of buttons. The `title` is lifted off
 *   while the pointer is on it (so the browser's own box never shows) and put
 *   back when it leaves, so screen readers still have it.
 * - Keyboard: shows on focus-visible, leaving `title` alone.
 * - Touch: never (a tap is a press, not a hover).
 * - Goes away on press, scroll, Escape, or when its element leaves the page.
 * - A title ending in a shortcut, "Rotate (R). Pull a ring", gets the key
 *   drawn as a keycap and the rest set as a quieter second line.
 * - Lines in the text (\n) stay lines.
 */

const WAIT = 420;
/** After a label closes, the next one within this long shows at once. */
const WARM = 600;
const GAP = 9;
const EDGE = 8;

type Shown = { el: Element; text: string; mode: "hover" | "focus" };

/** "Label (K). Hint" → label, key, hint. Only short, key-like shortcuts count, so "Nozzle (0.4 mm)" stays text. */
const SHORTCUT = /^(.+?) \(((?:Shift|Ctrl|Cmd|Alt|Option|Delete|Del|Esc|Escape|Space|Tab|Enter|Backspace|[⌘⇧⌥⌃]|[A-Z0-9]|F\d{1,2}|[[\]/\\.,;'`=-])(?:\s*\+\s*(?:Shift|Ctrl|Cmd|Alt|Option|[A-Z0-9]|[⌘⇧⌥⌃]))*)\)(?:[.:]\s+([\s\S]+))?$/;

function Body({ text }: { text: string }) {
  const m = SHORTCUT.exec(text.trim());
  if (!m) {
    // A short first sentence with more after it reads as a heading over the rest.
    const s = /^([^.\n]{3,56}[.?!])\s+(\S[\s\S]*)$/.exec(text.trim());
    if (!s) return <span className="whitespace-pre-line">{text}</span>;
    return (
      <>
        <span className="block font-semibold">{s[1]}</span>
        <span className="mt-0.5 block whitespace-pre-line text-[0.76rem] font-medium text-quiet">{s[2]}</span>
      </>
    );
  }
  const [, label, keys, hint] = m;
  return (
    <>
      <span className="flex items-center gap-2 font-semibold">
        <span>{label}</span>
        <span className="ml-auto inline-flex gap-1">
          {keys!.split(/\s*\+\s*/).map((k) => (
            <kbd key={k} className="grid h-[1.15rem] min-w-[1.15rem] place-items-center rounded-[4px_2px_4px_3px] bg-well px-1 font-mono text-[0.68rem] font-semibold text-text shadow-[0_0_0_1px_var(--color-ink),0_1.5px_0_1px_var(--color-ink)]">
              {k}
            </kbd>
          ))}
        </span>
      </span>
      {hint && <span className="mt-0.5 block whitespace-pre-line text-[0.76rem] font-medium text-quiet">{hint}</span>}
    </>
  );
}

type Side = "top" | "bottom" | "right" | "left";

/**
 * Where the label goes: above if it fits, else below (or beside, when the
 * element asks with data-tip-side); kept on screen; the tail points at the
 * middle of the thing.
 */
function place(target: DOMRect, w: number, h: number, want: string | null): { top: number; left: number; tail: number; side: Side } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (want === "right" || want === "left") {
    const right = want === "right" ? target.right + GAP + w <= vw - EDGE : target.left - GAP - w < EDGE;
    const left = right ? target.right + GAP : target.left - GAP - w;
    const mid = target.top + target.height / 2;
    const top = Math.max(EDGE, Math.min(vh - h - EDGE, mid - h / 2));
    return { top, left, tail: Math.max(10, Math.min(h - 10, mid - top)), side: right ? "right" : "left" };
  }
  const above = want === "bottom" ? target.bottom + GAP + h > vh - EDGE : target.top - GAP - h >= EDGE || target.bottom + GAP + h > vh - EDGE;
  const top = above ? target.top - GAP - h : target.bottom + GAP;
  const mid = target.left + target.width / 2;
  const left = Math.max(EDGE, Math.min(vw - w - EDGE, mid - w / 2));
  const tail = Math.max(12, Math.min(w - 12, mid - left));
  return { top, left, tail, side: above ? "top" : "bottom" };
}

export function TooltipLayer() {
  const [shown, setShown] = useState<Shown | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const tailEl = useRef<HTMLSpanElement>(null);
  const now = useRef<Shown | null>(null);
  const timer = useRef<number>(0);
  const closedAt = useRef(0);
  /** The element whose title we lifted, and what it said. */
  const lifted = useRef<{ el: Element; title: string } | null>(null);

  useEffect(() => {
    const putBack = () => {
      const l = lifted.current;
      lifted.current = null;
      if (l && l.el.isConnected && !l.el.hasAttribute("title")) l.el.setAttribute("title", l.title);
    };
    const close = () => {
      window.clearTimeout(timer.current);
      putBack();
      if (now.current) closedAt.current = performance.now();
      now.current = null;
      setShown(null);
    };
    const textOf = (el: Element) => el.getAttribute("data-tip") || el.getAttribute("title") || "";
    const open = (s: Shown, wait: number) => {
      window.clearTimeout(timer.current);
      const go = () => {
        now.current = s;
        setShown(s);
      };
      if (wait <= 0) go();
      else timer.current = window.setTimeout(go, wait);
    };
    const warm = () => now.current != null || performance.now() - closedAt.current < WARM;

    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      const el = (e.target as Element | null)?.closest?.("[title],[data-tip]");
      if (el && (now.current?.el === el || lifted.current?.el === el)) return;
      if (!el) {
        if (now.current || lifted.current) close();
        return;
      }
      const text = textOf(el).trim();
      putBack();
      window.clearTimeout(timer.current);
      if (now.current) {
        now.current = null;
        setShown(null);
        closedAt.current = performance.now();
      }
      if (!text) return;
      // Lift the title so the browser's own box never shows.
      const title = el.getAttribute("title");
      if (title != null) {
        el.removeAttribute("title");
        lifted.current = { el, title };
      }
      open({ el, text, mode: "hover" }, warm() ? 0 : WAIT);
    };
    const leaveWindow = (e: PointerEvent) => {
      if (!e.relatedTarget) close();
    };
    const focusIn = (e: FocusEvent) => {
      const t = e.target as Element | null;
      if (!t?.matches?.(":focus-visible")) return;
      const el = t.closest("[title],[data-tip]");
      if (!el) return;
      const text = textOf(el).trim();
      if (text) open({ el, text, mode: "focus" }, 0);
    };
    const focusOut = () => {
      if (now.current?.mode === "focus") close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && now.current) close();
    };

    document.addEventListener("pointerover", over, true);
    document.addEventListener("pointerout", leaveWindow, true);
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", focusIn, true);
    document.addEventListener("focusout", focusOut, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("wheel", close, { capture: true, passive: true });
    window.addEventListener("blur", close);
    return () => {
      close();
      document.removeEventListener("pointerover", over, true);
      document.removeEventListener("pointerout", leaveWindow, true);
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("focusin", focusIn, true);
      document.removeEventListener("focusout", focusOut, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("wheel", close, true);
      window.removeEventListener("blur", close);
    };
  }, []);

  // While shown, follow the element every frame: it can move, change its words or go away.
  useLayoutEffect(() => {
    if (!shown) return;
    let frame = 0;
    const tick = () => {
      const s = now.current;
      const b = box.current;
      if (!s || !b) return;
      if (!s.el.isConnected) {
        now.current = null;
        lifted.current = null;
        setShown(null);
        return;
      }
      // React may have put a new title back while we hold it: take the new words.
      if (s.mode === "hover" && s.el.hasAttribute("title") && lifted.current?.el === s.el) {
        lifted.current.title = s.el.getAttribute("title")!;
        s.el.removeAttribute("title");
      }
      const text = (s.el.getAttribute("data-tip") || (s.mode === "hover" ? lifted.current?.title : s.el.getAttribute("title")) || "").trim();
      if (!text) {
        now.current = null;
        setShown(null);
        return;
      }
      if (text !== s.text) {
        now.current = { ...s, text };
        setShown(now.current);
      }
      const p = place(s.el.getBoundingClientRect(), b.offsetWidth, b.offsetHeight, s.el.getAttribute("data-tip-side"));
      b.style.transform = `translate(${Math.round(p.left)}px, ${Math.round(p.top)}px)`;
      b.dataset.side = p.side;
      if (tailEl.current) tailEl.current.style.setProperty("--tail", `${Math.round(p.tail)}px`);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [shown]);

  if (!shown) return null;
  return createPortal(
    <div ref={box} role="tooltip" className="tip-box pointer-events-none fixed left-0 top-0 z-[80]">
      <div className="tip-note">
        <Body text={shown.text} />
        <span ref={tailEl} aria-hidden className="tip-tail" />
      </div>
    </div>,
    document.body,
  );
}

/**
 * Give anything a hover label without a native `title` fallback. The words
 * go on the child as `data-tip`; the TooltipLayer draws them. Use a plain
 * `title` when the browser's own box would do as a fallback.
 */
export function Tip({ text, children, side }: { text: string; children: ReactElement; side?: Side }): ReactNode {
  return (
    <Slot.Root data-tip={text} data-tip-side={side}>
      {children}
    </Slot.Root>
  );
}
