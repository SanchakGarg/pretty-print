import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useJob } from "@client/lib/api";
import { drawMissingPart } from "@client/lib/pictures";
import { IdChip } from "@client/ui/badge";
import { useMenu } from "@client/ui/context-menu";
import { Creature } from "@client/ui/creature";
import { PartThumb } from "@client/ui/part-thumb";
import type { PlateDetail, Person } from "@shared/api";

import { plateJobMenu, platePartMenu } from "../plates/menu";
import { copyWords } from "./words";

type Row = {
  partId: string;
  partCode: string;
  modelName: string;
  colourHex: string;
  pictureUrl: string | null;
  meshUrl: string;
  /** Asked for, in all. */
  quantity: number;
  /** "P-XXXXX-07" for each of the job's own copies on this plate. */
  objectCodes: string[];
  /** Copies beyond what the job asked for (a reprint). */
  extras: number;
};

type Group = { jobCode: string; title: string; owner: Person | null; rows: Row[] };

/** Parts on the plate, gathered under the print they belong to, in the order they were put on. */
function groupsOf(plate: PlateDetail): Group[] {
  const items = new Map(plate.items.map((i) => [i.partId, i]));
  const out = new Map<string, Group>();
  for (const part of plate.parts) {
    const item = items.get(part.partId);
    const group = out.get(part.jobCode) ?? { jobCode: part.jobCode, title: item?.jobTitle ?? part.title, owner: item?.owner ?? null, rows: [] };
    group.rows.push({
      partId: part.partId,
      partCode: part.partCode,
      modelName: item?.modelName ?? part.partCode,
      colourHex: part.colourHex,
      pictureUrl: item?.pictureUrl ?? null,
      meshUrl: part.meshUrl,
      quantity: item?.quantity ?? part.objects.length,
      objectCodes: part.objects.filter((o) => !o.extra).map((o) => o.code),
      extras: part.objects.filter((o) => o.extra).length,
    });
    out.set(part.jobCode, group);
  }
  return [...out.values()];
}

/** What is on the plate: each print, its parts, and which of their copies. */
export function PlateObjects({ plate }: { plate: PlateDetail }) {
  const groups = groupsOf(plate);
  if (groups.length === 0) return <p className="text-quiet">Nothing is on this plate.</p>;
  return (
    <ul className="m-0 list-none divide-y divide-rule/70 p-0">
      {groups.map((group) => (
        <JobGroup key={group.jobCode} group={group} />
      ))}
    </ul>
  );
}

function JobGroup({ group }: { group: Group }) {
  const client = useQueryClient();
  const menu = useMenu();
  // The print says where each of its copies is, in the same order the All prints drawer counts them.
  const job = useJob(group.jobCode);
  const draw = useCallback(
    (row: Row) => drawMissingPart({ id: row.partId, modelUrl: row.meshUrl, modelFormat: "stl", colourHex: row.colourHex }, () => void client.invalidateQueries({ queryKey: ["plates"] })),
    [client],
  );

  const numbers = (row: Row) => {
    const copies = job.data?.parts.find((p) => p.id === row.partId)?.copies;
    if (!copies) return null;
    const here = new Set(row.objectCodes);
    const found = copies.flatMap((c, i) => (c.objectCode && here.has(c.objectCode) ? [i + 1] : []));
    // A failed or taken-apart plate no longer holds its copies, so they have no number here.
    return found.length === row.objectCodes.length ? found : null;
  };

  return (
    <li {...menu.bind(() => plateJobMenu(group.jobCode), { label: group.title })} className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <IdChip code={group.jobCode} />
        <span className="min-w-0 flex-1 truncate font-semibold">{group.title}</span>
        {group.owner && (
          <span className="flex items-center gap-1.5 text-[0.84rem] text-quiet">
            <Creature seed={group.owner.avatar} size={20} still />
            {group.owner.name}
          </span>
        )}
      </div>
      <ul className="m-0 mt-2.5 flex list-none flex-col gap-2 p-0">
        {group.rows.map((row) => {
          const n = numbers(row);
          const own = row.objectCodes.length;
          const count = own + row.extras;
          const ownWords = n ? copyWords(n, row.quantity) : own >= row.quantity ? (own === 1 ? "1 copy" : own === 2 ? "both copies" : `all ${own} copies`) : `${own} of ${row.quantity} copies`;
          const extraWords = row.extras === 1 ? "1 extra copy" : `${row.extras} extra copies`;
          return (
            <li key={row.partId} {...menu.bind(() => platePartMenu(row.partCode), { label: row.modelName })} className="flex items-center gap-3">
              <PartThumb part={{ id: row.partId, title: row.modelName, pictureUrl: row.pictureUrl, colourHex: row.colourHex }} size={44} draw={() => draw(row)} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.92rem] font-medium" title={row.modelName}>
                  {row.modelName}
                </div>
                <div className="flex flex-wrap gap-x-1.5 text-[0.8rem] text-quiet">
                  <span className="font-mono">{row.partCode}</span>
                  <span aria-hidden>·</span>
                  <span>{own === 0 ? extraWords : row.extras ? `${ownWords} + ${extraWords}` : ownWords}</span>
                </div>
              </div>
              <span className="tnum flex-none font-mono text-[0.86rem] font-semibold" aria-label={`${count} on this plate`}>
                ×{count}
              </span>
            </li>
          );
        })}
      </ul>
    </li>
  );
}
