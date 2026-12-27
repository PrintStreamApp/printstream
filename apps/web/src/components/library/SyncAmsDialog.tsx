/**
 * Asks how to bring the printer's materials into the project: matched to the project's own, or in
 * place of them. The plans are made in `amsMaterialMapping.ts`.
 */
import { useMemo, useState } from 'react'
import { Box, Button, Checkbox, Option, Select, Stack, ToggleButtonGroup, Typography } from '@mui/joy'
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded'
import type { SliceMaterialOption } from '../../lib/slicingPresetMatching'
import { useTr } from '../../localization/i18n'
import { FormDialog } from '../FormDialog'
import { mappingSyncEntries, matchMaterialsToAms, overrideSyncEntries, unusedAmsOptions, type MappableMaterial } from './amsMaterialMapping'
import type { AddedMaterialChoice, MaterialSyncEntry } from './useMaterialSlots'

type SyncMode = 'mapping' | 'override'

/** The value of "keep as it is" in the slot pickers; a tray index is never negative. */
const KEEP_MATERIAL = -1

interface SyncAmsDialogProps {
  /** The printer sliced for, which decides whether the product or the colour counts first. */
  printerModel: string
  /** The project's physical materials, in list order. */
  materials: readonly MappableMaterial[]
  /** Materials nothing in the project prints with. */
  unusedIds: ReadonlySet<number>
  /** The occupied AMS slots, in order. */
  options: readonly SliceMaterialOption[]
  choiceOf: (option: SliceMaterialOption) => AddedMaterialChoice
  /** Set when there are fewer slots than materials in use, so that overriding would strand an object. */
  overrideBlocked: boolean
  onSync: (entries: MaterialSyncEntry[]) => void
  onClose: () => void
}

export function SyncAmsDialog({ printerModel, materials, unusedIds, options, choiceOf, overrideBlocked, onSync, onClose }: SyncAmsDialogProps) {
  const { tr } = useTr()
  const [mode, setMode] = useState<SyncMode>('mapping')
  const [addsUnused, setAddsUnused] = useState(true)
  const [picks, setPicks] = useState<Record<number, number | null>>({})

  const used = useMemo(() => materials.filter((material) => !unusedIds.has(material.projectFilamentId)), [materials, unusedIds])
  // The matches follow the printer until a row is picked by hand; a pick is never overwritten.
  const matches = useMemo(() => matchMaterialsToAms(used, options, printerModel), [options, printerModel, used])
  const mapping = { ...matches, ...picks }
  const unusedOptions = unusedAmsOptions(mapping, options, used.length)
  const droppedCount = materials.length - used.length

  const submit = () => onSync(mode === 'mapping'
    ? mappingSyncEntries(used, mapping, options, addsUnused ? unusedOptions : [], choiceOf)
    : overrideSyncEntries(materials.map((material) => material.projectFilamentId), options, choiceOf))

  return (
    <FormDialog
      onClose={onClose}
      title={tr('library.materials.sync-with-ams')}
      submitLabel={tr('library.materials.sync-now')}
      onSubmit={submit}
      submitDisabled={mode === 'override' && overrideBlocked}
      width="min(480px, 100%)"
      scrollable
    >
      <Stack spacing={1.25}>
        <ToggleButtonGroup
          size="sm"
          value={mode}
          onChange={(_event, value) => { if (value) setMode(value) }}
          aria-label={tr('library.materials.sync-with-ams')}
        >
          <Button value="mapping">{tr('library.materials.sync-mode-mapping')}</Button>
          <Button value="override">{tr('library.materials.sync-mode-override')}</Button>
        </ToggleButtonGroup>

        <Typography level="body-sm" textColor="text.tertiary">
          {mode === 'mapping' ? tr('library.materials.sync-mapping-description') : tr('library.materials.sync-override-description')}
        </Typography>

        {mode === 'mapping' ? (
          <>
            {used.map((material) => (
              <MappingRow
                key={material.projectFilamentId}
                material={material}
                options={options}
                trayId={mapping[material.projectFilamentId] ?? null}
                onPick={(trayId) => setPicks((current) => ({ ...current, [material.projectFilamentId]: trayId }))}
              />
            ))}
            {droppedCount > 0 && (
              <Typography level="body-xs" textColor="text.tertiary">{tr('library.materials.sync-drops-unused', { count: droppedCount })}</Typography>
            )}
            {unusedOptions.length > 0 && (
              <Checkbox
                size="sm"
                checked={addsUnused}
                onChange={(event) => setAddsUnused(event.target.checked)}
                label={tr('library.materials.sync-add-unused')}
              />
            )}
          </>
        ) : overrideBlocked && (
          <Typography level="body-sm" color="warning">{tr('library.materials.sync-would-orphan')}</Typography>
        )}
      </Stack>
    </FormDialog>
  )
}

interface MappingRowProps {
  material: MappableMaterial
  options: readonly SliceMaterialOption[]
  trayId: number | null
  onPick: (trayId: number | null) => void
}

/** One project material and the AMS slot it becomes. */
function MappingRow({ material, options, trayId, onPick }: MappingRowProps) {
  const { tr } = useTr()
  const chosen = options.find((option) => option.trayId === trayId)
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <Swatch color={material.color} />
      <Typography level="body-sm" noWrap sx={{ width: { xs: 72, sm: 120 }, flexShrink: 0 }}>
        {`${material.number} \u00b7 ${material.type}`}
      </Typography>
      <Box sx={{ display: 'flex', flexShrink: 0, color: 'text.tertiary' }}><ArrowForwardRoundedIcon fontSize="small" /></Box>
      <Select<number>
        size="sm"
        value={chosen?.trayId ?? KEEP_MATERIAL}
        startDecorator={chosen && <Swatch color={chosen.color ?? ''} />}
        onChange={(_event, next) => { if (next !== null) onPick(next === KEEP_MATERIAL ? null : next) }}
        // The options stay mounted while the list is shut: a select only knows an option, and so the label
        // of the one chosen, once it has rendered, and inside this dialog the list renders on first open.
        slotProps={{
          button: { 'aria-label': tr('library.materials.sync-slot-for', { number: material.number }) },
          listbox: { keepMounted: true }
        }}
        sx={{ flex: 1, minWidth: 0 }}
      >
        <Option value={KEEP_MATERIAL}>{tr('library.materials.sync-keep')}</Option>
        {options.map((option) => (
          <Option key={option.trayId} value={option.trayId!} label={slotText(option)}>
            <Swatch color={option.color ?? ''} />
            {slotText(option)}
          </Option>
        ))}
      </Select>
    </Stack>
  )
}

/** A slot and what is in it, e.g. "A1 · PLA Basic". */
function slotText(option: SliceMaterialOption): string {
  return [option.slotLabel, option.label].filter(Boolean).join(' \u00b7 ')
}

function Swatch({ color }: { color: string }) {
  return <Box sx={{ width: 16, height: 16, flexShrink: 0, borderRadius: '50%', bgcolor: color, border: '1px solid', borderColor: 'neutral.outlinedBorder' }} />
}
