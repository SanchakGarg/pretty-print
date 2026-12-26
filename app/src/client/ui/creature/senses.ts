/*
 * What the buddy notices. Everything is heard globally, so pages need no
 * changes: the pointer, clicks, typing in a field, the main (yellow marker)
 * buttons, tick boxes, files dragged over the window, and the little API
 * below for pages that want to point it at something.
 */

export type Mood = "cheer" | "sad";
const MOOD = "pp:buddy";
const GO = "pp:buddy-go";

/** Make the buddy cheer, with confetti: a print was sent, a plate finished. */
export const cheerBuddy = () => window.dispatchEvent(new CustomEvent<Mood>(MOOD, { detail: "cheer" }));
/** Make the buddy sad for a moment: something failed. */
export const sadBuddy = () => window.dispatchEvent(new CustomEvent<Mood>(MOOD, { detail: "sad" }));

type Go = { kind: "visit" | "look"; el: Element };
/** Send the buddy over to sit on top of `el` for a little while. */
export const buddyVisit = (el: Element | null | undefined) => el && window.dispatchEvent(new CustomEvent<Go>(GO, { detail: { kind: "visit", el } }));
/** Make the buddy look toward `el` for a few seconds. */
export const buddyLook = (el: Element | null | undefined) => el && window.dispatchEvent(new CustomEvent<Go>(GO, { detail: { kind: "look", el } }));

/** A deleted thing on its way to the bin: a detached copy of its row, and where the row was on screen. */
export type BinItem = { node: HTMLElement; rect: DOMRect };
export const BIN = "pp:buddy-bin";
/**
 * Things were deleted: the buddy takes out a bin and `items` fly into it.
 * True when the buddy took them (the caller lets the rows just go either
 * way). False with no buddy, with reduced motion, or while it is carried.
 */
export const buddyBin = (items: BinItem[]): boolean => !window.dispatchEvent(new CustomEvent<BinItem[]>(BIN, { detail: items, cancelable: true }));

/** The main buttons: yellow marker fill. */
const MAIN_BUTTON = ".marker-fill";
/** Fields you type in. */
const FIELD =
  "textarea, [contenteditable=''], [contenteditable='true'], input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=range]):not([type=file]):not([type=color]):not([type=hidden]):not([type=image])";

export type Senses = {
  /** Anything at all from the person: wakes it. */
  active: () => void;
  pointer: (x: number, y: number) => void;
  /** A press anywhere but on the buddy. */
  press: (x: number, y: number, target: Element | null) => void;
  field: (el: Element) => void;
  fieldOut: (el: Element) => void;
  typing: (el: Element) => void;
  mainButton: (el: Element) => void;
  tick: (el: Element) => void;
  /** Files are over the window, at this point. */
  files: (x: number, y: number) => void;
  filesLeft: () => void;
  filesDropped: () => void;
  mood: (kind: Mood) => void;
  visit: (el: Element) => void;
  look: (el: Element) => void;
  /** The page scrolled or the window changed size: look again for ledges. */
  moved: () => void;
};

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
const asElement = (t: EventTarget | null) => (t instanceof Element ? t : null);

/** Start listening. Returns a function that stops. */
export function listen(to: Senses, self: () => Element | null): () => void {
  const off: Array<() => void> = [];
  const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, capture = true) => {
    window.addEventListener(type, fn, { capture, passive: true });
    off.push(() => window.removeEventListener(type, fn, { capture }));
  };
  const mine = (t: Element | null) => Boolean(t && self()?.contains(t));

  on("pointermove", (e) => {
    to.active();
    to.pointer(e.clientX, e.clientY);
  });
  on("pointerdown", (e) => {
    to.active();
    const t = asElement(e.target);
    if (!mine(t)) to.press(e.clientX, e.clientY, t);
  });
  on("wheel", () => to.active());
  on("touchstart", () => to.active());
  on("scroll", () => to.moved());
  on("resize", () => to.moved(), false);

  on("keydown", (e) => {
    to.active();
    const t = asElement(e.target);
    if (t?.matches(FIELD)) to.typing(t);
  });
  on("focusin", (e) => {
    to.active();
    const t = asElement(e.target);
    if (t?.matches(FIELD)) to.field(t);
  });
  on("focusout", (e) => {
    const t = asElement(e.target);
    if (t?.matches(FIELD)) to.fieldOut(t);
  });

  on("click", (e) => {
    const t = asElement(e.target);
    if (!t || mine(t)) return;
    const main = t.closest(MAIN_BUTTON);
    if (main && !(main as HTMLButtonElement).disabled) to.mainButton(main);
    const box = t.closest("[role=checkbox]");
    if (box) to.tick(box);
  });
  on("change", (e) => {
    const t = asElement(e.target);
    if (t instanceof HTMLInputElement && t.type === "checkbox") to.tick(t);
  });

  on("dragenter", (e) => {
    if (!hasFiles(e)) return;
    to.active();
    to.files(e.clientX, e.clientY);
  });
  on("dragover", (e) => {
    if (hasFiles(e)) to.files(e.clientX, e.clientY);
  });
  on("dragleave", (e) => {
    // Leaving the window altogether: nothing to go to, at the very edge.
    if (!hasFiles(e) || e.relatedTarget) return;
    if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) to.filesLeft();
  });
  on("drop", (e) => {
    if (hasFiles(e)) to.filesDropped();
  });

  const mood = (e: Event) => to.mood((e as CustomEvent<Mood>).detail);
  const go = (e: Event) => {
    const { kind, el } = (e as CustomEvent<Go>).detail;
    if (kind === "visit") to.visit(el);
    else to.look(el);
  };
  window.addEventListener(MOOD, mood);
  window.addEventListener(GO, go);
  off.push(() => window.removeEventListener(MOOD, mood), () => window.removeEventListener(GO, go));

  return () => off.forEach((f) => f());
}
