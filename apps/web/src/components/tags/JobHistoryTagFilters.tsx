/** Labels each catalog explicitly so identical tag names remain distinguishable in history. */
import { Fragment } from 'react'
import { Typography } from '@mui/joy'
import type { TagEntityKind } from '@printstream/shared'
import type { TagFilter } from '../../hooks/useTagFilter'
import { TagPicker } from './TagPicker'
import { tr, useTr } from '../../localization/i18n'

/**
 * The load failure for each history filter, one whole sentence per kind: a filter label lowercased
 * into a shared template would fix English capitalization and word order on every language.
 */
const LOAD_FAILED: Record<TagEntityKind, () => string> = {
  printer: () => tr('jobs.history.tag-filter.printer-load-failed'),
  file: () => tr('jobs.history.tag-filter.file-load-failed'),
  spool: () => tr('jobs.history.tag-filter.spool-load-failed')
}

export function JobHistoryTagFilters({ filters, onChange }: {
  filters: Array<{ kind: TagEntityKind; label: string; filter: Pick<TagFilter, 'tags' | 'value' | 'onChange' | 'isPending' | 'isError'> }>
  onChange: () => void
}) {
  // Subscribes to the language so the sentences below re-render when it changes.
  useTr()
  return <>
    {filters.map(({ kind, label, filter }) => <Fragment key={kind}>
      <TagPicker label={label} tags={filter.tags} value={filter.value} disabled={filter.isPending}
        onChange={(ids) => { onChange(); filter.onChange(ids) }} />
      {filter.isError && <Typography color="danger" level="body-sm">{LOAD_FAILED[kind]()}</Typography>}
    </Fragment>)}
  </>
}
