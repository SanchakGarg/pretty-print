/**
 * The cards of the wrapped story. Each one is a page of the deck, drawn in
 * the sketchbook kit: dotted ground, ink outlines, marker fills and the
 * hand-lettered numbers the rest of the app uses.
 */
import type { ReactNode } from "react";

import { COLOUR_FAMILIES } from "@shared/colour-family";
import { formatDuration, formatGrams } from "@shared/format";
import type { WrappedAward, WrappedAwardId, WrappedColour, WrappedPrinter, WrappedYear } from "@shared/wrapped";
import { wrappedShareText } from "@shared/wrapped";
import { ArtFloor, PrinterArt } from "@client/pages/printers/art";
import { Button, ButtonLink } from "@client/ui/button";
import { copyText } from "@client/ui/context-menu";
import { Creature } from "@client/ui/creature";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { accentCss } from "@client/ui/scene/ink";
import { MarkerLine } from "@client/ui/surface";
import { useToast } from "@client/ui/toast";

import {
  BigStat,
  CardHead,
  CountUp,
  FactPill,
  MONTHS_LONG,
  MONTHS_SHORT,
  MiniStat,
  Sparkle,
  WEEKDAYS_LONG,
  dayLabel,
  formatCount,
  hourLabel,
  printsText,
  vars,
  wrappedHours,
} from "./bits";

/* ---------- small shared bits ---------- */

const pctOf = (share: number | null) => (share == null ? "—" : `${Math.round(share * 100)}%`);
const endedOf = (s: Pick<WrappedPrinter, "printed" | "failed" | "cancelled">) => s.printed + s.failed + s.cancelled;
const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

function CoverFigure({ value, label }: { value: ReactNode; label: string }) {
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span className="font-hand tnum text-[1.65rem] leading-none text-text">{value}</span>
      <span className="text-[0.68rem] font-bold uppercase tracking-[0.09em] text-faint">{label}</span>
    </span>
  );
}

function colourSwatch(c: WrappedColour): string | null {
  if (c.hex) return c.hex;
  if (!c.family) return null;
  return COLOUR_FAMILIES.find((f) => f.id === c.family)?.swatch ?? null;
}

function ColourDot({ colour, small }: { colour: WrappedColour; small?: boolean }) {
  const swatch = colourSwatch(colour);
  return (
    <span
      aria-hidden
      className={`inline-block flex-none rounded-full shadow-[0_0_0_1.5px_var(--color-ink)] ${small ? "size-4" : "size-6"}`}
      style={{
        background: swatch ?? "repeating-linear-gradient(45deg, var(--color-rule) 0 2px, var(--color-well) 2px 5px)",
      }}
    />
  );
}

function FavTile({ icon, label, children, className = "" }: { icon: IconName; label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 rounded-[12px_6px_10px_7px/7px_10px_6px_12px] bg-well px-3.5 py-3 shadow-[0_0_0_1.5px_var(--color-rule)] ${className}`}>
      <div className="mb-1.5 flex items-center gap-1.5 text-[0.66rem] font-bold uppercase tracking-[0.08em] text-faint">
        <PixelIcon name={icon} size={13} weight={2.6} />
        {label}
      </div>
      {children}
    </div>
  );
}

/* ---------- cover ---------- */

export function CoverCard({ w, onNext }: { w: WrappedYear; onNext: () => void }) {
  const t = w.totals;
  const printers = t.activePrinters === 1 ? "one printer" : `${t.activePrinters} printers`;
  return (
    <div className="relative">
      <Sparkle className="right-[10%] top-[2%] hidden sm:block" size={30} />
      <Sparkle className="left-[44%] top-[4%] hidden opacity-70 lg:block" colour="var(--color-plan)" size={20} />
      <Sparkle className="bottom-[16%] left-[40%] hidden opacity-60 md:block" colour="var(--color-done)" size={18} />
      <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-8">
        <div className="min-w-0">
          <div className="mb-2 inline-flex items-center gap-2 text-[0.72rem] font-bold uppercase tracking-[0.12em] text-faint">
            <PixelIcon name="sparkle" size={14} weight={2.6} />
            Pretty Print · Year in review
          </div>
          <h2 className="font-hand m-0 text-[clamp(2.4rem,8vw,5.2rem)] font-semibold leading-[0.92] tracking-tight text-text">
            <span className="block text-[0.4em] font-bold uppercase tracking-[0.16em] text-quiet">Wrapped</span>
            <span className="relative isolate inline-block">
              {w.year}
              <MarkerLine className="-bottom-[0.1em] left-[-4%] -z-10 h-[0.4em] w-[108%] opacity-85 dark:opacity-40" width={16} delay={120} />
            </span>
          </h2>
          <p className="mb-0 mt-4 max-w-[46ch] text-[1rem] leading-relaxed text-quiet sm:text-[1.06rem]">
            <strong className="font-semibold text-text">{printsText(t.prints)}</strong> rolled off {printers} this year
            {t.hours > 0 && (
              <>
                , keeping them busy for <strong className="font-semibold text-text">{wrappedHours(t.hours)}</strong>
              </>
            )}
            . Here is how {w.year} went.
          </p>
          <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3">
            <CoverFigure value={<CountUp value={t.prints} format={formatCount} />} label="prints" />
            {t.hours > 0 && <CoverFigure value={<CountUp value={t.hours} format={wrappedHours} />} label="printing" />}
            {t.grams > 0 && (
              <CoverFigure
                value={<CountUp value={t.grams} format={(n) => `${t.gramsEstimated > 0 ? "≈" : ""}${formatGrams(n)}`} />}
                label="filament"
              />
            )}
            {t.successRate != null && (
              <CoverFigure value={<CountUp value={t.successRate * 100} format={(n) => `${Math.round(n)}%`} />} label="clean prints" />
            )}
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button kind="main" icon="sparkle" trail="right" onClick={onNext}>
              Start the wrap
            </Button>
            <span className="hidden text-[0.78rem] text-faint sm:inline">or use ← → on the keyboard</span>
          </div>
        </div>

        <div className="relative mx-auto flex size-[190px] flex-none items-center justify-center sm:size-[236px] lg:mx-0 lg:justify-self-center">
          <span aria-hidden className="absolute inset-4 rounded-[46%_54%_50%_50%/52%_46%_54%_48%] bg-flame-wash shadow-[0_0_0_2px_var(--color-ink),4px_5px_0_var(--color-drop)] [transform:rotate(-3.5deg)]" />
          <span aria-hidden className="absolute inset-1 rounded-[50%_46%_54%_48%/48%_52%_46%_54%] border-2 border-dashed border-ink/45 [transform:rotate(3deg)]" />
          <Creature seed={`wrapped-${w.year}`} size={120} pose="cheer" title={`The ${w.year} wrapped buddy`} className="relative" />
        </div>
      </div>
    </div>
  );
}

/* ---------- the year in numbers ---------- */

export function NumbersCard({ w }: { w: WrappedYear }) {
  const t = w.totals;
  const ended = endedOf(t);
  const approx = t.gramsEstimated > 0 && t.grams > 0 ? "≈" : "";
  const endedBits = [`${formatCount(t.printed)} printed clean`];
  if (t.failed) endedBits.push(`${formatCount(t.failed)} failed`);
  if (t.cancelled) endedBits.push(`${formatCount(t.cancelled)} cancelled`);
  if (t.running) endedBits.push(`${formatCount(t.running)} still going`);

  const gramsHint =
    t.grams <= 0
      ? "No filament recorded yet"
      : t.gramsEstimated > 0
        ? `Includes ${formatGrams(t.gramsEstimated)} from the slicer's estimate`
        : "On prints that ended";

  return (
    <>
      <CardHead
        kicker="Headline numbers"
        title="The year in big figures"
        lead={`Everything the printers got up to from 1 January to 31 December ${w.year}, added up.`}
      />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <BigStat
          label="Prints started"
          icon="printer"
          tone="flame"
          value={<CountUp value={t.prints} format={formatCount} />}
          hint={endedBits.join(" · ")}
        />
        <BigStat
          label="Time printing"
          icon="clock"
          tone="run"
          value={<CountUp value={t.hours} format={wrappedHours} />}
          hint={ended > 0 ? "On prints that ended" : "Nothing has ended yet"}
        />
        <BigStat
          label="Filament used"
          icon="spool"
          tone="plan"
          value={
            t.grams <= 0 ? (
              "—"
            ) : (
              <CountUp value={t.grams} format={(n) => `${approx}${formatGrams(n)}`} />
            )
          }
          hint={gramsHint}
        />
        <BigStat
          label="Success rate"
          icon="check"
          tone="done"
          value={
            t.successRate == null ? (
              "—"
            ) : (
              <CountUp value={t.successRate * 100} format={(n) => `${Math.round(n)}%`} />
            )
          }
          hint={ended > 0 ? `${formatCount(t.printed)} of ${formatCount(ended)} prints that ended came out clean` : "Nothing has ended yet"}
        />
      </div>
      <p className="mb-0 mt-5 max-w-[62ch] text-[0.92rem] leading-relaxed text-quiet">
        {ended > 0 && t.hours > 0 && (
          <>
            That is an average of <strong className="font-semibold text-text">{wrappedHours(t.hours / ended)}</strong> per print that ended
            {t.activePrinters > 0 && (
              <>
                , spread across {t.activePrinters === 1 ? "a single printer" : `${t.activePrinters} printers`}
              </>
            )}
            .
          </>
        )}{" "}
        {t.busiestDay && (
          <>
            The busiest single day was <strong className="font-semibold text-text">{dayLabel(t.busiestDay.date)}</strong>, with{" "}
            {printsText(t.busiestDay.count)}.
          </>
        )}
      </p>
    </>
  );
}

/* ---------- month by month ---------- */

export function RhythmCard({ w }: { w: WrappedYear }) {
  const t = w.totals;
  const months = t.months;
  const max = Math.max(1, ...months);
  const busiest = t.busiestMonth;
  const topMonthCount = busiest != null ? (months[busiest] ?? 0) : 0;
  const chartLabel = `Prints started each month of ${w.year}: ${MONTHS_LONG.map((m, i) => `${m}, ${months[i] ?? 0}`).join("; ")}.`;

  return (
    <>
      <CardHead
        kicker="Month by month"
        title="How the year rolled"
        lead="Some months were quiet; some had the printers going day and night. The tallest bar is the busiest month."
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)] lg:items-start lg:gap-8">
        <div role="img" aria-label={chartLabel} className="grid grid-cols-12 gap-1.5 sm:gap-2.5">
          {months.map((count, i) => {
            const on = i === busiest;
            const height = count > 0 ? Math.max(8, Math.round((count / max) * 100)) : 0;
            return (
              <div key={i} className="flex min-w-0 flex-col items-center gap-1.5" title={`${MONTHS_LONG[i] ?? ""}: ${printsText(count)}`}>
                <span className={`tnum h-4 text-[0.68rem] font-semibold leading-none ${on ? "text-text" : "hidden text-quiet sm:block"}`}>
                  {count > 0 ? count : ""}
                </span>
                <div className="flex h-36 w-full items-end justify-center sm:h-48">
                  <span
                    className={`wrapped-bar-y block w-full max-w-[28px] rounded-t-[5px] border-[1.5px] border-b-0 border-ink ${
                      on ? "bg-run" : "bg-flame"
                    } ${count === 0 ? "opacity-30" : ""}`}
                    style={vars({ height: count > 0 ? `${height}%` : "3px", "--bar-delay": `${i * 45}ms` })}
                  />
                </div>
                <span className={`text-[0.66rem] font-semibold uppercase tracking-[0.03em] sm:text-[0.72rem] ${on ? "text-text" : "text-quiet"}`}>
                  {MONTHS_SHORT[i]}
                </span>
              </div>
            );
          })}
        </div>

        <div className="flex flex-col gap-2.5">
          {busiest != null && (
            <FactPill icon="calendar" label="Busiest month" value={`${MONTHS_LONG[busiest] ?? ""} · ${printsText(topMonthCount)}`} />
          )}
          {t.busiestWeekday != null && (
            <FactPill icon="flag" label="Favourite weekday" value={WEEKDAYS_LONG[t.busiestWeekday] ?? ""} />
          )}
          {t.busiestHour != null && (
            <FactPill icon="zap" label="Rush hour" value={`${hourLabel(t.busiestHour)} — when the most prints kick off`} />
          )}
          {t.busiestDay && (
            <FactPill icon="star" label="Busiest day" value={`${dayLabel(t.busiestDay.date)} · ${printsText(t.busiestDay.count)}`} />
          )}
          {t.nightShare != null && (
            <p className="mb-0 mt-1 text-[0.84rem] leading-relaxed text-quiet">
              <strong className="font-semibold text-text">{pctOf(t.nightShare)}</strong> of the year's prints started after dark (8 pm – 6 am), and{" "}
              <strong className="font-semibold text-text">{pctOf(t.weekendShare)}</strong> on a weekend.
            </p>
          )}
        </div>
      </div>
    </>
  );
}

/* ---------- the printers' race ---------- */

export function RaceCard({ w, onJump }: { w: WrappedYear; onJump: (code: string) => void }) {
  const top = Math.max(1, w.printers[0]?.prints ?? 1);
  return (
    <>
      <CardHead
        kicker="The printers' race"
        title="Who printed the most?"
        lead="Every printer's year, side by side. Pick one to jump straight to its spotlight."
      />
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {w.printers.map((p, i) => {
          const width = Math.max(5, Math.round((p.prints / top) * 100));
          return (
            <li key={p.code}>
              <button
                type="button"
                onClick={() => onJump(p.code)}
                aria-label={`${p.name}: ${printsText(p.prints)}. Jump to its spotlight.`}
                className="group grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-[12px_6px_10px_7px/7px_10px_6px_12px] px-2.5 py-2 text-left transition-colors hover:bg-well focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link"
              >
                <span className="font-hand tnum grid size-9 flex-none place-items-center rounded-full bg-flame text-[1.05rem] leading-none text-flame-deep shadow-[0_0_0_1.5px_var(--color-ink)]">
                  {p.rank}
                </span>
                <span className="block min-w-0">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="truncate text-[0.98rem] font-semibold text-text group-hover:text-link">{p.name}</span>
                    <span className="tnum text-[0.78rem] text-quiet">
                      {wrappedHours(p.hours)}
                      {p.grams > 0 ? ` · ${p.gramsEstimated > 0 ? "≈" : ""}${formatGrams(p.grams)}` : ""}
                    </span>
                  </span>
                  <span className="mt-1.5 block h-3.5 w-full overflow-hidden rounded-full bg-well shadow-[inset_0_0_0_1.5px_var(--color-rule)]">
                    <span
                      className="wrapped-bar-x block h-full rounded-full shadow-[inset_0_0_0_1.5px_var(--color-ink)]"
                      style={vars({ width: `${width}%`, background: accentCss(p.accent), "--bar-delay": `${i * 70}ms` })}
                    />
                  </span>
                </span>
                <span className="flex flex-none flex-col items-end">
                  <span className="font-hand tnum text-[1.55rem] leading-none text-text">{p.prints}</span>
                  <span className="mt-0.5 text-[0.66rem] font-bold uppercase tracking-[0.07em] text-faint">prints</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/* ---------- one printer's spotlight ---------- */

export function SpotlightCard({ w, p }: { w: WrappedYear; p: WrappedPrinter }) {
  const multi = w.printers.length > 1;
  const ended = endedOf(p);
  const top = p.topMaterials[0] ?? null;
  const favColour = p.topColours[0] ?? null;
  const favHex = favColour ? colourSwatch(favColour) : null;
  const favMonth = p.busiestMonth;
  const monthCount = favMonth != null ? (p.months[favMonth] ?? 0) : 0;
  const approx = p.gramsEstimated > 0 && p.grams > 0 ? "≈" : "";
  const kicker = multi ? (p.rank === 1 ? "No. 1 · Printer of the Year" : `No. ${p.rank} · Spotlight`) : "Spotlight";

  return (
    <>
      <CardHead
        kicker={kicker}
        title={`${p.name}’s year`}
        lead="A close look at the machine, its favourite things and the kind of year it had."
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-7">
        {/* the printer on its floor, then its personality sticker */}
        <div className="flex min-w-0 flex-col gap-4">
          <div className="ground relative flex h-[235px] flex-none items-end justify-center overflow-hidden rounded-[16px_9px_14px_10px/10px_14px_9px_16px] shadow-[0_0_0_2px_var(--color-ink),4px_5px_0_var(--color-drop)] lg:h-[304px]">
            <ArtFloor className="absolute inset-x-0 bottom-0 h-[24px] w-full" />
            <PrinterArt
              look={p.look}
              accent={p.accent}
              bed={p.bed ?? undefined}
              doing="finished"
              on
              percent={100}
              thread={favHex}
              slots={[null, null, null, null]}
              className="relative mb-[24px]"
            />
          </div>
          <div className="px px-ink sticker flex flex-col gap-1 bg-flame-wash px-4 py-3 text-flame-deep" style={vars({ "--tilt": "-1.2deg" })}>
            <div className="text-[0.66rem] font-bold uppercase tracking-[0.11em] opacity-75">Its type this year</div>
            <div className="font-hand text-[1.55rem] font-semibold leading-none">{p.personality.title}</div>
            <p className="m-0 text-[0.86rem] leading-snug">{p.personality.blurb}</p>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
            <MiniStat
              label="Prints"
              value={<CountUp value={p.prints} format={formatCount} />}
              hint={
                ended > 0
                  ? [`${formatCount(p.printed)} printed clean`, p.failed ? `${formatCount(p.failed)} failed` : "", p.cancelled ? `${formatCount(p.cancelled)} cancelled` : ""]
                      .filter(Boolean)
                      .join(" · ")
                  : p.running
                    ? "Still going"
                    : "No prints ended yet"
              }
            />
            <MiniStat
              label="Success rate"
              value={p.successRate == null ? "—" : `${Math.round(p.successRate * 100)}%`}
              hint={ended > 0 ? `of ${formatCount(ended)} prints that ended` : "nothing has ended yet"}
            />
            <MiniStat label="Time printing" value={wrappedHours(p.hours)} hint={ended > 0 ? "on prints that ended" : "nothing has ended yet"} />
            <MiniStat
              label="Filament"
              value={p.grams > 0 ? `${approx}${formatGrams(p.grams)}` : "—"}
              hint={p.grams <= 0 ? "none recorded yet" : p.gramsEstimated > 0 ? "part slicer's estimate" : "on prints that ended"}
            />
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            {top && (
              <FavTile icon="spool" label="Favourite filament">
                <div className="font-hand text-[1.35rem] font-semibold leading-none text-text">{top.type}</div>
                <div className="mt-1 text-[0.78rem] text-quiet">
                  {formatGrams(top.grams)} used{top.estimated ? " · part estimated" : ""}
                </div>
                {p.topMaterials.length > 1 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {p.topMaterials.slice(1).map((m) => (
                      <span key={m.type} className="rounded-full bg-ground px-2 py-0.5 text-[0.7rem] text-quiet shadow-[0_0_0_1px_var(--color-rule)]">
                        {m.type} · {formatGrams(m.grams)}
                      </span>
                    ))}
                  </div>
                )}
              </FavTile>
            )}

            {favColour && (
              <FavTile icon="brush" label="Favourite colour">
                <div className="flex items-center gap-2">
                  <ColourDot colour={favColour} />
                  <span className="font-hand text-[1.35rem] font-semibold leading-none text-text">{favColour.name}</span>
                </div>
                <div className="mt-1 text-[0.78rem] text-quiet">{formatGrams(favColour.grams)} used</div>
                {p.topColours.length > 1 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {p.topColours.slice(1).map((c, i) => (
                      <ColourDot key={`${c.name}-${i}`} colour={c} small />
                    ))}
                  </div>
                )}
              </FavTile>
            )}

            {favMonth != null && (
              <FavTile icon="calendar" label="Busiest month">
                <div className="font-hand text-[1.35rem] font-semibold leading-none text-text">{MONTHS_LONG[favMonth] ?? ""}</div>
                <div className="mt-1 text-[0.78rem] text-quiet">{printsText(monthCount)} started</div>
              </FavTile>
            )}

            {p.longest && (
              <FavTile icon="hourglass" label="Longest print">
                <div className="font-hand text-[1.35rem] font-semibold leading-none text-text">{formatDuration(p.longest.seconds)}</div>
                <div className="mt-1 truncate text-[0.78rem] text-quiet" title={p.longest.name}>
                  “{p.longest.name}”{p.longest.grams != null ? ` · ${formatGrams(p.longest.grams)}` : ""}
                </div>
              </FavTile>
            )}

            {p.topPrint && (
              <FavTile icon="star" label="Printed most often" className="sm:col-span-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-hand min-w-0 truncate text-[1.35rem] font-semibold leading-none text-text">{p.topPrint.name}</span>
                  <span className="tnum flex-none rounded-full bg-flame px-2.5 py-0.5 text-[0.78rem] font-semibold text-flame-deep shadow-[0_0_0_1.5px_var(--color-ink)]">
                    × {formatCount(p.topPrint.count)}
                  </span>
                </div>
              </FavTile>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

/* ---------- our type this year ---------- */

export function TypeCard({ w }: { w: WrappedYear }) {
  const t = w.totals;
  const printers = t.activePrinters === 1 ? "one printer" : `${t.activePrinters} printers`;
  return (
    <>
      <CardHead
        kicker="The makerspace, summed up"
        title="Our type this year"
        lead="Every year has a personality. Here is what the printers' year says about ours."
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-center lg:gap-8">
        <div
          className="px px-ink relative overflow-hidden bg-flame-wash px-5 py-6 text-flame-deep sm:px-7 sm:py-7"
          style={vars({ "--px-d": "4px", "--px-dc": "var(--color-ink)", "--px-r": "13px", transform: "rotate(-0.6deg)" })}
        >
          <Sparkle className="right-4 top-4 opacity-60" colour="currentColor" size={28} />
          <div className="text-[0.7rem] font-bold uppercase tracking-[0.12em] opacity-75">Your makerspace is</div>
          <div className="font-hand mt-1 text-[clamp(1.9rem,5vw,3rem)] font-semibold leading-[1.02]">{w.personality.title}</div>
          <p className="mb-0 mt-2.5 max-w-[46ch] text-[0.98rem] leading-relaxed">{w.personality.blurb}</p>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex items-center gap-4">
            <Creature seed={`wrapped-${w.year}-${w.personality.id}`} size={72} pose="cheer" className="flex-none" />
            <p className="m-0 text-[0.92rem] leading-relaxed text-quiet">
              A year in the life of {printers}: <strong className="font-semibold text-text">{printsText(t.prints)}</strong> and{" "}
              <strong className="font-semibold text-text">{wrappedHours(t.hours)}</strong> on the clock.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <MiniStat label="After dark" value={pctOf(t.nightShare)} hint="of prints started 8 pm – 6 am" />
            <MiniStat label="Weekend makers" value={pctOf(t.weekendShare)} hint="started on a Saturday or Sunday" />
            {t.successRate != null && <MiniStat label="Clean prints" value={`${Math.round(t.successRate * 100)}%`} hint="of prints that ended" />}
            {t.busiestMonth != null && (
              <MiniStat label="Peak month" value={MONTHS_SHORT[t.busiestMonth] ?? ""} hint={`${printsText(t.months[t.busiestMonth] ?? 0)} started`} />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

/* ---------- awards ---------- */

const AWARD_ICON: Record<WrappedAwardId, IconName> = {
  champion: "star",
  workhorse: "clock",
  perfectionist: "check",
  colourist: "brush",
  "night-owl": "sparkle",
  marathoner: "hourglass",
};

function AwardCard({ award, accent, onJump }: { award: WrappedAward; accent: string; onJump: () => void }) {
  return (
    <button
      type="button"
      onClick={onJump}
      aria-label={`${award.title}: ${award.printer.name}, ${award.value}. Jump to its spotlight.`}
      className="group flex h-full cursor-pointer flex-col items-start gap-2 rounded-[13px_7px_11px_8px/8px_11px_7px_13px] bg-well p-4 text-left shadow-[0_0_0_1.5px_var(--color-rule)] transition duration-150 hover:-translate-y-0.5 hover:bg-card hover:shadow-[0_0_0_2px_var(--color-ink),3px_4px_0_var(--color-drop)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link"
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span
          className="grid size-8 flex-none place-items-center rounded-[9px_5px_8px_5px/5px_8px_5px_9px] text-on-marker shadow-[0_0_0_1.5px_var(--color-ink)]"
          style={{ background: accent }}
        >
          <PixelIcon name={AWARD_ICON[award.id]} size={16} weight={2.6} />
        </span>
        <span className="text-right text-[0.68rem] font-bold uppercase tracking-[0.1em] text-faint">{award.title}</span>
      </div>
      <div className="font-hand text-[2rem] font-semibold leading-none text-text">{award.value}</div>
      <div className="text-[0.88rem] font-semibold leading-snug text-text group-hover:text-link">{award.printer.name}</div>
      <p className="m-0 text-[0.82rem] leading-snug text-quiet">{award.blurb}</p>
    </button>
  );
}

export function AwardsCard({ w, onJump }: { w: WrappedYear; onJump: (code: string) => void }) {
  const accentOf = (code: string) => {
    const p = w.printers.find((x) => x.code === code);
    return accentCss(p?.accent ?? "orange");
  };
  return (
    <>
      <CardHead kicker="The superlatives" title="Awards season" lead="The envelopes, please. Pick an award to meet its winner." />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {w.awards.map((a) => (
          <AwardCard key={a.id} award={a} accent={accentOf(a.printer.code)} onJump={() => onJump(a.printer.code)} />
        ))}
      </div>
    </>
  );
}

/* ---------- share card ---------- */

function PosterStat({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-2" : ""}`}>
      <dt className="text-[0.66rem] font-bold uppercase tracking-[0.08em] text-faint">{label}</dt>
      <dd className="font-hand m-0 mt-0.5 truncate text-[1.35rem] font-semibold leading-none text-text">{value}</dd>
    </div>
  );
}

export function ShareCard({ w, onReplay, onDone }: { w: WrappedYear; onReplay: () => void; onDone: () => void }) {
  const toast = useToast();
  const t = w.totals;
  const approx = t.gramsEstimated > 0 && t.grams > 0 ? "≈" : "";
  const printers = t.activePrinters === 1 ? "one printer" : `${t.activePrinters} printers`;

  const copy = async () => {
    const ok = await copyText(wrappedShareText(w));
    if (ok) toast.say("Copied — paste it in the group chat.");
    else toast.oops("Could not copy. Select the text on the card and copy it by hand.");
  };

  return (
    <>
      <CardHead kicker="Take it with you" title="That’s a wrap" lead="Copy the year at a glance, or go back and read it all again." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:items-center lg:gap-8">
        {/* the poster: a ticket you could pin to the workshop door */}
        <div
          className="relative mx-auto w-full max-w-[30rem] rounded-[14px_8px_13px_9px/9px_13px_8px_14px] bg-well px-5 pb-5 pt-4 shadow-[0_0_0_2px_var(--color-ink),4px_5px_0_var(--color-drop)] sm:px-7 sm:pb-7 sm:pt-5"
          style={{ transform: "rotate(-0.8deg)" }}
        >
          <div className="flex items-center justify-between gap-2 border-b-2 border-dashed border-ink/35 pb-3 text-[0.66rem] font-bold uppercase tracking-[0.12em] text-faint">
            <span>Pretty Print · Wrapped {w.year}</span>
            <span>No. {w.year}</span>
          </div>
          <div className="mt-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[0.68rem] font-bold uppercase tracking-[0.1em] text-faint">Our type</div>
              <div className="font-hand mt-0.5 text-[clamp(1.7rem,4.5vw,2.3rem)] font-semibold leading-[1.05] text-text">{w.personality.title}</div>
            </div>
            <Creature seed={`wrapped-${w.year}`} size={72} pose="cheer" className="flex-none" />
          </div>
          <p className="mb-0 mt-2 text-[0.9rem] leading-relaxed text-quiet">{w.personality.blurb}</p>
          <dl className="m-0 mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
            <PosterStat label="Prints" value={formatCount(t.prints)} />
            <PosterStat label="Time printing" value={wrappedHours(t.hours)} />
            {t.grams > 0 && <PosterStat label="Filament" value={`${approx}${formatGrams(t.grams)}`} />}
            {t.successRate != null && <PosterStat label="Success rate" value={`${Math.round(t.successRate * 100)}%`} />}
            {t.topPrinter && <PosterStat label="Printer of the Year" value={t.topPrinter.name} wide />}
            {t.topMaterials[0] && <PosterStat label="Top material" value={t.topMaterials[0].type} />}
            {t.topColours[0] && t.topColours[0].family && <PosterStat label="Top colour" value={t.topColours[0].name} />}
          </dl>
          <div className="mt-5 flex items-center gap-2 border-t-2 border-dashed border-ink/35 pt-3 text-[0.72rem] text-faint">
            <PixelIcon name="sparkle" size={13} weight={2.6} />
            {printsText(t.prints)} across {printers} in {w.year}.
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-2.5">
          <Button kind="main" size="l" icon="copy" onClick={copy} wide>
            Copy the summary
          </Button>
          <div className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
            <Button kind="plain" icon="refresh" onClick={onReplay}>
              Replay
            </Button>
            <Button kind="plain" icon="clock" onClick={onDone}>
              Back to history
            </Button>
            <ButtonLink to="/printers" kind="plain" icon="printer">
              Printers
            </ButtonLink>
          </div>
          <p className="mb-0 mt-1 text-center text-[0.8rem] leading-snug text-quiet lg:text-left">
            Next year’s wrap fills up as the plates go round. See you in {w.year + 1}.
          </p>
        </div>
      </div>
    </>
  );
}
