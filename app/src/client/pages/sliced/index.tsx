import { useQueries } from "@tanstack/react-query";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { useHomes } from "@client/lib/home";
import { RequestError, keys, request, useSlicePlate, useSlicing } from "@client/lib/api";
import { PlateBadge } from "@client/ui/badge";
import { Button, ButtonLink } from "@client/ui/button";
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { FilamentChip } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Page } from "@client/ui/shell";
import { PLATE_LABEL } from "@client/ui/status";
import { Card } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import type { PlateDetail } from "@shared/api";
import { formatDuration, formatGrams } from "@shared/format";

import { Notice } from "../plate/send";
import { objects, plainSliceError } from "../plate/words";
import { SliceWord, SlicingCard } from "./slicing-card";

import { usePlateColour } from "../plate/plate-colour";

const SlicedView = lazy(() => import("@client/ui/sliced-view"));

/*
 * Plates being sliced, one tab per plate. The plate builder now slices in
 * place, but links here still work.
 * While a plate slices, its tab shows its critter and a bar; once it is
 * done, the sliced preview takes its place, to turn round and look through
 * layer by layer before it is sent.
 *
 *   /plates/sliced?plates=P-AAAAA,P-BBBBB
 */
export default function SlicedPage() {
  const [params] = useSearchParams();
  const homes = useHomes();
  const codes = useMemo(
    () => [...new Set((params.get("plates") ?? "").split(",").map((s) => s.trim().toUpperCase()).filter((s) => /^P-[0-9A-Z]{4,}$/.test(s)))].slice(0, 12),
    [params],
  );
  if (codes.length === 0) {
    return (
      <Page title="Sliced plates" kicker={back} scene="plates">
        <Card className="p-6">
          <EmptyState
            art="no-results"
            title="No plates to show"
            action={
              <ButtonLink to={homes.plates.to} icon="plate">
                {homes.admin ? "See all plates" : "Go to the Slicer"}
              </ButtonLink>
            }
          >
            Make a plate{homes.admin ? " from All prints" : ""}, then press Slice. It shows here while it slices.
          </EmptyState>
        </Card>
      </Page>
    );
  }
  return <Results key={codes.join()} codes={codes} />;
}

/** Back to Plates for an admin, to the Slicer for a maker. */
function Back() {
  const { plates } = useHomes();
  return (
    <Link to={plates.to} className="inline-flex items-center gap-1 text-quiet no-underline hover:text-text">
      <PixelIcon name="left" size={12} />
      {plates.label}
    </Link>
  );
}
const back = <Back />;

function Results({ codes }: { codes: string[] }) {
  const queries = useQueries({
    queries: codes.map((code) => ({ queryKey: keys.plate(code), queryFn: () => request<PlateDetail>(`/plates/${encodeURIComponent(code)}`) })),
  });
  const [tab, setTab] = useState(codes[0]!);
  const plates = queries.map((q) => q.data);
  useCheerOnFinish(plates);

  const known = plates.filter(Boolean) as PlateDetail[];
  const slicing = known.some((p) => p.status === "slicing");
  const failed = known.length > 0 && known.every((p) => p.status === "failed" && !p.hasFile);
  const drafts = known.length > 0 && known.every((p) => p.status === "draft");
  const many = codes.length > 1;
  const title = slicing
    ? many
      ? "Slicing your plates"
      : "Slicing your plate"
    : failed
      ? "Slicing failed"
      : drafts
        ? "Not sliced yet"
        : known.length < codes.length
          ? "Sliced plates"
          : "Sliced";
  const at = codes.indexOf(tab);
  const query = queries[at]!;

  return (
    <Page
      title={title}
      kicker={back}
      scene="plates"
      lead={
        slicing
          ? `${many ? "Each plate is sliced in turn." : "This takes a moment."} The preview shows up here when it is done, so you can check it layer by layer.`
          : drafts
            ? "Saved, but not sliced. Slice it to look through its layers before it prints."
            : "Turn it round, zoom in, and drag through the layers on the right to check it before it prints."
      }
    >
      {many && (
        <div className="mb-4 max-w-full overflow-x-auto pb-1">
          <Tabs
            label="Plates"
            value={tab}
            onChange={setTab}
            items={codes.map((code, i) => ({ value: code, label: <TabLabel code={code} plate={plates[i]} /> }))}
          />
        </div>
      )}
      {query.data ? (
        <Result key={tab} plate={query.data} />
      ) : query.error ? (
        <Card className="p-6">
          <EmptyState art="error" title={query.error instanceof RequestError && query.error.status === 404 ? `There is no plate ${tab}` : `Could not get ${tab}`}>
            {query.error.message}
          </EmptyState>
        </Card>
      ) : (
        <Card className="grid h-[clamp(320px,60vh,640px)] place-items-center">
          <EmptyState art="loading" title="Getting the plate" size="s" />
        </Card>
      )}
    </Page>
  );
}

/** The name, the code under it, and where it is up to in words: "42%", "Sliced", "Failed". */
function TabLabel({ code, plate }: { code: string; plate: PlateDetail | undefined }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="flex flex-col items-start leading-[1.1]">
        {plate && <span className="max-w-[12rem] truncate text-[0.84rem]">{plate.name}</span>}
        <span className={plate ? "font-mono text-[0.68rem] font-medium text-faint" : "font-mono text-[0.84rem]"}>{code}</span>
      </span>
      <SliceWord plate={plate} />
    </span>
  );
}

/** The buddy cheers when a plate finishes slicing on this page, and is sad if one fails. */
function useCheerOnFinish(plates: Array<PlateDetail | undefined>) {
  const toast = useToast();
  const seen = useRef(new Map<string, string>());
  useEffect(() => {
    for (const plate of plates) {
      if (!plate) continue;
      const before = seen.current.get(plate.code);
      seen.current.set(plate.code, plate.status);
      if (before !== "slicing" || plate.status === "slicing") continue;
      if (plate.status === "ready") {
        cheerBuddy();
        toast.say(plate.sendQueued ? `${plate.name} is sliced. Sending it to the ${plate.printer.name}.` : `${plate.name} is sliced. Have a look round it.`);
      } else if (plate.status === "failed") {
        sadBuddy();
        toast.oops(`${plate.name} could not be sliced.`);
      }
    }
  });
}

function Result({ plate }: { plate: PlateDetail }) {
  const slicing = useSlicing(plate.code, plate.status === "slicing");
  const colour = usePlateColour(plate);

  if (plate.status === "slicing") {
    return (
      <Card className="mx-auto max-w-[40rem] p-5 sm:p-7">
        <SlicingCard code={plate.code} seed={plate.id} slicing={slicing.data} again={plate.revision > 1} />
        <PlateLine plate={plate} />
      </Card>
    );
  }

  if (plate.status === "draft") return <Draft plate={plate} />;

  if (plate.status === "failed" && !plate.hasFile) {
    const raw = [plate.error, plate.errorDetail].filter(Boolean).join("\n");
    return (
      <Card className="mx-auto max-w-[40rem] p-5 sm:p-7">
        <EmptyState
          art="error"
          title={`${plate.name} could not be sliced`}
          action={
            plate.editable && (
              <ButtonLink to={`/plates/${plate.code}/edit`} kind="main" icon="pencil">
                Edit and try again
              </ButtonLink>
            )
          }
        >
          {plainSliceError(plate.error, plate.errorDetail)}
        </EmptyState>
        {raw && (
          <details className="group mt-2 min-w-0">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[0.86rem] font-semibold text-quiet hover:text-text [&::-webkit-details-marker]:hidden">
              <PixelIcon name="right" size={12} className="transition-transform motion-reduce:transition-none group-open:rotate-90" />
              What the slicer said
            </summary>
            <pre className="px mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words bg-well p-3 font-mono text-[0.8rem] leading-relaxed text-quiet">{raw}</pre>
          </details>
        )}
      </Card>
    );
  }

  if (!plate.hasFile) {
    return (
      <Card className="mx-auto max-w-[40rem] p-6">
        <EmptyState
          art="no-results"
          title={`${plate.name} has no sliced file`}
          action={
            <ButtonLink to={`/plates/${plate.code}`} icon="plate">
              Open plate
            </ButtonLink>
          }
        >
          It is {PLATE_LABEL[plate.status].toLowerCase()}, but there is nothing to preview.
        </EmptyState>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {plate.status === "ready" && plate.sendError && (
        <Notice tone="back" title="It was sliced, but not sent">
          {plate.sendError}
        </Notice>
      )}
      <Card className="squared relative h-[clamp(400px,calc(100dvh-17rem),820px)] overflow-hidden !bg-well">
        <Suspense
          fallback={
            <div className="grid size-full place-items-center">
              <EmptyState art="loading" title="Opening the preview" size="s" />
            </div>
          }
        >
          <SlicedView
            code={plate.code}
            fileKey={`${plate.revision}:${plate.slicedAt ?? ""}`}
            bed={plate.printer.bed}
            colourHex={colour}
            filament={`${plate.filament}, ${plate.colourName}`}
            seconds={plate.seconds}
            grams={plate.grams}
          />
        </Suspense>
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <PlateLine plate={plate} />
        <div className="flex flex-wrap gap-2.5 max-sm:w-full">
          {plate.editable && (
            <ButtonLink to={`/plates/${plate.code}/edit`} icon="pencil" className="max-sm:flex-1">
              Edit plate
            </ButtonLink>
          )}
          <ButtonLink to={`/plates/${plate.code}`} kind="main" icon="plate" className="max-sm:flex-1">
            Open plate
          </ButtonLink>
        </div>
      </div>
    </div>
  );
}

/** Saved without slicing: slice it here, or open it. */
function Draft({ plate }: { plate: PlateDetail }) {
  const toast = useToast();
  const slice = useSlicePlate();
  return (
    <Card className="mx-auto max-w-[40rem] p-5 sm:p-7">
      <EmptyState
        art="queue-empty"
        title={`${plate.name} is not sliced yet`}
        action={
          <span className="flex flex-wrap justify-center gap-2.5">
            <ButtonLink to={`/plates/${plate.code}`} icon="plate">
              Open plate
            </ButtonLink>
            <Button
              kind="main"
              icon="layers"
              busy={slice.isPending && "Starting"}
              onClick={() =>
                slice.mutate(
                  { code: plate.code },
                  {
                    onSuccess: () => toast.say(`Slicing ${plate.name}.`),
                    onError: (error) => {
                      sadBuddy();
                      toast.oops(error);
                    },
                  },
                )
              }
            >
              Slice
            </Button>
          </span>
        }
      >
        It was saved from the plate builder. Slice it to look through its layers here.
      </EmptyState>
      <PlateLine plate={plate} />
    </Card>
  );
}

/** What is on it and what it takes, in one line. */
function PlateLine({ plate }: { plate: PlateDetail }) {
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-[0.88rem] text-quiet">
      <PlateBadge status={plate.status} size="s" />
      <span className="flex flex-col leading-tight">
        <span className="font-semibold text-text">{plate.name}</span>
        <span className="font-mono text-[0.78rem]">{plate.code}</span>
      </span>
      <span>
        {objects(plate.objectCount)} on the {plate.printer.name}
      </span>
      <FilamentChip material={plate.filament} colourName={plate.colourName} colourHex={plate.colourHex} />
      {plate.seconds != null && plate.status !== "slicing" && (
        <span className="tnum inline-flex items-center gap-1 font-mono text-[0.82rem]">
          <PixelIcon name="clock" size={12} />
          {formatDuration(plate.seconds)}
        </span>
      )}
      {plate.grams != null && plate.status !== "slicing" && (
        <span className="tnum inline-flex items-center gap-1 font-mono text-[0.82rem]">
          <PixelIcon name="weight" size={12} />
          {formatGrams(plate.grams)}
        </span>
      )}
      {plate.sendQueued && (plate.status === "slicing" || plate.status === "ready") && (
        <span className="inline-flex items-center gap-1 font-medium text-plan-deep">
          <PixelIcon name="send" size={12} />
          {plate.status === "ready" ? `Sending it to the ${plate.printer.name}` : `Goes to the ${plate.printer.name} once sliced`}
        </span>
      )}
    </div>
  );
}
