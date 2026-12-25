/**
 * What a plate is sliced with when its process and filament are the
 * printer's own profiles. Merge order, later wins:
 *   stock preset  <  profile overrides  <  colour overrides  (<  the plate's own settings, process only)
 * Pure: no database.
 */
import { colourLabel, profileColourFor } from "@shared/profile-colours";
import type { Overrides } from "@shared/profiles";

export type SliceProfile = {
  name: string;
  base: string;
  overrides: Overrides;
  colours: Array<{ colourId: string; overrides: Overrides }>;
};

export type SliceChoice = {
  process: string;
  /** Sent on top of the process preset. */
  overrides: Record<string, string | string[]>;
  filaments: string[];
  /** Parallel to `filaments`. */
  filamentOverrides: Array<Record<string, string | string[]>>;
};

export function resolveSlice(input: {
  processName: string;
  filamentName: string;
  /** The plate's colour id ("black"…), when it is a known one. A profile's own colour wins; else its nearest custom colour within reach. */
  colourId: string | null;
  processes: SliceProfile[];
  filaments: SliceProfile[];
  /** The plate's own settings as slicer keys: they win over the profile. */
  plateOverrides: Record<string, string>;
  /** Filament slots 2, 3… of a plate with several colours, each resolved the same way as the first. */
  more?: Array<{ filamentName: string; colourId: string | null }>;
}): SliceChoice {
  const process = input.processes.find((p) => p.name === input.processName);
  const each = [{ filamentName: input.filamentName, colourId: input.colourId }, ...(input.more ?? [])].map((f) => {
    const filament = input.filaments.find((p) => p.name === f.filamentName);
    const colourId = filament ? profileColourFor(f.colourId, filament.colours.map((c) => c.colourId)) : null;
    const colour = colourId ? filament!.colours.find((c) => c.colourId === colourId) : undefined;
    return { name: filament?.base ?? f.filamentName, overrides: { ...(filament?.overrides ?? {}), ...(colour?.overrides ?? {}) } };
  });
  return {
    process: process?.base ?? input.processName,
    overrides: { ...(process?.overrides ?? {}), ...input.plateOverrides },
    filaments: each.map((f) => f.name),
    filamentOverrides: each.map((f) => f.overrides),
  };
}

/** `wanted`, or with " (1)", " (2)"… when taken. */
export function uniqueName(wanted: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(wanted)) return wanted;
  for (let n = 1; ; n++) if (!used.has(`${wanted} (${n})`)) return `${wanted} (${n})`;
}

/** "X (copy)", then "X (copy 2)"… */
export function copyName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(`${name} (copy)`)) return `${name} (copy)`;
  for (let n = 2; ; n++) if (!used.has(`${name} (copy ${n})`)) return `${name} (copy ${n})`;
}

/** Profile values as the options' plain settings read them: the stock values with the profile's keys on top. */
export const mergedValues = (stock: Record<string, unknown>, overrides: Overrides): Record<string, unknown> => ({ ...stock, ...overrides });

/**
 * The first of the two to differ: the tray's profile, then its colour (only when the tray's colour was recognised).
 */
export function traySlicedWarning(tray: { profileName: string; colourId: string | null }, plate: { filamentPreset: string; colourId: string | null; colourName: string }): string | null {
  const colourName = (id: string | null) => (id ? colourLabel(id) : null);
  if (tray.profileName !== plate.filamentPreset) {
    const colour = colourName(tray.colourId);
    return `That spool looks like ${tray.profileName}${colour ? ` in ${colour}` : ""}, but this plate was sliced with ${plate.filamentPreset} in ${plate.colourName}. Slice it again to match?`;
  }
  // A custom colour near enough to the plate's counts as the same.
  if (tray.colourId && plate.colourId && !profileColourFor(plate.colourId, [tray.colourId])) {
    return `That spool looks ${colourName(tray.colourId)}, but this plate was sliced in ${plate.colourName}. Slice it again to match?`;
  }
  return null;
}
