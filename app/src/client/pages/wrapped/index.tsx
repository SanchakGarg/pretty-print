/**
 * Admins: the year in review, Spotify-Wrapped style. A deck of hand-drawn
 * cards you step through with the buttons, the progress bars, the arrow
 * keys or a swipe: the headline numbers, the months, the printers' race,
 * a spotlight for each printer, the makerspace's type for the year, the
 * awards, and a poster to copy and share.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import type { WrappedYear } from "@shared/wrapped";
import { useWrapped } from "@client/lib/history";
import { Button, ButtonLink } from "@client/ui/button";
import { EmptyState } from "@client/ui/scene";
import { Page } from "@client/ui/shell";
import { Skeleton } from "@client/ui/surface";

import { AwardsCard, CoverCard, NumbersCard, RaceCard, RhythmCard, ShareCard, SpotlightCard, TypeCard } from "./cards";
import "./wrapped.css";

type DeckCard = { id: string; label: string; body: ReactNode };
type Direction = "next" | "prev";

/** Where the deck's handlers read the current spot from, so `go` stays the same function all deck long. */
type Spot = { at: number; count: number };

function Deck({ w }: { w: WrappedYear }) {
  const [index, setIndex] = useState(0);
  const [dir, setDir] = useState<Direction>("next");
  const spot = useRef<Spot>({ at: 0, count: 0 });
  const jumps = useRef<Map<string, number>>(new Map());
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);

  const go = useCallback((to: number) => {
    const { at, count } = spot.current;
    const next = Math.max(0, Math.min(to, count - 1));
    if (next === at) return;
    spot.current = { at: next, count };
    setDir(next > at ? "next" : "prev");
    setIndex(next);
  }, []);

  const jumpTo = useCallback(
    (code: string) => {
      const at = jumps.current.get(code);
      if (at != null) go(at);
    },
    [go],
  );
  const start = useCallback(() => go(1), [go]);
  const replay = useCallback(() => go(0), [go]);

  const cards = useMemo<DeckCard[]>(() => {
    const list: DeckCard[] = [
      { id: "cover", label: "Cover", body: <CoverCard w={w} onNext={start} /> },
      { id: "numbers", label: "The year in numbers", body: <NumbersCard w={w} /> },
      { id: "rhythm", label: "Month by month", body: <RhythmCard w={w} /> },
    ];
    if (w.printers.length > 1) list.push({ id: "race", label: "The printers' race", body: <RaceCard w={w} onJump={jumpTo} /> });

    // One spotlight per printer, and where each one sits for the race and awards to jump to.
    const spots = new Map<string, number>();
    for (const p of w.printers) {
      spots.set(p.code, list.length);
      list.push({ id: `printer-${p.code}`, label: `${p.name}'s year`, body: <SpotlightCard w={w} p={p} /> });
    }
    jumps.current = spots;

    list.push({ id: "type", label: "Our type this year", body: <TypeCard w={w} /> });
    if (w.awards.length) list.push({ id: "awards", label: "Awards season", body: <AwardsCard w={w} onJump={jumpTo} /> });
    list.push({ id: "share", label: "Share the wrap", body: <ShareCard w={w} onReplay={replay} /> });
    return list;
  }, [w, start, jumpTo, replay]);

  const total = cards.length;
  const at = Math.max(0, Math.min(index, total - 1));
  const card = cards[at]!;
  spot.current = { at, count: total };

  // Arrow keys walk the deck, unless you are typing, choosing a year, or a menu or dialog is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const el = event.target instanceof HTMLElement ? event.target : null;
      if (el && (el.isContentEditable || el.closest("input, textarea, select, [contenteditable='true']"))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (event.key === "ArrowRight") go(spot.current.at + 1);
      else if (event.key === "ArrowLeft") go(spot.current.at - 1);
      else if (event.key === "Home") go(0);
      else if (event.key === "End") go(spot.current.count - 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  // A finger swipe: left goes on, right goes back. Vertical scrolling is left to the browser.
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    swiped.current = false;
    if (event.pointerType === "mouse") {
      swipe.current = null;
      return;
    }
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.id !== event.pointerId) return;
    const dx = event.clientX - s.x;
    const dy = event.clientY - s.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    swiped.current = true;
    go(spot.current.at + (dx < 0 ? 1 : -1));
  };
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    // A swipe should never also count as a tap on a row or button.
    if (!swiped.current) return;
    swiped.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <section aria-roledescription="carousel" aria-label={`Pretty Print Wrapped ${w.year}`} className="px px-card relative overflow-hidden">
      {/* the progress bars: one per card, click one to jump to it */}
      <div className="flex items-center gap-1.5 border-b-2 border-rule px-4 pt-1.5 sm:gap-2 sm:px-6">
        {cards.map((c, i) => (
          <button
            key={c.id}
            type="button"
            onClick={() => go(i)}
            aria-label={`Card ${i + 1} of ${total}: ${c.label}`}
            aria-current={i === at ? "step" : undefined}
            title={c.label}
            className="group -my-0.5 flex-1 cursor-pointer rounded-full py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link"
          >
            <span
              className={`block h-2 rounded-full transition-colors ${
                i === at ? "bg-flame shadow-[0_0_0_1.5px_var(--color-ink)]" : i < at ? "bg-ink/50" : "bg-rule group-hover:bg-faint"
              }`}
            />
          </button>
        ))}
      </div>

      <p className="sr-only" aria-live="polite">
        Card {at + 1} of {total}: {card.label}
      </p>

      <div
        className="relative px-4 pb-2 pt-5 sm:px-7 sm:pb-3 sm:pt-7"
        style={{ touchAction: "pan-y" }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          swipe.current = null;
        }}
        onClickCapture={onClickCapture}
      >
        <div key={`${w.year}-${at}`} data-dir={dir} className="wrapped-in">
          {card.body}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 border-t-2 border-rule px-4 py-3 sm:px-6">
        <Button kind="plain" icon="left" onClick={() => go(at - 1)} disabled={at === 0}>
          Back
        </Button>
        <span className="tnum text-[0.82rem] font-semibold text-quiet" aria-hidden>
          {at + 1} / {total}
        </span>
        {at === total - 1 ? (
          <Button kind="plain" icon="check" disabled>
            That’s all
          </Button>
        ) : (
          <Button kind="main" trail="right" onClick={() => go(at + 1)}>
            {at === total - 2 ? "One last thing" : "Next"}
          </Button>
        )}
      </div>
    </section>
  );
}

function DeckSkeleton() {
  return (
    <div className="px px-card flex flex-col gap-6 p-5 sm:p-7" aria-busy="true">
      <span role="status" className="sr-only">
        Wrapping up the year
      </span>
      <div className="flex gap-2">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-2 flex-1" />
        ))}
      </div>
      <div className="grid items-center gap-6 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="flex flex-col gap-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-20 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        </div>
        <Skeleton className="mx-auto size-48 rounded-full sm:size-56" />
      </div>
    </div>
  );
}

export default function Wrapped() {
  // null asks the server for the current year in the makerspace's own time.
  const [year, setYear] = useState<number | null>(null);
  const query = useWrapped(year);
  const data = query.data;
  const otherYears = data ? data.availableYears.filter((y) => y !== data.year) : [];

  return (
    <Page
      kicker="Year in review"
      title={data ? `Wrapped ${data.year}` : "Wrapped"}
      lead="A look back at the makerspace's printers: the prints, the filament, the late nights, and the machines that made it all happen."
      scene="printers"
      wide
      actions={
        <>
          {data && data.availableYears.length > 1 && (
            <div role="group" aria-label="Pick a year" className="flex flex-wrap items-center gap-1.5">
              {data.availableYears.map((y) => (
                <Button
                  key={y}
                  size="s"
                  kind={data.year === y ? "main" : "plain"}
                  aria-pressed={data.year === y}
                  onClick={() => {
                    if (y !== data.year) setYear(y);
                  }}
                >
                  {y}
                </Button>
              ))}
            </div>
          )}
          <ButtonLink to="/history" kind="plain" icon="clock">
            History
          </ButtonLink>
        </>
      }
    >
      {!data && query.isPending ? (
        <DeckSkeleton />
      ) : !data && query.error ? (
        <div className="px px-card">
          <EmptyState
            art="error"
            title="The wrap did not load"
            action={
              <Button icon="refresh" onClick={() => query.refetch()}>
                Try again
              </Button>
            }
          >
            {query.error instanceof Error ? query.error.message : "Something went wrong on the way to the year in review."}
          </EmptyState>
        </div>
      ) : !data ? null : data.totals.prints === 0 ? (
        <div className="px px-card">
          <EmptyState
            art="no-prints"
            title={`No prints in ${data.year} yet`}
            action={
              otherYears.length > 0 ? (
                <div className="flex flex-wrap justify-center gap-2">
                  {otherYears.map((y, i) => (
                    <Button key={y} kind={i === 0 ? "main" : "plain"} icon="sparkle" onClick={() => setYear(y)}>
                      See {y}
                    </Button>
                  ))}
                </div>
              ) : (
                <ButtonLink to="/printers" kind="main" icon="printer">
                  Go to printers
                </ButtonLink>
              )
            }
          >
            {otherYears.length > 0
              ? "Nothing was printed in this year. Try another year, or come back once a plate has been through a printer."
              : "Once a printer finishes a job, its year starts filling up here: prints, hours, filament and superlatives."}
          </EmptyState>
        </div>
      ) : (
        <Deck key={data.year} w={data} />
      )}
    </Page>
  );
}
