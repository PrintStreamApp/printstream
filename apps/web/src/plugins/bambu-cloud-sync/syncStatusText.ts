/** Consistent sync counts and directions for the badge tooltip and preset-manager notice. */
import { formatDateTime } from '../../lib/time'
import { tr } from '../../localization/i18n'

/** Name the actionable pull/upload count without including deletions awaiting consent. */
export function describeOutstandingLabel(importable: number, uploadable: number): string {
  if (importable > 0 && uploadable > 0) return tr('bambu-cloud.outstanding.preset-changes', { total: importable + uploadable })
  if (importable > 0) return tr('bambu-cloud.outstanding.preset-updates', { count: importable })
  return tr('bambu-cloud.outstanding.presets-to-upload', { count: uploadable })
}

/** Explain each sync direction and the last preview time, without suggesting deletion consent. */
export function describeOutstanding(importable: number, uploadable: number, pending: number, checkedAt: string | undefined): string {
  const parts: string[] = []
  if (importable > 0) parts.push(tr('bambu-cloud.outstanding.to-import', { count: importable }))
  if (uploadable > 0) parts.push(tr('bambu-cloud.outstanding.to-upload', { count: uploadable }))
  if (pending > 0) parts.push(tr('bambu-cloud.outstanding.deletions-awaiting', { count: pending }))
  const checked = checkedAt ? new Date(checkedAt) : null
  return !checked || Number.isNaN(checked.getTime())
    ? tr('bambu-cloud.outstanding.summary', { parts: parts.join(', ') })
    : tr('bambu-cloud.outstanding.summary-checked', { parts: parts.join(', '), time: formatDateTime(checked) })
}
