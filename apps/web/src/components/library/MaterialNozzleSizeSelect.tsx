/**
 * One material's nozzle size, shown in its row while a print mixes sizes. Sizes the material has no
 * preset for are disabled, and a size that stopped fitting (the material changed) is marked. A size the
 * selected printer has no hotend for says so and can still be picked: the hotend may be fitted later.
 *
 * Why a size is marked is written out under the row rather than in a tooltip: a tap on a select opens
 * it, so a tooltip there can never be read on a phone.
 */
import { useId } from 'react'
import { Option, Select, Typography } from '@mui/joy'
import { formatNozzleDiameterLabel } from '@printstream/shared'
import { useTr } from '../../localization/i18n'
import type { MaterialNozzleSizes } from '../../lib/mixedNozzleSizes'
import type { SliceMaterialOption } from '../../lib/slicingPresetMatching'

interface MaterialNozzleSizeSelectProps {
  filamentIndex: number
  projectFilamentId: number
  option: SliceMaterialOption | null
  nozzleSizes: MaterialNozzleSizes
}

export function MaterialNozzleSizeSelect({ filamentIndex, projectFilamentId, option, nozzleSizes }: MaterialNozzleSizeSelectProps) {
  const { tr } = useTr()
  const problemId = useId()
  const label = (size: string) => formatNozzleDiameterLabel(size) ?? `${size} mm`
  const size = nozzleSizes.byId?.[projectFilamentId] ?? null
  const problem = size === null ? ''
    : !nozzleSizes.hasPreset(option, size) ? tr('library.materials.nozzle-size-unavailable', { size: label(size) })
      : nozzleSizes.exceedsNozzles(projectFilamentId) ? tr('library.materials.nozzle-size-too-many')
        : !nozzleSizes.isInstalled(size) ? tr('library.materials.nozzle-size-not-installed', { size: label(size) }) : ''
  return (
    <>
      <Select<string>
        size="sm"
        variant="soft"
        color={problem ? 'danger' : 'neutral'}
        value={size}
        onChange={(_event, value) => { if (value && value !== size) nozzleSizes.setSize(projectFilamentId, value) }}
        slotProps={{
          button: {
            'aria-label': tr('library.materials.nozzle-size-for', { number: filamentIndex + 1 }),
            'aria-describedby': problem ? problemId : undefined
          },
          // The select is as narrow as a size; "not installed" needs the room it takes.
          listbox: { placement: 'bottom-end', sx: { minWidth: 'max-content' } }
        }}
        sx={{ flexShrink: 0 }}
      >
        {nozzleSizes.sizes.map((entry) => (
          <Option key={entry} value={entry} disabled={!nozzleSizes.hasPreset(option, entry)} label={label(entry)}>
            {nozzleSizes.isInstalled(entry) ? label(entry) : tr('library.materials.nozzle-size-option-not-installed', { size: label(entry) })}
          </Option>
        ))}
      </Select>
      {problem && (
        // The row wraps, so a full-width item that comes last gets a line of its own below the controls.
        <Typography id={problemId} level="body-xs" color="danger" sx={{ flexBasis: '100%', order: 1 }}>{problem}</Typography>
      )}
    </>
  )
}
