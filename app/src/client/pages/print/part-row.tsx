import { Button, IconButton } from "@client/ui/button";
import { NumberField } from "@client/ui/fields";
import { PartThumb } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { ColourSelect, Select, Swatch } from "@client/ui/select";
import { useFilaments } from "@client/lib/api";
import { choosableColour, choosableFilament, colourOf } from "@shared/filaments";
import { formatBytes, formatGrams } from "@shared/format";

import { makingMesh, type Draft, type DraftChange } from "./use-parts";
import { plural } from "./words";


/**
 * One file in the new print. The selected one (the one shown in 3D above)
 * opens out to its settings: how many, and what to print it in. The others
 * fold down to one line saying what they are set to; press one to open it.
 */
export function PartRow({
  draft,
  selected,
  locked,
  others,
  onSelect,
  onChange,
  onRemove,
  onRetry,
  onUseForAll,
}: {
  draft: Draft;
  selected: boolean;
  locked: boolean;
  /** How many other parts would change if this one's filament were used for all. */
  others: number;
  onSelect: () => void;
  onChange: (change: DraftChange) => void;
  onRemove: () => void;
  onRetry: () => void;
  onUseForAll: () => void;
}) {
  const { file, upload, failed, material, colourName } = draft;
  // Only what the printers' filament profiles offer, kept current.
  const filaments = useFilaments();
  const materials = filaments.map((f) => ({ value: f.id, label: f.label, hint: f.hint || undefined }));
  const colour = choosableColour(material, colourName);
  const uploading = !upload && !failed;
  const body = `part-${draft.key}`;

  return (
    <li
      aria-label={file.name}
      className={`@container relative transition-colors duration-150 ${
        selected ? "px z-[1] bg-flame-wash/45 p-3.5 [--px-b:2px] [--px-c:var(--color-text)] [--px-d:3px] [--px-dc:var(--color-text)] sm:p-4" : "px-3.5 py-3 hover:bg-text/[0.035] sm:px-4"
      }`}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={onSelect}
          aria-expanded={selected}
          aria-controls={selected ? body : undefined}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <PartThumb part={{ id: draft.key, title: file.name, pictureUrl: draft.picture, colourHex: colour?.hex ?? null }} size={44} className="bg-card" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold leading-snug" title={file.name}>
              {file.name}
            </span>
            <span className="mt-0.5 block text-[0.84rem] text-quiet" aria-live="polite">
              {failed ? null : makingMesh(draft) ? <MeshBar /> : uploading ? <UploadBar fraction={draft.fraction} /> : selected ? <Facts draft={draft} /> : <Summary draft={draft} />}
            </span>
          </span>
        </button>
        <IconButton icon="x" size="s" label={uploading ? `Stop uploading ${file.name}` : `Remove ${file.name}`} onClick={onRemove} disabled={locked} />
      </div>

      {failed && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 pl-14 text-[0.84rem] font-medium text-back-deep" role="alert">
          <PixelIcon name="warning" size={12} />
          {failed}
          <Button kind="ghost" size="s" icon="refresh" onClick={onRetry} className="!min-h-7 !px-1.5">
            Try again
          </Button>
        </p>
      )}

      {selected && (
        <div id={body} className="pp-rise mt-3.5 flex flex-col gap-3">
          <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 @[30rem]:grid-cols-[7.5rem_minmax(0,0.85fr)_minmax(0,1.15fr)]">
            <NumberField label="Copies" compact value={draft.quantity} min={1} max={50} onChange={(quantity) => onChange({ quantity })} />
            <Select label="Material" size="s" options={materials} value={choosableFilament(material) ? material : null} placeholder="Pick one" disabled={locked} onChange={(m) => onChange({ material: m })} />
            <ColourSelect
              size="s"
              className="col-span-2 @[30rem]:col-span-1"
              colours={choosableFilament(material)?.colours ?? null}
              value={colourName}
              onChange={(c) => onChange({ colourName: c })}
            />
          </div>
          {colour && others > 0 && (
            <div className="-mt-1.5 flex justify-end">
              <button
                type="button"
                onClick={onUseForAll}
                disabled={locked}
                title={`Set ${others === 1 ? "the other part" : `the other ${others} parts`} to ${material}${colourName ? ` · ${colourName}` : ""}`}
                className="cursor-pointer text-[0.76rem] font-medium text-quiet underline-offset-2 hover:text-text hover:underline disabled:cursor-default disabled:opacity-50"
              >
                Copy to all
              </button>
            </div>
          )}
        </div>
      )}

      {draft.problem && (
        <p className="mt-2 flex items-center gap-1.5 text-[0.84rem] font-medium text-back-deep">
          <PixelIcon name="warning" size={12} />
          {draft.problem}
        </p>
      )}
    </li>
  );
}

/** What a folded part is set to, in one line. */
function Summary({ draft }: { draft: Draft }) {
  const { material, colourName, weight, quantity } = draft;
  const colour = colourOf(material, colourName);
  if (draft.broken) return <Unreadable />;
  if (!material) return <span>No material or colour yet</span>;
  const grams = weight?.material === material ? weight.grams : null;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Swatch hex={colour?.hex} size={11} />
      <span className="truncate">
        <span className="font-semibold text-text">{material}</span>
        {colour ? ` · ${colourName}` : <span> · no colour yet</span>}
        {` · ${plural(quantity, "copy", "copies")}`}
        {grams != null && (
          <>
            {" · "}
            <span className="font-mono text-[0.8rem]">{formatGrams(grams * quantity)}</span>
          </>
        )}
      </span>
    </span>
  );
}

/** The file's size and its weight, for the part that is open. */
function Facts({ draft }: { draft: Draft }) {
  const { material, weight } = draft;
  const weighing = material && weight?.material !== material;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
      <span className="whitespace-nowrap font-mono text-[0.8rem]">{formatBytes(draft.upload?.bytes ?? draft.file.size)}</span>
      {draft.broken ? (
        <Unreadable />
      ) : (
        <span className={`inline-flex items-center gap-1.5 ${weight?.grams != null && !weighing ? "text-text" : ""}`}>
          <PixelIcon name="weight" size={12} className="text-quiet" />
          {!material ? (
            <span>Pick a material to weigh it</span>
          ) : weighing ? (
            <>
              Weighing
              <Dots />
            </>
          ) : weight?.grams != null ? (
            <span>
              about <span className="font-mono text-[0.8rem] font-semibold">{formatGrams(weight.grams)}</span> each
            </span>
          ) : (
            "Weighed after you send it"
          )}
        </span>
      )}
    </span>
  );
}

function Unreadable() {
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-back-deep">
      <PixelIcon name="warning" size={12} />
      We could not read this model
    </span>
  );
}

/** The file going up, as ten blocks. */
function UploadBar({ fraction }: { fraction: number }) {
  const percent = Math.round(fraction * 100);
  return (
    <span className="flex items-center gap-2.5">
      <span className="relative block h-[10px] w-full max-w-[11rem] overflow-hidden rounded-full border-[1.5px] border-ink bg-card" role="progressbar" aria-label="Upload" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span className="hatch crawl absolute inset-y-0 left-0 bg-link transition-[width] duration-200" style={{ width: `${percent}%` }} />
      </span>
      <span className="tnum whitespace-nowrap">Uploading {percent}%</span>
    </span>
  );
}

/**
 * A STEP file is up and the server is making a mesh of it. How long that takes can't be told, so the
 * bar is full and its hatching crawls.
 */
export function MeshBar({ className = "" }: { className?: string }) {
  return (
    <span className={`flex items-center gap-2.5 ${className}`}>
      <span className="relative block h-[10px] w-full max-w-[11rem] overflow-hidden rounded-full border-[1.5px] border-ink bg-card" role="progressbar" aria-label="Making a mesh from the STEP" aria-busy>
        <span className="hatch crawl absolute inset-0 bg-flame" />
      </span>
      <span className="whitespace-nowrap">Making a mesh from the STEP…</span>
    </span>
  );
}

function Dots() {
  return (
    <span aria-hidden className="inline-flex gap-[2px]">
      {[0, 1, 2].map((i) => (
        <span key={i} className="size-[3px] bg-current pp-blink" style={{ animationDelay: `${i * 150}ms` }} />
      ))}
    </span>
  );
}
