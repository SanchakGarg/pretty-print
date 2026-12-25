import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";

import {
  RequestError,
  plateFileUrl,
  usePlate,
  usePlateStatus,
  usePrinters,
  useSlicePlate,
} from "@client/lib/api";
import { useHomes } from "@client/lib/home";
import { cheerBuddy, sadBuddy } from "@client/ui/creature";
import { PlateBadge, Tag } from "@client/ui/badge";
import { Button, ButtonLink } from "@client/ui/button";
import { useContextMenu } from "@client/ui/context-menu";
import { PixelIcon } from "@client/ui/pixel/icons";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Select, type Option } from "@client/ui/select";
import { Page } from "@client/ui/shell";
import { PLATE_LABEL, PLATE_TONE, TONE_CLASS } from "@client/ui/status";
import { Card, Section, Skeleton } from "@client/ui/surface";
import { useToast } from "@client/ui/toast";
import type { PlateDetail } from "@shared/api";
import type { SettablePlateStatus } from "@shared/status";

import { FailPlateDialog } from "../plates/fail-plate";
import { platePageMenu } from "../plates/menu";
import { keepPrinterPicture } from "../plates/printer-picture";
import { PlateFacts } from "./facts";
import { NowCard } from "./now";
import { PlateObjects } from "./objects";
import { PrintAgainButton, usePrintAgainFlow } from "./print-again";
import { PlateActs, useOffer, type Offers } from "./actions";
import { PlateName } from "./rename";
import { SendDialog, SendOptionsDialog, sendFor, sliceAndSendWords } from "./send";
import { cannotSend, printerProblem } from "./words";
import { PlateStage } from "./stage";
import { objects } from "./words";

/** Back to Plates for an admin, to the Slicer for a maker. */
function Back() {
  const { plates } = useHomes();
  return (
    <Link
      to={plates.to}
      className="inline-flex items-center gap-1 text-quiet no-underline hover:text-text"
    >
      <PixelIcon name="left" size={12} />
      {plates.label}
    </Link>
  );
}
const back = <Back />;

/** One plate: its name over its code, the thing in 3D, what is on it, where it is up to, and what to do next. */
export default function PlatePage() {
  const { code = "" } = useParams();
  const homes = useHomes();
  const plate = usePlate(code);
  const shown = code.toUpperCase();

  if (plate.data) return <Plate plate={plate.data} />;

  if (plate.error) {
    const gone =
      plate.error instanceof RequestError &&
      (plate.error.status === 404 || plate.error.status === 400);
    return (
      <Page title="Plate" kicker={back} scene="plates">
        <Card className="p-6">
          {gone ? (
            <EmptyState
              art="no-results"
              title={`There is no plate ${shown}`}
              action={
                <ButtonLink to={homes.plates.to} icon="plate">
                  {homes.admin ? "See all plates" : "Go to the Slicer"}
                </ButtonLink>
              }
            >
              The code may have a typo, or the link is from somewhere else.
              Plate codes look like P-4HD2Q.
            </EmptyState>
          ) : (
            <EmptyState
              art="error"
              title="Could not get this plate"
              action={
                <Button
                  icon="refresh"
                  busy={plate.isFetching && "Trying"}
                  onClick={() => void plate.refetch()}
                >
                  Try again
                </Button>
              }
            >
              {plate.error.message}
            </EmptyState>
          )}
        </Card>
      </Page>
    );
  }

  return (
    <Page
      title={shown}
      mono
      kicker={back}
      scene="plates"
      lead="Getting the plate…"
    >
      <div
        className="grid gap-5 lg:grid-cols-2"
        aria-busy
      >
        <Card className="grid h-[clamp(260px,68vw,440px)] place-items-center !bg-well sm:h-[clamp(460px,62vh,720px)] lg:col-span-2">
          <EmptyState art="loading" title="Laying out the plate" size="s" />
        </Card>
        <Card className="flex flex-col gap-3 p-6">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="mt-2 h-10 w-40" />
        </Card>
        <Card className="flex flex-col gap-3 p-6">
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </Card>
      </div>
    </Page>
  );
}

/** Plates on their way to a printer: these get their printer pictures drawn if they have none. */
const ON_THE_WAY = new Set(["draft", "slicing", "ready", "failed"]);

function Plate({ plate }: { plate: PlateDetail }) {
  const prints = new Set(plate.items.map((i) => i.jobCode)).size;
  // Older plates have no picture for the printer's screen: draw it quietly now, from the models this page loads anyway.
  useEffect(() => {
    if (ON_THE_WAY.has(plate.status)) void keepPrinterPicture(plate);
  }, [plate.code, plate.revision, plate.status, plate.hasPrinterPicture]);
  // Right-click on the big picture: the page's buttons, and its code. It waits out a right-drag, which turns the view.
  const again = usePrintAgainFlow();
  // What the cards below can do right now: they say so as they show.
  const offers = useRef<Offers>({});
  const source = () =>
    platePageMenu(plate, offers.current, {
      printAgain: () => void again.start(plate),
      download: () => {
        const link = document.createElement("a");
        link.href = plateFileUrl(plate.code);
        link.download = "";
        link.click();
      },
    });
  const menu = useContextMenu(source, { label: plate.name, dragSafe: true });
  const around = useContextMenu(source, { label: plate.name });
  return (
    <PlateActs.Provider value={offers}>
      <Page
        title={plate.name}
        kicker={back}
        scene="plates"
        lead={
          <span {...around} className="flex flex-col gap-2.5">
            <PlateName plate={plate} />
            <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <PlateBadge status={plate.status} />
              {plate.demo && <Tag>Demo</Tag>}
              <span>
                {objects(plate.objectCount)} from{" "}
                {prints === 1 ? "1 print" : `${prints} prints`}, on the{" "}
                {plate.printer.name}.
              </span>
            </span>
          </span>
        }
        actions={
          <>
            <SendAnyTime plate={plate} />
            <StatusMenu plate={plate} />
            {plate.status === "printed" && <PrintAgainButton plate={plate} />}
            {plate.editable && (
              <ButtonLink to={`/plates/${plate.code}/edit`} icon="pencil">
                Edit plate
              </ButtonLink>
            )}
            {plate.hasFile && (
              <ButtonLink
                href={plateFileUrl(plate.code)}
                download
                icon="download"
              >
                Download
              </ButtonLink>
            )}
          </>
        }
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <Card
            {...menu}
            className="relative h-[clamp(420px,112vw,580px)] overflow-hidden !bg-well sm:h-[clamp(460px,62vh,720px)] lg:col-span-2"
          >
            <PlateStage plate={plate} />
          </Card>
          <div {...around} className="min-w-0">
            <NowCard plate={plate} />
          </div>
          <div {...around} className="flex min-w-0 flex-col gap-5">
            <Card className="p-5 sm:p-6">
              <Section
                title="On this plate"
                aside={
                  <span className="tnum text-[0.84rem] text-quiet">
                    {objects(plate.objectCount)}
                  </span>
                }
              >
                <PlateObjects plate={plate} />
              </Section>
            </Card>
          </div>
          <div className="min-w-0 lg:col-span-2">
            <PlateFacts plate={plate} />
          </div>
        </div>
        <SendWhenAsked plate={plate} />
      </Page>
    </PlateActs.Provider>
  );
}

/**
 * ?send=1 (after Print again): the send dialog opens as soon as the plate
 * is ready, which may be after it is sliced. Asked once: the address drops it.
 */
function SendWhenAsked({ plate }: { plate: PlateDetail }) {
  const [params, setParams] = useSearchParams();
  const asked = params.get("send") === "1";
  const printers = usePrinters();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!asked || plate.status === "slicing") return;
    if (plate.status === "ready" && !plate.demo) setOpen(true);
    setParams(
      (p) => {
        const out = new URLSearchParams(p);
        out.delete("send");
        return out;
      },
      { replace: true },
    );
  }, [asked, plate.status, plate.demo]);

  return (
    <SendDialog
      plate={plate}
      printer={printers.data?.find((p) => p.id === plate.printer.id)}
      open={open}
      onClose={() => setOpen(false)}
    />
  );
}

/**
 * "Send to print" whatever the plate's status. A draft and a ready plate have
 * it in their card already; here it is for the rest. A sliced one is made
 * ready again and sent (the server checks the printer first); one whose
 * slicing failed is sliced again and then sent.
 */
function SendAnyTime({ plate }: { plate: PlateDetail }) {
  const toast = useToast();
  const printers = usePrinters();
  const slice = useSlicePlate();
  const [open, setOpen] = useState(false);
  const printer = printers.data?.find((p) => p.id === plate.printer.id);
  const name = plate.printer.name;
  const shown = !["draft", "ready"].includes(plate.status);
  const sliced = plate.hasFile;
  const blocked = plate.demo
    ? "A demo plate is never sent to a printer."
    : plate.status === "cancelled"
      ? "It was taken apart. Make a new plate from All prints."
      : plate.status === "slicing"
        ? plate.sendQueued
          ? `It goes to the ${name} as soon as it is sliced.`
          : "Wait until it is sliced."
        : printers.isPending
          ? null
          : cannotSend(printer, name);
  useOffer("send", shown ? { label: "Send to print", run: () => setOpen(true), blocked } : null);
  if (!shown) return null;

  const sliceThenSend = (options: Parameters<typeof slice.mutateAsync>[0]["send"]) =>
    slice.mutateAsync({ code: plate.code, send: options }).then(
      () => {
        cheerBuddy();
        toast.say(`Slicing ${plate.name}. It goes to the ${name} as soon as it is done.`);
        setOpen(false);
      },
      () => sadBuddy(),
    );

  return (
    <>
      {/* A failed plate's next step is printing it again: the yellow main button, as on a ready plate. */}
      <Button kind={plate.status === "failed" ? "main" : "plain"} icon="send" disabled={Boolean(blocked)} title={blocked ?? undefined} onClick={() => setOpen(true)}>
        Send to print
      </Button>
      {sliced ? (
        <SendDialog plate={plate} printer={printer} open={open} onClose={() => setOpen(false)} />
      ) : (
        <SendOptionsDialog
          open={open}
          onClose={() => setOpen(false)}
          {...sliceAndSendWords(name)}
          plate={sendFor(plate)}
          printer={printer}
          busy={slice.isPending && "Starting"}
          error={open ? slice.error : null}
          problem={printerProblem(printer, name)}
          onSend={(options) => void sliceThenSend(options)}
        />
      )}
    </>
  );
}

const SAID: Record<SettablePlateStatus, (code: string) => string> = {
  ready: (code) => `${code} is ready to print.`,
  printing: (code) => `${code} is marked as printing.`,
  printed: (code) => `${code} is printed. Its copies count as printed.`,
  failed: (code) =>
    `${code} is marked as failed. Its copies are waiting again.`,
  cancelled: (code) => `${code} is taken apart.`,
};

/** Set the status by hand, for prints started or finished away from here. Taking apart has its own button. */
function StatusMenu({ plate }: { plate: PlateDetail }) {
  const toast = useToast();
  const change = usePlateStatus();
  const [failing, setFailing] = useState(false);
  if (plate.status === "cancelled") return null;

  const dot = (status: SettablePlateStatus) => (
    <span
      aria-hidden
      className={`size-[10px] flex-none rounded-full border-[1.5px] border-ink ${TONE_CLASS[PLATE_TONE[status]].dot}`}
    />
  );
  const sliced = plate.hasFile || plate.demo;
  const options: Option<SettablePlateStatus>[] = [
    {
      value: "ready" as const,
      label: PLATE_LABEL.ready,
      hint: sliced ? "Ready to send again" : "It has not been sliced yet",
      disabled: !sliced,
    },
    {
      value: "printing" as const,
      label: PLATE_LABEL.printing,
      hint: "Started by hand, from a USB stick",
    },
    {
      value: "printed" as const,
      label: PLATE_LABEL.printed,
      hint: "Its copies count as printed",
    },
    {
      value: "failed" as const,
      label: PLATE_LABEL.failed,
      hint: "Its copies go back to waiting",
    },
  ]
    .filter((o) => o.value !== plate.status)
    .map((o) => ({ ...o, lead: dot(o.value) }));

  return (
    <>
      <FailPlateDialog
        plates={[{ code: plate.code, name: plate.name }]}
        open={failing}
        onClose={() => setFailing(false)}
      />
      <Select
        label="Change status"
        hideLabel
        placeholder={change.isPending ? "Changing…" : "Change status"}
        value={null}
        disabled={change.isPending}
        options={options}
        className="w-[11.5rem]"
        onChange={(status) =>
          status === "failed"
            ? setFailing(true)
            : change.mutate(
                { code: plate.code, status },
                {
                  onSuccess: () => toast.say(SAID[status](plate.code)),
                  onError: (error) => toast.oops(error),
                },
              )
        }
      />
    </>
  );
}
