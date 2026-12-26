import { useEffect, useRef, useState, type ReactNode } from "react";

import { useMe, useQueue } from "@client/lib/api";
import { Tag } from "@client/ui/badge";
import { Button, ButtonLink } from "@client/ui/button";
import { Card, Skeleton, StatTile, Stats } from "@client/ui/surface";
import { PixelIcon } from "@client/ui/pixel/icons";
import { EmptyState } from "@client/ui/scene";
import { Page } from "@client/ui/shell";
import { useReducedMotion } from "@client/ui/creature";
import type { QueueView } from "@shared/api";

import { QueueList, type Line, type Lane } from "./queue-list";

/*
 * The public line. Everyone sees every print, front of the line first, so
 * they can tell where theirs is. No names and no times, ever: only the
 * place, the job code and the print's name. Your own rows are marked.
 *
 * A print is printing, in the queue, or in review (new, not checked by an
 * admin yet). Whether it is laid out on a plate is never said: to everyone
 * here it is simply in the queue. Once it is done, rejected or cancelled it
 * shows under Completed for a week, then drops off.
 */

const LANES: Array<{
  lane: Lane;
  title: string;
  about: string;
  empty: string;
}> = [
  {
    lane: "printing",
    title: "Printing now",
    about: "On a printer right now.",
    empty: "Nothing is printing right now.",
  },
  {
    lane: "waiting",
    title: "In queue",
    about: "Checked and waiting for a printer, front of the line first.",
    empty: "Nothing is waiting for a printer.",
  },
  {
    lane: "review",
    title: "In review",
    about: "New prints an admin has not checked yet. They join the queue once approved.",
    empty: "Nothing is waiting to be checked.",
  },
  {
    lane: "completed",
    title: "Completed",
    about: "Done, rejected or cancelled in the last 7 days. After a week they leave this list.",
    empty: "Nothing has finished in the last 7 days.",
  },
];

const ordinal = (n: number) => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th");
  return `${n}${suffix}`;
};

/** The rows of one section, as the list draws them. */
function linesOf(queue: QueueView, lane: Lane): Line[] {
  if (lane === "waiting")
    return queue.waiting.map((r) => ({
      key: `${lane}:${r.code}`,
      code: r.code,
      title: r.title,
      mine: r.mine,
      place: r.place,
    }));
  if (lane === "completed")
    return queue.completed.map((r) => ({
      key: `${lane}:${r.code}`,
      code: r.code,
      title: r.title,
      mine: r.mine,
      place: null,
      status: r.status,
    }));
  return queue[lane].map((r) => ({
    key: `${lane}:${r.code}`,
    code: r.code,
    title: r.title,
    mine: r.mine,
    place: null,
  }));
}

/** "Your print J-MR7J9 is 28th in line." Read aloud after a jump. */
function sayWhere(line: Line, lane: Lane) {
  if (lane === "printing") return `Your print ${line.code} is printing now.`;
  if (lane === "review") return `Your print ${line.code} is in review. An admin will check it, then it joins the queue.`;
  if (lane === "completed") return `Your print ${line.code} ${line.status === "rejected" ? "was rejected" : line.status === "withdrawn" ? "was cancelled" : "is done"}.`;
  return `Your print ${line.code} is ${ordinal(line.place ?? 0)} in line.`;
}

export default function Queue() {
  const queue = useQueue();
  const me = useMe();
  const reduced = useReducedMotion();
  const [flash, setFlash] = useState<{ key: string; n: number } | null>(null);
  const [said, setSaid] = useState("");
  const turn = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const data = queue.data;
  const lanes = data ? LANES.map((l) => ({ ...l, lines: linesOf(data, l.lane) })) : [];
  const mine = lanes.flatMap((l) => l.lines.filter((line) => line.mine).map((line) => ({ line, lane: l.lane })));
  const empty = data && lanes.every((l) => l.lines.length === 0);

  /** Off to your next row: the first one, then the one after on each press. */
  function findMine() {
    if (mine.length === 0) return;
    const pick = mine[turn.current % mine.length]!;
    turn.current += 1;
    const row = document.querySelector<HTMLElement>(`[data-line="${CSS.escape(pick.line.key)}"]`);
    if (!row) return;
    row.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "center",
    });
    row.focus({ preventScroll: true });
    setFlash((f) => ({ key: pick.line.key, n: (f?.n ?? 0) + 1 }));
    setSaid(sayWhere(pick.line, pick.lane));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(null), 1800);
  }

  return (
    <Page
      title="Queue"
      scene="queue"
      lead="Every print in the makerspace, from the printers back to the end of the line. Yours are marked."
      actions={
        mine.length > 0 && (
          <Button kind="main" icon="search" onClick={findMine}>
            Where's mine?
          </Button>
        )
      }
    >
      <span className="sr-only" aria-live="polite">
        {said}
      </span>

      {queue.error && !data ? (
        <Card className="p-6">
          <EmptyState
            art="error"
            title="The queue is not loading"
            action={
              <Button icon="refresh" onClick={() => void queue.refetch()} busy={queue.isFetching && "Trying"}>
                Try again
              </Button>
            }
          >
            Pretty Print is not answering. Give it a moment, then try again.
          </EmptyState>
        </Card>
      ) : !data ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-9">
          <Stats>
            <StatTile label="Prints in the queue" value={data.stats.inQueue} hint="checked, waiting for a printer" tone="flame" icon={<PixelIcon name="queue" size={18} />} />
            <StatTile label="In review" value={data.stats.inReview} hint="new, waiting to be checked" tone="plan" icon={<PixelIcon name="eye" size={18} />} />
            <StatTile
              label="Printing now"
              value={data.stats.printingNow}
              hint="on the printers right now"
              tone="run"
              icon={<PixelIcon name="printer" size={18} />}
            />
            <StatTile label="Done this week" value={data.stats.doneThisWeek} hint="prints finished" tone="done" icon={<PixelIcon name="check" size={18} />} />
          </Stats>

          {empty ? (
            <Card className="p-6">
              <EmptyState
                art="queue-empty"
                title="The queue is empty"
                action={
                  <ButtonLink to="/" kind="main" icon="nozzle">
                    Send a print
                  </ButtonLink>
                }
              >
                Nothing is waiting or printing. Send a print and it starts right away.
              </EmptyState>
            </Card>
          ) : (
            <>
              {lanes.map((l) => (
                <LaneSection key={l.lane} lane={l.lane} title={l.title} about={l.about} count={l.lines.length}>
                  {l.lines.length === 0 ? (
                    <Card className="flex items-center gap-3 px-4 py-3.5 text-[0.92rem] text-quiet">
                      <PixelIcon name="info" size={12} className="text-faint" />
                      {l.empty}
                    </Card>
                  ) : (
                    <QueueList lane={l.lane} lines={l.lines} meSeed={me.data?.avatar ?? ""} flash={flash} />
                  )}
                </LaneSection>
              ))}
              <p className="-mt-3 flex items-start gap-2 text-[0.86rem] text-quiet">
                <PixelIcon name="info" size={12} className="mt-[3px] flex-none text-faint" />A print with several parts can be in more than one section at once, as its parts move
                along.
              </p>
            </>
          )}
        </div>
      )}
    </Page>
  );
}

const LANE_ICON = {
  printing: "printer",
  waiting: "queue",
  review: "eye",
  completed: "check",
} as const;
const LANE_TINT = {
  printing: "bg-run-wash text-run-deep",
  waiting: "bg-wait-wash text-wait-deep",
  review: "bg-plan-wash text-plan-deep",
  completed: "bg-done-wash text-done-deep",
} as const;

/** One section's heading: its icon and word, how many, and what it means. */
function LaneSection({ lane, title, about, count, children }: { lane: Lane; title: string; about: string; count: number; children: ReactNode }) {
  return (
    <section aria-labelledby={`lane-${lane}`}>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span aria-hidden className={`px grid size-7 flex-none place-items-center [--px-c:transparent] ${LANE_TINT[lane]}`}>
          <PixelIcon name={LANE_ICON[lane]} size={18} />
        </span>
        <h2 id={`lane-${lane}`} className="text-[1.05rem] font-bold">
          {title}
        </h2>
        <Tag>{count === 1 ? "1 print" : `${count} prints`}</Tag>
        <span className="basis-full text-[0.86rem] text-quiet sm:ml-auto sm:basis-auto">{about}</span>
      </div>
      {children}
    </section>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-9" aria-busy>
      <span className="sr-only" role="status">
        Loading the queue
      </span>
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="px px-card flex flex-col gap-2.5 p-4 pl-5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-8 w-12" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        ))}
      </div>
      {[2, 4, 6].map((rows, i) => (
        <div key={i}>
          <Skeleton className="mb-3 h-6 w-48" />
          <Card className="divide-y divide-rule/70">
            {Array.from({ length: rows }, (_, j) => (
              <div key={j} className="flex items-center gap-4 px-4 py-3.5">
                <Skeleton className="h-5 w-8" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 flex-1 max-w-[16rem]" />
              </div>
            ))}
          </Card>
        </div>
      ))}
    </div>
  );
}
