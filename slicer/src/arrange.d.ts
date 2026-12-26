/** Types for arrange.js, so the app's tests can import it. */
export type Arranged = { name: string; plate: number; vertices: Float64Array };
export type Movement = { angle: number; shift: [number, number, number]; residual: number };
export function readArranged(buffer: Uint8Array | Buffer): Arranged[];
export function movement(before: Float64Array, after: Float64Array): Movement;
export function moved(matrix: number[], movement: Pick<Movement, "angle" | "shift">): number[];
export function fitMatrix(raw: ArrayLike<number>, after: ArrayLike<number>): { matrix: number[]; residual: number };
