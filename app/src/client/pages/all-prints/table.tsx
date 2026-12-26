import { Link } from "react-router";

import type { JobSort, JobView, PartView } from "@shared/api";
import { formatGrams } from "@shared/format";
import type { Counts } from "@shared/progress";
import { IdChip, JobBadge, WarnTag } from "@client/ui/badge";
import { Creature } from "@client/ui/creature";
import type { Column, Sort, SubRow } from "@client/ui/data-table";
import { FilamentChip } from "@client/ui/part-thumb";
import { CopyBlocks, PrintProgress } from "@client/ui/progress";
import { Swatch } from "@client/ui/select";
import { Tip } from "@client/ui/tabs";

import { partMenu, type PartMenuActions } from "./menu";
import { canPlate, partLock } from "./rules";
import type { Selection } from "./selection";
import { JobPicture, PartPicture, type DrawPart } from "./thumbs";

/*
 * The columns of the All prints table, and the part rows under an opened job.
 * Sub-row cells use the same keys as the columns they sit under.
 */

/** "3 d ago": short enough for a dense table; the full date shows on hover. */
function ago(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 14 * 86_400) return `${Math.floor(s / 86_400)} d ago`;
  if (s < 60 * 86_400) return `${Math.floor(s / (7 * 86_400))} wk ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

const dateLine = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Some copies done or moving, some not: worth a progress line. */
const mixed = (c: Counts) => c.waiting < c.total && c.printed < c.total;

function Status({ job }: { job: JobView }) {
  const c = job.counts;
  const live = job.state === "active";
  const out = job.status === "rejected" ? 0 : job.parts.filter((p) => p.rejected).length;
  return (
    <span className="flex flex-col items-start gap-1.5">
      <JobBadge status={job.status} size="s" />
      {out > 0 && <WarnTag>{out === 1 ? "1 file rejected" : `${out} files rejected`}</WarnTag>}
      {live && c.printed > 0 && c.printed < c.total ? <PrintProgress counts={c} className="!min-w-0 w-[6.75rem]" /> : live && mixed(c) ? <CopyBlocks counts={c} size="s" className="w-[6.75rem]" /> : null}
    </span>
  );
}

function Filaments({ parts }: { parts: PartView[] }) {
  const unique = [...new Map(parts.map((p) => [`${p.material}·${p.colourName}`, p])).values()];
  if (unique.length === 1) {
    const p = unique[0]!;
    return <FilamentChip material={p.material} colourName={p.colourName} colourHex={p.colourHex} className="whitespace-nowrap" />;
  }
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      <span className="sr-only">{unique.map((p) => `${p.material} ${p.colourName}`).join(", ")}</span>
      {unique.slice(0, 4).map((p) => (
        <Tip key={p.id} text={`${p.material} · ${p.colourName}`}>
          <span aria-hidden className="inline-flex">
            <Swatch hex={p.colourHex} size={13} />
          </span>
        </Tip>
      ))}
      {unique.length > 4 && <span className="text-[0.8rem] text-quiet">+{unique.length - 4}</span>}
    </span>
  );
}

/** Plate codes, each a way to that plate. */
function Plates({ codes }: { codes: string[] }) {
  if (codes.length === 0) return <span className="text-faint">—</span>;
  return (
    <span className="flex max-w-[9rem] flex-wrap gap-x-2 gap-y-0.5">
      {codes.slice(0, 3).map((code) => (
        <Link key={code} to={`/plates/${code}`} onClick={(e) => e.stopPropagation()} className="hover:underline" title={`Open ${code}`}>
          <IdChip code={code} copy={false} className="!text-link" />
        </Link>
      ))}
      {codes.length > 3 && <span className="text-[0.8rem] text-quiet">+{codes.length - 3}</span>}
    </span>
  );
}

const grams = (job: JobView) => (job.parts.some((p) => p.weighing) ? <span className="text-quiet">weighing…</span> : formatGrams(job.grams));

export function jobColumns(draw: DrawPart): Column<JobView>[] {
  return [
    { key: "snippet", header: <span className="sr-only">Picture</span>, width: "4rem", cell: (j) => <JobPicture parts={j.parts} size={38} draw={draw} /> },
    {
      key: "print",
      header: "Print",
      sort: "title",
      cell: (j) => (
        <span className="flex min-w-[9rem] max-w-[16rem] flex-col items-start gap-0.5">
          <span className="line-clamp-2 font-semibold leading-snug">{j.title}</span>
          <IdChip code={j.code} />
        </span>
      ),
    },
    {
      key: "owner",
      header: "Owner",
      sort: "owner",
      cell: (j) => (
        <span className="flex items-center gap-2 whitespace-nowrap">
          <Creature seed={j.owner.avatar} size={24} still />
          <span className="max-w-[7.5rem] truncate" title={j.owner.name}>
            {j.owner.name}
          </span>
        </span>
      ),
    },
    { key: "parts", header: "Parts", align: "right", width: "3.75rem", cell: (j) => <span className="tnum">{j.parts.length}</span> },
    { key: "copies", header: "Copies", align: "right", width: "4.5rem", cell: (j) => <span className="tnum">{j.counts.total}</span> },
    { key: "filament", header: "Filament", cell: (j) => <Filaments parts={j.parts} /> },
    { key: "weight", header: "Weight", align: "right", wide: true, cell: (j) => <span className="tnum whitespace-nowrap font-mono text-[0.84rem]">{grams(j)}</span> },
    {
      key: "submitted",
      header: "Sent",
      sort: "submitted",
      wide: true,
      cell: (j) => (
        <span className="whitespace-nowrap text-quiet" title={dateLine(j.createdAt)}>
          {ago(j.createdAt)}
        </span>
      ),
    },
    { key: "status", header: "Status", sort: "status", cell: (j) => <Status job={j} /> },
    { key: "plates", header: "Plates", wide: true, cell: (j) => <Plates codes={j.plates.map((p) => p.code)} /> },
  ];
}

function PartProgress({ job, part }: { job: JobView; part: PartView }) {
  const c = part.counts;
  const words = c.printed >= c.total ? "all printed" : c.waiting === c.total ? (job.state === "active" ? "all waiting" : "") : c.waiting > 0 ? `${c.waiting} waiting` : "all on plates";
  return (
    <span className="flex w-[6.75rem] flex-col gap-1">
      <CopyBlocks counts={c} size="s" />
      {words && <span className="text-[0.78rem] text-quiet">{words}</span>}
    </span>
  );
}

export function partRows(job: JobView, selection: Selection, draw: DrawPart, act?: (part: PartView) => PartMenuActions): SubRow[] {
  return job.parts.map((part) => {
    const lock = partLock(job, part);
    return {
      key: part.id,
      checked: selection.has(part.code),
      label: `Pick ${part.code}, ${part.modelName}`,
      disabled: lock,
      onToggle: canPlate(job, part) ? (on: boolean) => selection.togglePart(job, part, on) : undefined,
      menu: { label: part.code, items: () => partMenu(job, part, selection.has(part.code), (on) => selection.togglePart(job, part, on), act?.(part)) },
      cells: {
        snippet: <PartPicture part={part} size={32} draw={draw} />,
        print: (
          <span className="flex min-w-[9rem] max-w-[16rem] flex-col items-start gap-0.5">
            <span className="max-w-full truncate text-quiet" title={part.modelName}>
              {part.modelName}
            </span>
            <IdChip code={part.code} />
          </span>
        ),
        copies: <span className="tnum">{part.quantity}</span>,
        filament: <FilamentChip material={part.material} colourName={part.colourName} colourHex={part.colourHex} className="whitespace-nowrap" />,
        weight: (
          <span className="tnum whitespace-nowrap font-mono text-[0.8rem] text-quiet">{part.weighing ? "weighing…" : part.grams == null ? "—" : formatGrams(part.grams * part.quantity)}</span>
        ),
        status: <PartProgress job={job} part={part} />,
        plates: <Plates codes={part.plates.filter((p) => p.status !== "cancelled" && p.status !== "failed").map((p) => p.code)} />,
      },
    };
  });
}

/* ---------- sorting by heading ---------- */

/** The server sorts names, owners and status one way only; dates both ways. */
export function headingSort(sort: JobSort): Sort {
  if (sort === "newest") return { key: "submitted", dir: "desc" };
  if (sort === "oldest") return { key: "submitted", dir: "asc" };
  return { key: sort, dir: "asc" };
}

export function sortFromHeading(s: Sort): JobSort {
  if (s.key === "submitted") return s.dir === "desc" ? "newest" : "oldest";
  return s.key as JobSort;
}
