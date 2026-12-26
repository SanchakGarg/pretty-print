import type { MenuEntry } from "@client/ui/context-menu-logic";

import { CLONE, REMOVE, TOOLS, type Tool } from "./tools";

/*
 * The plate builder's right-click menus: on objects (on the bed or in the
 * list) and on the empty bed. The same actions as the toolbar over the bed
 * and the keys.
 */

/** How the keys are written here: ⌘ on a Mac, Ctrl elsewhere. */
export function keyWords(mac: boolean) {
  return mac ? { all: "⌘A", undo: "⌘Z", redo: "⇧⌘Z", remove: "Del" } : { all: "Ctrl+A", undo: "Ctrl+Z", redo: "Ctrl+Y", remove: "Del" };
}

export type Keys = ReturnType<typeof keyWords>;

/**
 * The objects picked (or the one right-clicked). The tools work on one object
 * at a time and need the bed on screen, so with several, or while looking at
 * the slice, only Clone and Remove are left.
 */
export function objectMenu(
  count: number,
  o: {
    tools: boolean;
    keys: Keys;
    onTool: (tool: Tool) => void;
    onClone: () => void;
    /** Why Clone is off, if it is. */
    cloneWhy: string | null;
    onRemove: () => void;
    /** Why a tool is off (Paint colour on a one-nozzle printer), if it is. */
    toolWhy?: (tool: Tool) => string | null;
    /** The slicer's Auto orient on these objects. */
    onOrient?: () => void;
    orientOff?: string | null;
    /** Split to objects: only for one object whose file has several pieces. */
    onSplit?: () => void;
    splitOff?: string | null;
  },
): MenuEntry[] {
  if (count < 1) return [];
  const one = count === 1 && o.tools;
  const many = count === 1 ? "" : ` ${count} objects`;
  return [
    ...(one ? TOOLS.map((t): MenuEntry => ({ label: t.label, icon: t.icon, keys: t.shortcut, onSelect: () => o.onTool(t.tool), disabled: o.toolWhy?.(t.tool) ?? false })) : []),
    ...(one ? [{ kind: "separator" } as const] : []),
    ...(o.tools && o.onOrient ? [{ label: `Auto orient${many}`, icon: "sparkle", keys: "O", onSelect: o.onOrient, disabled: o.orientOff ?? false } satisfies MenuEntry] : []),
    ...(count === 1 && o.tools && o.onSplit ? [{ label: "Split to objects", icon: "split", onSelect: o.onSplit, disabled: o.splitOff ?? false } satisfies MenuEntry] : []),
    ...(o.tools ? [{ label: `${CLONE.label}${many}`, icon: CLONE.icon, keys: CLONE.shortcut, onSelect: o.onClone, disabled: o.cloneWhy ?? false } satisfies MenuEntry] : []),
    { label: `${REMOVE.label}${many}`, icon: REMOVE.icon, danger: true, keys: o.keys.remove, onSelect: o.onRemove },
  ];
}

export type BedState = { objects: number; canUndo: boolean; canRedo: boolean; /** Why Auto-arrange is off, if it is. */ arrangeOff: string | null };
export type BedActions = { selectAll: () => void; arrange: () => void; orient: () => void; undo: () => void; redo: () => void; add: () => void };

/** The empty bed: pick everything, tidy up, step back or forward, bring more parts. */
export function bedMenu(state: BedState, keys: Keys, act: BedActions): MenuEntry[] {
  return [
    { label: "Select all", icon: "check", keys: keys.all, onSelect: act.selectAll, disabled: state.objects === 0 && "Nothing on the plate yet" },
    { label: "Auto-arrange", icon: "grip", keys: "A", onSelect: act.arrange, disabled: state.arrangeOff },
    { label: "Auto orient everything", icon: "sparkle", keys: "O", onSelect: act.orient, disabled: state.arrangeOff },
    { kind: "separator" },
    { label: "Undo", icon: "undo", keys: keys.undo, onSelect: act.undo, disabled: !state.canUndo },
    { label: "Redo", icon: "redo", keys: keys.redo, onSelect: act.redo, disabled: !state.canRedo },
    { kind: "separator" },
    { label: "Add parts", icon: "plus", onSelect: act.add },
  ];
}
