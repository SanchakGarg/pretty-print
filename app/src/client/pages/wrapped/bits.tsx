/** Small pieces the wrapped cards share: words, the count-up, marker bars and stat boxes. */
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { useReducedMotion } from "@client/ui/creature";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { MarkerLine } from "@client/ui/surface";

export { formatCount, printsText, wrappedHours } from "@shared/wrapped";

export const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
/** Monday first, as the stats count weekdays. */
export const WEEKDAYS_LONG = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"] as const;

/** 14 → "2 pm"; 0 → "12 am"; 12 → "12 pm". */
export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "am" : "pm"}`;
}

const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
/** "2026-03-14" → "14 Mar" (a calendar day, so no zone shifts it). */
export const dayLabel = (day: string) => dayFmt.format(new Date(`${day}T00:00:00Z`));

/** The shared custom-property style helper. */
export const vars = (values: Record<string, string | number>) => values as CSSProperties;

/** A number that counts up from zero when its card appears; jumps straight there under reduced motion. */
export function CountUp({ value, format, duration = 900 }: { value: number; format: (n: number) => string; duration?: number }) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(reduced ? value : 0);
  useEffect(() => {
    if (reduced || duration <= 0) {
      setShown(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setShown(value * (1 - (1 - t) ** 3));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration, reduced]);
  return <span className="tnum">{format(reduced ? value : shown)}</span>;
}

const TONE_MARK = {
  flame: "var(--color-flame)",
  done: "var(--color-done)",
  plan: "var(--color-plan)",
  run: "var(--color-run)",
  sky: "var(--color-marker-sky)",
} as const;

/** One headline number, big and hand-lettered over a swipe of marker. */
export function BigStat({ label, value, hint, tone = "flame", icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: keyof typeof TONE_MARK; icon?: IconName }) {
  return (
    <div className="relative flex min-w-0 flex-col gap-1 rounded-[12px_6px_11px_7px/7px_11px_6px_12px] bg-well px-3.5 py-3 shadow-[0_0_0_1.5px_var(--color-rule)] sm:px-4 sm:py-4">
      <div className="flex items-center justify-between gap-2 text-[0.8rem] font-semibold text-quiet">
        <span className="truncate">{label}</span>
        {icon && (
          <span className="flex-none text-text">
            <PixelIcon name={icon} size={16} />
          </span>
        )}
      </div>
      <div className="font-hand relative isolate self-start text-[clamp(1.65rem,4vw,2.6rem)] leading-none text-text">
        <MarkerLine colour={TONE_MARK[tone]} className="bottom-[0.02em] left-[-10%] -z-10 h-[0.5em] w-[125%] opacity-80 dark:opacity-40" width={14} delay={250} />
        {value}
      </div>
      {hint && <div className="text-[0.78rem] leading-snug text-quiet">{hint}</div>}
    </div>
  );
}

/** A smaller stat inside a printer's spotlight. */
export function MiniStat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-[10px_5px_9px_6px/6px_9px_5px_10px] bg-well px-3 py-2.5 shadow-[0_0_0_1.5px_var(--color-rule)]">
      <div className="truncate text-[0.68rem] font-bold uppercase tracking-[0.06em] text-faint">{label}</div>
      <div className="font-hand mt-0.5 text-[1.5rem] leading-none text-text">{value}</div>
      {hint && <div className="mt-1 text-[0.72rem] leading-snug text-quiet">{hint}</div>}
    </div>
  );
}

/** The kicker, hand-lettered title and one line that open a card. */
export function CardHead({ kicker, title, lead, className = "" }: { kicker: string; title: ReactNode; lead?: ReactNode; className?: string }) {
  return (
    <header className={`mb-5 ${className}`}>
      <div className="mb-1.5 flex items-center gap-2 text-[0.72rem] font-bold uppercase tracking-[0.1em] text-faint">
        <span aria-hidden className="inline-block h-[3px] w-5 flex-none rounded-full bg-flame shadow-[0_0_0_1px_var(--color-ink)]" />
        {kicker}
      </div>
      <h2 className="font-hand text-[clamp(1.65rem,3.6vw,2.45rem)] leading-[1.08] text-text">{title}</h2>
      {lead && <p className="mt-2 max-w-[60ch] text-[0.94rem] leading-relaxed text-quiet">{lead}</p>}
    </header>
  );
}

/** An icon in a marker square, with a small label over a line of value. */
export function FactPill({ icon, label, value }: { icon: IconName; label: string; value: ReactNode }) {
  return (
    <div className="inline-flex min-w-0 max-w-full items-center gap-2.5 rounded-[10px_5px_9px_6px/6px_9px_5px_10px] bg-well px-3 py-2 shadow-[0_0_0_1.5px_var(--color-rule)]">
      <span className="grid size-7 flex-none place-items-center rounded-[8px_4px_7px_5px/5px_7px_4px_8px] bg-flame text-on-marker shadow-[0_0_0_1.5px_var(--color-ink)]">
        <PixelIcon name={icon} size={15} />
      </span>
      <span className="min-w-0">
        <span className="block text-[0.64rem] font-bold uppercase tracking-[0.07em] text-faint">{label}</span>
        <span className="block text-[0.85rem] font-semibold leading-snug text-text">{value}</span>
      </span>
    </div>
  );
}

/** A wobbly hand-drawn sparkle for the cover. */
export function Sparkle({ className = "", colour = "var(--color-flame)", size = 28 }: { className?: string; colour?: string; size?: number }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width={size} height={size} className={`pointer-events-none absolute overflow-visible ${className}`} fill="none" stroke={colour} strokeWidth={2.2} strokeLinecap="round">
      <path d="M12 2.5Q12.6 9 19.5 12Q12.6 15 12 21.5Q11.4 15 4.5 12Q11.4 9 12 2.5Z" fill={colour} fillOpacity={0.28} />
    </svg>
  );
}
