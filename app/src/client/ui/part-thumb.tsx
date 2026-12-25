import { useEffect, useState } from "react";

import { Swatch } from "./select";

/*
 * A part's picture: a drawing of the model in the colour its owner picked,
 * on squared paper in an inked frame. Until a drawing exists, a marker cube
 * in that colour stands in, and `draw` (if given) is asked to make one.
 */

/** A cube doodled in marker: the part's colour on the faces, shade on the sides (the dark of text on a marker, so it stays dark in every theme), an ink outline. */
function MarkerCube({ colour, size }: { colour: string; size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden fill="none" stroke="var(--color-ink)" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className="overflow-visible">
      <path d="M12 3Q16 4.8 20 7.2Q20.3 12 19.8 16.5Q16 19 12 21Q8 19.2 4 16.7Q3.8 12 4.1 7.3Q8 4.8 12 3Z" fill={colour} />
      <path d="M12 11.7Q16 9.6 19.9 7.4Q20.2 12 19.8 16.5Q16 19 12 20.8Z" stroke="none" style={{ fill: "color-mix(in srgb, var(--color-on-marker) 28%, transparent)" }} />
      <path d="M4.2 7.4Q8 9.8 12 11.7Q11.8 16 12 20.8Q8 19.1 4.1 16.6Q3.9 12 4.2 7.4Z" stroke="none" style={{ fill: "color-mix(in srgb, var(--color-on-marker) 10%, transparent)" }} />
      <path d="M4.3 7.5Q8 9.8 12 11.6Q16 9.5 19.8 7.4M12 11.8Q11.8 16 12 20.5M14.6 15.4Q16.4 14.4 17.6 13.6M15 17.6Q16.6 16.7 17.6 16" />
    </svg>
  );
}

export type Thumbable = { id: string; title: string; pictureUrl: string | null; colourHex: string | null };

const asked = new Set<string>();

export function PartThumb({ part, size = 48, draw, className = "" }: { part: Thumbable; size?: number; draw?: (part: Thumbable) => void; className?: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!part.pictureUrl && draw && !asked.has(part.id)) {
      asked.add(part.id);
      draw(part);
    }
  }, [part, draw]);
  const show = part.pictureUrl && !broken;
  return (
    <span
      className={`px squared relative grid flex-none place-items-center overflow-hidden bg-(--ui-picture) [--px-c:var(--color-ink)] ${size < 44 ? "[--px-b:1.5px] [--px-r:5px]" : "[--px-r:8px]"} ${className}`}
      style={{ width: size, height: size }}
      title={part.title}
    >
      {show ? (
        <img src={part.pictureUrl!} alt="" draggable={false} onError={() => setBroken(true)} className="size-full object-contain p-[6%]" />
      ) : (
        <MarkerCube colour={part.colourHex ?? "#ffffff"} size={Math.max(14, Math.round(size * 0.56))} />
      )}
    </span>
  );
}

/** The first part's picture; more parts show as sheets behind it and a count in the corner. */
export function ThumbStack({ parts, size = 40, draw }: { parts: Thumbable[]; size?: number; draw?: (part: Thumbable) => void }) {
  const first = parts[0];
  if (!first) return null;
  const more = parts.length - 1;
  const behind = Math.min(more, 2);
  return (
    <span className="relative inline-block flex-none" style={{ width: size + behind * 3.5, height: size + behind * 3.5 }}>
      {Array.from({ length: behind }, (_, i) => (
        <span key={i} aria-hidden className={`px absolute bg-card [--px-c:var(--color-ink)] ${size < 44 ? "[--px-b:1.5px] [--px-r:5px]" : "[--px-r:8px]"}`} style={{ width: size, height: size, left: (behind - i) * 3.5, top: (behind - i) * 3.5, rotate: `${(i + 1) * 2.5}deg` }} />
      ))}
      <span className="absolute left-0 top-0">
        <PartThumb part={first} size={size} draw={draw} />
      </span>
      {more > 0 && (
        <span className="px sticker tnum absolute -right-2 -top-2 z-[1] grid h-[18px] min-w-[18px] place-items-center bg-flame px-1 text-[0.7rem] font-bold leading-none text-on-marker [--tilt:6deg] [--px-r:9px]" title={`${parts.length} parts`}>
          {parts.length}
        </span>
      )}
    </span>
  );
}

/** Material and colour, as people say it: ■ PLA · Black. */
export function FilamentChip({ material, colourName, colourHex, className = "" }: { material: string | null; colourName: string | null; colourHex: string | null; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-[0.88rem] ${className}`}>
      <Swatch hex={colourHex} size={12} />
      <span className="truncate">
        <span className="font-semibold">{material ?? "Any"}</span>
        {colourName && <span className="text-quiet"> · {colourName}</span>}
      </span>
    </span>
  );
}

type FilamentLike = { material: string; colourName: string; colourHex: string };

/** "PLA · Black, White + PETG · Red": each material once, with its colours. */
export function filamentsWords(list: readonly FilamentLike[]): string {
  const groups = new Map<string, string[]>();
  for (const f of list) {
    const colours = groups.get(f.material) ?? [];
    if (!colours.includes(f.colourName)) colours.push(f.colourName);
    groups.set(f.material, colours);
  }
  return [...groups].map(([material, colours]) => `${material} · ${colours.join(", ")}`).join(" + ");
}

/**
 * Every filament a plate prints with: one chip for one, or each colour's swatch overlapping with the
 * materials and colours named, when it combines several (H2C and U1 plates).
 */
export function FilamentChips({ filaments, className = "" }: { filaments: readonly FilamentLike[]; className?: string }) {
  if (filaments.length <= 1) {
    const f = filaments[0];
    return <FilamentChip material={f?.material ?? null} colourName={f?.colourName ?? null} colourHex={f?.colourHex ?? null} className={className} />;
  }
  const words = filamentsWords(filaments);
  return (
    <span title={words} aria-label={words} className={`inline-flex min-w-0 items-center gap-1.5 text-[0.88rem] ${className}`}>
      <span aria-hidden className="flex flex-none items-center">
        {filaments.map((f, i) => (
          <Swatch key={i} hex={f.colourHex} size={12} className={i ? "-ml-1" : ""} />
        ))}
      </span>
      <span aria-hidden className="truncate">
        {[...new Map(filaments.map((f) => [f.material, f])).keys()].map((material, i) => (
          <span key={material}>
            {i > 0 && <span className="text-faint"> + </span>}
            <span className="font-semibold">{material}</span>
            <span className="text-quiet"> · {[...new Set(filaments.filter((f) => f.material === material).map((f) => f.colourName))].join(", ")}</span>
          </span>
        ))}
      </span>
    </span>
  );
}
