import { useId, useState, type ComponentProps, type ReactNode } from "react";

import { PixelIcon } from "./pixel/icons";

/*
 * Boxes you type in: inked sheets on a soft shadow that turns marker blue
 * while you type. Each sits in a Field: label on top, the box, then a hint
 * or, when something is wrong, the reason in red.
 */

export const boxClass = (error?: boolean, off?: boolean) =>
  `px w-full bg-card text-[0.95rem] text-text outline-none [--px-r:7px] placeholder:text-faint ${
    off
      ? "bg-(--ui-off) text-faint cursor-not-allowed [--px-c:var(--ui-off-edge)]"
      : error
        ? "[--px-c:var(--color-back-deep)] [--px-d:3px] [--px-dc:var(--color-back)]"
        : "[--px-c:var(--color-ink)] [--px-d:3px] [--px-dc:var(--color-drop)] hover:[--px-dc:var(--ui-drop-hover)] focus:[--px-dc:var(--color-link)] focus:[--px-d:4px] focus-within:[--px-dc:var(--color-link)] focus-within:[--px-d:4px]"
  }`;

export function Field({
  label,
  hideLabel,
  hint,
  error,
  optional,
  htmlFor,
  children,
  className = "",
}: {
  label: string;
  hideLabel?: boolean;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  htmlFor: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      <label htmlFor={htmlFor} className={hideLabel ? "sr-only" : "flex items-baseline gap-2 text-[0.86rem] font-semibold text-text"}>
        {label}
        {optional && <span className="text-[0.8rem] font-normal text-faint">optional</span>}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="flex items-center gap-1.5 text-[0.84rem] font-medium text-back-deep">
          <PixelIcon name="warning" size={12} />
          {error}
        </p>
      ) : (
        hint && <p className="text-[0.84rem] leading-snug text-quiet">{hint}</p>
      )}
    </div>
  );
}

type Common = { label: string; hideLabel?: boolean; hint?: ReactNode; error?: string | null; optional?: boolean; className?: string };

export function TextField({ label, hideLabel, hint, error, optional, className, ...input }: Common & Omit<ComponentProps<"input">, "className">) {
  const id = useId();
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} optional={optional} htmlFor={id} className={className}>
      <input id={id} aria-invalid={Boolean(error) || undefined} aria-describedby={error ? `${id}-error` : undefined} className={`${boxClass(Boolean(error), input.disabled)} h-10 px-3`} {...input} />
    </Field>
  );
}

export function TextArea({ label, hideLabel, hint, error, optional, className, rows = 3, ...input }: Common & Omit<ComponentProps<"textarea">, "className">) {
  const id = useId();
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} optional={optional} htmlFor={id} className={className}>
      <textarea id={id} rows={rows} aria-invalid={Boolean(error) || undefined} className={`${boxClass(Boolean(error), input.disabled)} resize-y px-3 py-2 leading-snug`} {...input} />
    </Field>
  );
}

/** A plain number box with − and + either side. No tiny spinner arrows. Whole numbers unless `decimals` is set. */
export function NumberField({
  label,
  hideLabel,
  hint,
  error,
  value,
  onChange,
  min = 1,
  max = 99,
  step: by = 1,
  decimals = 0,
  className,
  compact,
}: Common & { value: number; onChange: (n: number) => void; min?: number; max?: number; /** What − and + move by. */ step?: number; /** Places after the point that can be typed. */ decimals?: number; compact?: boolean }) {
  const id = useId();
  const unit = 10 ** decimals;
  const fix = (n: number) => Math.round(n * unit) / unit;
  const set = (n: number) => onChange(Math.max(min, Math.min(max, fix(n) || min)));
  // While typing a decimal ("0." on the way to "0.4"), the box shows what was typed, not the number yet.
  const [draft, setDraft] = useState<string | null>(null);
  const type = (text: string) => {
    const clean = decimals ? text.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1") : text.replace(/\D/g, "");
    if (!decimals) return set(Number(clean));
    setDraft(clean);
    const n = Number(clean);
    if (clean !== "" && !clean.endsWith(".") && Number.isFinite(n) && n >= min && n <= max) onChange(fix(n));
  };
  const nudge = (n: number) => {
    setDraft(null);
    set(n);
  };
  const button = "grid h-full w-8 place-items-center rounded-[7px_3px_6px_4px/4px_6px_3px_7px] text-quiet hover:bg-flame-wash hover:text-text disabled:opacity-30";
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} htmlFor={id} className={className}>
      <div className={`${boxClass(Boolean(error))} flex ${compact ? "h-9 w-[7.5rem]" : "h-10 w-[8.5rem]"} items-stretch`}>
        <button type="button" className={button} onClick={() => nudge(value - by)} disabled={value <= min} aria-label="One fewer" tabIndex={-1}>
          <PixelIcon name="minus" size={12} />
        </button>
        <input
          id={id}
          inputMode={decimals ? "decimal" : "numeric"}
          className="plain-number tnum w-full min-w-0 bg-transparent text-center font-semibold outline-none"
          value={draft ?? value}
          onChange={(e) => type(e.target.value)}
          onBlur={() => {
            if (draft !== null) set(Number(draft));
            setDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") nudge(value + by);
            if (e.key === "ArrowDown") nudge(value - by);
          }}
        />
        <button type="button" className={button} onClick={() => nudge(value + by)} disabled={value >= max} aria-label="One more" tabIndex={-1}>
          <PixelIcon name="plus" size={12} />
        </button>
      </div>
    </Field>
  );
}

/** Search as you type. Escape clears it. */
export function SearchField({ value, onChange, placeholder = "Search", label = "Search", className = "" }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string; className?: string }) {
  return (
    <label className={`${boxClass()} relative flex h-10 items-center gap-2 px-3 ${className}`}>
      <span className="sr-only">{label}</span>
      <PixelIcon name="search" size={18} className="text-quiet" />
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onChange("")}
        className="h-full min-w-0 flex-1 bg-transparent outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search" className="grid size-6 place-items-center text-quiet hover:text-text">
          <PixelIcon name="x" size={12} />
        </button>
      )}
    </label>
  );
}
