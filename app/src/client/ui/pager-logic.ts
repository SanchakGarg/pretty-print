/**
 * Which page buttons a pager shows: always the first and last page and the
 * current one with a neighbour each side. A gap that would hide a single page
 * shows that page instead.
 */
export function pageList(page: number, pages: number): Array<number | "gap"> {
  if (!(pages >= 1)) return [1];
  const total = Math.floor(pages);
  const current = Math.min(Math.max(Math.round(page) || 1, 1), total);
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const keep = new Set([1, total, current - 1, current, current + 1].filter((n) => n >= 1 && n <= total));
  // A gap of exactly one page is no saving: show the page.
  for (const n of [...keep]) if (keep.has(n + 2) && !keep.has(n + 1)) keep.add(n + 1);
  const sorted = [...keep].sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1]! > 1) out.push("gap");
    out.push(n);
  });
  return out;
}
