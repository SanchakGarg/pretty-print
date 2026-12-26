import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";

import type { CopyView, JobView, PartView } from "@shared/api";
import { formatBytes, formatGrams, formatSize, placeInLine, relativeTime } from "@shared/format";
import { RequestError, useDeleteJob, useJob, usePrintedByHand, useRejectPart, useRestorePart, useUpdateJob } from "@client/lib/api";
import { IdChip, JobBadge, Tag, WarnTag } from "@client/ui/badge";
import { Button, ButtonLink, IconButton } from "@client/ui/button";
import { Creature, cheerBuddy, sadBuddy } from "@client/ui/creature";
import { Dialog, Drawer } from "@client/ui/overlay";
import { FilamentChip } from "@client/ui/part-thumb";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { BlocksKey, PrintProgress } from "@client/ui/progress";
import { NumberField, TextArea } from "@client/ui/fields";
import { EmptyState, SpotArt } from "@client/ui/scene";
import { Swatch } from "@client/ui/select";
import { Fact, Skeleton } from "@client/ui/surface";
import { Tabs, Tip } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";

import { FailPlateDialog, type FailablePlate } from "@client/pages/plates/fail-plate";

import { PartEditor } from "./part-editor";
import type { RejectTarget } from "./reject";
import { canRejectFile } from "./menu";
import { canPlate, handLock, handRoom, hasWaiting, plural, rejectLock, rejectPrintLock } from "./rules";

/* One 3D view at a time, and only once a drawer opens: three.js is heavy. */
const ModelViewer = lazy(() => import("@client/ui/model-viewer"));

/** Open a print at one of its parts, ready to count copies printed by hand or to reject that file. */
export type DrawerFocus = { part: string; what: "hand" | "reject"; at: number };

/**
 * Everything about one print, for an admin: who sent it, what they said,
 * each part in 3D with its settings, where every copy is, and what to do.
 * A new print waits in review: look over each file, reject any that cannot
 * be printed (its owner sees the reason, if one is given), then approve it
 * into the queue, or reject the whole print.
 */
export function JobDrawer({
  code,
  seed,
  focus,
  onClose,
  onReject,
}: {
  code: string | null;
  seed?: JobView;
  focus?: DrawerFocus | null;
  onClose: () => void;
  onReject: (job: RejectTarget) => void;
}) {
  // Keep showing the last job while the drawer slides away.
  const last = useRef<string | null>(code);
  if (code) last.current = code;
  const shown = code ?? last.current;
  const query = useJob(shown);
  const job = query.data ?? (seed?.code === shown ? seed : undefined);

  return (
    <Drawer
      open={Boolean(code)}
      onClose={onClose}
      width="42rem"
      title={job?.title ?? shown ?? ""}
      kicker={
        job && (
          <>
            <IdChip code={job.code} />
            <JobBadge status={job.status} size="s" />
          </>
        )
      }
      footer={
        job && (
          <>
            <DeletePrint job={job} onDone={onClose} />
            <Actions job={job} onReject={onReject} />
          </>
        )
      }
    >
      {job ? (
        <Body job={job} focus={focus ?? null} />
      ) : query.error ? (
        <EmptyState art="error" title={query.error instanceof RequestError && query.error.status === 404 ? "This print is not here" : "This print did not load"} size="s">
          {query.error.message}
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-12 w-2/3" />
          <Skeleton className="h-[15rem]" />
          <Skeleton className="h-24" />
        </div>
      )}
    </Drawer>
  );
}

function Body({ job, focus }: { job: JobView; focus: DrawerFocus | null }) {
  // Opened from a menu at one part: start on its tab.
  const [tab, setTab] = useState(() => job.parts.find((p) => p.code === focus?.part)?.id ?? job.parts[0]?.id ?? "");
  const [want, setWant] = useState<DrawerFocus | null>(focus);
  useEffect(() => setWant(focus), [focus]);
  useEffect(() => {
    const at = want && job.parts.find((p) => p.code === want.part);
    if (at) setTab(at.id);
    // Only a new request moves the tab, not every refresh of the job.
  }, [want?.at]);
  const go = (p: PartView, what: DrawerFocus["what"]) => setWant({ part: p.code, what, at: Date.now() });
  const part = job.parts.find((p) => p.id === tab) ?? job.parts[0];
  const reviewFiles = job.state === "review" && job.parts.length > 1;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Creature seed={job.owner.avatar} size={48} />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{job.owner.name}</div>
          <div className="text-[0.86rem] text-quiet">
            <span className="font-mono text-[0.8rem]">{job.owner.code}</span> · sent {relativeTime(job.createdAt)}
            {job.doneAt && <> · done {relativeTime(job.doneAt)}</>}
          </div>
        </div>
        {job.place != null && <Tag tone="flame">{placeInLine(job.place)}</Tag>}
      </div>

      {job.state === "review" && (
        <div className="px flex gap-3 bg-plan-wash px-4 py-3 text-plan-deep [--px-c:transparent]">
          <PixelIcon name="eye" size={18} className="mt-0.5" />
          <div>
            <div className="text-[0.78rem] font-semibold uppercase tracking-[0.06em]">In review</div>
            <p className="mt-0.5 text-[0.94rem] text-text">
              Look over {job.parts.length === 1 ? "the file" : `each of the ${job.parts.length} files`}. Reject any that cannot be printed, then approve it to add it to the queue.
            </p>
          </div>
        </div>
      )}

      {reviewFiles && <ReviewFiles job={job} current={part?.id} onLook={(p) => setTab(p.id)} onReject={(p) => go(p, "reject")} />}

      {job.status === "rejected" && (
        <div className="px flex gap-3 bg-fail-wash px-4 py-3 text-fail-deep [--px-c:transparent]">
          <PixelIcon name="x" size={18} className="mt-0.5" />
          <div>
            <div className="text-[0.78rem] font-semibold uppercase tracking-[0.06em]">Rejected</div>
            {job.remarks?.trim() ? (
              <>
                <p className="mt-0.5 whitespace-pre-line text-[0.94rem] text-text">{job.remarks}</p>
                <p className="mt-1 text-[0.82rem] text-quiet">Its owner sees this. It will not be printed.</p>
              </>
            ) : everyFileOut(job) ? (
              <p className="mt-0.5 text-[0.94rem] text-text">Every file was rejected. Put a file back to review it again.</p>
            ) : (
              <p className="mt-0.5 text-[0.94rem] text-text">No reason given. It will not be printed.</p>
            )}
          </div>
        </div>
      )}

      {job.note && (
        <div>
          <div className="mb-1 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">Their note</div>
          <p className="whitespace-pre-line border-l-[3px] border-rule pl-3 text-[0.95rem] leading-relaxed">{job.note}</p>
        </div>
      )}

      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-[0.9rem] text-quiet">
            {plural(job.parts.length, "part")} · {plural(job.counts.total, "copy", "copies")} · <span className="font-mono text-[0.84rem]">{formatGrams(job.grams)}</span>
          </span>
          {job.plates.length > 0 && (
            <span className="flex flex-wrap items-center gap-2 text-[0.84rem] text-quiet">
              on {job.plates.map((p) => <PlateLink key={p.code} code={p.code} />)}
            </span>
          )}
        </div>
        <PrintProgress counts={job.counts} />
        <BlocksKey />
      </div>

      {part && (
        <section className="flex flex-col gap-3">
          {job.parts.length > 1 && (
            <Tabs
              label="Parts"
              size="s"
              value={part.id}
              onChange={setTab}
              scroll
              className="w-full"
              items={job.parts.map((p) => ({
                value: p.id,
                label: (
                  <span className={`max-w-[10rem] truncate ${p.rejected ? "line-through decoration-fail-deep decoration-2" : ""}`}>
                    {p.modelName}
                    {p.rejected && <span className="sr-only"> (rejected)</span>}
                  </span>
                ),
                lead: p.rejected ? <PixelIcon name="warning" size={12} className="text-fail-deep" /> : <Swatch hex={p.colourHex} size={10} />,
              }))}
            />
          )}
          <PartPanel key={part.id} job={job} part={part} want={want?.part === part.code ? want : null} />
        </section>
      )}
    </div>
  );
}

function PartPanel({ job, part, want }: { job: JobView; part: PartView; want: DrawerFocus | null }) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const lock = rejectLock(job, part);
  const rejectBox = useRef<HTMLDivElement>(null);
  // Asked from a menu or the review list: open the reject form for this file.
  useEffect(() => {
    if (want?.what !== "reject" || part.rejected || lock) return;
    setEditing(false);
    setRejecting(true);
    requestAnimationFrame(() => rejectBox.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }, [want?.at]);
  // Just this file on a plate: its waiting copies, or with none, one more copy (a reprint).
  // A print of one file has the same button below, for the whole print.
  const plateIt = job.parts.length > 1 && canPlate(job, part);
  const waitingHere = hasWaiting(job, part);
  return (
    <div className="flex flex-col gap-4">
      <div className="px squared relative h-[15rem] overflow-hidden bg-(--ui-picture) [--px-c:var(--color-rule)]">
        <Suspense
          fallback={
            <div className="grid size-full place-items-center">
              <SpotArt art="loading" />
            </div>
          }
        >
          <ModelViewer key={`${part.id}:${part.colourHex}`} url={part.modelUrl} format={part.modelFormat} colour={part.colourHex} label={part.modelName} className="size-full" />
        </Suspense>
        <span className="pointer-events-none absolute left-3 top-3">
          <FilamentChip material={part.material} colourName={part.colourName} colourHex={part.colourHex} className="bg-card/90 px-2 py-1" />
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold" title={part.modelName}>
            {part.modelName}
          </div>
          <IdChip code={part.code} />
        </div>
        {!editing && !part.rejected && (
          <Button kind="ghost" size="s" icon="pencil" onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
        {!part.rejected && !rejecting && job.state !== "done" && job.state !== "withdrawn" && job.status !== "rejected" &&
          (lock ? (
            <Tip text={lock}>
              <span className="inline-flex" tabIndex={0} aria-label={`Reject file: ${lock}`}>
                <Button kind="ghost" size="s" icon="x" disabled tabIndex={-1}>
                  Reject file
                </Button>
              </span>
            </Tip>
          ) : (
            <Button kind="ghost" size="s" icon="x" onClick={() => setRejecting(true)}>
              Reject file
            </Button>
          ))}
        <ButtonLink href={part.sourceUrl ?? part.modelUrl} download={part.modelName} size="s" icon="download">
          {part.sourceUrl ? "Download STEP" : "Download"}
        </ButtonLink>
        {plateIt && (
          <Button
            size="s"
            icon="plate"
            title={waitingHere ? `Put the waiting copies of ${part.modelName} on a plate` : `Put one more copy of ${part.modelName} on a plate`}
            onClick={() => navigate(`/plates/new?parts=${part.code}`)}
          >
            {waitingHere ? "Add to plate" : "Print again"}
          </Button>
        )}
      </div>

      {part.rejected ? (
        <Rejected job={job} part={part} />
      ) : (
        rejecting && (
          <div ref={rejectBox} className="scroll-my-4">
            <RejectForm job={job} part={part} onDone={() => setRejecting(false)} />
          </div>
        )
      )}

      {editing ? (
        <PartEditor job={job} part={part} onDone={() => setEditing(false)} />
      ) : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <Fact label="Material">
            <FilamentChip material={part.material} colourName={part.colourName} colourHex={part.colourHex} />
          </Fact>
          <Fact label="Copies">
            <span className="tnum">{part.quantity}</span>
          </Fact>
          <Fact label="Size">
            <span className="font-mono text-[0.86rem]">{formatSize(part.size)}</span>
          </Fact>
          <Fact label="Weight">
            <span className="font-mono text-[0.86rem]">
              {part.weighing ? "weighing…" : part.grams == null ? "unknown" : part.quantity > 1 ? `${formatGrams(part.grams)} × ${part.quantity} = ${formatGrams(part.grams * part.quantity)}` : formatGrams(part.grams)}
            </span>
          </Fact>
          <Fact label="File">
            <span className="font-mono text-[0.86rem]">
              {part.modelFormat.toUpperCase()} · {formatBytes(part.modelBytes)}
            </span>
          </Fact>
        </dl>
      )}

      {!part.rejected && <HandCount job={job} part={part} want={want?.what === "hand" ? want.at : null} />}

      <Copies copies={part.copies} />
    </div>
  );
}

/* ---------- reviewing several files ---------- */

/** Every file of a print in review, each with its own way out: no need to find its tab first. */
function ReviewFiles({ job, current, onLook, onReject }: { job: JobView; current?: string; onLook: (p: PartView) => void; onReject: (p: PartView) => void }) {
  return (
    <div>
      <div className="mb-1.5 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">The files</div>
      <ul className="max-h-[14.5rem] divide-y divide-rule/70 overflow-y-auto border-y border-rule/70">
        {job.parts.map((p) => {
          const lock = rejectLock(job, p);
          return (
            <li key={p.id} className="flex items-center gap-2 py-1.5 text-[0.9rem]">
              {p.rejected ? <PixelIcon name="warning" size={12} className="flex-none text-fail-deep" /> : <Swatch hex={p.colourHex} size={10} />}
              <button
                type="button"
                onClick={() => onLook(p)}
                aria-current={p.id === current || undefined}
                className={`min-w-0 flex-1 truncate text-left hover:underline ${p.id === current ? "font-semibold" : ""} ${p.rejected ? "text-quiet line-through decoration-fail-deep decoration-2" : ""}`}
                title={`Look at ${p.modelName}`}
              >
                {p.modelName}
                {p.rejected && <span className="sr-only"> (rejected)</span>}
              </button>
              <span className="tnum flex-none text-[0.8rem] text-quiet">× {p.quantity}</span>
              {p.rejected ? (
                <span className="w-[5.5rem] flex-none text-right text-[0.8rem] font-semibold text-fail-deep">Rejected</span>
              ) : canRejectFile(job, p) && lock ? (
                <Tip text={lock}>
                  <span className="inline-flex w-[5.5rem] flex-none justify-end" tabIndex={0} aria-label={`Reject ${p.modelName}: ${lock}`}>
                    <Button kind="ghost" size="s" icon="x" disabled tabIndex={-1}>
                      Reject
                    </Button>
                  </span>
                </Tip>
              ) : (
                <span className="inline-flex w-[5.5rem] flex-none justify-end">
                  <Button kind="ghost" size="s" icon="x" title={`Reject ${p.modelName} only`} onClick={() => onReject(p)}>
                    Reject
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- copies printed by hand ---------- */

/**
 * Copies made outside the portal: they count as printed without a plate.
 * The number is set, not added to; it can go up to the copies not on a plate.
 */
function HandCount({ job, part, want }: { job: JobView; part: PartView; want: number | null }) {
  const toast = useToast();
  const save = usePrintedByHand();
  const [count, setCount] = useState(part.printedByHand);
  const [sending, setSending] = useState<"count" | "rest" | null>(null);
  const box = useRef<HTMLFormElement>(null);
  // Someone else (or the other button) changed it: show the new number.
  useEffect(() => setCount(part.printedByHand), [part.printedByHand]);
  // Asked from a menu: bring the number into view, ready to type.
  useEffect(() => {
    if (want == null) return;
    requestAnimationFrame(() => {
      box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      box.current?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
    });
  }, [want]);

  const lock = handLock(job, part);
  const room = handRoom(part);
  const waiting = part.counts.waiting;
  const changed = count !== part.printedByHand;

  const send = (n: number, how: "count" | "rest") => {
    setSending(how);
    save.mutate(
      { jobCode: job.code, n: part.n, count: n },
      {
        onSuccess: (after) => {
          const added = n - part.printedByHand;
          const said =
            how === "rest" ? `${plural(added, "copy", "copies")} of ${part.code} marked as printed by hand.` : n === 0 ? `No copies of ${part.code} are marked as printed by hand now.` : `${plural(n, "copy", "copies")} of ${part.code} marked as printed by hand.`;
          if (after.status === "done" && job.status !== "done") {
            cheerBuddy();
            toast.say(`${said} Every copy of ${job.code} is printed.`);
          } else toast.say(said);
        },
        onError: (e) => {
          sadBuddy();
          toast.oops(e);
          setCount(part.printedByHand);
        },
        onSettled: () => setSending(null),
      },
    );
  };

  const hint = lock ?? (waiting > 0 ? `${waiting} not on a plate yet` : room > part.printedByHand ? undefined : part.printedByHand > 0 ? "The rest are on plates" : "Every copy is on a plate");

  return (
    <form
      ref={box}
      className="scroll-my-4 bg-well px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && !lock) send(count, "count");
      }}
    >
      <fieldset disabled={Boolean(lock) || save.isPending} className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <NumberField label="Printed by hand" compact className="w-[7.5rem] flex-none" value={count} min={0} max={lock ? count : Math.max(room, part.printedByHand)} onChange={setCount} />
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          {changed ? (
            <>
              <Button kind="ghost" size="s" onClick={() => setCount(part.printedByHand)}>
                Undo
              </Button>
              <Button type="submit" size="s" icon="check" busy={sending === "count" && "Saving"}>
                Save
              </Button>
            </>
          ) : (
            !lock &&
            waiting > 0 && (
              <Button kind="ghost" size="s" icon="pencil" title={`Count the ${plural(waiting, "copy", "copies")} not on a plate as printed by hand`} busy={sending === "rest" && "Saving"} onClick={() => send(part.printedByHand + waiting, "rest")}>
                Mark the rest printed by hand
              </Button>
            )
          )}
        </div>
      </fieldset>
      <p className="m-0 mt-1.5 text-[0.8rem] text-quiet">
        {hint && <span className={lock ? "font-semibold text-text" : "font-semibold text-wait-deep"}>{hint}. </span>}
        Copies made outside the portal count as printed, with no plate.
      </p>
    </form>
  );
}

/* ---------- rejecting one file ---------- */

/** Why the file will not be printed, as its owner sees it, and the way back. */
function Rejected({ job, part }: { job: JobView; part: PartView }) {
  const toast = useToast();
  const restore = useRestorePart();
  const settled = job.state === "done" || job.state === "withdrawn";
  return (
    <div className="flex flex-wrap items-start gap-3 rounded-[7px_4px_8px_5px/5px_8px_4px_7px] border-[1.5px] border-dashed border-fail-deep bg-fail-wash px-4 py-3">
      <div className="min-w-0 flex-1">
        <WarnTag>Rejected</WarnTag>
        {part.rejected!.reason?.trim() ? (
          <>
            <p className="mt-1.5 whitespace-pre-line text-[0.94rem]">{part.rejected!.reason}</p>
            <p className="mt-1 text-[0.82rem] text-quiet">Its owner sees this. None of its copies will be printed.</p>
          </>
        ) : (
          <p className="mt-1.5 text-[0.94rem]">No reason given. None of its copies will be printed.</p>
        )}
      </div>
      {!settled && (
        <Button
          size="s"
          icon="undo"
          busy={restore.isPending && "Putting back"}
          onClick={() =>
            restore.mutate(
              { code: job.code, n: part.n },
              { onSuccess: () => toast.say(`${part.code} is back in the print.`), onError: (e) => toast.oops(e) },
            )
          }
        >
          Put it back
        </Button>
      )}
    </div>
  );
}

/** Reject just that file, saying what is wrong with it for its owner if you like. */
function RejectForm({ job, part, onDone }: { job: JobView; part: PartView; onDone: () => void }) {
  const toast = useToast();
  const reject = useRejectPart();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const last = job.parts.every((p) => p.id === part.id || p.rejected);
  return (
    <form
      className="flex flex-col gap-3 rounded-[7px_4px_8px_5px/5px_8px_4px_7px] border-[1.5px] border-dashed border-fail-deep bg-fail-wash px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        const why = reason.trim();
        reject.mutate(
          { code: job.code, n: part.n, ...(why ? { reason: why } : {}) },
          {
            onSuccess: () => {
              sadBuddy();
              toast.say(last ? `${job.code} is rejected: every file was.` : `${part.code} is rejected. The rest of the print carries on.`);
              onDone();
            },
            onError: (e) => (e instanceof RequestError && e.fields?.reason ? setError(e.fields.reason) : toast.oops(e)),
          },
        );
      }}
    >
      <TextArea
        label={`Why can't ${part.modelName} be printed?`}
        optional
        hint="Its owner sees this if you give one."
        autoFocus
        rows={3}
        maxLength={500}
        value={reason}
        error={error}
        placeholder="The walls are too thin to print. Make them at least 1.2 mm."
        onChange={(e) => {
          setReason(e.target.value);
          setError(null);
        }}
      />
      <p className="m-0 text-[0.84rem] text-quiet">
        {last ? "This is the last file still in the print, so the whole print will be rejected." : "Only this file is left out. The rest of the print carries on."}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button kind="ghost" size="s" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" kind="danger" size="s" icon="x" busy={reject.isPending && "Rejecting"}>
          {last ? "Reject the print" : "Reject file"}
        </Button>
      </div>
    </form>
  );
}

/* ---------- where each copy is ---------- */

const COPY_LOOK: Record<CopyView["state"], { icon: IconName; word: string; tone: string }> = {
  printed: { icon: "check", word: "Printed", tone: "bg-done-wash text-done-deep" },
  printing: { icon: "printer", word: "Printing", tone: "bg-run-wash text-run-deep" },
  planned: { icon: "plate", word: "On plate", tone: "bg-plan-wash text-plan-deep" },
  waiting: { icon: "clock", word: "Waiting", tone: "bg-wait-wash text-wait-deep" },
};

/** Runs of copies in the same place: "Copies 1–3 · Printed on P-AS4SF". */
function groupCopies(copies: CopyView[]) {
  const runs: Array<{ from: number; to: number; copy: CopyView }> = [];
  copies.forEach((copy, i) => {
    const prev = runs[runs.length - 1];
    if (prev && prev.copy.state === copy.state && prev.copy.plate?.code === copy.plate?.code && Boolean(prev.copy.byHand) === Boolean(copy.byHand)) prev.to = i + 1;
    else runs.push({ from: i + 1, to: i + 1, copy });
  });
  return runs;
}

function Copies({ copies }: { copies: CopyView[] }) {
  const [failing, setFailing] = useState<string | null>(null);
  if (copies.length === 0) return null;
  return (
    <div>
      <FailPlateDialog plates={failing ? [{ code: failing }] : []} open={failing != null} onClose={() => setFailing(null)} />
      <div className="mb-1.5 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">Where each copy is</div>
      <ul className="divide-y divide-rule/70 border-y border-rule/70">
        {groupCopies(copies).map(({ from, to, copy }) => {
          const look = COPY_LOOK[copy.state];
          return (
            <li key={from} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[0.9rem]">
              <span className="tnum w-[5.5rem] flex-none text-quiet">{from === to ? `Copy ${from}` : `Copies ${from}–${to}`}</span>
              <span className={`px inline-flex h-6 items-center gap-1.5 px-2 text-[0.8rem] font-semibold [--px-c:transparent] ${look.tone}`}>
                <PixelIcon name={look.icon} size={12} />
                {look.word}
              </span>
              {copy.byHand && (
                <Tip text="Printed by hand, outside the portal">
                  <span className="flex items-center gap-1.5 text-quiet" tabIndex={0}>
                    <PixelIcon name="pencil" size={12} />
                    by hand
                  </span>
                </Tip>
              )}
              {copy.plate && (
                <span className="flex items-center gap-1.5 text-quiet">
                  {copy.state === "planned" ? "" : "on"} <PlateLink code={copy.plate.code} />
                </span>
              )}
              {copy.state === "printed" && copy.plate && (
                <Button kind="ghost" size="s" className="ml-auto" title={`Mark ${copy.plate.code} as failed`} onClick={() => setFailing(copy.plate!.code)}>
                  It failed
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function PlateLink({ code }: { code: string }) {
  return (
    <Link to={`/plates/${code}`} className="font-mono text-[0.82rem] font-medium text-link underline-offset-2 hover:underline">
      {code}
    </Link>
  );
}

/* ---------- what an admin can do ---------- */

/** Every file in it was rejected one by one: there is nothing left to review. */
const everyFileOut = (job: JobView) => job.parts.length > 0 && job.parts.every((p) => p.rejected);

/** Reject the whole print, or a greyed-out button with the reason it cannot be rejected yet. */
function RejectPrintButton({ job, onReject }: { job: JobView; onReject: (job: RejectTarget) => void }) {
  const lock = rejectPrintLock(job);
  if (lock)
    return (
      <Tip text={lock}>
        <span className="inline-flex" tabIndex={0} aria-label={`Reject print: ${lock}`}>
          <Button kind="danger" icon="x" disabled tabIndex={-1}>
            Reject print
          </Button>
        </span>
      </Tip>
    );
  return (
    <Button kind="danger" icon="x" onClick={() => onReject({ code: job.code, title: job.title, owner: job.owner.name })}>
      Reject print
    </Button>
  );
}

/**
 * Delete the whole print for good: its files, and its copies on any plate that isn't printing. Asks first.
 * Quiet in the corner of the footer; not while a copy is on a printer.
 */
function DeletePrint({ job, onDone }: { job: JobView; onDone: () => void }) {
  const toast = useToast();
  const remove = useDeleteJob();
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(false), [job.code]);
  const printing = job.parts.some((p) => p.counts.printing > 0);
  const lock = printing ? "A copy is printing. Stop it first." : null;
  return (
    <>
      {lock ? (
        <Tip text={lock}>
          <span className="mr-auto inline-flex" tabIndex={0} aria-label={`Delete print: ${lock}`}>
            <IconButton icon="trash" label="Delete print" disabled tabIndex={-1} />
          </span>
        </Tip>
      ) : (
        <IconButton icon="trash" label="Delete print" className="mr-auto text-fail-deep" onClick={() => setAsking(true)} />
      )}
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={`Delete ${job.code}?`}
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Keep it</Button>
            <Button
              kind="danger"
              icon="trash"
              busy={remove.isPending && "Deleting"}
              onClick={() =>
                remove.mutate(job.code, {
                  onSuccess: () => {
                    setAsking(false);
                    onDone();
                  },
                  onError: (e) => toast.oops(e),
                })
              }
            >
              Delete print
            </Button>
          </>
        }
      >
        <p className="text-quiet">
          <span className="font-semibold text-text">{job.title}</span> by {job.owner.name} goes for good: its files, and its copies on any plate that isn't printing.
          It can't be brought back.
        </p>
      </Dialog>
    </>
  );
}

type Move = "done" | "active" | "review";

function Actions({ job, onReject }: { job: JobView; onReject: (job: RejectTarget) => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const update = useUpdateJob();
  const [doing, setDoing] = useState<Move | null>(null);
  const [failing, setFailing] = useState(false);
  useEffect(() => {
    setDoing(null);
    setFailing(false);
  }, [job.code]);
  // Every plate a copy was printed on: a plate the printer called finished may not have been.
  const printedOn: FailablePlate[] = [];
  for (const part of job.parts)
    for (const copy of part.copies) if (copy.state === "printed" && copy.plate && !printedOn.some((p) => p.code === copy.plate!.code)) printedOn.push({ code: copy.plate.code });

  const setState = (state: Move) => {
    setDoing(state);
    update.mutate(
      { code: job.code, state },
      {
        onSuccess: () => {
          if (state === "done") {
            cheerBuddy();
            toast.say(`${job.code} is marked done.`);
          } else if (state === "review") toast.say(`${job.code} is back in review.`);
          else if (job.state === "review") {
            cheerBuddy();
            toast.say(`${job.code} is approved and in the queue.`);
          } else toast.say(`${job.code} is back in the queue.`);
        },
        onError: (e) => {
          sadBuddy();
          toast.oops(e);
        },
        onSettled: () => setDoing(null),
      },
    );
  };

  if (job.state === "review") {
    const out = job.parts.filter((p) => p.rejected).length;
    return (
      <>
        <RejectPrintButton job={job} onReject={onReject} />
        <span className="mr-auto text-[0.86rem] text-quiet">{out > 0 ? `${plural(out, "file")} rejected, left out.` : ""}</span>
        <Button kind="main" size="l" icon="check" onClick={() => setState("active")} busy={doing === "active" && "Approving"}>
          {out > 0 ? `Approve the other ${plural(job.parts.length - out, "file")}` : "Approve"}
        </Button>
      </>
    );
  }

  if (job.status === "rejected") {
    if (everyFileOut(job)) return <span className="mr-auto text-[0.86rem] text-quiet">Every file was rejected. Put one back to review it again.</span>;
    return (
      <>
        <span className="mr-auto text-[0.86rem] text-quiet">Rejected.</span>
        <Button icon="undo" onClick={() => setState("review")} busy={doing === "review" && "Moving"}>
          Back to review
        </Button>
      </>
    );
  }

  // Copies waiting go on a plate; with none waiting, one extra copy of each part (it does not count towards the print).
  const waiting = job.parts.filter((p) => hasWaiting(job, p));
  const again = job.parts.filter((p) => canPlate(job, p));
  const toPlate = (parts: PartView[]) => navigate(`/plates/new?parts=${parts.map((p) => p.code).join(",")}`);
  // With several files, each has its own Print again by its 3D view; this one is for all of them.
  const printAgain = again.length > 0 && (
    <Button kind="main" icon="plate" title="Put one more copy of each part on a plate" onClick={() => toPlate(again)}>
      {again.length > 1 ? "Print all again" : "Print again"}
    </Button>
  );

  if (job.state === "done" || job.state === "withdrawn") {
    return (
      <>
        <span className="mr-auto text-[0.86rem] text-quiet">{job.state === "done" ? "Marked done." : "Cancelled."}</span>
        <Button icon="undo" onClick={() => setState("active")} busy={doing === "active" && "Moving"}>
          Back to the queue
        </Button>
        {job.state === "done" && printAgain}
      </>
    );
  }

  // Done only because every copy printed: say so if the printer was wrong.
  const failed = job.status === "done" && printedOn.length > 0 && (
    <>
      <Button icon="warning" title="The printer said it finished, but it did not come out right" onClick={() => setFailing(true)}>
        It failed…
      </Button>
      <FailPlateDialog plates={printedOn} open={failing} onClose={() => setFailing(false)} />
    </>
  );

  return (
    <>
      <RejectPrintButton job={job} onReject={onReject} />
      {failed}
      {job.status !== "done" && (
        <Button icon="check" onClick={() => setState("done")} busy={doing === "done" && "Marking"}>
          Mark done
        </Button>
      )}
      {waiting.length > 0 ? (
        <Button kind="main" icon="plate" onClick={() => toPlate(waiting)}>
          Add to plate
        </Button>
      ) : (
        printAgain
      )}
    </>
  );
}
