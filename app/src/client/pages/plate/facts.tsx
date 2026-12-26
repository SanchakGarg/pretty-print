import type { ReactNode } from "react";

import { plateFileUrl } from "@client/lib/api";
import { Creature } from "@client/ui/creature";
import { FilamentChips } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Card, Fact } from "@client/ui/surface";
import type { PlateDetail } from "@shared/api";
import { formatDuration, formatGrams, relativeTime } from "@shared/format";
import { BRIM_MODES, INFILL_PATTERNS } from "@shared/print-settings";

import { tidyPreset } from "./words";

const SUPPORTS = { off: "None", auto: "Where needed", tree: "Tree, where needed", painted: "Only where painted", "painted-tree": "Trees, only where painted" } as const;

const mono = (text: string) => <span className="font-mono text-[0.9rem]">{text}</span>;

/** What it prints in, on what, with which settings, and what it takes. */
export function PlateFacts({ plate }: { plate: PlateDetail }) {
  const s = plate.settings;
  const brim = BRIM_MODES.find((b) => b.value === s.brim)?.label ?? s.brim;
  const infill = INFILL_PATTERNS.find((p) => p.value === s.infillPattern)?.label ?? s.infillPattern;

  const facts: Array<[string, ReactNode]> = [
    ["Printer", plate.printer.name],
    [plate.filaments.length > 1 ? "Filaments" : "Filament", <FilamentChips filaments={plate.filaments} className="!text-[0.94rem]" />],
    ["Quality", tidyPreset(plate.processPreset)],
    [plate.filaments.length > 1 ? "Filament profiles" : "Filament profile", [...new Set(plate.filaments.map((f) => tidyPreset(f.profile)))].join(", ") || tidyPreset(plate.filamentPreset)],
    ["Bed", plate.bedType],
  ];
  if (plate.grams != null) facts.push(["Weight", mono(formatGrams(plate.grams))]);
  if (plate.seconds != null) facts.push(["Print time", mono(formatDuration(plate.seconds))]);
  if (plate.supportUsed != null) facts.push(["Supports used", plate.supportUsed ? "Yes" : "None"]);
  // A demo plate moves on a revision when it is sliced for a preview, edited or not.
  facts.push(["Revision", plate.revision > 1 ? `${plate.revision}, ${plate.demo ? "sliced for a preview" : "edited"}` : "1"]);
  facts.push([
    "Made by",
    <span className="flex items-center gap-1.5">
      <Creature seed={plate.createdBy.avatar} size={20} still />
      <span className="truncate">{plate.createdBy.name}</span>
    </span>,
  ]);
  facts.push(["Made", <time dateTime={plate.createdAt}>{relativeTime(plate.createdAt)}</time>]);
  if (plate.finishedAt) facts.push([plate.status === "failed" ? "Stopped" : "Finished", <time dateTime={plate.finishedAt}>{relativeTime(plate.finishedAt)}</time>]);
  facts.push([
    "Sliced file",
    plate.hasFile ? (
      <a href={plateFileUrl(plate.code)} download className="inline-flex items-center gap-1 font-semibold text-link hover:underline">
        <PixelIcon name="download" size={12} />
        Download
      </a>
    ) : (
      <span className="text-quiet">{plate.demo ? "None: a demo plate" : plate.status === "slicing" ? "Being made" : "None yet"}</span>
    ),
  ]);

  const settings: Array<[string, string]> = [
    ["Walls", String(s.wallLoops)],
    ["Top and bottom", `${s.topShells} and ${s.bottomShells} layers`],
    ["Infill", `${s.infillDensity}% ${infill.toLowerCase()}`],
    ["Supports", s.support === "off" ? SUPPORTS.off : `${SUPPORTS[s.support]}, ${s.supportAngle}°${s.supportBuildPlateOnly ? ", from the bed only" : ""}`],
    ["Brim", s.brim === "no_brim" || s.brim === "auto_brim" ? brim : `${brim}, ${s.brimWidth} mm`],
    ["Raft", s.raftLayers ? `${s.raftLayers} layers` : "None"],
  ];

  return (
    <Card className="flex flex-col gap-6 p-5 sm:p-6">
      <section aria-labelledby="facts-title">
        <h2 id="facts-title" className="mb-4 text-[1.05rem] font-bold">
          About this plate
        </h2>
        <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-4">
          {facts.map(([label, value]) => (
            <Fact key={label} label={label}>
              {value}
            </Fact>
          ))}
        </dl>
      </section>
      <section aria-labelledby="settings-title" className="border-t border-rule/70 pt-5">
        <h2 id="settings-title" className="mb-4 text-[1.05rem] font-bold">
          Print settings
        </h2>
        <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
          {settings.map(([label, value]) => (
            <Fact key={label} label={label}>
              {value}
            </Fact>
          ))}
        </dl>
      </section>
      {plate.notes && (
        <section aria-labelledby="notes-title" className="border-t border-rule/70 pt-5">
          <h2 id="notes-title" className="mb-2 text-[1.05rem] font-bold">
            Notes
          </h2>
          <p className="max-w-[70ch] whitespace-pre-wrap break-words text-quiet">{plate.notes}</p>
        </section>
      )}
    </Card>
  );
}
