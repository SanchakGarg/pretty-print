/** Types for extruder.js, so the app's tests can import it. */
type Overrides = Record<string, string | string[]>;
export declare const BAMBU_FILAMENT_MAP: Record<number, string>;
export declare function nozzleCountOf(machineConfig: unknown): number;
export type ExtruderPlan = {
  filaments: string[];
  order: number[];
  slotOf: (slot: number) => number;
  slot: number;
  overrides: Overrides;
  plate: Record<string, string> | null;
  machine: Record<string, string[]>;
};
export declare function extruderPlan(input: {
  extruder?: number | null;
  filamentMap?: number[] | null;
  filaments: string[];
  machineConfig: unknown;
  engine?: "bambu" | "orca";
  nozzles?: string[];
}): ExtruderPlan;
type Paint = { enforce?: number[]; block?: number[]; colour?: { base?: number; slots?: Record<string, number[]> } };
export declare function remapPaint(paint: Paint | undefined, slotOf: (slot: number) => number, count: number): { paint: Paint | undefined; filament: number };
export declare function nozzleSizesOverride(machineConfig: unknown, nozzles: unknown, engine?: string): Record<string, string[]>;
