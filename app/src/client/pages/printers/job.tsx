import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";

import { keys } from "@client/lib/api";
import { FailPlateDialog } from "@client/pages/plates/fail-plate";
import { keepPrinterPicture } from "@client/pages/plates/printer-picture";

import { Badge } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { FilamentChips } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { PercentBar } from "@client/ui/progress";
import { Swatch } from "@client/ui/select";
import type { OutsideRunView, PrinterJobView, PrinterView } from "@shared/api";
import { formatDuration, formatGrams } from "@shared/format";

import { PrinterControls } from "./controls";
import { Temperatures } from "./temps";
import { ENDED, jobShownOf, minutesLeft, onlineOf, tookOf } from "./words";

/** "Mon 14 Dec, 16:05" */
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;

const Heading = ({ children }: { children: string }) => <h3 className="m-0 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">{children}</h3>;

/**
 * The objects alone, filling the box. Plates made before those pictures
 * existed get theirs drawn once in the background; the plate's own picture
 * stands in until then.
 */
function Picture({ job }: { job: PrinterJobView }) {
  const queryClient = useQueryClient();
  const { code, revision, objectCount, hasPrinterPicture } = job;
  useEffect(() => {
    if (hasPrinterPicture) return;
    let live = true;
    void keepPrinterPicture({ code, revision, objectCount, hasPrinterPicture: false, demo: false }).then(() => {
      if (live) void queryClient.invalidateQueries({ queryKey: keys.printers });
    });
    return () => {
      live = false;
    };
  }, [code, revision, objectCount, hasPrinterPicture, queryClient]);
  const url = job.printerPictureUrl ?? job.pictureUrl;
  return (
    <span className="px grid size-[5.5rem] flex-none place-items-center overflow-hidden bg-card [--px-c:var(--color-rule)] sm:size-24">
      {url ? (
        <img src={url} alt={`${job.code}: ${job.objectCount === 1 ? "1 object" : `${job.objectCount} objects`} on the plate`} draggable={false} className="size-full object-contain" />
      ) : (
        <PixelIcon name="plate" size={28} className="text-faint" />
      )}
    </span>
  );
}

/** Name over its code, the code linking to the plate. */
function Who({ job }: { job: PrinterJobView }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[1.02rem] font-bold">{job.name}</div>
      <Link to={`/plates/${job.code}`} className="font-mono text-[0.9rem] font-semibold text-link hover:underline">
        {job.code}
      </Link>
    </div>
  );
}

/** What it printed in and how much: "42 g", "3 objects", the filament. */
function Stats({ job, extra }: { job: PrinterJobView; extra?: string[] }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[0.86rem] text-quiet">
      <FilamentChips filaments={job.filaments} />
      {job.grams != null && <span className="font-mono">{formatGrams(job.grams)}</span>}
      <span>
        {job.objectCount} {job.objectCount === 1 ? "object" : "objects"}
      </span>
      {extra?.map((e) => (
        <span key={e}>{e}</span>
      ))}
    </div>
  );
}

/**
 * Under the loaded filament: the plate it is printing now, with how far
 * along it is, or else the last plate it printed and how that ended.
 */
export function JobSection({ printer }: { printer: PrinterView }) {
  const shown = jobShownOf(printer);
  const online = onlineOf(printer.live);
  const [failing, setFailing] = useState(false);
  const paused = online?.gcodeState === "PAUSE";

  if (shown.kind === "none") {
    return (
      <section aria-label="Print" className="border-t border-rule pt-4">
        <Heading>Last print</Heading>
        <p className="mb-0 mt-2 text-[0.88rem] text-quiet">It has not printed a plate from here yet.</p>
      </section>
    );
  }

  if (shown.kind === "other") {
    const percent = online?.percent ?? null;
    return (
      <section aria-label="Print" className="border-t border-rule pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading>Printing now</Heading>
          <Badge tone={paused ? "plan" : "run"} live={!paused} size="s">
            {paused ? "Paused" : "Printing"}
          </Badge>
        </div>
        <div className="px mt-2.5 bg-well p-4 [--px-c:var(--color-rule)]">
          <div className="font-semibold">{online?.subtask || "A print started on the printer"}</div>
          <Progress percent={percent} layer={online?.layer ?? null} layers={online?.totalLayers ?? null} left={online?.remainingMinutes} />
          {percent == null && <p className="mb-0 mt-2 text-[0.86rem] text-quiet">Started on the printer by hand, so it is not one of our plates.</p>}
          {/* Pause, resume and cancel, right under the bar they act on. */}
          <div className="mt-3 empty:hidden">
            <PrinterControls printer={printer} />
          </div>
          {online && <Temperatures live={online} model={printer.model} className="mt-3 border-t border-dashed border-rule pt-3" />}
        </div>
      </section>
    );
  }

  if (shown.kind === "now") {
    const { job } = shown;
    // The printer's own numbers while it answers, else what was last saved with the plate.
    const src = shown.live && online ? { percent: online.percent, layer: online.layer, layers: online.totalLayers, left: online.remainingMinutes } : { percent: job.progress?.percent ?? null, layer: job.progress?.layer ?? null, layers: job.progress?.totalLayers ?? null, left: job.progress?.remainingMinutes };
    const sending = job.status === "sending" && !shown.live;
    return (
      <section aria-label="Print" className="border-t border-rule pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Heading>Printing now</Heading>
          <Badge tone={sending ? "plan" : paused ? "plan" : "run"} live={!sending && !paused} size="s">
            {sending ? "Sending" : paused ? "Paused" : "Printing"}
          </Badge>
        </div>
        <div className="px mt-2.5 flex gap-4 bg-well p-4 [--px-c:var(--color-rule)]">
          <Picture job={job} />
          <div className="min-w-0 flex-1">
            <Who job={job} />
            <Stats job={job} />
          </div>
        </div>
        <div className="mt-3">
          <Progress {...src} />
          {!shown.live && src.percent != null && <p className="mb-0 mt-2 text-[0.8rem] text-faint">Last progress saved with the plate. It updates live once the printer is connected.</p>}
          {/* Pause, resume and cancel, right under the bar they act on. */}
          <div className="mt-3 empty:hidden">
            <PrinterControls printer={printer} plateCode={job.code} />
          </div>
          {shown.live && online && <Temperatures live={online} model={printer.model} className="mt-3 border-t border-dashed border-rule pt-3" />}
        </div>
      </section>
    );
  }

  if (shown.kind === "outside") return <OutsideLast run={shown.run} />;

  const { job } = shown;
  const end = ENDED[job.ended ?? "failed"];
  const took = tookOf(job);
  // Printed is the whole bar; failed or cancelled stops where it last reported.
  const done = job.ended === "printed";
  const saved = job.progress?.percent ?? null;
  const layers = job.progress?.totalLayers ?? null;
  return (
    <section aria-label="Last print" className="border-t border-rule pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading>Last print</Heading>
        <Badge tone={end.tone} icon={end.icon} size="s">
          {end.word}
        </Badge>
      </div>
      <FailPlateDialog plates={[{ code: job.code, name: job.name }]} open={failing} onClose={() => setFailing(false)} />
      <div className="px mt-2.5 flex gap-4 bg-well p-4 [--px-c:var(--color-rule)]">
        <Picture job={job} />
        <div className="min-w-0 flex-1">
          <Who job={job} />
          {done && (
            <Button kind="ghost" size="s" className="mt-1" title="The printer said it finished, but it did not come out right" onClick={() => setFailing(true)}>
              It failed
            </Button>
          )}
          <Stats job={job} extra={[when(job.finishedAt) && `${end.word} ${when(job.finishedAt)}`, took != null ? `Took ${formatDuration(took)}` : null].filter((x): x is string => Boolean(x))} />
        </div>
      </div>
      <div className="mt-3">
        {done ? (
          <Progress percent={100} tone="done" layer={layers} layers={layers} />
        ) : saved != null ? (
          <Progress percent={saved} tone="stopped" layer={job.progress?.layer ?? null} layers={job.progress?.totalLayers ?? null} />
        ) : (
          <p className="m-0 text-[0.86rem] text-quiet">Stopped before the printer saved how far it got.</p>
        )}
      </div>
    </section>
  );
}

/** The last print started on the printer itself (Bambu Studio, its screen, a USB stick), from the history. */
/** The print's own picture (its thumbnail, the cloud's cover, or a photo of the bed); the printer drawn when there is none. */
function OutsidePicture({ run }: { run: OutsideRunView }) {
  const [broken, setBroken] = useState<string | null>(null);
  const url = run.pictureUrl && run.pictureUrl !== broken ? run.pictureUrl : null;
  return (
    <span className="px grid size-[5.5rem] flex-none place-items-center overflow-hidden bg-card [--px-c:var(--color-rule)] sm:size-24">
      {url ? (
        <img src={url} alt={`${run.name}, as printed`} draggable={false} className="size-full object-contain" onError={() => setBroken(url)} />
      ) : (
        <PixelIcon name="printer" size={28} className="text-faint" />
      )}
    </span>
  );
}

function OutsideLast({ run }: { run: OutsideRunView }) {
  const end = ENDED[run.ended];
  const done = run.ended === "printed";
  const grams = run.gramsUsed ?? run.gramsEstimated;
  const took = run.endedAt ? (Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000 : null;
  return (
    <section aria-label="Last print" className="border-t border-rule pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading>Last print</Heading>
        <Badge tone={end.tone} icon={end.icon} size="s">
          {end.word}
        </Badge>
      </div>
      <div className="px mt-2.5 flex gap-4 bg-well p-4 [--px-c:var(--color-rule)]">
        <OutsidePicture run={run} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[1.02rem] font-bold" title={run.file ?? run.name}>
            {run.name}
          </div>
          <Link to={`/history?run=${encodeURIComponent(run.id)}`} className="text-[0.88rem] font-semibold text-link hover:underline">
            Started on the printer · in History
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[0.86rem] text-quiet">
            {run.filaments.map((f, i) => (
              <span key={i} className="inline-flex items-center gap-1.5">
                <Swatch hex={f.colourHex} />
                {f.type ?? "Filament"}
              </span>
            ))}
            {grams != null && (
              <span className="font-mono" title={run.gramsUsed == null ? "The slicer's estimate" : undefined}>
                {run.gramsUsed == null ? "~" : ""}
                {formatGrams(grams)}
              </span>
            )}
            {run.endedAt && when(run.endedAt) && (
              <span>
                {end.word} {when(run.endedAt)}
              </span>
            )}
            {took != null && took > 0 && <span>Took {formatDuration(took)}</span>}
          </div>
          {run.error && <p className="mb-0 mt-2 text-[0.86rem] text-fail-deep">{run.error}</p>}
        </div>
      </div>
      <div className="mt-3">
        {done ? (
          <Progress percent={100} tone="done" layer={run.totalLayers} layers={run.totalLayers} />
        ) : run.percent != null ? (
          <Progress percent={run.percent} tone="stopped" layer={run.layer} layers={run.totalLayers} />
        ) : (
          <p className="m-0 text-[0.86rem] text-quiet">Stopped before the printer said how far it got.</p>
        )}
      </div>
    </section>
  );
}

/** The bar with its percent, then "Layer 24 of 65" and what is left. */
function Progress({ percent, layer, layers, left, tone }: { percent: number | null; layer: number | null; layers: number | null; left?: number | null; tone?: "run" | "done" | "stopped" }) {
  if (percent == null) return null;
  const time = minutesLeft(left);
  return (
    <div className="mt-3.5 first:mt-0">
      <div className="flex items-center gap-3">
        <PercentBar percent={percent} tone={tone} className="flex-1" />
        <span className="tnum w-12 text-right font-hand text-[1.35rem] leading-none">{Math.round(percent)}%</span>
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-4 font-mono text-[0.8rem] text-quiet">
        <span>{layer != null && layers ? `Layer ${layer} of ${layers}` : "\u00a0"}</span>
        {time && <span>{time}</span>}
      </div>
    </div>
  );
}
