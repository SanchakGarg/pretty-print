import type { AmsTray } from "./printer-state";

/*
 * What kind of filament a spool holds, from whatever a printer calls it. Bambu
 * says "PLA" or "PETG-CF", but a spool set up by hand can be called anything
 * with the material somewhere in it: "SnapSeed PLA", "eSUN PLA+", "PLA Silk",
 * "Generic PET-G HF", "PA6-CF". The material is found as a word of its own,
 * wherever it is, so a brand in front or a finish after never hides it.
 */

/** A word (upper case) that names a kind of filament, and the kind it prints as. */
function kindOfWord(word: string): string | null {
  if (/^PLA(\+|S|PRO)?$/.test(word)) return "PLA";
  if (word === "PETG" || word === "PET") return "PETG";
  if (word === "ABS") return "ABS";
  if (word === "ASA") return "ASA";
  if (/^TPU\d*[A-Z]?$/.test(word)) return "TPU";
  if (/^PA(\d+)?$/.test(word) || word === "PAHT" || word === "NYLON") return "PA";
  if (word === "PC") return "PC";
  return null;
}

/** The kind of filament a name says, or null when no word of it names one. */
export function knownFamily(text: string | null | undefined): string | null {
  if (!text) return null;
  // "PET-G" and "PET G" are PETG; "+" stays on its word ("PLA+"); every other mark splits words ("PLA-CF", "SnapSeed_PLA").
  const words = text.toUpperCase().replace(/\bPET[\s_-]?G\b/g, "PETG").split(/[^A-Z0-9+]+/).filter(Boolean);
  for (const word of words) {
    const kind = kindOfWord(word);
    if (kind) return kind;
  }
  return null;
}

/** A spool's kind of filament ("SnapSeed PLA" is PLA), or the name itself in capitals when it names none. */
export const family = (type: string | null) => (type ? (knownFamily(type) ?? type.toUpperCase()) : null);

/** Two filament types print with each other's settings closely enough (any PLA with any PLA). False when either is not known. */
export const sameFamily = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b) && family(a!) === family(b!);

function rgb(hex: string) {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
}

/** Rough perceptual distance between two colours (redmean). */
export function colourDistance(a: string, b: string) {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const rm = (r1 + r2) / 2;
  return Math.sqrt((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2);
}

/**
 * The loaded tray that best fits a plate: same material family first, then
 * nearest colour. Null when nothing of that material is loaded.
 */
export function bestTray(trays: AmsTray[], material: string, colourHex: string): AmsTray | null {
  const want = family(material);
  const candidates = trays.filter((t) => t.type && family(t.type) === want);
  if (candidates.length === 0) return null;
  return candidates
    .map((t) => ({ t, d: t.colour ? colourDistance(t.colour, colourHex) : 999 }))
    .sort((x, y) => x.d - y.d)[0]!.t;
}

/** Whether a loaded tray is a sensible choice for a plate, and if not, why not. */
export function trayWarning(tray: AmsTray | null | undefined, material: string, colourHex: string): string | null {
  if (!tray) return null;
  if (family(tray.type) !== family(material)) return `That tray holds ${tray.type}, but the plate was sliced for ${material}.`;
  if (tray.colour && colourDistance(tray.colour, colourHex) > 180) return "That tray's colour is quite different from the plate's.";
  return null;
}
