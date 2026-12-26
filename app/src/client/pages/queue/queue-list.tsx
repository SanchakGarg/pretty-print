import { IdChip, JobBadge, Tag } from "@client/ui/badge";
import { useContextMenu, type MenuEntry } from "@client/ui/context-menu";
import { Creature } from "@client/ui/creature";
import { Card } from "@client/ui/surface";
import type { FinishedStatus } from "@shared/api";

/*
 * One section of the queue as a list of rows. Each row says only where it
 * is (the place, for the queue), the job code and the print's name.
 * One job to a line, on every screen.
 */

export type Lane = "printing" | "waiting" | "review" | "completed";
export type Line = {
  key: string;
  code: string;
  title: string;
  mine: boolean;
  place: number | null;
  /** In Completed: how it left the queue. */
  status?: FinishedStatus;
};

/* The flash after "Where's mine?": three soft pulses of a marker edge. Two names, so a second press starts it again. */
const CSS = `
@keyframes ppq-flash-0 { 0%, 100% { box-shadow: inset 0 0 0 2px var(--color-flame); } 50% { box-shadow: inset 0 0 0 2px transparent; } }
@keyframes ppq-flash-1 { 0%, 100% { box-shadow: inset 0 0 0 2px var(--color-flame); } 50% { box-shadow: inset 0 0 0 2px transparent; } }
.ppq-flash { box-shadow: inset 0 0 0 2px var(--color-flame); }
@media (prefers-reduced-motion: no-preference) {
  .ppq-flash { animation: ppq-flash-0 620ms ease-in-out 3; }
  .ppq-flash[data-again="1"] { animation-name: ppq-flash-1; }
}`;

export function QueueList({ lane, lines, meSeed, flash }: { lane: Lane; lines: Line[]; meSeed: string; flash: { key: string; n: number } | null }) {
  return (
    <Card className="overflow-hidden">
      <style>{CSS}</style>
      <ol className="m-0 grid list-none gap-px bg-rule/70 p-0">
        {lines.map((line) => (
          <Row key={line.key} lane={lane} line={line} meSeed={meSeed} flash={flash} />
        ))}
      </ol>
    </Card>
  );
}

/** A row's right-click menu: its code, and a way to your own print. */
export const lineMenu = (line: Pick<Line, "code" | "mine">): MenuEntry[] => [
  line.mine && { kind: "link", label: "Open in My prints", icon: "nozzle", to: `/?job=${encodeURIComponent(line.code)}` },
  { kind: "separator" },
  { kind: "copy", label: `Copy ${line.code}`, icon: "copy", text: line.code },
];

function Row({ lane, line, meSeed, flash }: { lane: Lane; line: Line; meSeed: string; flash: { key: string; n: number } | null }) {
  const flashing = flash?.key === line.key;
  const menu = useContextMenu(() => lineMenu(line), { label: line.code });
  return (
    <li
      {...menu}
      data-line={line.key}
      data-again={flashing ? flash.n % 2 : undefined}
      tabIndex={line.mine ? -1 : undefined}
      aria-label={line.mine ? `${line.title}, ${line.code}, yours` : undefined}
      className={`relative flex min-h-[3.25rem] items-center gap-3 px-4 py-2.5 outline-none ${line.mine ? "bg-[color-mix(in_srgb,var(--color-run-wash)_55%,var(--color-card))]" : "bg-card"} ${flashing ? "ppq-flash" : ""}`}
    >
      {line.mine && <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-flame" />}
      <Lead lane={lane} place={line.place} mine={line.mine} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
        <IdChip code={line.code} className="order-2 self-start sm:order-1 sm:self-auto" />
        <span className="order-1 min-w-0 font-semibold leading-snug sm:order-2 sm:truncate">{line.title}</span>
      </span>
      {line.status && (
        <span className="flex-none">
          <JobBadge status={line.status} size="s" />
        </span>
      )}
      {line.mine && (
        <span className="flex flex-none items-center gap-1.5">
          <Creature seed={meSeed} size={24} pose={flashing ? "cheer" : "idle"} still={!flashing} />
          <Tag tone="flame">You</Tag>
        </span>
      )}
    </li>
  );
}

/** What starts a row: the place in line, or a small square in the section's colour. */
function Lead({ lane, place, mine }: { lane: Lane; place: number | null; mine: boolean }) {
  if (lane === "waiting" && place != null) {
    return (
      <span className={`tnum w-9 flex-none font-mono text-[1.1rem] font-semibold leading-none ${mine ? "text-run-deep" : "text-quiet"}`}>
        <span className="sr-only">Place </span>
        {String(place).padStart(2, "0")}
      </span>
    );
  }
  return (
    <span aria-hidden className="grid w-3 flex-none place-items-start sm:w-9">
      <span className={`size-[10px] rounded-full border-[1.5px] border-ink ${lane === "printing" ? "throb bg-run" : lane === "review" ? "bg-plan" : lane === "completed" ? "bg-faint" : "bg-wait"}`} />
    </span>
  );
}
