import type { IconName } from "@client/ui/pixel/icons";

/*
 * What can be done to a picked object, in the toolbar over the bed, the
 * right-click menu and on the keys. One list, so the names, icons and keys
 * agree everywhere.
 */

/** The tools you pick and then use on the bed. */
export type Tool = "flat" | "turn" | "scale" | "paint" | "colour";

export type ToolInfo = { tool: Tool; label: string; icon: IconName; shortcut: string; /** What it does, for the tooltip. */ hint: string };

export const TOOLS: ToolInfo[] = [
  { tool: "flat", label: "Lay on a face", icon: "layflat", shortcut: "L", hint: "Pick the side that should face down" },
  { tool: "turn", label: "Rotate", icon: "rotate", shortcut: "R", hint: "Pull a ring or type the angles" },
  { tool: "scale", label: "Scale", icon: "scale", shortcut: "S", hint: "Make it bigger or smaller" },
  { tool: "paint", label: "Paint supports", icon: "brush", shortcut: "P", hint: "Paint where supports go, or keep them off" },
  { tool: "colour", label: "Paint colour", icon: "palette", shortcut: "K", hint: "Paint it in the colours loaded on the printer" },
];

/** The tools that paint on the object (they take over the bed until Done). */
export const isPaintTool = (tool: Tool | null): tool is "paint" | "colour" => tool === "paint" || tool === "colour";

export const toolInfo = (tool: Tool): ToolInfo => TOOLS.find((t) => t.tool === tool)!;

export const CLONE = { label: "Clone", icon: "clone", shortcut: "C", hint: "Another copy next to it, turned the same way" } as const;
export const REMOVE = { label: "Remove", icon: "trash", shortcut: "Delete", hint: "Take it off the plate" } as const;

/** The tool a key picks, if any (no ⌘ or Ctrl held). */
export const toolForKey = (key: string): Tool | "clone" | null => {
  const k = key.toUpperCase();
  if (k === CLONE.shortcut) return "clone";
  return TOOLS.find((t) => t.shortcut === k)?.tool ?? null;
};
