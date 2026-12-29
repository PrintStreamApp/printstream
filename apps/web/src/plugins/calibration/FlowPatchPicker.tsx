/**
 * Top-down positional picker matching geometry.flowRatioPlate: left to right,
 * rear (+Y) to front (-Y). Labels are screen guides, not markings on the print.
 */
import { Box, Button, Stack, Typography } from '@mui/joy'
import { flowCalibrationColumns } from '@printstream/shared'
import { HelperText } from '../../components/HelperText'
import { useTr } from '../../localization/i18n'

export function FlowPatchPicker({ offsets, value, onChange }: {
  offsets: readonly number[]
  value: number
  onChange: (value: number) => void
}) {
  const { tr } = useTr()
  const columns = flowCalibrationColumns(offsets.length)
  return (
    <Stack spacing={1}>
      <Typography level="body-sm">
        {tr('calibration.flow-patch.instructions')}
      </Typography>
      <Typography level="body-xs" textAlign="center">{tr('calibration.flow-patch.back')}</Typography>
      <Box role="group" aria-label={tr('calibration.flow-patch.group-label')}
        sx={{ display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: 1 }}>
        {offsets.map((offset, index) => (
          <Button
            key={offset}
            variant={value === offset ? 'solid' : 'outlined'}
            color={value === offset ? 'primary' : 'neutral'}
            aria-pressed={value === offset}
            aria-label={tr('calibration.flow-patch.patch-label', { row: Math.floor(index / columns) + 1, column: index % columns + 1, offset: `${offset > 0 ? '+' : ''}${offset}` })}
            onClick={() => onChange(offset)}
            sx={{ aspectRatio: '1', minWidth: 0 }}
          >
            {`${offset > 0 ? '+' : ''}${offset}%`}
          </Button>
        ))}
      </Box>
      <Typography level="title-sm" textAlign="center">{tr('calibration.flow-patch.front')}</Typography>
      <HelperText>
        {tr('calibration.flow-patch.positions-note')}
      </HelperText>
    </Stack>
  )
}
