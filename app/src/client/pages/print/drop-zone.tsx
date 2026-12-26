import { useEffect, useRef, useState, type Ref } from "react";

import { Button } from "@client/ui/button";
import { PixelIcon } from "@client/ui/pixel/icons";

import { PlusDoodle } from "./doodles";

/** True while files are dragged anywhere over the window. Drops land wherever they are let go. */
export function useWindowDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const latest = useRef(onFiles);
  useEffect(() => {
    latest.current = onFiles;
  });
  useEffect(() => {
    // Moving between elements fires leave and enter in pairs; count them.
    let depth = 0;
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes("Files"));
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      setOver(true);
    };
    const move = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) latest.current(files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", move);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", move);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return over;
}

/** The one hidden file picker; the drop zone and the "add more" tile open it. */
export function FileInput({ ref, onFiles }: { ref: Ref<HTMLInputElement>; onFiles: (files: File[]) => void }) {
  return (
    <input
      ref={ref}
      type="file"
      multiple
      accept=".stl,.3mf,.step,.stp"
      className="hidden"
      tabIndex={-1}
      aria-hidden
      data-testid="file-input"
      onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        // Lets the same file be picked again.
        e.target.value = "";
        if (files.length) onFiles(files);
      }}
    />
  );
}

/**
 * Before any file: a calm invitation and one button. Files can be dropped
 * anywhere on the page (see useWindowDrop); while they hover, the words say
 * so and the buddy comes over.
 */
export function DropZone({ over, disabled, error, onBrowse, onPast }: { over: boolean; disabled?: boolean; error: string | null; onBrowse: () => void; onPast?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-2 pb-6 pt-8 text-center sm:pb-8 sm:pt-12">
      <span className="font-hand block text-[1.6rem] font-bold leading-tight text-text sm:text-[1.85rem]">{over ? "Let go to add them" : "Drop your files here"}</span>
      <span id="drop-what" className="block text-[0.95rem] text-quiet">
        STL, 3MF or STEP, anywhere on this page. Several at once is fine.
      </span>
      <div className={`mt-4 flex flex-wrap justify-center gap-2 ${over ? "invisible" : ""}`}>
        <Button kind="main" icon="upload" onClick={onBrowse} disabled={disabled} aria-describedby={error ? "drop-error" : "drop-what"}>
          Choose files
        </Button>
        {onPast && (
          <Button icon="clock" onClick={onPast} disabled={disabled}>
            Use an earlier file
          </Button>
        )}
      </div>
      {error && (
        <div className="mt-2">
          <DropError error={error} />
        </div>
      )}
    </div>
  );
}

/** The last tile in the strip: more files, same as dropping them. */
export function AddTile({ over, disabled, size, onBrowse, past }: { over: boolean; disabled?: boolean; size: number; onBrowse: () => void; past?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onBrowse}
      aria-label={past ? "Use an earlier file" : undefined}
      style={{ width: size, height: size }}
      className={`flex flex-none flex-col items-center justify-center gap-0.5 rounded-[12px_8px_14px_9px/9px_13px_8px_12px] border-2 border-dashed text-[0.74rem] font-semibold leading-tight transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        over ? "border-text bg-done-wash text-text" : "border-[color-mix(in_srgb,var(--color-faint)_70%,var(--color-rule))] bg-link-wash/50 text-quiet hover:border-link hover:bg-link-wash hover:text-text"
      }`}
    >
      {past ? <PixelIcon name="clock" size={18} /> : <PlusDoodle size={20} />}
      {past ? "Earlier" : "Add more"}
    </button>
  );
}

/** Over the whole composer while files hover anywhere on the page. */
export function DropOverlay() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-20 flex justify-center rounded-[inherit] bg-done-wash/90">
      {/* A tall composer may run past the screen: keep the words where the eye is. */}
      <div className="pp-pop sticky top-[30vh] mt-[min(12rem,20vh)] flex h-fit flex-col items-center gap-2 pb-10">
        <span className="font-hand text-[1.6rem] font-bold text-text">Let go to add them</span>
      </div>
    </div>
  );
}

export function DropError({ error }: { error: string }) {
  return (
    <p id="drop-error" role="alert" className="flex items-start gap-1.5 text-[0.86rem] font-medium text-back-deep">
      <PixelIcon name="warning" size={12} className="mt-[3px] flex-none" />
      {error}
    </p>
  );
}
