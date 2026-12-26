import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { useHomes } from "@client/lib/home";
import { useControlPlate, usePlateStatus, usePrinters, useRetryPlate, useSlicePlate, useSlicing } from "@client/lib/api";
import { Button, ButtonLink } from "@client/ui/button";
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { Dialog } from "@client/ui/overlay";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { PercentBar } from "@client/ui/progress";
import { Card } from "@client/ui/surface";
import { TONE_CLASS, type Tone } from "@client/ui/status";
import { useToast } from "@client/ui/toast";
import type { PlateDetail, PlateProgressView, PrinterView, SendInput } from "@shared/api";
import { relativeTime } from "@shared/format";

import { LiveCamera } from "../printers/camera";
import { Temperatures } from "../printers/temps";
import { SlicingCard } from "../sliced/slicing-card";
import { useOffer } from "./actions";
import { CAN_TAKE_APART, TakeApartDialog } from "../plates/take-apart-dialog";
import { Notice, SendDialog, SendOptionsDialog, sendFor, sliceAndSendWords } from "./send";
import { cannotSend, minutesLeft, objects, plainSliceError, printerProblem } from "./words";


/** Where the plate is up to, and the one thing to do about it. */
export function NowCard({ plate }: { plate: PlateDetail }) {
  const printers = usePrinters();
  const printer = printers.data?.find((p) => p.id === plate.printer.id);
  return (
    <Card className="flex flex-col">
      <div className="p-5 sm:p-6">
        <Body plate={plate} printer={printer} printersLoading={printers.isPending} />
      </div>
      {CAN_TAKE_APART.has(plate.status) && <TakeApart plate={plate} />}
    </Card>
  );
}

function Body({ plate, printer, printersLoading }: { plate: PlateDetail; printer: PrinterView | undefined; printersLoading: boolean }) {
  const homes = useHomes();
  const name = plate.printer.name;
  switch (plate.status) {
    case "draft":
      return <Draft plate={plate} printer={printer} printersLoading={printersLoading} />;
    case "slicing":
      return (
        <div className="flex flex-col gap-4">
          <Slicing plate={plate} />
          {plate.sendQueued && <Queued name={name} />}
        </div>
      );
    case "ready":
      return <Ready plate={plate} printer={printer} printersLoading={printersLoading} />;
    case "sending":
      return (
        <div className="flex flex-col gap-4">
          <Headline icon="send" tone="run" title={`Sending it to the ${name}`}>
            It starts by itself once the file is there.
          </Headline>
          <Marching tone="run" label="Sending" />
          <Controls plate={plate} paused={false} sending />
        </div>
      );
    case "printing":
      return <Printing plate={plate} printer={printer} />;
    case "failed":
      return <Failed plate={plate} />;
    case "printed":
      return (
        <Headline icon="check" tone="done" title="Printed">
          {plate.finishedAt ? `Finished ${relativeTime(plate.finishedAt)}. ` : ""}
          Its {objects(plate.objectCount)} count as printed.
        </Headline>
      );
    case "cancelled":
      return (
        <div className="flex flex-col items-start gap-4">
          <Headline icon="x" tone="off" title="Taken apart">
            Its copies went back to waiting. Make a new plate from {homes.admin ? "All prints" : "the Slicer"}.
          </Headline>
          <ButtonLink to={homes.prints.to} icon={homes.admin ? "table" : "layers"} size="s">
            Go to {homes.prints.label === "Slicer" ? "the Slicer" : homes.prints.label}
          </ButtonLink>
        </div>
      );
  }
}

/** "Send to print" was asked for: it goes by itself once sliced. */
function Queued({ name, now }: { name: string; now?: boolean }) {
  return (
    <p className="flex items-start gap-2 text-[0.88rem] font-medium leading-snug text-plan-deep">
      <PixelIcon name="send" size={14} className="mt-[2px] flex-none" />
      {now ? `Sliced. Sending it to the ${name} now.` : `Goes to the ${name} as soon as it is sliced.`}
    </p>
  );
}

/**
 * Saved from the plate builder without slicing. Slice it to see its layers
 * (the main thing to do), or slice it and send it straight to its printer.
 */
function Draft({ plate, printer, printersLoading }: { plate: PlateDetail; printer: PrinterView | undefined; printersLoading: boolean }) {
  const toast = useToast();
  const slice = useSlicePlate();
  const [asking, setAsking] = useState(false);
  const name = plate.printer.name;
  const blocked = plate.demo ? "A demo plate is never sent to a printer." : printersLoading ? null : cannotSend(printer, name);

  const start = (send?: SendInput) =>
    // A promise, not mutate's callbacks: once it is slicing this card shows something else.
    slice.mutateAsync({ code: plate.code, send }).then(
      () => {
        cheerBuddy();
        toast.say(send ? `Slicing ${plate.name}. It goes to the ${name} as soon as it is done.` : `Slicing ${plate.name}.`);
        setAsking(false);
      },
      (error: unknown) => {
        sadBuddy();
        if (!send) toast.oops(error);
      },
    );

  const ask = () => {
    slice.reset();
    setAsking(true);
  };
  useOffer("slice", { label: "Slice", run: () => void start() });
  useOffer("send", { label: "Send to print", run: ask, blocked });

  return (
    <div className="flex flex-col gap-4">
      <Headline icon="note" tone="wait" title="Not sliced yet">
        It is saved, and its copies are kept for it. Slice it to look through its layers, then send it to the {name}.
      </Headline>
      <div className="flex flex-wrap gap-2.5">
        <Button kind="main" size="l" icon="layers" busy={slice.isPending && !asking && "Starting"} onClick={() => void start()} className="max-sm:w-full">
          Slice
        </Button>
        <Button size="l" icon="send" disabled={Boolean(blocked) || slice.isPending} title={blocked ?? undefined} onClick={ask} className="max-sm:w-full">
          Send to print
        </Button>
      </div>
      {blocked && (
        <p className="flex items-start gap-2 text-[0.86rem] leading-snug text-quiet">
          <PixelIcon name="info" size={12} className="mt-[3px] flex-none" />
          {blocked}
        </p>
      )}
      <SendOptionsDialog
        open={asking}
        onClose={() => setAsking(false)}
        {...sliceAndSendWords(name)}
        plate={sendFor(plate)}
        printer={printer}
        busy={slice.isPending && "Starting"}
        error={asking ? slice.error : null}
        problem={printerProblem(printer, name)}
        onSend={(options) => void start(options)}
      />
    </div>
  );
}

/** Its critter at work, the slicer's own progress, and the time so far. A seeded demo plate only pretends. */
function Slicing({ plate }: { plate: PlateDetail }) {
  const slicing = useSlicing(plate.code, true);
  if (slicing.data?.state === "demo") {
    return (
      <Headline icon="refresh" tone="plan" title="Slicing, in pretend">
        A demo plate: it is not really in the slicer. Use Slice it for a preview on the left to slice it for real.
      </Headline>
    );
  }
  // A demo plate past its first revision was asked to be sliced for real (see sliceDemo on the server).
  return <SlicingCard code={plate.code} seed={plate.id} slicing={slicing.data} again={plate.revision > 1 && !plate.demo} compact />;
}

/** A tinted square with an icon, a title and a line under it. */
function Headline({ icon, tone, title, aside, children }: { icon: IconName; tone: Tone; title: string; aside?: ReactNode; children?: ReactNode }) {
  const t = TONE_CLASS[tone];
  return (
    <div className="flex items-start gap-3.5">
      <span className={`px grid size-10 flex-none place-items-center [--px-c:transparent] ${t.wash} ${t.text}`}>
        <PixelIcon name={icon} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-[1.15rem] font-bold leading-tight">{title}</h2>
        {children && <p className="mt-1 text-[0.92rem] leading-snug text-quiet">{children}</p>}
      </div>
      {aside}
    </div>
  );
}

/** Something is under way with no telling how far: an inked tube of crawling hatching. */
function Marching({ tone, label }: { tone: "plan" | "run"; label: string }) {
  return <span role="progressbar" aria-label={label} className={`hatch crawl block h-[12px] rounded-full border-[1.5px] border-ink ${tone === "plan" ? "bg-plan" : "bg-run"}`} />;
}

function Ready({ plate, printer, printersLoading }: { plate: PlateDetail; printer: PrinterView | undefined; printersLoading: boolean }) {
  const [sending, setSending] = useState(false);
  const name = plate.printer.name;
  const problem = printersLoading ? null : printerProblem(printer, name);
  useOffer("send", plate.demo ? null : { label: `Send to the ${name}`, run: () => setSending(true) });
  return (
    <div className="flex flex-col gap-4">
      <Headline icon="plate" tone="plan" title={plate.demo ? (plate.hasFile ? "Sliced for a preview" : "A demo plate") : "Ready to print"}>
        {plate.demo
          ? plate.hasFile
            ? "Look through its layers on the left. A demo plate is never sent to a printer."
            : "It was never really sliced. Use Slice it for a preview on the left to see its layers. A demo plate is never sent to a printer."
          : plate.hasFile
            ? `Send it to the ${name}, or download the file and print it from a USB stick.`
            : `Send it to the ${name} when the bed is clear.`}
      </Headline>
      {plate.sendQueued && <Queued name={name} now />}
      {plate.sendError && !plate.sendQueued && (
        <Notice tone="back" title="It was sliced, but not sent">
          {plate.sendError}
        </Notice>
      )}
      {problem && !plate.demo && (
        <p className="flex items-start gap-2 text-[0.86rem] leading-snug text-run-deep">
          <PixelIcon name="info" size={12} className="mt-[3px] flex-none" />
          {problem}
        </p>
      )}
      {!plate.demo && (
        <>
          <Button kind="main" size="l" icon="send" onClick={() => setSending(true)} className="self-start max-sm:w-full">
            Send to the {name}
          </Button>
          <SendDialog plate={plate} printer={printer} open={sending} onClose={() => setSending(false)} />
        </>
      )}
    </div>
  );
}

function Printing({ plate, printer }: { plate: PlateDetail; printer: PrinterView | undefined }) {
  const live = printer?.live;
  // The printer's own news is fresher, but only if it is printing this plate.
  const ours = live?.connection === "online" && plate.taskName && live.subtask === plate.taskName ? live : null;
  const progress: PlateProgressView | null = ours
    ? {
        percent: ours.percent,
        layer: ours.layer,
        totalLayers: ours.totalLayers,
        remainingMinutes: ours.remainingMinutes,
      }
    : plate.progress;
  const paused = ours?.gcodeState === "PAUSE";
  const percent = progress?.percent;
  const left = minutesLeft(progress?.remainingMinutes);
  const name = plate.printer.name;
  // Its camera, only for a print sent from here that the printer is not known to have swapped for another.
  const watchable = Boolean(printer?.configured && plate.taskName && !(live?.subtask && live.subtask !== plate.taskName));

  return (
    <div className="flex flex-col gap-4">
      <Headline
        icon={paused ? "pause" : "printer"}
        tone="run"
        title={paused ? `Paused on the ${name}` : `Printing on the ${name}`}
        aside={percent != null && <span className="tnum font-hand text-[2rem] leading-none">{Math.round(percent)}%</span>}
      >
        {progress ? null : plate.taskName ? "Waiting for news from the printer." : "Marked as printing by hand. Change the status when it is done."}
      </Headline>
      {progress && (
        <div className="flex flex-col gap-2">
          <PercentBar percent={percent ?? 0} />
          <p className="tnum flex flex-wrap justify-between gap-x-4 font-mono text-[0.82rem] text-quiet">
            <span>{progress.layer != null && progress.totalLayers ? `Layer ${progress.layer} of ${progress.totalLayers}` : "Getting started"}</span>
            {left && <span>{left}</span>}
          </p>
        </div>
      )}
      {watchable && printer && (
        <div className="px relative aspect-video overflow-hidden bg-well [--px-c:var(--color-rule)]">
          <LiveCamera key={plate.code} printer={printer} plate={plate.code} poster />
        </div>
      )}
      {ours && printer && <Temperatures live={ours} model={printer.model} />}
      <Controls plate={plate} paused={paused} />
    </div>
  );
}

/** Pause, resume and stop: they go to the printer itself. */
function Controls({ plate, paused, sending }: { plate: PlateDetail; paused: boolean; sending?: boolean }) {
  const toast = useToast();
  const control = useControlPlate();
  const [stopping, setStopping] = useState(false);
  const tell = (action: "pause" | "resume" | "stop", words: string) =>
    // A promise, not mutate's callbacks: stopping turns the plate to failed, which takes these buttons away.
    control.mutateAsync({ code: plate.code, action }).then(
      () => {
        toast.say(words);
        setStopping(false);
      },
      (error: unknown) => toast.oops(error),
    );
  const busy = control.isPending ? control.variables?.action : null;
  useOffer(
    paused ? "resume" : "pause",
    sending
      ? null
      : {
          label: paused ? "Resume" : "Pause",
          run: () => void tell(paused ? "resume" : "pause", paused ? "Carrying on." : "Pausing the print."),
        },
  );
  useOffer("stop", { label: "Stop", run: () => setStopping(true) });

  return (
    <div className="flex flex-wrap gap-2.5">
      {!sending && (
        <Button
          size="s"
          icon={paused ? "play" : "pause"}
          busy={(busy === "pause" || busy === "resume") && "One moment"}
          onClick={() => void tell(paused ? "resume" : "pause", paused ? "Carrying on." : "Pausing the print.")}
        >
          {paused ? "Resume" : "Pause"}
        </Button>
      )}
      <Button size="s" kind="danger" icon="stop" onClick={() => setStopping(true)}>
        Stop
      </Button>
      <Dialog
        open={stopping}
        onClose={() => setStopping(false)}
        title="Stop this print?"
        footer={
          <>
            <Button onClick={() => setStopping(false)}>Keep printing</Button>
            <Button kind="danger" icon="stop" busy={busy === "stop" && "Stopping"} onClick={() => void tell("stop", `Stopped ${plate.code}.`)}>
              Stop the print
            </Button>
          </>
        }
      >
        <p className="text-quiet">A stopped print cannot carry on later. The plate is marked as failed and its copies go back to waiting.</p>
      </Dialog>
    </div>
  );
}

function Failed({ plate }: { plate: PlateDetail }) {
  const toast = useToast();
  const retry = useRetryPlate();
  const status = usePlateStatus();
  // With a sliced file (or a printer's complaint) the slicer did its part, so it was the print that failed.
  const printFailed = plate.hasFile || plate.printError !== null;
  const again = () =>
    void retry.mutateAsync(plate.code).then(
      (after) => toast.say(after.status === "ready" ? `${plate.code} is ready to print again.` : `Slicing ${plate.code} again.`),
      (error: unknown) => toast.oops(error),
    );
  useOffer("retry", {
    label: printFailed ? "Make it ready again" : "Slice it again",
    run: again,
  });
  // It came off the printer fine after all (a false alarm, or finished by hand): count it as printed.
  const printedAfterAll = () =>
    status.mutate(
      { code: plate.code, status: "printed" },
      { onSuccess: () => toast.say(`${plate.code} is marked as printed.`), onError: (error) => toast.oops(error) },
    );
  const raw = printFailed ? null : [plate.error, plate.errorDetail].filter(Boolean).join("\n");
  return (
    <div className="flex flex-col items-start gap-4">
      <Headline icon="warning" tone="back" title={printFailed ? "The print failed" : "Slicing failed"}>
        {printFailed ? (plate.printError ?? "Clear the bed, then print it again.") : plainSliceError(plate.error, plate.errorDetail)} Until then, its copies count as waiting.
      </Headline>
      <div className="flex flex-wrap gap-3">
        <Button icon="refresh" busy={retry.isPending && "Trying again"} onClick={again}>
          {printFailed ? "Make it ready again" : "Slice it again"}
        </Button>
        {printFailed && (
          <Button icon="check" busy={status.isPending && "Marking"} onClick={printedAfterAll} title="It came off the printer fine: its copies count as printed">
            It printed fine
          </Button>
        )}
      </div>
      {raw && (
        <details className="group w-full min-w-0">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[0.86rem] font-semibold text-quiet hover:text-text [&::-webkit-details-marker]:hidden">
            <PixelIcon name="right" size={12} className="transition-transform group-open:rotate-90" />
            What the slicer said
          </summary>
          <pre className="px mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words bg-well p-3 font-mono text-[0.8rem] leading-relaxed text-quiet">{raw}</pre>
        </details>
      )}
    </div>
  );
}

/** Not printing it after all: the plate is deleted and its copies go back to waiting. Asks first, then leaves the page. */
function TakeApart({ plate }: { plate: PlateDetail }) {
  const go = useNavigate();
  const homes = useHomes();
  const [asking, setAsking] = useState(false);
  useOffer("takeApart", { label: "Delete plate…", run: () => setAsking(true) });
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-rule bg-well px-5 py-3 sm:px-6">
      <span className="text-[0.84rem] text-quiet">Not printing it after all?</span>
      <Button kind="danger" size="s" icon="trash" onClick={() => setAsking(true)}>
        Delete plate
      </Button>
      <TakeApartDialog plate={plate} open={asking} onClose={() => setAsking(false)} onDone={() => void go(homes.plates.to, { replace: true })} />
    </div>
  );
}
