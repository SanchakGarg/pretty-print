import { Link } from "react-router";

import { formatGrams, relativeTime } from "@shared/format";
import type { RunFilament, RunView } from "@shared/history";
import { Badge, IdChip } from "@client/ui/badge";
import { Creature } from "@client/ui/creature";
import type { Column } from "@client/ui/data-table";
import { PixelIcon } from "@client/ui/pixel/icons";
import { PercentBar } from "@client/ui/progress";
import { Swatch } from "@client/ui/select";
import { Tip } from "@client/ui/tabs";

import { RUN_LABEL, byMaterial, fileAddsNothing, firstName, progressLine, runLength } from "./words";

/* The columns of the History table. */

export const dateLine = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Creatures everywhere grow from the person's UID; the run may only carry their code. */
const seedOf = (p: RunView["people"][number]) => (p as { id?: string }).id ?? p.code;

export function Filaments({ filaments }: { filaments: RunFilament[] }) {
  const known = filaments.filter((f) => f.type || f.colourHex);
  if (known.length === 0) return <span className="text-faint">—</span>;
  return (
    <span className="flex flex-col items-start gap-0.5">
      {known.map((f, i) => (
        <span key={i} className="inline-flex items-center gap-1.5 whitespace-nowrap text-[0.88rem]">
          <Swatch hex={f.colourHex} size={12} />
          <span className="font-semibold">{f.type ?? "—"}</span>
        </span>
      ))}
    </span>
  );
}

export function Grams({ run }: { run: RunView }) {
  if (run.gramsUsed != null) return <span>{formatGrams(run.gramsUsed)}</span>;
  if (run.gramsEstimated != null) return <span className="text-faint" title="What the slicer expected">~{formatGrams(run.gramsEstimated)}</span>;
  return <span className="text-faint">—</span>;
}

/** A red warning when the printer reported a problem during the run (an AI pause, filament run out…); its words on hover. */
export function RunAlertsMark({ run }: { run: RunView }) {
  const words = (run.alerts ?? []).map((a) => a.words).filter((w) => w !== run.error);
  if (!words.length) return null;
  return (
    <Tip text={words.join("\n")}>
      <span className="mt-0.5 inline-flex text-fail-deep" aria-label={`The printer reported: ${words.join(" ")}`}>
        <PixelIcon name="warning" size={16} />
      </span>
    </Tip>
  );
}

export function RunStatus({ run }: { run: RunView }) {
  if (run.status === "printing" || run.status === "paused") {
    const paused = run.status === "paused";
    const line = progressLine(run);
    return (
      <span className="flex w-[9.5rem] flex-col gap-1">
        <span className="flex items-center gap-2">
          <PercentBar percent={run.percent ?? 0} tone={paused ? "paused" : "run"} className="flex-1" />
          <span className="tnum font-mono text-[0.8rem] font-semibold">{Math.round(run.percent ?? 0)}%</span>
        </span>
        <span className="text-[0.78rem] text-quiet">
          {paused ? <span className="font-semibold text-plan-deep">Paused</span> : null}
          {paused && line ? " · " : null}
          {line}
        </span>
      </span>
    );
  }
  if (run.status === "printed") return <Badge tone="done" size="s">{RUN_LABEL.printed}</Badge>;
  if (run.status === "cancelled") return <Badge tone="off" size="s" icon="x">{RUN_LABEL.cancelled}</Badge>;
  const tag = <Badge tone="fail" size="s">{RUN_LABEL.failed}</Badge>;
  return run.error ? (
    <Tip text={run.error}>
      <span className="inline-flex">{tag}</span>
    </Tip>
  ) : (
    tag
  );
}

/** The print's name on one line, its plate or file small underneath; the whole of either on hover. */
function PrintName({ run }: { run: RunView }) {
  const file = !run.plateCode && !fileAddsNothing(run.name, run.file) ? run.file : null;
  return (
    <span className="flex w-[9.5rem] max-w-[9.5rem] flex-col items-start gap-0.5 xl:w-[18rem] xl:max-w-[18rem]">
      <Tip text={run.name}>
        <span className="block max-w-full truncate font-semibold leading-snug">{run.name}</span>
      </Tip>
      {run.plateCode ? (
        <IdChip code={run.plateCode} />
      ) : file ? (
        <Tip text={file}>
          <span className="block max-w-full truncate font-mono text-[0.76rem] text-faint">{file}</span>
        </Tip>
      ) : null}
    </span>
  );
}

/** Whose print: their creatures and the first one's first name, and who sent it underneath when that is someone else. */
function Who({ run }: { run: RunView }) {
  const people = run.people.length ? run.people : run.sentBy ? [run.sentBy] : [];
  if (people.length === 0)
    return (
      <span className="text-faint">
        <span className="inline-block max-w-[5.5rem] leading-snug xl:hidden">On the printer</span>
        <span className="max-xl:hidden" aria-label="No one">—</span>
      </span>
    );
  const shown = people.slice(0, 3);
  const names = people.map((p) => p.name).join(", ");
  // Who sent it, under the owners on screens too narrow for the Sent by column.
  const sender = run.people.length > 0 ? run.sentBy : null;
  const more = people.length - 1;
  return (
    <span className="flex flex-col gap-0.5">
      <Tip text={names}>
        <span className="flex items-center whitespace-nowrap">
          <span className="sr-only">{names}</span>
          <span aria-hidden className="flex shrink-0 items-center">
            {shown.map((p, i) => (
              <span key={p.code} className={`grid place-items-center rounded-full bg-card ring-2 ring-card ${i > 0 ? "-ml-2.5" : ""}`} style={{ zIndex: shown.length - i }}>
                <Creature seed={seedOf(p)} size={22} still />
              </span>
            ))}
          </span>
          <span aria-hidden className="ml-2 max-w-[5.5rem] truncate">
            {firstName(people[0]!.name)}
          </span>
          {more > 0 && (
            <span aria-hidden className="tnum ml-1 text-[0.8rem] text-quiet">
              +{more}
            </span>
          )}
        </span>
      </Tip>
      {sender && (
        <span className="max-w-[7rem] truncate text-[0.76rem] text-faint xl:hidden" title={`Sent to the printer by ${sender.name}`}>
          sent by {firstName(sender.name)}
        </span>
      )}
    </span>
  );
}

/** Who sent the plate to the printer, or that it was started on the printer itself. */
function SentBy({ run }: { run: RunView }) {
  if (!run.sentBy) return <span className="whitespace-nowrap text-faint">{run.source === "printer" ? "On the printer" : "—"}</span>;
  return (
    <span className="flex items-center gap-2 whitespace-nowrap" title={run.sentBy.name}>
      <span aria-hidden className="grid place-items-center rounded-full bg-card">
        <Creature seed={run.sentBy.id} size={22} still />
      </span>
      <span className="max-w-[7rem] truncate">{firstName(run.sentBy.name)}</span>
    </span>
  );
}

/** Each material once, with its colours beside it: "PLA ● ● · PETG ●". */
function FilamentLine({ filaments }: { filaments: RunFilament[] }) {
  const groups = byMaterial(filaments);
  if (groups.length === 0) return <span className="text-faint">—</span>;
  return (
    <span className="flex items-center gap-x-2.5 whitespace-nowrap text-[0.88rem]">
      {groups.map((g) => (
        <span key={g.type} className="inline-flex items-center gap-1.5">
          <span className="font-semibold">{g.type}</span>
          <span className="inline-flex items-center gap-0.5">
            {g.colours.map((hex, i) => (
              <Swatch key={i} hex={hex} size={11} />
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}

/** When it started, and how long it ran (or has been running) underneath; both dates on hover. */
function WhenRan({ run, now }: { run: RunView; now: number }) {
  const length = runLength(run, now);
  const hover = run.endedAt ? `Started ${dateLine(run.startedAt)}\nEnded ${dateLine(run.endedAt)}` : `Started ${dateLine(run.startedAt)}`;
  return (
    <Tip text={hover}>
      <span className="flex flex-col whitespace-nowrap">
        <span className="text-quiet">{relativeTime(run.startedAt)}</span>
        {length && <span className="tnum text-[0.76rem] text-faint">{length}</span>}
      </span>
    </Tip>
  );
}

export function historyColumns(now: number): Column<RunView>[] {
  return [
    { key: "print", header: "Print", cell: (r) => <PrintName run={r} /> },
    { key: "who", header: "Who", cell: (r) => <Who run={r} /> },
    { key: "sent", header: "Sent by", wide: true, cell: (r) => <SentBy run={r} /> },
    {
      key: "printer",
      header: "Printer",
      cell: (r) => (
        <Link
          to={`/printers/${encodeURIComponent(r.printer.code)}`}
          onClick={(e) => e.stopPropagation()}
          title={r.printer.name}
          className="inline-flex max-w-[7.5rem] items-center gap-1.5 whitespace-nowrap text-text hover:text-link hover:underline"
        >
          <PixelIcon name="printer" size={14} className="shrink-0 text-quiet" />
          <span className="truncate">{r.printer.name}</span>
        </Link>
      ),
    },
    { key: "filament", header: "Filament", cell: (r) => <FilamentLine filaments={r.filaments} /> },
    { key: "grams", header: "Grams", align: "right", cell: (r) => <span className="tnum whitespace-nowrap font-mono text-[0.84rem]"><Grams run={r} /></span> },
    { key: "when", header: "When", cell: (r) => <WhenRan run={r} now={now} /> },
    {
      key: "status",
      header: "Status",
      cell: (r) => (
        <span className="flex items-start gap-2">
          <RunStatus run={r} />
          <RunAlertsMark run={r} />
        </span>
      ),
    },
  ];
}
