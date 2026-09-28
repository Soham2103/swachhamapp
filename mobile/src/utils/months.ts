/**
 * MONTH GROUPING FOR ORDER AND INVOICE LISTS.
 *
 * Shared by the admin Business Account screen and the business Orders screen
 * so the two cannot drift on what month a row belongs to. Only the pure date
 * helpers live here: each screen draws its own strip, because each matches the
 * chip styling of the filter row it sits above.
 */

/** `2026-09-14T…` -> `2026-09`. Sliced, not parsed, so no timezone shifts. */
export function monthKeyOf(iso: string | null | undefined): string {
  return String(iso ?? '').slice(0, 7);
}

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** `2026-09` -> `Sep 2026`. */
export function monthLabelOf(key: string): string {
  const [year, month] = key.split('-');
  const index = Number(month) - 1;
  return MONTH_SHORT[index] ? `${MONTH_SHORT[index]} ${year}` : key;
}

/**
 * The months present in a list, newest first.
 *
 * Newest first because the month being looked at is almost always the current
 * one or the one just closed, and it should not need a scroll.
 */
export function monthsPresent<T>(
  rows: T[],
  dateOf: (row: T) => string | null | undefined
): string[] {
  const keys = new Set<string>();
  rows.forEach((row) => {
    const key = monthKeyOf(dateOf(row));
    if (key.length === 7) keys.add(key);
  });
  return Array.from(keys).sort().reverse();
}
