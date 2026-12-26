import { useQueries } from "@tanstack/react-query";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";

import { useHomes } from "@client/lib/home";
import { keys, request, useMe, usePlate, usePrintOptions } from "@client/lib/api";
import { Button, ButtonLink } from "@client/ui/button";
import { EmptyState } from "@client/ui/scene";
import { Page } from "@client/ui/shell";
import { PLATE_LABEL } from "@client/ui/status";
import type { JobView, PartView, PlateDetail, PrintOptions } from "@shared/api";
import { colourOf } from "@shared/filaments";
import { filamentKey } from "@shared/progress";

import { Builder, type Known, type Start } from "./builder";
import { choicesOf, loadRemembered, startChoices } from "./choices";
import { canPaintColour, groupForPlates, lookOf } from "./filaments";
import { nozzleCount } from "@shared/nozzles";
import { editNumbers, extraNumbers, waitingNumbers } from "./copies";
import { canReprint } from "./offers";

/*
 * The plate builder, for admins:
 *   /plates/new?parts=J-XXXXX-1,J-YYYYY-2   every waiting copy of those parts (or one extra copy of a
 *                                           part with nothing waiting), one tab per filament
 *   /plates/:code/edit                       a plate's own objects, where they are
 */
export default function PlateBuilder() {
  const { code } = useParams();
  return code ? <EditPlate key={code} code={code} /> : <NewPlate />;
}

/** Several jobs at once, sharing useJob's cache. */
function useJobsByCode(codes: string[]) {
  return useQueries({
    queries: codes.map((code) => ({ queryKey: keys.job(code), queryFn: () => request<JobView>(`/jobs/${encodeURIComponent(code)}`) })),
  });
}

const partsOf = (jobs: JobView[]) => new Map(jobs.flatMap((j) => j.parts.map((p): [string, PartView] => [p.id, p])));

/* ---------- a new plate ---------- */

function NewPlate() {
  const [params] = useSearchParams();
  const homes = useHomes();
  const wanted = useMemo(
    () => [...new Set((params.get("parts") ?? "").split(",").map((s) => s.trim().toUpperCase()).filter((s) => /^J-[0-9A-Z]+-\d+$/.test(s)))],
    [params],
  );
  if (wanted.length === 0) {
    return (
      <Shell title="New plate">
        <EmptyState
          art="queue-empty"
          size="l"
          title="Pick parts first"
          action={
            <ButtonLink to={homes.prints.to} kind="main" icon={homes.admin ? "table" : "layers"}>
              {homes.admin ? "Go to All prints" : "Go to the Slicer"}
            </ButtonLink>
          }
        >
          {homes.admin
            ? "Tick parts in All prints and choose Add to plate, or press New plate on the Plates page. Each filament gets its own plate."
            : "Drop your files on the Slicer page and press Build plate. Each filament gets its own plate."}
        </EmptyState>
      </Shell>
    );
  }
  return <LoadNew key={wanted.join()} wanted={wanted} />;
}

function LoadNew({ wanted }: { wanted: string[] }) {
  const jobCodes = useMemo(() => [...new Set(wanted.map((c) => c.replace(/-\d+$/, "")))], [wanted]);
  const queries = useJobsByCode(jobCodes);
  const options = usePrintOptions();
  const [round, setRound] = useState(0);

  const jobs = queries.flatMap((q) => (q.data ? [q.data] : []));
  const failed = queries.find((q) => q.error && !q.data)?.error ?? (options.error && !options.data ? options.error : null);
  if (failed) return <Broken title="New plate" error={failed} onRetry={() => void Promise.all([...queries.map((q) => q.refetch()), options.refetch()])} />;
  if (jobs.length < jobCodes.length || !options.data) return <Loading title="New plate" />;

  const reload = async () => {
    await Promise.all(queries.map((q) => q.refetch()));
    setRound((n) => n + 1);
  };
  return <StartNew key={round} wanted={wanted} jobs={jobs} options={options.data} live={partsOf(jobs)} onReload={() => void reload()} />;
}

/** As they were on arrival: slicing takes the copies out of the queue, and the page should not change under you. */
function StartNew({ wanted, jobs, options, live, onReload }: { wanted: string[]; jobs: JobView[]; options: PrintOptions; live: Map<string, PartView>; onReload: () => void }) {
  const homes = useHomes();
  const userId = useMe().data?.id;
  const [start] = useState((): Start | null => {
    const found = wanted.flatMap((code) => {
      const job = jobs.find((j) => j.parts.some((p) => p.code === code));
      const part = job?.parts.find((p) => p.code === code);
      if (!job || !part || !canReprint(job.state) || part.rejected) return [];
      // Every waiting copy; with none waiting (all on plates, printed, or the print is done), one extra copy.
      const pool = job.state === "active" ? waitingNumbers(part) : [];
      const copies = pool.length ? pool : extraNumbers(part.quantity, [], 1);
      return [{ job, part, material: part.material, colourName: part.colourName, copies, pool }];
    });
    if (found.length === 0) return null;
    // The printer the plates will most likely start on. One that holds several filaments (an AMS, or several nozzles or
    // toolheads) puts every colour of a material on one plate; with a nozzle per kind, several materials share it too.
    const first = startChoices(options, found[0]!.material, found.map(({ part, copies }) => ({ size: part.size ?? null, copies: copies.length })), loadRemembered(userId));
    const printer = options.find((p) => p.code === first.printerCode);
    const merged = Boolean(printer && canPaintColour(printer));
    const groups = groupForPlates(found, merged, printer ? nozzleCount(lookOf(printer), null) : 1);
    const tabs = groups.map((g) => ({
      key: g.key,
      material: g.material,
      colourName: g.colourName,
      colourHex: colourOf(g.material, g.colourName)?.hex ?? g.parts[0]!.part.colourHex,
      parts: g.parts.map(({ part, copies }) => ({ id: part.id, copies })),
      merged,
    }));
    const known: Known[] = found.map(({ job, part, copies, pool }) => ({ part, jobTitle: job.title, tab: groups.find((g) => g.parts.some((x) => x.part.id === part.id))?.key ?? (merged ? part.material : filamentKey(part)), pool: [...new Set([...pool, ...copies])] }));
    return { tabs, known, skipped: wanted.filter((code) => !found.some((f) => f.part.code === code)) };
  });

  if (!start) {
    return (
      <Shell title="New plate">
        <EmptyState
          art="queue-empty"
          size="l"
          title="Nothing here can go on a plate"
          action={
            <ButtonLink to={homes.prints.to} kind="main" icon={homes.admin ? "table" : "layers"}>
              Back to {homes.admin ? "All prints" : "the Slicer"}
            </ButtonLink>
          }
        >
          {wanted.length === 1 ? "That part is" : "Those parts are"} in review, rejected or cancelled. Only prints in the queue or done can go on a plate.
        </EmptyState>
      </Shell>
    );
  }
  return <Builder start={start} options={options} live={live} onReload={onReload} />;
}

/* ---------- editing a plate ---------- */

function EditPlate({ code }: { code: string }) {
  const plate = usePlate(code);
  const options = usePrintOptions();
  const jobCodes = useMemo(() => [...new Set((plate.data?.parts ?? []).map((p) => p.jobCode))], [plate.data]);
  const queries = useJobsByCode(jobCodes);
  const [round, setRound] = useState(0);
  const [anyway, setAnyway] = useState(false);
  // What the builder opened with. Saving, slicing or sending from it changes the plate (it may stop being
  // editable, or gain a job), and the builder must stay put through that, so only the first load decides.
  const opened = useRef<{ plate: PlateDetail; jobs: JobView[]; options: PrintOptions } | null>(null);
  const title = `Edit ${code}`;

  const jobs = queries.flatMap((q) => (q.data ? [q.data] : []));
  if (!opened.current) {
    if (plate.data && !plate.data.editable) return <Refused plate={plate.data} />;
    if (plate.data && ON_A_PRINT.includes(plate.data.status) && !anyway) return <EditAnyway plate={plate.data} onEdit={() => setAnyway(true)} />;
    const failed = (plate.error && !plate.data ? plate.error : null) ?? queries.find((q) => q.error && !q.data)?.error ?? (options.error && !options.data ? options.error : null);
    if (failed) return <Broken title={title} error={failed} onRetry={() => void Promise.all([plate.refetch(), options.refetch(), ...queries.map((q) => q.refetch())])} />;
    if (!plate.data || jobs.length < jobCodes.length || !options.data) return <Loading title={title} />;
    opened.current = { plate: plate.data, jobs, options: options.data };
  }
  const start = opened.current;

  const reload = async () => {
    await Promise.all([plate.refetch(), ...queries.map((q) => q.refetch())]);
    opened.current = null;
    setRound((n) => n + 1);
  };
  // The parts as they are now, over the ones it opened with.
  const live = new Map([...partsOf(start.jobs), ...partsOf(jobs)]);
  return <StartEdit key={round} plate={start.plate} jobs={start.jobs} options={start.options} live={live} onReload={() => void reload()} />;
}

function StartEdit({ plate, jobs, options, live, onReload }: { plate: PlateDetail; jobs: JobView[]; options: PrintOptions; live: Map<string, PartView>; onReload: () => void }) {
  const [start] = useState((): Start => {
    const key = filamentKey({ material: plate.filament, colourName: plate.colourName });
    const known: Known[] = [];
    const parts = plate.parts.flatMap((pp) => {
      const job = jobs.find((j) => j.code === pp.jobCode);
      const part = job?.parts.find((p) => p.id === pp.partId);
      if (!job || !part) return [];
      // Each object's copy number: from where its code sits in the part's copies; extra copies after the quantity.
      const waiting = job.state === "active" && !part.rejected ? waitingNumbers(part) : [];
      const numbers = editNumbers(part.quantity, pp.objects, part.copies.map((c) => c.objectCode), waiting);
      known.push({ part, jobTitle: job.title, tab: key, pool: [...new Set([...numbers, ...waiting])] });
      return [{ id: part.id, copies: numbers, paint: pp.paint, matrices: pp.objects.map((o) => o.matrix) }];
    });
    return {
      plate,
      tabs: [{ key, material: plate.filament, colourName: plate.colourName, colourHex: plate.colourHex, parts, choices: choicesOf(plate), filaments: plate.filaments, merged: plate.filaments.length > 1 }],
      known,
      skipped: [],
    };
  });
  return <Builder start={start} options={options} live={live} onReload={onReload} />;
}

/** These are on a print already; editing one lets go of that print. */
const ON_A_PRINT: PlateDetail["status"][] = ["sending", "printing", "printed"];

function EditAnyway({ plate, onEdit }: { plate: PlateDetail; onEdit: () => void }) {
  const what = plate.status === "printed" ? "has already been printed" : plate.status === "sending" ? "is being sent to the printer" : "is printing right now";
  return (
    <Shell title={`Edit ${plate.code}`} scene>
      <EmptyState
        art="no-prints"
        size="l"
        title={`This plate ${what}`}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button kind="main" icon="pencil" onClick={onEdit}>
              Edit anyway
            </Button>
            <ButtonLink to={`/plates/${plate.code}`} icon="plate">
              Back to {plate.code}
            </ButtonLink>
          </div>
        }
      >
        You can still change it. Saving makes it a plate to slice and print again
        {plate.status === "printed" ? ", and its jobs go back in the queue" : ""}. {plate.status === "printed" ? "The print already made" : "The print on the printer goes on, and it"} stays in the history.
      </EmptyState>
    </Shell>
  );
}

function Refused({ plate }: { plate: PlateDetail }) {
  const why: Partial<Record<PlateDetail["status"], string>> = {
    cancelled: "It was taken apart, and its copies went back to waiting.",
  };
  return (
    <Shell title={`Edit ${plate.code}`} scene>
      <EmptyState
        art="error"
        size="l"
        title="This plate can't be changed"
        action={
          <ButtonLink to={`/plates/${plate.code}`} icon="plate">
            Back to {plate.code}
          </ButtonLink>
        }
      >
        {why[plate.status] ?? `It is ${PLATE_LABEL[plate.status].toLowerCase()}.`} Make a new plate instead.
      </EmptyState>
    </Shell>
  );
}

/* ---------- waiting and failing ---------- */

function Shell({ title, scene, children }: { title: string; scene?: boolean; children: ReactNode }) {
  return (
    <Page title={title} mono={/[A-Z]-[0-9A-Z]{4,}/.test(title)} scene={scene ? "plates" : undefined}>
      {children}
    </Page>
  );
}

function Loading({ title }: { title: string }) {
  return (
    <Shell title={title}>
      <EmptyState art="loading" size="l" title="Getting a clean bed" />
    </Shell>
  );
}

function Broken({ title, error, onRetry }: { title: string; error: Error; onRetry: () => void }) {
  const slicer = /slicer/i.test(error.message);
  return (
    <Shell title={title} scene>
      <EmptyState
        art="error"
        size="l"
        title={slicer ? "The slicer is not answering" : "Could not open the plate builder"}
        action={
          <Button kind="main" icon="refresh" onClick={onRetry}>
            Try again
          </Button>
        }
      >
        {error.message}
      </EmptyState>
    </Shell>
  );
}
