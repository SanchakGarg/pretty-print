import { motion } from "motion/react";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { PixelIcon } from "./pixel/icons";

export type TabItem<T extends string> = { value: T; label: ReactNode; count?: number; lead?: ReactNode };

/**
 * Words on the "on" sticker sit on a marker fill, so quiet and status-coloured
 * words inside a label give way to the dark of on-marker (on a dark theme they
 * would be light, on yellow).
 */
const ON = "text-on-marker [&_.text-quiet]:text-on-marker/75 [&_.text-faint]:text-on-marker/75 [&_[class*=-deep]]:text-on-marker";

/**
 * One row of choices where exactly one is on: a yellow marker sticker slides between them.
 * With `scroll`, a long row scrolls sideways instead of running off: the wheel and the
 * arrow buttons at a faded edge move it, the arrow keys move between tabs, and the one
 * that is on is always scrolled into view.
 */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  size = "m",
  className = "",
  scroll = false,
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  size?: "s" | "m";
  className?: string;
  /** Scroll sideways when the tabs do not fit (for rows that can grow long, like parts). */
  scroll?: boolean;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = list.current;
    if (!el || !scroll) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, [scroll]);

  // Keep the edges honest as the row or its tabs change size.
  useEffect(() => {
    const el = list.current;
    if (!el || !scroll) return;
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    // A mouse wheel only turns up and down: let it move a row that only goes sideways.
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const before = el.scrollLeft;
      el.scrollLeft += e.deltaY;
      if (el.scrollLeft !== before) e.preventDefault();
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      seen.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, [scroll, measure, items.length]);

  // The tab that is on is always in view, without moving the page around it.
  useEffect(() => {
    const el = list.current;
    if (!el || !scroll) return;
    const tab = el.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tab) return;
    const pad = 28;
    if (tab.offsetLeft - pad < el.scrollLeft) el.scrollTo({ left: tab.offsetLeft - pad, behavior: "smooth" });
    else if (tab.offsetLeft + tab.offsetWidth + pad > el.scrollLeft + el.clientWidth) el.scrollTo({ left: tab.offsetLeft + tab.offsetWidth + pad - el.clientWidth, behavior: "smooth" });
  }, [scroll, value]);

  const step = (by: number) => list.current?.scrollBy({ left: by * list.current.clientWidth * 0.7, behavior: "smooth" });

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = items.findIndex((i) => i.value === value);
    const to = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (to == null) return;
    e.preventDefault();
    const next = items[Math.max(0, Math.min(items.length - 1, to))];
    if (!next) return;
    onChange(next.value);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };

  const row = (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onScroll={scroll ? measure : undefined}
      onKeyDown={scroll ? keys : undefined}
      className={`px inline-flex max-w-full gap-0.5 overflow-x-auto bg-well p-[4px] [--px-c:var(--color-rule)] [--px-r:10px] ${scroll ? "w-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : className}`}
    >
      {items.map((item) => {
        const on = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={scroll && !on ? -1 : undefined}
            onClick={() => onChange(item.value)}
            className={`relative inline-flex flex-none items-center gap-2 whitespace-nowrap font-semibold transition-colors ${size === "s" ? "h-8 px-2.5 text-[0.84rem]" : "h-9 px-3.5 text-[0.9rem]"} ${on ? ON : "swipe text-quiet [--swipe:var(--ui-swipe-soft)] hover:text-text"}`}
          >
            {on && <motion.span layoutId={`tab-${id}`} className="px absolute inset-[2px] -rotate-1 bg-flame [--px-c:var(--color-ink)] [--px-d:2px] [--px-dc:var(--color-ink)] [--px-r:7px]" transition={{ type: "spring", stiffness: 520, damping: 34 }} />}
            <span className="relative inline-flex items-center gap-2">
              {item.lead}
              {item.label}
              {item.count != null && <span className={`tnum text-[0.78rem] ${on ? "text-on-marker/75" : "text-faint"}`}>{item.count}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
  if (!scroll) return row;

  const edge = (side: "left" | "right") =>
    more[side] && (
      <div className={`pointer-events-none absolute inset-y-[3px] ${side === "left" ? "left-[3px] bg-linear-to-r" : "right-[3px] bg-linear-to-l"} z-[1] flex w-12 items-center from-well from-45% to-transparent ${side === "left" ? "justify-start" : "justify-end"}`}>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={() => step(side === "left" ? -1 : 1)}
          className="pointer-events-auto grid size-7 place-items-center rounded-[7px_3px_6px_4px/4px_6px_3px_7px] text-quiet hover:bg-flame-wash hover:text-text"
        >
          <PixelIcon name={side} size={14} />
        </button>
      </div>
    );

  return (
    <div className={`relative min-w-0 max-w-full ${className}`}>
      {edge("left")}
      {row}
      {edge("right")}
    </div>
  );
}

/** The site's hover label; it lives in ./tooltip and is re-exported here for older imports. */
export { Tip } from "./tooltip";
