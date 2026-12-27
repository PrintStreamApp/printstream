/**
 * List (table) view of spools for desktop-style scanning. Each row shows the
 * colour + title, material, a remaining bar, where it's loaded (printer, then
 * slot beneath), status, and the overflow actions menu.
 *
 * In selection mode a leading checkbox column appears, rows toggle their
 * selection on click, and the per-row actions column is hidden in favour of the
 * Filament tab's bulk action bar.
 */
import { EntityTagChips } from '../../components/tags/EntityTagChips'
import { Box, Checkbox, Chip, Sheet, Stack, Table, Typography } from '@mui/joy'
import type { FilamentSpool } from '@printstream/shared'
import { SpoolColorSwatch, SpoolRemaining } from './SpoolVisuals'
import { SpoolActionsMenu } from './SpoolActionsMenu'
import { STATUS_COLORS, STATUS_LABELS, formatLoadedLocation, loadedLocationParts, spoolTitle } from './filters'
import { useTr } from '../../localization/i18n'

export function SpoolList({
  spools,
  onEdit,
  onAdjust,
  onUnassign,
  onRecycle,
  onPick,
  selectable = false,
  selectedIds,
  onToggleSelect
}: {
  spools: FilamentSpool[]
  onEdit?: (spool: FilamentSpool) => void
  onAdjust?: (spool: FilamentSpool) => void
  onUnassign?: (spool: FilamentSpool) => void
  onRecycle?: (spool: FilamentSpool) => void
  /** When set, rows are clickable to pick a spool and the actions column is hidden. */
  onPick?: (spool: FilamentSpool) => void
  /** When true, rows show a selection checkbox and toggle on click; actions are hidden. */
  selectable?: boolean
  selectedIds?: Set<string>
  onToggleSelect?: (spool: FilamentSpool) => void
}) {
  const { tr } = useTr()
  const picking = onPick != null
  const canAct = !picking && !selectable && Boolean(onEdit && onAdjust && onUnassign && onRecycle)
  const rowClick = picking ? onPick : selectable ? onToggleSelect : undefined
  return (
    <Sheet variant="outlined" sx={{ borderRadius: 'sm', overflow: 'auto' }}>
      <Table size="sm" borderAxis="xBetween" hoverRow stripe="odd" sx={{ '--TableCell-headBackground': 'transparent' }}>
        <thead>
          <tr>
            {/* 64, not 48: the theme gives a row's outer cells a wider gutter
                than the gaps between columns, and a fixed-layout table would
                squeeze the checkbox rather than grow the column. */}
            {selectable && <th style={{ width: 64 }} aria-label={tr('spools.list.select')} />}
            <th style={{ width: '30%' }}>{tr('spools.list.spool')}</th>
            <th style={{ width: 120 }}>{tr('spools.field.material-type')}</th>
            <th style={{ width: 110 }}>{tr('spools.field.brand')}</th>
            <th style={{ width: '20%' }}>{tr('spools.sort.remaining')}</th>
            <th>{tr('spools.status.loaded')}</th>
            <th style={{ width: 104 }}>{tr('spools.field.status')}</th>
            {canAct && <th style={{ width: 56 }} aria-label={tr('spools.list.actions')} />}
          </tr>
        </thead>
        <tbody>
          {spools.map((spool) => {
            const loaded = loadedLocationParts(spool)
            return (
              <tr
                key={spool.id}
                onClick={rowClick ? () => rowClick(spool) : undefined}
                style={rowClick ? { cursor: 'pointer' } : undefined}
              >
                {selectable && (
                  <td>
                    <Checkbox
                      size="sm"
                      checked={selectedIds?.has(spool.id) ?? false}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => onToggleSelect?.(spool)}
                      slotProps={{ input: { 'aria-label': tr('spools.list.select-spool', { spool: spoolTitle(spool) }) } }}
                    />
                  </td>
                )}
                <th scope="row">
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
                    <SpoolColorSwatch colorHex={spool.colorHex} colors={spool.colors} />
                    <Typography level="title-sm" noWrap>{spoolTitle(spool)}</Typography>
                    <EntityTagChips kind="spool" id={spool.id} />
                  </Stack>
                  {spool.notes?.trim() && (
                    <Typography level="body-xs" textColor="text.tertiary" noWrap title={spool.notes} sx={{ fontWeight: 'md' }}>
                      {tr('spools.note', { note: spool.notes.trim() })}
                    </Typography>
                  )}
                </th>
                <td>
                  <Chip size="sm" variant="soft">{spool.filamentType}</Chip>
                </td>
                <td>
                  <Typography level="body-sm" noWrap textColor={spool.brand ? undefined : 'text.tertiary'}>
                    {spool.brand ?? '–'}
                  </Typography>
                </td>
                <td>
                  <SpoolRemaining
                    remainingGrams={spool.remainingGrams}
                    remainPercent={spool.remainPercent}
                    netWeightGrams={spool.netWeightGrams}
                  />
                </td>
                <td title={formatLoadedLocation(spool) ?? undefined}>
                  {/* Printer and slot on separate lines, like the Remaining cell's two lines: on one
                      line a long printer name pushed the slot ("AMS B slot 1") off the column's end,
                      worst in Japanese and the longer European languages. */}
                  {loaded ? (
                    <Stack sx={{ minWidth: 0 }}>
                      <Typography level="body-sm" noWrap>{loaded.printer}</Typography>
                      {loaded.slot ? <Typography level="body-xs" textColor="text.tertiary" noWrap>{loaded.slot}</Typography> : null}
                    </Stack>
                  ) : (
                    <Typography level="body-sm" textColor="text.tertiary" noWrap>–</Typography>
                  )}
                </td>
                <td>
                  <Chip size="sm" variant="soft" color={STATUS_COLORS[spool.status]}>{STATUS_LABELS[spool.status]()}</Chip>
                </td>
                {canAct && onEdit && onAdjust && onUnassign && onRecycle && (
                  <td>
                    <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <SpoolActionsMenu spool={spool} onEdit={onEdit} onAdjust={onAdjust} onUnassign={onUnassign} onRecycle={onRecycle} />
                    </Box>
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </Table>
    </Sheet>
  )
}
