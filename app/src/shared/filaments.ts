/**
 * What people can ask for: the filaments, and the colours each comes in.
 *
 * What is on offer comes from the printers' filament profiles: a material
 * shows once one of its profiles has a colour. The stock list below is the
 * fallback, and the palette a profile colour picks from.
 */
export type Colour = {
  id: string;
  name: string;
  hex: string;
  /** A custom colour from a profile: the name it was given (null: it goes by its hex), and its gradient stops. */
  given?: string | null;
  stops?: string[] | null;
};

const COLOURS = {
  black: { id: "black", name: "Black", hex: "#2b2b2b" },
  white: { id: "white", name: "White", hex: "#f7f5ee" },
  grey: { id: "grey", name: "Grey", hex: "#9aa0a6" },
  red: { id: "red", name: "Red", hex: "#e5383b" },
  orange: { id: "orange", name: "Orange", hex: "#ff8c2b" },
  yellow: { id: "yellow", name: "Yellow", hex: "#ffd02e" },
  green: { id: "green", name: "Green", hex: "#37b24d" },
  blue: { id: "blue", name: "Blue", hex: "#3b7dd8" },
  purple: { id: "purple", name: "Purple", hex: "#8e5bd0" },
} satisfies Record<string, Colour>;

type ColourId = keyof typeof COLOURS;
const ALL: ColourId[] = ["black", "white", "grey", "red", "orange", "yellow", "green", "blue", "purple"];

export type Filament = {
  id: string;
  label: string;
  /** One plain line, shown in the dropdown. */
  hint: string;
  colours: Colour[];
  /** The slicer preset used to weigh an upload. */
  weighWith: string;
};

const pick = (ids: ColourId[]): Colour[] => ids.map((id) => COLOURS[id]);

/** The filaments the portal knew before profiles: the fallback, and what old prints asked for. */
export const STOCK_FILAMENTS: readonly Filament[] = [
  { id: "PLA", label: "PLA", hint: "Good for almost everything", colours: pick(ALL), weighWith: "eSUN PLA Basic @Bambu Lab P2S 0.4 nozzle" },
  { id: "PETG", label: "PETG", hint: "Tougher, fine in the sun", colours: pick(ALL), weighWith: "eSUN PETG Basic @Bambu Lab P2S 0.4 nozzle" },
  { id: "ABS", label: "ABS", hint: "Strong and heat-proof", colours: pick(ALL), weighWith: "eSUN ABS + @Bambu Lab P2S 0.4 nozzle" },
  { id: "TPU", label: "TPU", hint: "Bendy, like rubber", colours: pick(ALL), weighWith: "Generic TPU @BBL P2S" },
];

/** The stock palette, once each: the colours a profile colour can be besides a custom hex. Never changes. */
export const STOCK_COLOURS: readonly Colour[] = ALL.map((id) => COLOURS[id]);

/**
 * What people can pick now. The server rebuilds it from the printers' filament
 * profiles (server/filament-choices.ts) at start and after every profile
 * change; the pages fetch it (GET /api/filaments). Always the same array,
 * refilled, so a reference to it stays current. Stock until then, and whenever
 * no profile offers a colour.
 */
export const FILAMENTS: Filament[] = [...STOCK_FILAMENTS];

const watchers = new Set<() => void>();
let version = 0;

/** Refill the live list. An empty list means "no profile offers anything yet": back to stock. */
export function setFilaments(list: readonly Filament[]) {
  FILAMENTS.splice(0, FILAMENTS.length, ...(list.length ? list : STOCK_FILAMENTS));
  version += 1;
  for (const w of watchers) w();
}

/** For useSyncExternalStore: a number that changes whenever the list does. */
export const filamentsVersion = () => version;
export function watchFilaments(listener: () => void) {
  watchers.add(listener);
  return () => void watchers.delete(listener);
}

/** Jobs from before the redesign asked for "PLA+" or "ANY"; both print as PLA. */
const alias = (id: string) => (id === "PLA+" || id === "ANY" ? "PLA" : id);

/** A filament people can pick now (for new prints). */
export function choosableFilament(id: string | null | undefined): Filament | null {
  if (!id) return null;
  return FILAMENTS.find((f) => f.id === alias(id)) ?? null;
}

/** A colour people can pick now, of a filament they can pick now. */
export function choosableColour(filamentId: string | null | undefined, name: string | null | undefined): Colour | null {
  return choosableFilament(filamentId)?.colours.find((c) => c.name === name || c.id === name) ?? null;
}

/** Any filament the portal knows: one on offer now, else a stock one (old prints and plates). */
export function filamentById(id: string | null | undefined): Filament | null {
  if (!id) return null;
  return choosableFilament(id) ?? STOCK_FILAMENTS.find((f) => f.id === alias(id)) ?? null;
}

export const isFilamentId = (id: string | null | undefined): id is string => Boolean(id && filamentById(id)?.id === id);

export function colourOf(filamentId: string | null | undefined, name: string | null | undefined): Colour | null {
  const match = (f: Filament | null | undefined) => f?.colours.find((c) => c.name === name || c.id === name) ?? null;
  return match(choosableFilament(filamentId)) ?? match(STOCK_FILAMENTS.find((f) => filamentId && f.id === alias(filamentId)));
}
