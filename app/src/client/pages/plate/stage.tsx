import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";

import { filamentsWords } from "@client/ui/part-thumb";
import { useSliceDemo, useSlicing } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { PercentBar } from "@client/ui/progress";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Tabs } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import type { PlateDetail } from "@shared/api";

import { PlatePicture } from "../plates/plate-picture";
import { SlicingCard } from "../sliced/slicing-card";

const BedView = lazy(() => import("./bed-view"));
import { usePlateColour } from "./plate-colour";

const SlicedView = lazy(() => import("@client/ui/sliced-view"));

type View = "model" | "sliced";

/**
 * The plate, big, two ways: the models where they sit (Model), or the
 * sliced toolpaths to look through layer by layer (Sliced, the first thing
 * shown once there is a file). A demo plate, never really sliced, can be
 * sliced here for a preview.
 */
export function PlateStage({ plate }: { plate: PlateDetail }) {
  const [view, setView] = useState<View>(plate.hasFile ? "sliced" : "model");
  // The sliced lines in the colour the print settings say, as the 3D model is.
  const colour = usePlateColour(plate);
  // Asks once on arrival for a demo plate (a preview may be under way), and every second while slicing.
  const slicing = useSlicing(plate.code, plate.status === "slicing" || (plate.demo && !plate.hasFile));
  const sliceDemo = useSliceDemo();
  const toast = useToast();

  // A slice that finishes while you watch: show it.
  const had = useRef(plate.hasFile);
  useEffect(() => {
    if (plate.hasFile && !had.current) setView("sliced");
    had.current = plate.hasFile;
  }, [plate.hasFile]);

  const previewing = slicing.data && ["waiting", "slicing"].includes(slicing.data.state) && plate.status !== "slicing";
  const canSliceDemo = plate.demo && !plate.hasFile && plate.status !== "cancelled" && !previewing && !(plate.status === "slicing" && slicing.data?.state !== "demo");

  const slice = () => {
    setView("sliced");
    sliceDemo.mutate(plate.code, {
      onSuccess: () => {
        cheerBuddy();
        toast.say(`Slicing ${plate.code} for a preview. It stays a demo plate.`);
      },
      onError: (error) => {
        sadBuddy();
        toast.oops(error);
      },
    });
  };

  return (
    <div className="flex size-full min-h-[inherit] flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-text/10 bg-card px-3 py-2">
        <Tabs
          label="Show the plate as"
          size="s"
          value={view}
          onChange={setView}
          items={[
            { value: "model", label: "Model" },
            { value: "sliced", label: plate.status === "slicing" && slicing.data?.state === "slicing" ? `Sliced · ${Math.round(slicing.data.percent ?? 0)}%` : "Sliced" },
          ]}
        />
        {canSliceDemo && view === "model" && (
          <Button size="s" icon="layers" busy={sliceDemo.isPending && "Starting"} onClick={slice}>
            Slice it for a preview
          </Button>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        {view === "model" ? (
          <ModelStage plate={plate} />
        ) : plate.hasFile ? (
          <Suspense fallback={<Middle><EmptyState art="loading" title="Opening the preview" size="s" /></Middle>}>
            <div className="squared absolute inset-0">
              <SlicedView
                code={plate.code}
                fileKey={`${plate.revision}:${plate.slicedAt ?? ""}`}
                bed={plate.printer.bed}
                colourHex={colour}
                filament={filamentsWords(plate.filaments)}
                seconds={plate.seconds}
                grams={plate.grams}
                compact
              />
            </div>
          </Suspense>
        ) : previewing ? (
          <Middle>
            <div className="px w-[min(30rem,100%)] bg-card p-5">
              <SlicingCard code={plate.code} seed={plate.id} slicing={slicing.data} compact />
            </div>
          </Middle>
        ) : plate.status === "slicing" && slicing.data?.state !== "demo" ? (
          <Middle>
            <div className="flex w-[min(20rem,100%)] flex-col items-center gap-3">
              <EmptyState art="loading" title="Slicing it now" size="s" className="!py-0">
                The layers show here as soon as it is done.
              </EmptyState>
              <PercentBar percent={slicing.data?.state === "slicing" ? (slicing.data.percent ?? 0) : 0} className="w-full" />
            </div>
          </Middle>
        ) : canSliceDemo ? (
          <Middle>
            <EmptyState
              art="no-results"
              title="A demo plate, never sliced"
              size="s"
              action={
                <Button kind="main" icon="layers" busy={sliceDemo.isPending && "Starting"} onClick={slice}>
                  Slice it for a preview
                </Button>
              }
            >
              Its weight and time are made up. Slice it for real to look through its layers. It stays a demo plate, so the printer still turns it away.
            </EmptyState>
          </Middle>
        ) : (
          <Middle>
            <EmptyState art="no-results" title={plate.status === "draft" ? "Not sliced yet" : "Nothing sliced to show"} size="s">
              {plate.status === "draft"
                ? "Slice it, and its layers show here."
                : plate.status === "failed"
                  ? "Slicing failed. The reason is on the right."
                  : plate.status === "cancelled"
                    ? "It was taken apart."
                    : "There is no sliced file for this plate."}
            </EmptyState>
          </Middle>
        )}
      </div>
    </div>
  );
}

function Middle({ children }: { children: ReactNode }) {
  return <div className="squared absolute inset-0 grid place-items-center overflow-auto p-4">{children}</div>;
}

/**
 * The models where they sit. Its picture shows at once; the real thing,
 * which you can turn round, takes its place once it has loaded. If it cannot
 * (a model is gone, no 3D on this computer) the picture stays.
 */
function ModelStage({ plate }: { plate: PlateDetail }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const fail = (error: unknown) => {
    console.warn(`Could not show ${plate.code} in 3D:`, error);
    setState("failed");
  };
  return (
    <div className="absolute inset-0">
      {state !== "ready" && <PlatePicture plate={plate} />}
      {state !== "failed" && (
        <Quietly onFail={fail}>
          <Suspense>
            <div
              role="img"
              aria-label={`${plate.code} in 3D. Drag to look round it.`}
              className={`absolute inset-0 cursor-grab active:cursor-grabbing ${state === "ready" ? "motion-safe:animate-[px-rise_220ms_ease-out]" : "opacity-0"}`}
            >
              <BedView plate={plate} onReady={() => setState("ready")} onFail={fail} />
            </div>
          </Suspense>
        </Quietly>
      )}
      {state === "ready" && <p className="pointer-events-none absolute bottom-2.5 right-3 text-[0.76rem] font-medium text-faint">Drag to turn it round</p>}
    </div>
  );
}

/** Keep a drawing that breaks from taking the page with it. */
class Quietly extends Component<{ onFail: (error: unknown) => void; children: ReactNode }, { broke: boolean }> {
  state = { broke: false };
  static getDerivedStateFromError() {
    return { broke: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onFail(error);
  }
  render() {
    return this.state.broke ? null : this.props.children;
  }
}
