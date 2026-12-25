/** Types for paint.js, so the app's tests can import it. */
export declare const MAX_COLOUR_SLOT: number;
export declare function encodeColourState(slot: number): string;
export declare function colourByTriangle(colour: { base?: number; slots?: Record<string, number[]> } | null | undefined): Map<number, number>;
