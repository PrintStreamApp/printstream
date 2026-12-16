/**
 * The "Showing 26–50 of 110" line beside a paged list's Previous and Next.
 *
 * Counting the rows on the page instead ("Showing 25 of 110") reads the same on
 * every full page, so it says how big a page is and never which one this is.
 */
import { tr } from '../localization/i18n'

/**
 * @param page The page shown, counting from 1.
 * @returns The line, or an empty string when there is nothing to count: the
 *   list's own empty state says so better than "Showing 0–0 of 0".
 */
export function showingRangeLabel({ page, pageSize, total }: { page: number; pageSize: number; total: number }): string {
  if (total <= 0) return ''
  const start = (page - 1) * pageSize + 1
  return tr('common.showing-range', { start, end: Math.min(page * pageSize, total), total })
}
