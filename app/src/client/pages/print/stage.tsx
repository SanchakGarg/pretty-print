import { Suspense, lazy } from "react";

import { FilamentChip } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { SpotArt } from "@client/ui/scene/empty-state";
import { colourOf } from "@shared/filaments";
import { formatGrams, formatSize } from "@shared/format";

import { TurnDoodle } from "./doodles";
import { UNPICKED } from "./use-picture";
import { MeshBar } from "./part-row";
import { makingMesh, type Draft } from "./use-parts";

const ModelViewer = lazy(() => import("@client/ui/model-viewer"));

/**
 * The selected part, large and in 3D, in the colour picked for it. It is read
 * from the file still on this computer, so it shows before the upload is done.
 */
export function PartStage({ draft, index, count, busy, short = false }: { draft: Draft; index: number; count: number; /** Files are still going up: the buddy sits here and works. */ busy?: boolean; /** A capped height, for the full-width card on the Slicer. */ short?: boolean }) {
  const colour = colourOf(draft.material, draft.colourName);
  return (
    <figure className="m-0">
      <div data-buddy={busy ? "busy" : undefined} className={`px squared relative overflow-hidden bg-(--ui-picture) [--px-c:var(--color-rule)] ${short ? "h-[clamp(13rem,34vh,20rem)]" : "aspect-[4/3] sm:aspect-[16/10]"}`}>
        {draft.url ? (
          <Suspense fallback={<Waiting />}>
            {/* A new viewer per part, so each starts turning on its own; a new colour paints the one showing. */}
            <ModelViewer key={draft.key} url={draft.url} format={draft.format} colour={colour?.hex ?? UNPICKED} label={draft.file.name} className="size-full" />
          </Suspense>
        ) : (
          <StepWait draft={draft} />
        )}

        {count > 1 && (
          <span className="tnum pointer-events-none absolute right-3 top-3 text-[0.8rem] font-semibold text-quiet">
            {index + 1} of {count}
          </span>
        )}
        {draft.url && (
          <span className="pointer-events-none absolute bottom-2.5 right-3 flex items-center gap-1 text-[0.78rem] text-quiet">
            <TurnDoodle size={16} />
            Drag to turn it
          </span>
        )}
      </div>

      <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <span className="flex min-w-0 max-w-full items-center gap-2.5">
          <span className="min-w-0 truncate text-[1.02rem] font-bold" title={draft.file.name}>
            {draft.file.name}
          </span>
          {colour ? (
            <FilamentChip material={draft.material} colourName={draft.colourName} colourHex={colour.hex} className="flex-none" />
          ) : (
            <span className="inline-flex flex-none items-center gap-1.5 text-[0.86rem] text-quiet">
              <span aria-hidden className="inline-block size-3 rounded-full border-[1.5px] border-dashed border-current" />
              {draft.material ? `${draft.material}, no colour yet` : "No colour yet"}
            </span>
          )}
        </span>
        <Facts draft={draft} />
      </figcaption>
    </figure>
  );
}

/** Size and weight of the part on show. */
function Facts({ draft }: { draft: Draft }) {
  const size = draft.weight?.size ?? draft.size;
  const { material, weight } = draft;
  const weighed = material && weight?.material === material ? weight.grams : undefined;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.86rem] text-quiet">
      {size && (
        <span className="inline-flex items-center gap-1.5">
          <PixelIcon name="cube" size={12} />
          <span className="font-mono text-[0.82rem] text-text">{formatSize(size)}</span>
        </span>
      )}
      <span className="inline-flex items-center gap-1.5">
        <PixelIcon name="weight" size={12} />
        {weighed != null ? (
          <span>
            about <span className="font-mono text-[0.82rem] font-semibold text-text">{formatGrams(weighed)}</span> each
          </span>
        ) : weighed === null ? (
          "Weighed after you send it"
        ) : !material ? (
          "Pick a material to weigh it"
        ) : draft.failed ? (
          "Weighed once it is up"
        ) : makingMesh(draft) ? (
          "Weighed once its mesh is made"
        ) : !draft.upload ? (
          <span className="tnum">Uploading {Math.round(draft.fraction * 100)}%</span>
        ) : (
          "Weighing…"
        )}
      </span>
    </span>
  );
}

/** A STEP file has nothing to draw until the server has made a mesh of it. */
function StepWait({ draft }: { draft: Draft }) {
  return (
    <div className="grid size-full place-items-center p-6">
      <div className="flex flex-col items-center gap-3 text-center text-[0.9rem] text-quiet">
        <SpotArt art="loading" />
        {draft.failed ? (
          <span>It did not go up, so there is nothing to show.</span>
        ) : makingMesh(draft) ? (
          <>
            <MeshBar />
            <span className="max-w-[22rem] text-[0.84rem]">Big files take a minute. It shows here in 3D once it is done.</span>
          </>
        ) : (
          <span className="tnum max-w-[22rem]">Uploading {Math.round(draft.fraction * 100)}%. A STEP file shows here once it is made into a mesh.</span>
        )}
      </div>
    </div>
  );
}

function Waiting() {
  return (
    <div className="grid size-full place-items-center">
      <SpotArt art="loading" />
    </div>
  );
}
