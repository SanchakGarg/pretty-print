/*
 * Which nozzle or toolhead a plate prints with. `extruder` is the printer's
 * own index, from 0 (an H2's 0 is the right nozzle, 1 the left; a toolchanger's
 * 0 is T1). Printers with one nozzle ignore it.
 */

/** Bambu Studio's filament_map counts extruders from 1; this maps the printer's (MQTT) index onto it. */
export const BAMBU_FILAMENT_MAP = { 0: "2", 1: "1" };

const asList = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);

/** How many nozzles a machine preset has. */
export const nozzleCountOf = (machineConfig) => asList(machineConfig?.nozzle_diameter).length || 1;

/**
 * What a slice needs to honour the chosen nozzle:
 *   filaments  the list to load: for Orca padded so slot extruder+1 exists;
 *   order      for each loaded filament, which of the asked-for filaments it is (their per-slot overrides follow);
 *   slotOf     the loaded slot a requested slot (counted from 1) ends up in; the objects' `extruder` and paint use it;
 *   slot       the filament slot every object takes (its `extruder` metadata), when one nozzle was chosen;
 *   overrides  extra process keys;
 *   plate      plate-level settings for the input 3MF (Bambu Studio's manual filament map).
 *   machine    keys to change on the machine preset: the size of each nozzle as the printer reports it,
 *              when they are not all one size (see nozzleSizesOverride).
 * Unchanged when nothing is chosen or the machine has one nozzle.
 *
 * `filamentMap` (several filaments on a machine with several nozzles): per requested slot, the printer's own
 * nozzle or toolhead index (H2: 0 right, 1 left; toolchanger: 0 is T1). Bambu Studio is told the map (manual);
 * for Orca the filament list is built by toolhead, so slot n is loaded in toolhead filamentMap[n-1].
 * A map with a single filament is ignored: `extruder` does that job.
 */
export function extruderPlan({ extruder, filamentMap, filaments, machineConfig, engine, nozzles }) {
  const machine = nozzleSizesOverride(machineConfig, nozzles, engine);
  const keep = filaments.map((_, i) => i);
  const none = { filaments, order: keep, slotOf: (n) => n, slot: 1, overrides: {}, plate: null, machine };
  if (Array.isArray(filamentMap) && filaments.length > 1) {
    const count = nozzleCountOf(machineConfig);
    const map = filaments.map((_, i) => {
      const n = Number(filamentMap[i]);
      return Number.isInteger(n) && n >= 0 && n < count ? n : 0;
    });
    if (count < 2) return none;
    if (engine === "orca") {
      const size = Math.max(...map) + 1;
      // The first requested filament on a toolhead is the one loaded there; a toolhead nobody uses repeats filament 1.
      const order = Array.from({ length: size }, (_, tool) => {
        const found = map.indexOf(tool);
        return found >= 0 ? found : 0;
      });
      return { filaments: order.map((o) => filaments[o]), order, slotOf: (n) => (map[n - 1] ?? 0) + 1, slot: 1, overrides: {}, plate: null, machine };
    }
    const maps = map.map((i) => BAMBU_FILAMENT_MAP[i] ?? "1").join(" ");
    return { ...none, plate: { filament_map_mode: "Manual", filament_maps: maps } };
  }
  if (extruder === null || extruder === undefined) return none;
  const index = Number(extruder);
  const count = nozzleCountOf(machineConfig);
  if (!Number.isInteger(index) || index < 0 || count < 2) return none;
  if (index >= count) throw Object.assign(new Error(`This printer has no nozzle ${index + 1}`), { status: 400 });
  if (engine === "orca") {
    // Slot N must exist: repeat the plate's filament so the one it uses is the Nth.
    const padded = Array.from({ length: index + 1 }, (_, i) => filaments[i] ?? filaments[0]);
    const order = padded.map((_, i) => (filaments[i] !== undefined ? i : 0));
    return { filaments: padded, order, slotOf: () => index + 1, slot: index + 1, overrides: {}, plate: null, machine };
  }
  // Bambu Studio keeps the map per plate (model_settings.config), which wins over the process preset.
  return { ...none, plate: { filament_map_mode: "Manual", filament_maps: BAMBU_FILAMENT_MAP[index] ?? "1" } };
}

/**
 * A part's paint with its colour slots put through `slotOf` (requested slot -> loaded slot), and the slot its
 * whole part prints in. Slots that end up the same are joined; the base slot is never painted over itself.
 * Answers { paint, filament }: paint for writePlate3mf, filament the object's `extruder`.
 */
export function remapPaint(paint, slotOf, count) {
  const clamp = (n) => Math.max(1, Math.min(count, Number(n) || 1));
  const colour = paint?.colour;
  const filament = slotOf(clamp(colour?.base ?? 1));
  if (!colour || typeof colour.slots !== "object" || !colour.slots) return { paint, filament };
  const slots = {};
  for (const [from, tris] of Object.entries(colour.slots)) {
    if (!Array.isArray(tris) || tris.length === 0) continue;
    const to = slotOf(clamp(from));
    if (to === filament) continue;
    slots[to] = (slots[to] ?? []).concat(tris);
  }
  return { paint: { ...paint, colour: { base: filament, slots } }, filament };
}

/**
 * Mixed nozzle sizes (an H2C with 0.4 mm on the right and 0.6 mm on the left):
 * Bambu Studio 2.x takes one size per extruder in the machine preset's
 * nozzle_diameter, as it does once synced with the printer, and writes both in
 * the sliced file ("0.6,0.4"), so the printer sees what is really fitted. The
 * machine preset itself is the plate's size (its own process and line widths);
 * only the list changes. `nozzles` is per printer index (H2: 0 right, 1 left);
 * the preset lists them in its own order, which physical_extruder_map gives.
 * Only for Bambu Studio, only when every nozzle reported a size and they differ.
 */
export function nozzleSizesOverride(machineConfig, nozzles, engine) {
  if (engine === "orca" || !Array.isArray(nozzles)) return {};
  const count = nozzleCountOf(machineConfig);
  const sizes = nozzles.map(Number);
  if (count < 2 || sizes.length !== count || sizes.some((n) => !Number.isFinite(n) || n <= 0)) return {};
  if (sizes.every((n) => n === sizes[0])) return {};
  const physical = asList(machineConfig?.physical_extruder_map).map(Number);
  const order = physical.length === count && physical.every((n) => Number.isInteger(n) && n >= 0 && n < count) ? physical : sizes.map((_, i) => i);
  return { nozzle_diameter: order.map((p) => String(sizes[p])) };
}
