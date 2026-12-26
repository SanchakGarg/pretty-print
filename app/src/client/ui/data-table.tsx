import { AnimatePresence, motion } from "motion/react";
import { Fragment, useId, type ReactNode } from "react";

import { Button, IconButton } from "./button";
import { Checkbox, type Checked } from "./checkbox";
import { useMenu, type MenuEntry } from "./context-menu";
import { pageList } from "./pager-logic";
import { PixelIcon } from "./pixel/icons";
import { Tip } from "./tabs";

/*
 * The table for long lists. Optional tick boxes on every row, a tick box for
 * the whole page, rows that open to show their parts, sortable headings,
 * and a click on the row itself to open it.
 */

export type Column<T> = {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** CSS width, like "7rem" or "30%". */
  width?: string;
  align?: "left" | "right" | "center";
  /** Sort key sent back through `sort.onChange`. */
  sort?: string;
  /** Hide on narrow screens. */
  wide?: boolean;
};

export type SubRow = {
  key: string;
  checked?: Checked;
  onToggle?: (next: boolean) => void;
  label?: string;
  /** Why this one cannot be picked: shows a locked tick box with this on hover. */
  disabled?: string | null;
  cells: Record<string, ReactNode>;
  /** Its right-click menu, and the name read out for it. */
  menu?: { items: () => MenuEntry[]; label: string };
};

/** A tick box that cannot be used, saying why on hover. */
function LockedBox({ label, reason }: { label: string; reason: string }) {
  return (
    <Tip text={reason}>
      <span className="inline-flex">
        <Checkbox checked={false} disabled onChange={() => {}} label={`${label}: ${reason}`} />
      </span>
    </Tip>
  );
}

export type Sort = { key: string; dir: "asc" | "desc" };

export function DataTable<T>({
  rows,
  rowKey,
  columns,
  select,
  subRows,
  open,
  onOpenToggle,
  onRowClick,
  rowMenu,
  active,
  sort,
  onSort,
  empty,
  loading,
  caption,
  minWidth = "56rem",
}: {
  rows: T[];
  rowKey: (row: T) => string;
  columns: Column<T>[];
  select?: {
    checked: (row: T) => Checked;
    onToggle: (row: T, next: boolean, shiftKey: boolean) => void;
    all: Checked;
    onAll: (next: boolean) => void;
    label: (row: T) => string;
    /** Why a row cannot be picked, or nothing when it can. */
    disabled?: (row: T) => string | null | undefined | false;
    /** Nothing on this page can be picked. */
    allDisabled?: boolean;
  };
  /** Rows under a row, shown when it is open. */
  subRows?: (row: T) => SubRow[];
  open?: ReadonlySet<string>;
  onOpenToggle?: (key: string) => void;
  onRowClick?: (row: T) => void;
  /** A row's right-click menu (named by its key). */
  rowMenu?: (row: T) => MenuEntry[];
  /** The row whose drawer is open. */
  active?: string | null;
  sort?: Sort;
  onSort?: (sort: Sort) => void;
  empty?: ReactNode;
  loading?: boolean;
  caption: string;
  /** Narrower than this, the table scrolls sideways inside its card. */
  minWidth?: string;
}) {
  const menu = useMenu();
  const align = (a?: Column<T>["align"]) => (a === "right" ? "text-right" : a === "center" ? "text-center" : "text-left");
  const lead = (select ? 1 : 0) + (subRows ? 1 : 0);
  return (
    <div className="px px-card overflow-x-auto">
      <table className="w-full border-collapse text-[0.9rem]" style={{ minWidth }}>
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 z-10 bg-well">
          <tr className="border-b-2 border-ink text-[0.78rem] font-semibold uppercase tracking-[0.05em] text-quiet">
            {select && (
              <th className="w-11 py-2.5 pl-4 pr-1">
                <Checkbox checked={select.all} onChange={(next) => select.onAll(next)} label="Pick every row on this page" disabled={select.allDisabled} />
              </th>
            )}
            {subRows && <th className="w-8" aria-label="Open" />}
            {columns.map((c) => {
              const on = Boolean(sort && c.sort && sort.key === c.sort);
              return (
                <th key={c.key} scope="col" className={`whitespace-nowrap px-3 py-2.5 font-semibold ${align(c.align)} ${c.wide ? "max-xl:hidden" : ""}`} style={{ width: c.width }} aria-sort={on ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.sort && onSort ? (
                    <button
                      type="button"
                      onClick={() => onSort({ key: c.sort!, dir: on && sort!.dir === "desc" ? "asc" : "desc" })}
                      className={`inline-flex items-center gap-1 uppercase hover:text-text ${on ? "text-text" : ""}`}
                    >
                      {c.header}
                      <PixelIcon name={on ? (sort!.dir === "asc" ? "up" : "down") : "sort"} size={12} className={on ? "" : "opacity-50"} />
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: 6 }, (_, i) => (
                <tr key={i} className="border-b border-rule/70">
                  <td colSpan={columns.length + lead} className="px-4 py-3">
                    <span className="block h-8 rounded-[8px_3px_7px_4px/4px_7px_3px_8px] bg-[linear-gradient(90deg,#ece9f7_0%,#f8f6ff_50%,#ece9f7_100%)] bg-[length:200%_100%] motion-safe:animate-[px-shimmer_1.4s_linear_infinite]" />
                  </td>
                </tr>
              ))
            : rows.map((row, i) => {
                const key = rowKey(row);
                const isOpen = open?.has(key) ?? false;
                const checked = select?.checked(row) ?? false;
                const locked = select?.disabled?.(row) || null;
                const subs = isOpen && subRows ? subRows(row) : [];
                return (
                  <Fragment key={key}>
                    <tr
                      {...(rowMenu ? menu.bind(() => rowMenu(row), { label: key }) : {})}
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                      className={`group border-b border-rule/70 transition-colors motion-safe:animate-[px-rise_220ms_ease-out_both] ${onRowClick ? "cursor-pointer" : ""} ${
                        active === key ? "bg-link-wash" : checked ? "bg-flame-wash/60" : "hover:bg-well"
                      }`}
                      style={{ animationDelay: `${Math.min(i, 20) * 14}ms` }}
                    >
                      {select && (
                        <td className="py-2 pl-4 pr-1 align-middle" onClick={(e) => e.stopPropagation()}>
                          {locked ? <LockedBox label={select.label(row)} reason={locked} /> : <Checkbox checked={checked} onChange={(next, e) => select.onToggle(row, next, e.shiftKey)} label={select.label(row)} />}
                        </td>
                      )}
                      {subRows && (
                        <td className="py-2 align-middle" onClick={(e) => e.stopPropagation()}>
                          <IconButton icon={isOpen ? "down" : "right"} label={isOpen ? "Hide parts" : "Show parts"} size="s" onClick={() => onOpenToggle?.(key)} aria-expanded={isOpen} />
                        </td>
                      )}
                      {columns.map((c) => (
                        <td key={c.key} className={`px-3 py-2 align-middle ${align(c.align)} ${c.wide ? "max-xl:hidden" : ""}`}>
                          {c.cell(row)}
                        </td>
                      ))}
                    </tr>
                    <AnimatePresence initial={false}>
                      {subs.map((s) => (
                        <motion.tr
                          key={s.key}
                          {...(s.menu ? menu.bind(s.menu.items, { label: s.menu.label }) : {})}
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.14 }}
                          className={`border-b border-rule/50 ${s.checked === true ? "bg-flame-wash/40" : "bg-well/70"}`}
                        >
                          {select && (
                            <td className="py-1.5 pl-4 pr-1">
                              {s.disabled ? (
                                <LockedBox label={s.label ?? s.key} reason={s.disabled} />
                              ) : (
                                s.onToggle && <Checkbox checked={s.checked ?? false} onChange={(next) => s.onToggle!(next)} label={s.label ?? s.key} />
                              )}
                            </td>
                          )}
                          {subRows && (
                            <td className="py-1.5">
                              <svg aria-hidden viewBox="0 0 14 22" className="ml-3 block h-[22px] w-[14px] text-quiet/60" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
                                <path d="M2.5 1Q1.8 9 2.6 14Q3.4 18.6 8 18.8Q10.5 18.9 12.5 18.4" />
                              </svg>
                            </td>
                          )}
                          {columns.map((c) => (
                            <td key={c.key} className={`px-3 py-1.5 text-[0.86rem] ${align(c.align)} ${c.wide ? "max-xl:hidden" : ""}`}>
                              {s.cells[c.key] ?? null}
                            </td>
                          ))}
                        </motion.tr>
                      ))}
                    </AnimatePresence>
                  </Fragment>
                );
              })}
        </tbody>
      </table>
      {!loading && rows.length === 0 && <div className="px-6 py-10">{empty}</div>}
    </div>
  );
}

/**
 * Page numbers under a table: what is shown on the left; Back, the pages and
 * Next on the right. The page you are on wears the yellow marker sticker,
 * which slides to the next one. Far-off pages fold into "…". On phones the
 * numbers fold into "5 / 20" between the arrows.
 */
export function Pager({ page, pages, total, onPage, noun = "prints", summary }: { page: number; pages: number; total: number; onPage: (page: number) => void; noun?: string; /** The words on the left; "70 prints" when left out. */ summary?: ReactNode }) {
  const id = useId();
  const words = <p className="tnum min-w-0 text-[0.86rem] text-quiet">{summary ?? `${total} ${noun}`}</p>;
  if (pages <= 1) return <div className="mt-3">{words}</div>;
  const go = (to: number) => to !== page && to >= 1 && to <= pages && onPage(to);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      {words}
      <nav aria-label="Pages" className="flex items-center gap-1.5">
        <Button size="s" icon="left" onClick={() => go(page - 1)} disabled={page <= 1}>
          <span className="max-[25rem]:sr-only">Back</span>
        </Button>
        <ol className="hidden items-center gap-0.5 sm:flex">
          {pageList(page, pages).map((n, i) =>
            n === "gap" ? (
              <li key={`gap-${i}`} aria-hidden className="grid h-8 w-5 select-none place-items-end pb-2 font-hand text-[1.05rem] leading-none text-faint">
                …
              </li>
            ) : (
              <li key={n}>
                <button
                  type="button"
                  onClick={() => go(n)}
                  aria-label={`Page ${n}`}
                  aria-current={n === page ? "page" : undefined}
                  className={`tnum relative grid h-8 min-w-8 place-items-center px-1.5 text-[0.86rem] font-semibold transition-colors ${
                    n === page ? "text-on-marker" : "swipe rounded-[7px_3px_6px_4px/4px_6px_3px_7px] text-quiet [--swipe:var(--ui-swipe-soft)] hover:text-text"
                  }`}
                >
                  {n === page && <motion.span layoutId={`page-${id}`} aria-hidden className="px absolute inset-[1px] -rotate-3 bg-flame [--px-c:var(--color-ink)] [--px-d:2px] [--px-dc:var(--color-ink)] [--px-r:7px]" transition={{ type: "spring", stiffness: 520, damping: 34 }} />}
                  <span className="relative">{n}</span>
                </button>
              </li>
            ),
          )}
        </ol>
        <span className="tnum px-1.5 text-[0.86rem] font-semibold text-quiet sm:hidden">
          <span className="text-text">{page}</span> / {pages}
        </span>
        <Button size="s" trail="right" onClick={() => go(page + 1)} disabled={page >= pages}>
          <span className="max-[25rem]:sr-only">Next</span>
        </Button>
      </nav>
    </div>
  );
}

/** The bar that springs up while rows are picked: what is picked, and what to do with it. */
export function SelectionBar({ count, summary, children, onClear }: { count: number; summary: ReactNode; children: ReactNode; onClear: () => void }) {
  return (
    <AnimatePresence>
      {count > 0 && (
        <motion.div
          className="pointer-events-none fixed inset-x-0 bottom-[5.25rem] z-30 flex justify-center px-4 sm:bottom-5"
          initial={{ y: 90, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 90, opacity: 0 }}
          transition={{ type: "spring", stiffness: 520, damping: 32 }}
        >
          <div className="px pointer-events-auto flex max-w-full flex-wrap items-center gap-x-4 gap-y-2 bg-night py-2.5 pl-4 pr-2.5 text-on-night [--px-b:2px] [--px-c:var(--color-ink)] [--px-d:5px] [--px-dc:var(--color-flame)] [--px-r:12px]">
            <span className="flex items-center gap-2.5 text-[0.92rem]">
              <motion.span key={count} initial={{ scale: 1.6, rotate: -14 }} animate={{ scale: 1, rotate: -4 }} transition={{ type: "spring", stiffness: 520, damping: 16 }} className="px tnum grid h-7 min-w-7 place-items-center bg-flame px-1.5 font-hand text-[1.05rem] text-on-marker [--px-b:1.5px] [--px-c:var(--color-ink)] [--px-r:8px]">
                {count}
              </motion.span>
              {summary}
            </span>
            <span className="flex items-center gap-2">
              {children}
              <Button kind="dark" size="s" onClick={onClear}>
                Clear
              </Button>
            </span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
