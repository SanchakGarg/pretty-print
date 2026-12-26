import { useCallback, useMemo, useRef, useState } from "react";

import type { Layout } from "./layout";

type Step = (layout: Layout) => Layout;
type Line = { now: Layout; past: Layout[]; future: Layout[] };

const KEEP = 60;

/**
 * One layout per tab, each with its own undo and redo: undoing on one plate
 * never moves anything on another.
 */
export function useHistory(start: () => Record<string, Layout>) {
  const [lines, set] = useState<Record<string, Line>>(() => Object.fromEntries(Object.entries(start()).map(([key, now]) => [key, { now, past: [], future: [] }])));
  const last = useRef({ key: "", at: 0 });

  /** A change by hand. Changes with the same `merge` key in quick succession (holding an arrow key) undo as one. */
  const change = useCallback((tab: string, step: Step, merge = "") => {
    const together = merge !== "" && merge === last.current.key && Date.now() - last.current.at < 1200;
    last.current = { key: merge, at: Date.now() };
    set((all) => {
      const line = all[tab];
      if (!line) return all;
      const next = step(line.now);
      if (next === line.now) return all;
      return { ...all, [tab]: { now: next, past: together ? line.past : [...line.past.slice(-KEEP), line.now], future: [] } };
    });
  }, []);

  /** A change nobody made by hand (first spots, a new bed), so not one to undo. */
  const replace = useCallback((tab: string, step: Step) => {
    set((all) => {
      const line = all[tab];
      if (!line) return all;
      const next = step(line.now);
      return next === line.now ? all : { ...all, [tab]: { ...line, now: next } };
    });
  }, []);

  /** The same quiet change on every tab. */
  const replaceAll = useCallback((step: (layout: Layout, tab: string) => Layout) => {
    set((all) => {
      let changed = false;
      const out: Record<string, Line> = {};
      for (const [tab, line] of Object.entries(all)) {
        const next = step(line.now, tab);
        changed ||= next !== line.now;
        out[tab] = next === line.now ? line : { ...line, now: next };
      }
      return changed ? out : all;
    });
  }, []);

  /** The same change to every step of a tab's history, past and future too (its boxes renumbered), so undo stays in step. */
  const remap = useCallback((tab: string, step: Step) => {
    set((all) => {
      const line = all[tab];
      if (!line) return all;
      return { ...all, [tab]: { now: step(line.now), past: line.past.map(step), future: line.future.map(step) } };
    });
  }, []);

  const undo = useCallback((tab: string) => {
    last.current.key = "";
    set((all) => {
      const line = all[tab];
      if (!line?.past.length) return all;
      return { ...all, [tab]: { now: line.past.at(-1)!, past: line.past.slice(0, -1), future: [line.now, ...line.future] } };
    });
  }, []);

  const redo = useCallback((tab: string) => {
    last.current.key = "";
    set((all) => {
      const line = all[tab];
      if (!line?.future.length) return all;
      return { ...all, [tab]: { now: line.future[0]!, past: [...line.past, line.now], future: line.future.slice(1) } };
    });
  }, []);

  /** A tab's plate set afresh, with no history: a new tab, or one split off another. */
  const put = useCallback((tab: string, layout: Layout) => {
    set((all) => ({ ...all, [tab]: { now: layout, past: [], future: [] } }));
  }, []);

  const layouts = useMemo(() => Object.fromEntries(Object.entries(lines).map(([tab, line]) => [tab, line.now])), [lines]);
  const canUndo = (tab: string) => Boolean(lines[tab]?.past.length);
  const canRedo = (tab: string) => Boolean(lines[tab]?.future.length);
  /** How many steps back undo can go: a mark to stop at. */
  const depth = (tab: string) => lines[tab]?.past.length ?? 0;
  /** The layout undo would go back to, or null: to ask the server first when it crosses a split. */
  const peekUndo = (tab: string): Layout | null => lines[tab]?.past.at(-1) ?? null;
  /** The layout redo would go forward to, or null. */
  const peekRedo = (tab: string): Layout | null => lines[tab]?.future[0] ?? null;

  return { layouts, change, replace, replaceAll, remap, put, undo, redo, canUndo, canRedo, depth, peekUndo, peekRedo };
}
