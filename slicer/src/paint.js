/*
 * Painted colour on triangles, as Bambu Studio and PrusaSlicer store it
 * (the TriangleSelector's serialization) for a triangle that is not split.
 * The bits go into the string four at a time, the first bits in the low end
 * of a nibble, and the string is written with the LAST nibble first:
 *   state 0 (none), 1, 2  ->  [split 00][state, 2 bits]            one nibble
 *   state 3 and up        ->  [split 00][11][state - 3, 4 bits]    two nibbles
 * Filament slot n (counted from 1) is state n, so slot 1 is "4", 2 is "8",
 * 3 is "0C", 4 is "1C", 5 is "2C".
 */

/** The highest slot this writes (state 17: 3 + 14 still fits the second nibble). */
export const MAX_COLOUR_SLOT = 17;

/** The paint_color text for filament slot `slot` (1..17) on one whole triangle. */
export function encodeColourState(slot) {
  const s = Number(slot);
  if (!Number.isInteger(s) || s < 1 || s > MAX_COLOUR_SLOT) throw new RangeError(`Colour slot ${slot} is out of range (1 to ${MAX_COLOUR_SLOT})`);
  // First nibble in stream order: the split bits are 00, then the state's low two bits.
  const nibbles = s < 3 ? [s << 2] : [0b1100, s - 3];
  return nibbles.reverse().map((n) => n.toString(16).toUpperCase()).join("");
}

/** Triangle index -> slot, from a part's painted slots ({ "2": [tri…] }). A later slot wins a triangle painted twice. */
export function colourByTriangle(colour) {
  const out = new Map();
  if (!colour || typeof colour.slots !== "object" || !colour.slots) return out;
  for (const [slot, tris] of Object.entries(colour.slots)) {
    const n = Number(slot);
    if (!Array.isArray(tris) || !Number.isInteger(n) || n < 1) continue;
    for (const t of tris) out.set(t, n);
  }
  return out;
}
